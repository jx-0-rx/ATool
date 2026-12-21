import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Plugin } from "@opencode/plugin"
import { buildAgyEnv, resolveAgyBinary, type AntigravityModel } from "./acp.ts"
import { translateMcpServers } from "./acp-client.ts"
import { AntigravityBridge, MODEL_PACKAGE, PROVIDER_ID, type BridgeOptions } from "./bridge.ts"
import { buildRemoteCommands } from "./remote-commands.ts"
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
import {
  orchestratorPresetsFor,
  readQuotaBaselines,
  recordQuotaBaseline,
  resolveOrchestratorPreset,
  writeAgyOrchestrator,
  type OrchestratorPreset,
} from "./ui-settings.ts"
import { readProviderStats, runAgyUsage } from "./usage.ts"
import { createAntigravityLanguageModel } from "./direct-language-model.ts"
import { resolveNodeBinary, resolvePowerShell } from "./runtime.ts"
import {
  TASK_TRANSPORT_HEADER,
  TaskTransportStore,
  normalizeTaskPlan,
  taskPlanCurrent,
  taskPlanShortLabel,
} from "./task-transport.ts"
import {
  appendUpdateLog,
  checkForUpdate,
  getUpdateInfo,
  installLatestUpdate,
  listReleases,
  openUpdateLog,
  readUpdateLog,
  rollbackUpdate,
  uninstallAtool,
} from "./update.ts"
import { getDirectManager } from "../provider/provider.mjs"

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

function isOrchestratorModel(modelID: string): boolean {
  return /^gemini-pro-orchestrator(?:-|$)/i.test(modelID)
}

function quotaBaselineBuckets(groups: readonly any[]): Array<{ id: string; remaining: number; resetAt?: string }> {
  const buckets: Array<{ id: string; remaining: number; resetAt?: string }> = []
  for (const group of Array.isArray(groups) ? groups : []) {
    for (const bucket of Array.isArray(group?.buckets) ? group.buckets : []) {
      if (bucket?.disabled) continue
      if (typeof bucket?.remaining !== "number" || !Number.isFinite(bucket.remaining)) continue
      const id = String(bucket.id ?? bucket.name ?? "quota")
      if (!id) continue
      const resetAt = typeof bucket.resetAt === "string" && bucket.resetAt ? bucket.resetAt : undefined
      buckets.push({
        id,
        remaining: Math.max(0, Math.min(1, bucket.remaining)),
        ...(resetAt ? { resetAt } : {}),
      })
    }
  }
  return buckets
}

/** Waits briefly for quota data so the first request of a session can record its baseline before consuming quota. */
async function usageGroupsWithin(binary: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<any[] | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const pending = runAgyUsage(binary, { env })
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), timeoutMs)
      timer.unref?.()
    })
    return await Promise.race([pending, timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** Switch Model variants for a catalog entry: Orchestrator presets or normal efforts. */
function modelVariantInfo(
  model: AntigravityModel,
  availableIDs: readonly string[],
): { readonly variants: Array<{ readonly id: string; readonly settings: { readonly reasoningEffort: string } }>; readonly defaultVariant?: string } {
  const presets = orchestratorPresetsFor(model.id, availableIDs)
  if (presets.length > 0) {
    return {
      variants: presets.map((preset) => ({ id: preset.id, settings: { reasoningEffort: preset.id } })),
      defaultVariant: presets.some((preset) => preset.id === "balanced") ? "balanced" : presets[0]!.id,
    }
  }
  const defaultVariant = defaultVariantFor(model)
  return {
    variants: model.variants.map((variant) => ({ id: variant, settings: { reasoningEffort: variant } })),
    ...(defaultVariant ? { defaultVariant } : {}),
  }
}

function buildModelEntries(models: readonly AntigravityModel[], generation: string): any[] {
  const availableIDs = models.map((model) => model.id)
  return models.map((model) => {
    const meta = resolveModelMeta(model.id, { modelInfo: model })
    const canonical = canonicalProviderForFamily(meta.family)
    const variantInfo = modelVariantInfo(model, availableIDs)
    const defaultVariant = variantInfo.defaultVariant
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
      variants: variantInfo.variants,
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
    const taskTransports = new TaskTransportStore()
    let permissionBridge: PermissionBridgeHandle | undefined
    let disposeMcpTransform: (() => Promise<void>) | undefined
    let disposeRemoteCommands: (() => Promise<void>) | undefined

    // Register server-side commands before loading the model catalog so
    // remote/mobile clients see /agy-direct, /agy-acp, /agy-toggle and
    // /agy-task-plan as soon as the plugin activates, even while `agy acp`
    // catalog discovery or Direct model discovery is still in flight.
    try {
      if (ctx.command && typeof (ctx.command as any).transform === "function") {
        const definitions = buildRemoteCommands({
          getTransport: readTransport,
          setTransport: writeTransport,
          taskTransports,
          log: (action, ok, message) => {
            appendUpdateLog({ action, ok, message })
          },
          report: async (report) => {
            const sessionApi = (ctx as any)?.session
            if (typeof sessionApi?.synthetic !== "function") return
            await sessionApi.synthetic({
              sessionID: report.sessionID,
              text: report.text,
              ...(report.description ? { description: report.description } : {}),
              ...(report.metadata ? { metadata: report.metadata } : {}),
              resume: false,
            })
          },
        })
        const registration = await ctx.command.transform((editor: any) => {
          for (const definition of definitions) editor.add(definition)
        })
        if (typeof (registration as any)?.dispose === "function") {
          disposeRemoteCommands = () => Promise.resolve((registration as any).dispose()).catch(() => {})
        }
      }
    } catch (error) {
      console.warn(
        "[antigravity] Remote commands unavailable:",
        error instanceof Error ? error.message : String(error),
      )
    }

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

    // Pass OpenCode's configured MCP servers to ACP sessions. The transform
    // runs synchronously whenever the location's MCP registry is rebuilt.
    try {
      if (ctx.mcp && typeof (ctx.mcp as any).transform === "function") {
        const registration = await ctx.mcp.transform((editor: any) => {
          try {
            const entries = typeof editor?.list === "function" ? editor.list() : []
            bridge.setMcpServers(translateMcpServers(entries))
          } catch (error) {
            console.warn(
              "[antigravity] Could not translate MCP servers for ACP:",
              error instanceof Error ? error.message : String(error),
            )
          }
        })
        if (typeof (registration as any)?.dispose === "function") {
          disposeMcpTransform = () => Promise.resolve((registration as any).dispose()).catch(() => {})
        }
      }
    } catch (error) {
      console.warn(
        "[antigravity] MCP config transform unavailable; ACP sessions start without MCP servers:",
        error instanceof Error ? error.message : String(error),
      )
    }
    const hookWaitingForBackground = new Set<string>()
    const lastIdleAdvanceAt = new Map<string, number>()
    const lastExecutionOutcome = new Map<string, { type: string; at: number }>()
    const advanceTaskOnIdle = (sessionID: string, source: "hook" | "event") => {
      lastExecutionOutcome.delete(sessionID)
      const advanced = taskTransports.advanceSession(sessionID)
      lastIdleAdvanceAt.set(sessionID, Date.now())
      if (advanced.changed && advanced.previous && advanced.next) {
        const message = `Session ${sessionID}: ${taskPlanShortLabel(advanced.previous)} -> ${taskPlanShortLabel(advanced.next)} (${source})`
        console.log(`[antigravity] task transport: ${message}`)
        appendUpdateLog({ action: "task-handoff", ok: true, message })
      }
    }

    let lastOrchestratorPresetKey = ""
    const applyOrchestratorPreset = (preset: OrchestratorPreset) => {
      const key = `${preset.plannerLabel}|${preset.executorLabel}`
      if (key === lastOrchestratorPresetKey) return
      lastOrchestratorPresetKey = key
      try {
        const result = writeAgyOrchestrator({ planner: preset.plannerLabel, executor: preset.executorLabel })
        appendUpdateLog({
          action: "orchestrator",
          ok: true,
          message: `Switch Model preset ${preset.id} (${preset.modelID}): planner ${preset.plannerLabel}; executor ${preset.executorLabel}${
            result.written ? "" : " (Antigravity settings unchanged)"
          }`,
        })
      } catch (error) {
        appendUpdateLog({
          action: "orchestrator",
          ok: false,
          message: `Could not write Orchestrator preset ${preset.id}: ${error instanceof Error ? error.message : String(error)}`,
        })
      }
    }

    const createLanguageModel = (model: any) => {
      const modelID = String(model?.modelID ?? model?.id)
      // Must match OpenCode's AISDK optionKey/metadataKey (canonical ?? providerID).
      const canonical =
        typeof model?.canonical === "string" && model.canonical ? model.canonical : PROVIDER_ID
      const settings = model?.settings && typeof model.settings === "object" ? model.settings : {}
      const rawVariant =
        typeof settings.reasoningEffort === "string" && settings.reasoningEffort
          ? settings.reasoningEffort
          : undefined
      // Orchestrator variants are Switch Model presets for the planner/executor
      // pair, not Direct reasoning-effort IDs; never pass them to the API model.
      const variant = isOrchestratorModel(modelID) ? undefined : rawVariant
      const fallbackTransport = typeof settings.transport === "string" ? settings.transport : options.transport
      return createAntigravityLanguageModel({
        modelID,
        manager: getDirectManager(),
        canonical,
        ...(variant ? { variant } : {}),
        createAcpModel: () => bridge.createLanguageModel(modelID),
        transport: (callOptions?: any) => {
          const headers = callOptions?.headers
          if (headers && typeof headers === "object") {
            for (const [key, value] of Object.entries(headers)) {
              if (String(key).toLowerCase() !== TASK_TRANSPORT_HEADER || typeof value !== "string") continue
              const normalized = normalizeTransport(value)
              if (normalized) return normalized
            }
          }
          return resolveTransport(fallbackTransport)
        },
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
        const availableIDs = catalog.map((entry) => entry.id)
        const current: any[] = models.list(PROVIDER_ID)
        for (const entry of catalog) {
          models.update(PROVIDER_ID, entry.id, (model: any) => {
            const meta = resolveModelMeta(entry.id, { modelInfo: entry })
            const canonical = canonicalProviderForFamily(meta.family)
            const variantInfo = modelVariantInfo(entry, availableIDs)
            const defaultVariant = variantInfo.defaultVariant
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
            model.variants = variantInfo.variants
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
    const baselineSessions = new Set<string>()
    await ctx.session.hook(
      "model.request",
      async (input) => {
        const agent = String((input as any).agent ?? "build")
        const kind = String((input as any).kind ?? "primary")
        const sessionID = String(input.sessionID)
        // Capture the quota baseline before the first primary request of a
        // session so session usage is measured from the session start rather
        // than from whenever the sidebar first redraws.
        if (kind === "primary" && sessionID && !baselineSessions.has(sessionID)) {
          try {
            const existing = readQuotaBaselines()[sessionID]
            if (existing && Object.keys(existing).length > 0) {
              baselineSessions.add(sessionID)
            } else {
              const groups = await usageGroupsWithin(binary, buildAgyEnv(), 1500)
              const buckets = quotaBaselineBuckets(groups ?? [])
              if (buckets.length > 0) {
                recordQuotaBaseline(sessionID, buckets)
                baselineSessions.add(sessionID)
              }
            }
          } catch {}
        }
        const taskPlan = taskTransports.resolveForRequest(sessionID, kind)
        const transport = taskPlan ? taskPlanCurrent(taskPlan) : resolveTransport(options.transport)
        const inputModelID = String((input.model as any)?.modelID ?? (input.model as any)?.id ?? "")
        const inputVariant = String((input.model as any)?.variant ?? "")
        const orchestratorPreset = resolveOrchestratorPreset(inputModelID, inputVariant)
        if (orchestratorPreset) applyOrchestratorPreset(orchestratorPreset)
        input.headers["x-opencode-agent"] = agent
        input.headers["x-opencode-kind"] = kind
        input.headers["x-antigravity-session-id"] = sessionID
        input.headers["x-antigravity-variant"] = orchestratorPreset ? "" : inputVariant
        input.headers["x-antigravity-agent"] = agent
        input.headers["x-antigravity-kind"] = kind
        input.headers[TASK_TRANSPORT_HEADER] = transport
      },
      { providerID: PROVIDER_ID as any },
    )

    // Advances task-scoped transport handoffs (Direct -> ACP, ACP -> Direct or
    // alternating) only once a session finishes successfully and has no
    // remaining background work.
    try {
      await ctx.session.hook("experimental.idle", (input) => {
        const sessionID = String(input.sessionID)
        const background = Array.isArray((input as any).background) ? (input as any).background : []
        // If this session still owns background work (its own shell or a
        // subagent), the hook runs again when that work wakes the session.
        // Descendant-owned jobs are informational and never wake this session,
        // so they must not block the handoff forever.
        const waitingOnOwnWork = background.some(
          (entry: any) => !entry?.sessionID || String(entry.sessionID) === sessionID,
        )
        if (waitingOnOwnWork) {
          hookWaitingForBackground.add(sessionID)
          return
        }
        hookWaitingForBackground.delete(sessionID)
        advanceTaskOnIdle(sessionID, "hook")
      })
    } catch (error) {
      console.error(
        "[antigravity] experimental.idle hook is unavailable; using session events as the handoff fallback",
        error instanceof Error ? error.message : String(error),
      )
    }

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
      catalog: async () => {
        const models = bridge.getModels()
        const availableIDs = models.map((model) => model.id)
        return {
          models: models.map((model) => {
            const variants = modelVariantInfo(model, availableIDs)
            return {
              id: model.id,
              name: model.name,
              variants: variants.variants.map((variant) => variant.id),
              ...(variants.defaultVariant ? { defaultVariant: variants.defaultVariant } : {}),
            }
          }),
        }
      },
      mode: async () => ({ transport: readTransport() }),
      setMode: async (input: unknown) => {
        const transport = normalizeTransport((input as any)?.transport)
        if (!transport) throw new Error(`Invalid transport mode: ${String((input as any)?.transport)}`)
        writeTransport(transport)
        // Requests resolve the transport per call, so switching modes only
        // persists the live state. Reloading provider/models here (or rewriting
        // opencode.json) caused slow switches and model/provider flicker.
        return { transport, modelCount: bridge.getModels().length }
      },
      taskMode: async (input: unknown) => {
        const sessionID =
          typeof (input as any)?.sessionID === "string" && String((input as any).sessionID).trim()
            ? String((input as any).sessionID).trim()
            : undefined
        return taskTransports.snapshot(readTransport(), sessionID)
      },
      setTaskMode: async (input: unknown) => {
        const sessionID =
          typeof (input as any)?.sessionID === "string" && String((input as any).sessionID).trim()
            ? String((input as any).sessionID).trim()
            : undefined
        const plan = normalizeTaskPlan((input as any)?.plan)
        if (!plan) throw new Error(`Invalid task transport plan: ${String((input as any)?.plan)}`)
        if (sessionID) taskTransports.setSession(sessionID, plan)
        else taskTransports.setPending(plan)
        const snapshot = taskTransports.snapshot(readTransport(), sessionID)
        appendUpdateLog({
          action: "task",
          message: `${sessionID ? `session ${sessionID}` : "next task"}: plan=${plan}`,
        })
        return snapshot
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
      checkUpdate: async () => checkForUpdate(),
      installUpdate: async (input: unknown) => {
        const tag = typeof (input as any)?.tag === "string" ? String((input as any).tag).trim() : ""
        const allowDowngrade = (input as any)?.allowDowngrade === true
        return installLatestUpdate({
          ...(tag ? { releaseTag: tag, allowDowngrade: true } : {}),
          ...(allowDowngrade ? { allowDowngrade: true } : {}),
        })
      },
      rollbackUpdate: async () => rollbackUpdate(),
      uninstallAtool: async () => uninstallAtool(),
      updateInfo: async () => getUpdateInfo(),
      releaseNotes: async (input: unknown) => {
        const rawLimit = Number((input as any)?.limit)
        return { releases: await listReleases(Number.isFinite(rawLimit) ? { limit: rawLimit } : {}) }
      },
      readUpdateLog: async () => readUpdateLog(),
      openUpdateLog: async () => openUpdateLog(),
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

    // Server events: cleanup task transport state for deleted sessions, advance
    // task handoffs on successful session idle as a fallback for environments
    // where the experimental.idle hook is unavailable, and in provider plugin
    // mode clear provider bridge sessions on end/deletion.
    const abort = new AbortController()
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: [
            "session.deleted",
            "session.execution.started",
            "session.execution.succeeded",
            "session.execution.failed",
            "session.execution.interrupted",
            "session.idle",
          ],
          signal: abort.signal,
        })) {
          const data: any = (event as any).data ?? {}
          const sessionID = data.sessionID ?? data.sessionId
          if (!sessionID) continue
          const sid = String(sessionID)
          if (event.type === "session.deleted") {
            hookWaitingForBackground.delete(sid)
            lastIdleAdvanceAt.delete(sid)
            lastExecutionOutcome.delete(sid)
            baselineSessions.delete(sid)
            taskTransports.clearSession(sid)
            if (!companionOnly) bridge.handleSessionDeleted(sid)
            continue
          }
          if (event.type === "session.execution.started") {
            hookWaitingForBackground.delete(sid)
            lastExecutionOutcome.delete(sid)
            continue
          }
          if (event.type === "session.execution.succeeded") {
            lastExecutionOutcome.set(sid, { type: String(event.type), at: Date.now() })
            continue
          }
          if (event.type === "session.execution.failed" || event.type === "session.execution.interrupted") {
            lastExecutionOutcome.set(sid, { type: String(event.type), at: Date.now() })
            if (!companionOnly) bridge.handleSessionInterrupted(sid, String(event.type))
            continue
          }
          if (event.type === "session.idle") {
            const outcome = lastExecutionOutcome.get(sid)
            lastExecutionOutcome.delete(sid)
            // If the hook handled this idle (advancing or deliberately waiting
            // for session-owned background work), never double-advance here.
            if (hookWaitingForBackground.delete(sid)) continue
            if (outcome?.type !== "session.execution.succeeded") continue
            const created = Number((event as any).created)
            const eventAt = Number.isFinite(created) ? created : Date.now()
            const last = lastIdleAdvanceAt.get(sid)
            if (last !== undefined && Math.abs(eventAt - last) < 5000) continue
            advanceTaskOnIdle(sid, "event")
          }
        }
      } catch {}
    })()

    console.log(
      `[antigravity] plugin loaded (${bridge.getModels().length} models, mode=${companionOnly ? "companion" : "provider"}, transport=${readTransport()})`,
    )

    return async () => {
      abort.abort()
      if (usageWarmup) clearTimeout(usageWarmup)
      await disposeRemoteCommands?.().catch(() => {})
      await disposeMcpTransform?.().catch(() => {})
      await permissionBridge?.close().catch(() => {})
      await bridge.dispose()
    }
  },
})
