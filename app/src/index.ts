import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Plugin } from "@opencode/plugin"
import { buildAgyEnv, resolveAgyBinary, type AntigravityModel } from "./acp.ts"
import { AntigravityBridge, MODEL_PACKAGE, PROVIDER_ID, type BridgeOptions } from "./bridge.ts"
import { startPermissionBridge, type PermissionBridgeHandle } from "./permission-bridge.ts"
import { AntigravityRpc } from "./rpc.ts"
import { normalizeTransport, readTransport, resolveTransport, writeTransport } from "./mode.ts"
import {
  canonicalProviderForFamily,
  defaultVariantFor,
  modelCapabilitiesFor,
  resolveModelMeta,
} from "./model-meta.ts"
import { toOpenCodeCost } from "./pricing.ts"
import { readProviderStats, runAgyUsage } from "./usage.ts"
import { createAntigravityLanguageModel } from "./direct-language-model.ts"
import { getDirectManager } from "../provider/provider.mjs"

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
   * When true, the provider entry is declared in `opencode.json` and the
   * plugin acts as its companion: it syncs the dynamic catalog and registers
   * the shared AI SDK runtime, permissions, title hook, login and RPC/TUI.
   * When false, the plugin also registers the provider entry itself.
   */
  readonly companionOnly?: boolean
  /** Transport fallback when the config file cannot be read (tests and ad-hoc configs). */
  readonly transport?: string
}

function buildModelEntries(models: readonly AntigravityModel[], generation: string): any[] {
  return models.map((model) => {
    const meta = resolveModelMeta(model.id, { modelInfo: model })
    const canonical = canonicalProviderForFamily(meta.family)
    const defaultVariant = defaultVariantFor(model)
    return {
      id: model.id,
      modelID: model.id,
      providerID: PROVIDER_ID,
      ...(canonical ? { canonical } : {}),
      type: "chat",
      family: model.family || model.id,
      name: model.name,
      package: MODEL_PACKAGE,
      settings: { antigravityGeneration: generation },
      capabilities: modelCapabilitiesFor(meta),
      ...(defaultVariant ? { experimental: { defaultVariant } } : {}),
      variants: model.variants.map((variant) => ({
        id: variant,
        settings: { reasoningEffort: variant },
      })),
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

    const createLanguageModel = (model: any) => {
      const modelID = String(model?.modelID ?? model?.id)
      // Must match OpenCode's AISDK optionKey/metadataKey (canonical ?? providerID).
      const canonical =
        typeof model?.canonical === "string" && model.canonical ? model.canonical : PROVIDER_ID
      const settings = model?.settings && typeof model.settings === "object" ? model.settings : {}
      const variant =
        typeof settings.reasoningEffort === "string" && settings.reasoningEffort
          ? settings.reasoningEffort
          : undefined
      const fallbackTransport = typeof settings.transport === "string" ? settings.transport : options.transport
      return createAntigravityLanguageModel({
        modelID,
        manager: getDirectManager(),
        canonical,
        ...(variant ? { variant } : {}),
        createAcpModel: () => bridge.createLanguageModel(modelID),
        transport: () => resolveTransport(fallbackTransport),
      })
    }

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
    }

    // Model runtime: `aisdk:antigravity-local` is resolved by these hooks.
    // They must also be registered in companion mode, where the provider itself
    // is declared in opencode.json. Direct and ACP are selected per request.
    await ctx.aisdk.hook(
      "sdk",
      (input) => {
        input.sdk = {
          languageModel: (id: string) =>
            createLanguageModel({ ...(input.model as any), id, modelID: id }),
        }
      },
      { providerID: PROVIDER_ID as any },
    )

    await ctx.aisdk.hook(
      "language",
      (input) => {
        input.language = createLanguageModel(input.model)
      },
      { providerID: PROVIDER_ID as any },
    )

    if (companionOnly) {
      // Dynamic catalog for the provider declared in opencode.json: the models
      // announced by `agy acp` take precedence over any static list. When the
      // catalog is refreshed, this transform runs again and adds/updates/removes
      // models and reasoning variants.
      await ctx.model.transform((models: any) => {
        const catalog = bridge.getModels()
        if (catalog.length === 0) return
        if (!models.provider.get(PROVIDER_ID)) return
        const desired = new Set(catalog.map((entry) => entry.id))
        const current: any[] = models.list(PROVIDER_ID)
        for (const entry of catalog) {
          models.update(PROVIDER_ID, entry.id, (model: any) => {
            const meta = resolveModelMeta(entry.id, { modelInfo: entry })
            const canonical = canonicalProviderForFamily(meta.family)
            const defaultVariant = defaultVariantFor(entry)
            model.name = entry.name || entry.id
            if (canonical) model.canonical = canonical
            else delete model.canonical
            model.family = entry.family || entry.id
            model.capabilities = modelCapabilitiesFor(meta, model.capabilities)
            if (defaultVariant) {
              model.experimental = { ...(model.experimental ?? {}), defaultVariant }
            } else if (model.experimental?.defaultVariant !== undefined) {
              const { defaultVariant: _stale, ...rest } = model.experimental
              if (Object.keys(rest).length > 0) model.experimental = rest
              else delete model.experimental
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

    // Passes sessionID, agent, variant, and request kind (primary/compaction/generate)
    // to the native provider (and the legacy bridge) via headers. It must also be
    // applied in companionOnly mode: the native provider reads them to map
    // plan mode, context, and auxiliary requests.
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

    // OpenCode integration: replaces the "API key" method with Google sign-in
    // using Antigravity's own OAuth (`agy login`).
    const agyBinaryForLogin = resolveAgyBinary({ command: options.command })
    const loginCommand = buildLoginCommand(path.dirname(fileURLToPath(import.meta.url)), agyBinaryForLogin)
    await ctx.integration.transform((editor: any) => {
      // `update` creates the integration if it does not exist yet (the config plugin creates it later).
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

    // Local titles: we do not spend an Antigravity turn auto-titling (also applies to the native provider).
    await ctx.session.hook(
      "title",
      (input) => {
        if ((input.model as any)?.providerID !== PROVIDER_ID) return
        bridge.handleTitleHook(input)
      },
      { providerID: PROVIDER_ID as any } as any,
    )

    // RPC for the TUI and for debugging
    const binary = resolveAgyBinary({ command: options.command })
    await ctx.rpc.register(AntigravityRpc, {
      usage: async (input: unknown) => {
        const includeQuota = (input as { includeQuota?: unknown } | undefined)?.includeQuota !== false
        const groups = includeQuota ? await runAgyUsage(binary, { env: buildAgyEnv() }) : []
        return {
          groups,
          sessions: readProviderStats() as any,
        }
      },
      reloadModels: async () => {
        const models = await bridge.refreshCatalog()
        return { modelCount: models.length }
      },
      mode: async () => ({ transport: readTransport() }),
      setMode: async (input: unknown) => {
        const transport = normalizeTransport((input as any)?.transport)
        if (!transport) throw new Error(`Invalid transport mode: ${String((input as any)?.transport)}`)
        writeTransport(transport)
        // The provider configuration changes; reload the catalog/models so
        // OpenCode and the TUI reflect the active mode without restarting the session.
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

    // Warm the quota cache shortly after the plugin loads, off the startup path,
    // so the first `/agy-usage` opens immediately. Opt out with the env flag.
    let usageWarmup: ReturnType<typeof setTimeout> | undefined
    if (process.env.ANTIGRAVITY_DISABLE_USAGE_WARMUP !== "1") {
      usageWarmup = setTimeout(() => {
        void runAgyUsage(binary, { env: buildAgyEnv() })
      }, 750)
      usageWarmup.unref?.()
    }

    // Server events: cleanup when sessions are deleted/interrupted (provider plugin mode only)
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
      `[antigravity] plugin loaded (${bridge.getModels().length} models, mode=${companionOnly ? "companion" : "provider"}, transport=${readTransport()})`,
    )

    return async () => {
      abort.abort()
      if (usageWarmup) clearTimeout(usageWarmup)
      await permissionBridge?.close().catch(() => {})
      await bridge.dispose()
    }
  },
})
