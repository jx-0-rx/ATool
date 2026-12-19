import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Plugin } from "@opencode/plugin"
import { buildAgyEnv, resolveAgyBinary, type AntigravityModel } from "./acp.ts"
import { AntigravityBridge, MODEL_PACKAGE, PROVIDER_ID, type BridgeOptions } from "./bridge.ts"
import { startPermissionBridge, type PermissionBridgeHandle } from "./permission-bridge.ts"
import { AntigravityRpc } from "./rpc.ts"
import { normalizeTransport, readTransport, writeTransport } from "./mode.ts"
import { resolveModelMeta } from "./model-meta.ts"
import { toOpenCodeCost } from "./pricing.ts"
import { readProviderStats, runAgyUsage } from "./usage.ts"

function findInPath(names: readonly string[]): string | undefined {
  const pathValue = process.env.PATH ?? process.env.Path ?? ""
  for (const dir of pathValue.split(path.delimiter).filter(Boolean)) {
    for (const name of names) {
      const candidate = path.join(dir, name)
      try {
        if (fs.statSync(candidate).isFile()) return candidate
      } catch {}
    }
  }
  return undefined
}

function resolveNodeBinary(): string | undefined {
  const names = process.platform === "win32" ? ["node.exe", "node.cmd", "node"] : ["node"]
  const fromPath = findInPath(names)
  if (fromPath) return fromPath
  const fallbacks =
    process.platform === "win32"
      ? [
          path.join(process.env.ProgramFiles ?? "C:\\Program Files", "nodejs", "node.exe"),
          path.join(process.env.LOCALAPPDATA ?? "", "Programs", "nodejs", "node.exe"),
        ]
      : ["/usr/local/bin/node", "/usr/bin/node", "/opt/homebrew/bin/node"]
  for (const candidate of fallbacks) {
    try {
      if (candidate && fs.statSync(candidate).isFile()) return candidate
    } catch {}
  }
  return undefined
}

function resolvePowerShell(): string | undefined {
  if (process.platform !== "win32") return undefined
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows"
  const candidates = [
    path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    path.join(process.env.ProgramFiles ?? "C:\\Program Files", "PowerShell", "7", "pwsh.exe"),
    findInPath(["pwsh.exe", "powershell.exe"]),
  ]
  for (const candidate of candidates) {
    if (!candidate) continue
    try {
      if (fs.statSync(candidate).isFile()) return candidate
    } catch {}
  }
  return undefined
}

function buildLoginCommand(baseDir: string, agyBinary: string): string[] {
  const scriptsDir = path.resolve(baseDir, "..", "scripts")
  const node = resolveNodeBinary()
  if (node) return [node, path.join(scriptsDir, "agy-login.mjs"), agyBinary]
  if (process.platform === "win32") {
    const shell = resolvePowerShell() ?? "powershell.exe"
    return [shell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(scriptsDir, "agy-login.ps1"), agyBinary]
  }
  return ["node", path.join(scriptsDir, "agy-login.mjs"), agyBinary]
}

interface ExtendedBridgeOptions extends BridgeOptions {
  /**
   * Cuando es true el plugin NO registra el proveedor ni el runtime del modelo:
   * actúa solo como compañero del proveedor nativo declarado en `providers`
   * (permisos, hook de título, RPC de cuota y TUI).
   */
  readonly companionOnly?: boolean
}

function buildModelEntries(models: readonly AntigravityModel[], generation: string): any[] {
  return models.map((model) => {
    const meta = resolveModelMeta(model.id, { modelInfo: model })
    return {
      id: model.id,
      modelID: model.id,
      providerID: PROVIDER_ID,
      type: "chat",
      family: model.family || model.id,
      name: model.name,
      package: MODEL_PACKAGE,
      settings: { antigravityGeneration: generation },
      capabilities: {
        tools: true,
        input: [...meta.inputModalities],
        output: [...meta.outputModalities],
      },
      variants: model.variants.map((variant) => ({ id: variant })),
      time: { released: 0 },
      cost: toOpenCodeCost(model.id) ?? [],
      status: "active",
      enabled: true,
      limit: {
        context: meta.context,
        output: meta.output,
      },
    }
  })
}

export default Plugin.define({
  id: "antigravity-local",
  async setup(ctx) {
    const options = (ctx.options ?? {}) as ExtendedBridgeOptions
    const companionOnly = options.companionOnly === true
    const bridge = new AntigravityBridge({
      ctx,
      options,
      onCatalogChanged: () => {
        if (companionOnly) {
          void ctx.model.reload().catch(() => {})
          return
        }
        void ctx.provider.reload().catch(() => {})
      },
    })

    await bridge.loadCachedCatalog()
    if (bridge.getModels().length === 0) {
      await bridge.refreshCatalog()
    } else {
      void bridge.refreshCatalog().catch(() => {})
    }

    let permissionBridge: PermissionBridgeHandle | undefined

    if (companionOnly) {
      permissionBridge = await startPermissionBridge(ctx)
    } else {
      await ctx.provider.transform((editor) => {
        editor.remove(PROVIDER_ID as any)
        editor.add({
          info: {
            id: PROVIDER_ID as any,
            name: "Antigravity",
            activation: "enabled",
            package: MODEL_PACKAGE,
          } as any,
          models: buildModelEntries(bridge.getModels(), bridge.modelGeneration) as any,
        })
      })

      // Runtime del modelo: identificador `aisdk:antigravity-local` enganchado a nuestro LanguageModelV3
      await ctx.aisdk.hook(
        "sdk",
        (input) => {
          input.sdk = {
            languageModel: (id: string) => bridge.createLanguageModel(id),
          }
        },
        { providerID: PROVIDER_ID as any },
      )

      await ctx.aisdk.hook(
        "language",
        (input) => {
          const id = String((input.model as any).modelID ?? input.model.id)
          input.language = bridge.createLanguageModel(id)
        },
        { providerID: PROVIDER_ID as any },
      )

      // Pure ACP: no enviamos el system prompt ni las herramientas de OpenCode a Antigravity.
      // Antigravity conserva su propio bucle de agente, herramientas y sesión.
      await ctx.session.hook(
        "context",
        (input) => {
          if ((input.model as any).providerID !== PROVIDER_ID) return
          input.system = []
          input.tools = {}
        },
        { providerID: PROVIDER_ID as any } as any,
      )

    }

    if (companionOnly) {
      // Catálogo dinámico para el proveedor nativo: los modelos que anuncia `agy acp`
      // mandan sobre cualquier lista estática de opencode.json. Al refrescar el
      // catálogo se vuelve a ejecutar este transform y se añaden/actualizan/retiran
      // modelos y variantes de razonamiento.
      await ctx.model.transform((models: any) => {
        const catalog = bridge.getModels()
        if (catalog.length === 0) return
        if (!models.provider.get(PROVIDER_ID)) return
        const desired = new Set(catalog.map((entry) => entry.id))
        const current: any[] = models.list(PROVIDER_ID)
        for (const entry of catalog) {
          models.update(PROVIDER_ID, entry.id, (model: any) => {
            const meta = resolveModelMeta(entry.id, { modelInfo: entry })
            model.name = entry.name || entry.id
            model.family = entry.family || entry.id
            model.capabilities = {
              ...(model.capabilities ?? {}),
              tools: true,
              input: [...meta.inputModalities],
              output: [...meta.outputModalities],
            }
            model.limit = { ...(model.limit ?? {}), context: meta.context, output: meta.output }
            model.variants = entry.variants.map((variant) => ({
              id: variant,
              settings: { reasoningEffort: variant },
            }))
            model.enabled = true
            model.status = "active"
            const cost = toOpenCodeCost(entry.id)
            if (cost) model.cost = cost
            else if (!model.cost) model.cost = []
            if (!model.time) model.time = { released: 0 }
          })
        }
        for (const old of current) {
          if (!desired.has(String(old.id))) models.remove(PROVIDER_ID, String(old.id))
        }
      })
    }

    // Pasa sessionID, agente, variante y tipo de peticion (primary/compaction/generate)
    // al proveedor nativo (y al puente legacy) mediante headers. Debe aplicarse
    // tambien en modo companionOnly: el proveedor nativo los lee para mapear
    // plan mode, contexto y peticiones auxiliares.
    await ctx.session.hook(
      "model.request",
      (input) => {
        const agent = String((input as any).agent ?? "build")
        const kind = String((input as any).kind ?? "primary")
        input.headers["x-opencode-agent"] = agent
        input.headers["x-opencode-kind"] = kind
        input.headers["x-antigravity-session-id"] = String(input.sessionID)
        input.headers["x-antigravity-variant"] = String((input.model as any).variant ?? "")
        input.headers["x-antigravity-agent"] = agent
        input.headers["x-antigravity-kind"] = kind
      },
      { providerID: PROVIDER_ID as any },
    )

    // Integración de OpenCode: sustituye el método "API key" por inicio de sesión con Google
    // usando el OAuth propio de Antigravity (`agy login`).
    const agyBinaryForLogin = resolveAgyBinary({ command: options.command })
    const loginCommand = buildLoginCommand(path.dirname(fileURLToPath(import.meta.url)), agyBinaryForLogin)
    await ctx.integration.transform((editor: any) => {
      // `update` crea la integración si aún no existe (el plugin de config la crea después).
      editor.update(PROVIDER_ID, (integration: any) => {
        integration.name = "Antigravity"
      })
      for (const method of editor.method.list(PROVIDER_ID)) {
        if (method.type === "key" || method.type === "env") {
          editor.method.remove(PROVIDER_ID, method)
        }
      }
      editor.method.update({
        integrationID: PROVIDER_ID,
        method: {
          id: "google",
          type: "command",
          label: "Sign in with Google (Antigravity)",
          command: loginCommand,
        },
      })
    })

    // Títulos locales: no gastamos un turno de Antigravity en auto-titular (aplica también al proveedor nativo).
    await ctx.session.hook(
      "title",
      (input) => {
        if ((input.model as any)?.providerID !== PROVIDER_ID) return
        bridge.handleTitleHook(input)
      },
      { providerID: PROVIDER_ID as any } as any,
    )

    // RPC para la TUI y para depuración
    const binary = resolveAgyBinary({ command: options.command })
    await ctx.rpc.register(AntigravityRpc, {
      usage: async () => ({
        groups: await runAgyUsage(binary, { env: buildAgyEnv() }),
        sessions: readProviderStats() as any,
      }),
      reloadModels: async () => {
        const models = await bridge.refreshCatalog()
        return { modelCount: models.length }
      },
      mode: async () => ({ transport: readTransport() }),
      setMode: async (input: unknown) => {
        const transport = normalizeTransport((input as any)?.transport)
        if (!transport) throw new Error(`Modo de transporte inválido: ${String((input as any)?.transport)}`)
        writeTransport(transport)
        // La configuración del proveedor cambia; recargamos catálogo/modelos para que
        // OpenCode y la TUI reflejen el modo activo sin reiniciar la sesión.
        try {
          await (ctx as any).provider?.reload?.()
        } catch {}
        try {
          await ctx.model.reload?.()
        } catch {}
        return { transport, modelCount: bridge.getModels().length }
      },
      status: async () => {
        const lastError = bridge.getLastError()
        return {
          connected: bridge.isConnected(),
          modelCount: bridge.getModels().length,
          binary,
          transport: readTransport(),
          ...(lastError ? { lastError } : {}),
        }
      },
    })

    // Eventos del servidor: limpieza al borrar/interrumpir sesiones (solo modo plugin-proveedor)
    const abort = new AbortController()
    if (!companionOnly) {
      void (async () => {
        try {
          for await (const event of ctx.event.subscribe({
            types: ["session.deleted", "session.execution.interrupted", "session.execution.failed"],
            signal: abort.signal,
          })) {
            const data: any = (event as any).data ?? {}
            const sessionID = data.sessionID ?? data.sessionId
            if (!sessionID) continue
            if (event.type === "session.deleted") bridge.handleSessionDeleted(String(sessionID))
            else bridge.handleSessionInterrupted(String(sessionID), String(event.type))
          }
        } catch {}
      })()
    }

    console.log(
      `[antigravity] plugin cargado (${bridge.getModels().length} modelos, modo=${companionOnly ? "companion" : "provider"}, transporte=${readTransport()})`,
    )

    return async () => {
      abort.abort()
      await permissionBridge?.close().catch(() => {})
      await bridge.dispose()
    }
  },
})
