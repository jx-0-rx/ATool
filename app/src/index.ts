import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Plugin } from "@opencode/plugin"
import { buildAgyEnv, resolveAgyBinary, type AntigravityModel } from "./acp.ts"
import { detectAgyVersion } from "./agy-version.ts"
import { translateMcpServers } from "./acp-client.ts"
import { AntigravityBridge, MODEL_PACKAGE, PROVIDER_ID, type BridgeOptions } from "./bridge.ts"
import { buildQuotaNotices, buildRemoteCommands } from "./remote-commands.ts"
import {
  configureSessionSync,
  readSessionSyncState,
  registerSessionLink,
  SessionSyncWatcher,
  setSessionSyncOverwrite,
  type SessionSyncState,
} from "./session-sync.ts"
import {
  listAntigravitySessions,
  loadAntigravitySessionImport,
  searchAntigravitySessions,
  type AntigravityStoreId,
  type AntigravitySessionSummary,
} from "./antigravity-sessions.ts"
import {
  deleteOpenCodeSession,
  exportOpenCodeSession,
  importOpenCodeSession,
  listActiveOpenCodeSessions,
} from "./opencode-service.ts"
import {
  AGY_DELEGATE_MAX_DEPTH,
  ANTIGRAVITY_DELEGATE_TOOL,
  normalizeAgyDelegateTimeout,
  runAgyDelegate,
  type AgyDelegateInput,
} from "./antigravity-delegate.ts"
import {
  CLAUDE_CODE_DELEGATE_TOOL,
  CLAUDE_DELEGATE_MAX_DEPTH,
  normalizeClaudeDelegateTimeout,
  runClaudeDelegate,
  type ClaudeDelegateInput,
} from "./claude-code-delegate.ts"
import {
  CODEX_DELEGATE_MAX_DEPTH,
  CODEX_DELEGATE_SANDBOX_MODES,
  CODEX_DELEGATE_TOOL,
  normalizeCodexDelegateTimeout,
  runCodexDelegate,
  type CodexDelegateInput,
} from "./codex-delegate.ts"
import { conversationsTool } from "./conversations-tool.ts"
import { AntigravityRpc } from "./rpc.ts"
import { GatewayContextBridge } from "./gateway-bridge.ts"
import { setupInProcessProviders, type InProcessProvidersHandle } from "./inprocess-providers.ts"
import { carryMedia, modelInputs } from "./attachments.ts"
import { normalizeTransport, readTransport, resolveTransport, writeTransport } from "./mode.ts"
import {
  chosenVariant,
  canonicalProviderForFamily,
  defaultVariantFor,
  modelCapabilitiesFor,
  resolveModelMeta,
} from "./model-meta.ts"
import { toOpenCodeCost } from "./pricing.ts"
import {
  orchestratorPresetsFor,
  orchestratorRoleLabel,
  readAgyOrchestrator,
  readQuotaBaselines,
  readUiSettings,
  recordQuotaBaseline,
  resolveOrchestratorPreset,
  writeAgyOrchestrator,
  writeUiSettings,
  type OrchestratorPreset,
} from "./ui-settings.ts"
import { readProviderStats, runAgyUsage, type UsageGroup } from "./usage.ts"
import { readOpenCodeGoUsage } from "./opencode-go-usage.ts"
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
  downloadLatestUpdate,
  getUpdateInfo,
  installLatestUpdate,
  listReleases,
  openExternalUrl,
  openUpdateLog,
  readUpdateLog,
  resolveCurrentVersion,
  rollbackUpdate,
  uninstallAtool,
} from "./update.ts"
import { getDirectManager } from "../provider/provider.mjs"
import { markIntroShown, readIntroState } from "./intro-state.ts"
import { ATOOL_REPOSITORY_URL, atoolIntroText } from "../scripts/atool-intro.mjs"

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

/** Reads Antigravity quota plus the OpenCode Go allowance (when available). */
async function readUsageGroups(binary: string, env: NodeJS.ProcessEnv): Promise<UsageGroup[]> {
  const [antigravity, opencodeGo] = await Promise.all([
    runAgyUsage(binary, { env }).catch(() => [] as UsageGroup[]),
    readOpenCodeGoUsage({ env }).catch(() => undefined),
  ])
  return opencodeGo ? [...antigravity, opencodeGo] : antigravity
}

/** Waits briefly for quota data so the first request of a session can record its baseline before consuming quota. */
async function usageGroupsWithin(binary: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<any[] | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const pending = readUsageGroups(binary, env)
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
    const binary = resolveAgyBinary({ command: options.command })
    let disposeMcpTransform: (() => Promise<void>) | undefined
    let inProcessProviders: InProcessProvidersHandle | undefined
    let disposeRemoteCommands: (() => Promise<void>) | undefined
    let disposeDelegateTool: (() => Promise<void>) | undefined
    let sessionSyncWatcher: SessionSyncWatcher | undefined
    let syncWatcherRunning = false
    const activeSessions = new Set<string>()
    const disposers: Array<() => void | Promise<void>> = []

    const syncScopeOf = (state: SessionSyncState): "off" | "cli" | "app" | "all" => {
      if (!state.enabled || state.stores.length === 0) return "off"
      if (state.stores.length >= 2) return "all"
      return state.stores[0] === "antigravity-cli" ? "cli" : "app"
    }

    const syncStatusSnapshot = () => {
      const state = readSessionSyncState()
      const links = Object.values(state.links)
      const paused = links.filter((link) => link.paused === true).length
      return {
        enabled: state.enabled === true,
        scope: syncScopeOf(state),
        stores: [...state.stores],
        overwrite: state.overwrite === true,
        links: links.length,
        paused,
        watcher: syncWatcherRunning,
        baselineAt: state.baselineAt,
        updatedAt: state.updatedAt,
      }
    }

    const stopServerSyncWatcher = () => {
      try {
        sessionSyncWatcher?.stop()
      } catch {}
      sessionSyncWatcher = undefined
      syncWatcherRunning = false
    }

    const startServerSyncWatcher = () => {
      stopServerSyncWatcher()
      const state = readSessionSyncState()
      if (!state.enabled || state.stores.length === 0) return
      try {
        sessionSyncWatcher = new SessionSyncWatcher({
          getSessionStatus: (sessionID) => (activeSessions.has(sessionID) ? "running" : "idle"),
          getLocationDirectory: () => (ctx as any).location?.directory,
          // The server has no window tab list; treat running sessions as open
          // so mirrors are never overwritten mid-turn from Desktop.
          isSessionOpen: (sessionID) => activeSessions.has(sessionID),
          importSession: (payload) => importOpenCodeSession(payload),
          exportSession: (sessionID) => exportOpenCodeSession(sessionID),
          deleteSession: (sessionID) => deleteOpenCodeSession(sessionID),
          log: (message, error) =>
            console.warn(
              `[antigravity] ${message}`,
              error instanceof Error ? error.message : error ? String(error) : "",
            ),
        })
        sessionSyncWatcher.start()
        syncWatcherRunning = true
      } catch (error) {
        syncWatcherRunning = false
        sessionSyncWatcher = undefined
        console.warn(
          "[antigravity] Session sync watcher unavailable:",
          error instanceof Error ? error.message : String(error),
        )
      }
    }

    // Register server-side commands before loading the model catalog so
    // remote/mobile clients see /atool-direct, /atool-acp, /atool-toggle,
    // /atool-task-plan and /atool-quota as soon as the plugin activates, even while
    // `agy acp` catalog discovery or Direct model discovery is still in flight.
    try {
      if (ctx.command && typeof (ctx.command as any).transform === "function") {
        const definitions = buildRemoteCommands({
          getTransport: readTransport,
          setTransport: writeTransport,
          taskTransports,
          getUsage: async () =>
            readUsageGroups(resolveAgyBinary({ command: options.command }), buildAgyEnv()),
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

    // OpenCode -> Antigravity delegation without MCP: a tool that runs a
    // non-interactive Antigravity turn (`agy --print --output-format json`).
    // The reverse bridge is the bundled Antigravity skill/command that runs
    // `scripts/opencode-delegate.mjs` (which invokes `opencode run`).
    try {
      if (ctx.tool && typeof (ctx.tool as any).transform === "function") {
        const registration = await ctx.tool.transform((editor: any) => {
          editor.add(conversationsTool)
          editor.add({
            name: ANTIGRAVITY_DELEGATE_TOOL,
            options: { codemode: false },
            description:
              "Delegate a self-contained task to Google Antigravity CLI (`agy --print`) running its own agent loop, tools and Antigravity quota. " +
              "Returns Antigravity's final text and metadata. Use it when the user explicitly asks for OpenCode -> Antigravity delegation, or for a chain such as " +
              "OpenCode -> Antigravity -> Claude Code -> OpenCode or OpenCode -> Antigravity -> OpenCode -> Antigravity -> OpenCode. " +
              "For Gemini Helium Low pass model `gemini-helium-low`. Antigravity can delegate onward through the installed `opencode-delegate`, `claude-code-delegate` or `codex-delegate` Antigravity skills " +
              "(they run `scripts/opencode-delegate.mjs`, `scripts/claude-code-delegate.mjs` or `scripts/codex-delegate.mjs` in its terminal); that needs `allowCommands: true`. " +
              "Keep `depth` increasing on each hop (1, 2, 3...); calls above depth 4 are refused to prevent infinite loops. " +
              "Always pass the absolute `workdir` so all agents edit the same project.",
            input: {
              type: "object",
              properties: {
                prompt: {
                  type: "string",
                  description:
                    "Complete, self-contained task for Antigravity. Include the hop role, working directory, exact deliverable, and whether Antigravity must delegate to OpenCode or Claude Code.",
                },
                model: {
                  type: "string",
                  description:
                    "Optional Antigravity model id, e.g. gemini-helium-low, gemini-helium-medium, gemini-4-neon-medium or claude-sonnet-5-5-low. Omit for the Antigravity default.",
                },
                mode: {
                  type: "string",
                  enum: ["accept-edits", "auto", "plan"],
                  description:
                    "Antigravity execution mode: accept-edits (default; may edit files, terminal commands are denied unless allowCommands is true), auto, or plan (read-only).",
                },
                allowCommands: {
                  type: "boolean",
                  description:
                    "Allow Antigravity to run terminal commands (adds --dangerously-skip-permissions). Set true only when the user explicitly asked for a chain that requires Antigravity to invoke OpenCode (`opencode-delegate`) or Claude Code (`claude-code-delegate`).",
                },
                timeoutSec: {
                  type: "integer",
                  minimum: 10,
                  maximum: 1800,
                  description: "Timeout for the Antigravity turn in seconds (default 600).",
                },
                depth: {
                  type: "integer",
                  minimum: 1,
                  maximum: AGY_DELEGATE_MAX_DEPTH,
                  description:
                    "Delegation hop number, starting at 1 for the first OpenCode -> Antigravity call; the nested OpenCode call uses 2, and so on. Maximum 4.",
                },
                workdir: {
                  type: "string",
                  description: "Absolute workspace directory where Antigravity runs and edits files.",
                },
              },
              required: ["prompt"],
              additionalProperties: false,
            },
            execute: async (rawInput: unknown, context: any) => {
              const input = (rawInput && typeof rawInput === "object" ? rawInput : {}) as AgyDelegateInput
              const depth = Number.isFinite(Number(input.depth)) ? Math.round(Number(input.depth)) : 1
              if (depth > AGY_DELEGATE_MAX_DEPTH) {
                throw new Error(
                  `Delegation depth ${depth} exceeds the maximum of ${AGY_DELEGATE_MAX_DEPTH}; return the result to the caller instead of delegating again.`,
                )
              }
              const signal =
                context && context.signal && typeof context.signal.addEventListener === "function"
                  ? (context.signal as AbortSignal)
                  : undefined
              const result = await runAgyDelegate(
                { ...input, timeoutSec: normalizeAgyDelegateTimeout(input.timeoutSec), depth },
                {
                  command: options.command,
                  signal,
                  onProgress: async (status) => {
                    try {
                      if (context && typeof context.progress === "function") {
                        await context.progress({ status, depth })
                      }
                    } catch {}
                  },
                },
              )
              return {
                content: result.text,
                metadata: {
                  source: "antigravity",
                  tool: ANTIGRAVITY_DELEGATE_TOOL,
                  depth,
                  mode: result.mode,
                  ...(result.model ? { model: result.model } : {}),
                  ...(result.conversationId ? { conversationId: result.conversationId } : {}),
                  ...(result.status ? { status: result.status } : {}),
                  ...(result.durationSeconds !== undefined ? { durationSeconds: result.durationSeconds } : {}),
                  ...(result.usage ? { usage: result.usage } : {}),
                  ...(result.deniedActions ? { deniedActions: result.deniedActions } : {}),
                  workdir: result.workdir,
                  elapsedMs: result.elapsedMs,
                },
              }
            },
          })
          editor.add({
            name: CLAUDE_CODE_DELEGATE_TOOL,
            options: { codemode: false },
            description:
              "Delegate a self-contained task to Claude Code CLI (`claude -p --output-format json`) running its own agent loop, tools and Claude plan/API credentials. " +
              "Returns Claude Code's final text and metadata. Use it when the user explicitly asks for OpenCode -> Claude Code delegation, or for a chain such as " +
              "OpenCode -> Antigravity -> Claude Code -> OpenCode or OpenCode -> Claude Code -> Antigravity -> OpenCode. " +
              "Claude Code can delegate onward through the installed `antigravity-delegate`, `opencode-delegate` and `codex-delegate` Claude Code skills " +
              "(they run `scripts/antigravity-delegate.mjs`, `scripts/opencode-delegate.mjs` and `scripts/codex-delegate.mjs`); that needs `allowCommands: true`. " +
              "Keep `depth` increasing on each hop (1, 2, 3...); calls above depth 4 are refused to prevent infinite loops. " +
              "Always pass the absolute `workdir` so all agents edit the same project.",
            input: {
              type: "object",
              properties: {
                prompt: {
                  type: "string",
                  description:
                    "Complete, self-contained task for Claude Code. Include the hop role, working directory, exact deliverable, and whether Claude Code must delegate to Antigravity or OpenCode.",
                },
                model: {
                  type: "string",
                  description:
                    "Optional Claude Code model alias or full id, e.g. sonnet, opus, haiku, or claude-sonnet-5-5. Omit for the Claude Code default.",
                },
                permissionMode: {
                  type: "string",
                  enum: ["acceptEdits", "auto", "plan", "manual", "dontAsk", "default"],
                  description:
                    "Claude Code permission mode: acceptEdits (default; may edit files, terminal commands still need approval unless allowCommands is true), auto, plan, manual, dontAsk, or default.",
                },
                allowCommands: {
                  type: "boolean",
                  description:
                    "Allow Claude Code to run terminal commands (adds --dangerously-skip-permissions). Set true only when the user explicitly asked for a chain that requires Claude Code to invoke OpenCode (`opencode-delegate`), Antigravity (`antigravity-delegate`) or Codex (`codex-delegate`).",
                },
                maxTurns: {
                  type: "integer",
                  minimum: 1,
                  description: "Optional maximum number of Claude Code turns.",
                },
                timeoutSec: {
                  type: "integer",
                  minimum: 10,
                  maximum: 1800,
                  description: "Timeout for the Claude Code turn in seconds (default 600).",
                },
                depth: {
                  type: "integer",
                  minimum: 1,
                  maximum: CLAUDE_DELEGATE_MAX_DEPTH,
                  description:
                    "Delegation hop number, starting at 1 for the first OpenCode -> Claude Code call; nested hops use 2, and so on. Maximum 4.",
                },
                workdir: {
                  type: "string",
                  description: "Absolute workspace directory where Claude Code runs and edits files.",
                },
              },
              required: ["prompt"],
              additionalProperties: false,
            },
            execute: async (rawInput: unknown, context: any) => {
              const input = (rawInput && typeof rawInput === "object" ? rawInput : {}) as ClaudeDelegateInput
              const depth = Number.isFinite(Number(input.depth)) ? Math.round(Number(input.depth)) : 1
              if (depth > CLAUDE_DELEGATE_MAX_DEPTH) {
                throw new Error(
                  `Delegation depth ${depth} exceeds the maximum of ${CLAUDE_DELEGATE_MAX_DEPTH}; return the result to the caller instead of delegating again.`,
                )
              }
              const signal =
                context && context.signal && typeof context.signal.addEventListener === "function"
                  ? (context.signal as AbortSignal)
                  : undefined
              const result = await runClaudeDelegate(
                { ...input, timeoutSec: normalizeClaudeDelegateTimeout(input.timeoutSec), depth },
                {
                  signal,
                  onProgress: async (status) => {
                    try {
                      if (context && typeof context.progress === "function") {
                        await context.progress({ status, depth })
                      }
                    } catch {}
                  },
                },
              )
              return {
                content: result.text,
                metadata: {
                  source: "claude-code",
                  tool: CLAUDE_CODE_DELEGATE_TOOL,
                  depth,
                  permissionMode: result.permissionMode,
                  allowCommands: result.allowCommands,
                  ...(result.model ? { model: result.model } : {}),
                  ...(result.sessionId ? { sessionId: result.sessionId } : {}),
                  ...(result.subtype ? { subtype: result.subtype } : {}),
                  ...(result.numTurns !== undefined ? { numTurns: result.numTurns } : {}),
                  ...(result.totalCostUsd !== undefined ? { totalCostUsd: result.totalCostUsd } : {}),
                  ...(result.durationMs !== undefined ? { durationMs: result.durationMs } : {}),
                  ...(result.models ? { models: result.models } : {}),
                  ...(result.permissionDenials ? { permissionDenials: result.permissionDenials } : {}),
                  workdir: result.workdir,
                  elapsedMs: result.elapsedMs,
                },
              }
            },
          })
          editor.add({
            name: CODEX_DELEGATE_TOOL,
            options: { codemode: false },
            description:
              "Delegate a self-contained task to OpenAI Codex CLI (`codex exec --json`) running its own agent loop and tools. " +
              "Returns Codex's final text and metadata. Use it when the user explicitly asks for OpenCode -> Codex delegation, or for a chain that includes Codex. " +
              "Pass profile `atool-opencode` to run Codex on OpenCode gateway models without an OpenAI/Codex account (for example `claude-agent/sonnet` or `opencode-go/deepseek-v4.1-flash`), " +
              "or a model/model override otherwise. Codex can delegate onward through its installed `opencode-delegate`, `antigravity-delegate` or `claude-code-delegate` skills " +
              "(they run the ATool wrapper scripts in its terminal); that needs `allowCommands: true`. " +
              "Keep `depth` increasing on each hop (1, 2, 3...); calls above depth 4 are refused to prevent infinite loops. " +
              "Always pass the absolute `workdir` so all agents edit the same project.",
            input: {
              type: "object",
              properties: {
                prompt: {
                  type: "string",
                  description:
                    "Complete, self-contained task for Codex. Include the hop role, working directory, exact deliverable, and whether Codex must delegate to OpenCode, Antigravity or Claude Code.",
                },
                model: {
                  type: "string",
                  description:
                    "Optional Codex model override, e.g. claude-agent/sonnet or opencode-go/deepseek-v4.1-flash when using profile atool-opencode.",
                },
                profile: {
                  type: "string",
                  description:
                    "Optional Codex config profile name from $CODEX_HOME/<name>.config.toml (for example atool-opencode to use the local OpenCode gateway without an OpenAI account).",
                },
                sandbox: {
                  type: "string",
                  enum: [...CODEX_DELEGATE_SANDBOX_MODES],
                  description:
                    "Codex sandbox policy: workspace-write (default; may edit files), read-only (plan/inspect only), or danger-full-access.",
                },
                allowCommands: {
                  type: "boolean",
                  description:
                    "Run Codex with --dangerously-bypass-approvals-and-sandbox. Set true only when the user explicitly asked for a chain that requires Codex to invoke OpenCode/Antigravity/Claude Code wrappers.",
                },
                addDirs: {
                  type: "array",
                  items: { type: "string" },
                  description: "Extra directories Codex may access alongside the workspace.",
                },
                timeoutSec: {
                  type: "integer",
                  minimum: 10,
                  maximum: 1800,
                  description: "Timeout for the Codex turn in seconds (default 600).",
                },
                depth: {
                  type: "integer",
                  minimum: 1,
                  maximum: CODEX_DELEGATE_MAX_DEPTH,
                  description:
                    "Delegation hop number, starting at 1 for the first OpenCode -> Codex call; nested hops use 2, and so on. Maximum 4.",
                },
                workdir: {
                  type: "string",
                  description: "Absolute workspace directory where Codex runs and edits files.",
                },
              },
              required: ["prompt"],
              additionalProperties: false,
            },
            execute: async (rawInput: unknown, context: any) => {
              const input = (rawInput && typeof rawInput === "object" ? rawInput : {}) as CodexDelegateInput
              const depth = Number.isFinite(Number(input.depth)) ? Math.round(Number(input.depth)) : 1
              if (depth > CODEX_DELEGATE_MAX_DEPTH) {
                throw new Error(
                  `Delegation depth ${depth} exceeds the maximum of ${CODEX_DELEGATE_MAX_DEPTH}; return the result to the caller instead of delegating again.`,
                )
              }
              const signal =
                context && context.signal && typeof context.signal.addEventListener === "function"
                  ? (context.signal as AbortSignal)
                  : undefined
              const result = await runCodexDelegate(
                { ...input, timeoutSec: normalizeCodexDelegateTimeout(input.timeoutSec), depth },
                {
                  signal,
                  onProgress: async (status) => {
                    try {
                      if (context && typeof context.progress === "function") {
                        await context.progress({ status, depth })
                      }
                    } catch {}
                  },
                },
              )
              return {
                content: result.text,
                metadata: {
                  source: "codex",
                  tool: CODEX_DELEGATE_TOOL,
                  depth,
                  sandbox: result.sandbox,
                  allowCommands: result.allowCommands,
                  ...(result.model ? { model: result.model } : {}),
                  ...(result.profile ? { profile: result.profile } : {}),
                  ...(result.threadId ? { threadId: result.threadId } : {}),
                  ...(result.usage ? { usage: result.usage } : {}),
                  workdir: result.workdir,
                  elapsedMs: result.elapsedMs,
                },
              }
            },
          })
        })
        if (typeof (registration as any)?.dispose === "function") {
          disposeDelegateTool = () => Promise.resolve((registration as any).dispose()).catch(() => {})
        }
      }
    } catch (error) {
      console.warn(
        "[antigravity] Delegation tool unavailable:",
        error instanceof Error ? error.message : String(error),
      )
    }

    const bridge = new AntigravityBridge({
      ctx,
      options,
      isDirectEnabled: () => readTransport() === "direct",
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
      const rawVariant = chosenVariant(settings.reasoningEffort) || undefined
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

    if (!companionOnly) {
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

    // Passes sessionID, agent, variant, request kind (primary/compaction/generate)
    // and the task transport to the AI SDK provider hooks via headers. It is
    // also applied in companionOnly mode so Direct and ACP requests receive the
    // same session metadata.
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
        const inputVariant = chosenVariant((input.model as any)?.variant)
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

    // Gateway context bridge: allows ATool's local gateway to run OpenCode
    // models (Console free-tier, Claude Agent, etc.) with the calling harness's
    // exact system prompt, messages and tools for gateway-owned sessions only.
    const gatewayBridge = new GatewayContextBridge()
    if (ctx.tool && typeof (ctx.tool as any).transform === "function") {
      try {
        const gwToolReg = await ctx.tool.transform((editor: any) => {
          gatewayBridge.applyToolTransform(editor)
        })
        if (gwToolReg && typeof (gwToolReg as any).dispose === "function") {
          disposers.push(async () => {
            await (gwToolReg as any).dispose()
          })
        }
      } catch {}
    }
    await ctx.session.hook("context", (input) => {
      gatewayBridge.applyContext(input)
      const ref = input.model as any
      if (String(ref?.providerID ?? "") === PROVIDER_ID) {
        carryMedia(input, modelInputs(String(ref.modelID ?? ref.id ?? "")).inputModalities)
      }
    })
    if (ctx.tool && typeof (ctx.tool as any).hook === "function") {
      try {
        await (ctx.tool as any).hook("execute.before", (event: any) => {
          if (gatewayBridge.has(String(event?.sessionID || "")) || gatewayBridge.isGatewaySession(String(event?.sessionID || ""))) {
            throw new Error("ATool gateway tool execution is delegated back to the calling harness.")
          }
        })
      } catch {}
    }

    // Local titles: we do not spend an Antigravity turn auto-titling, and
    // temporary gateway sessions never need a model-generated title.
    await ctx.session.hook("title", (input) => {
      if (gatewayBridge.has(String(input.sessionID || ""))) {
        ;(input as any).result = "ATool gateway"
        return
      }
      if ((input.model as any)?.providerID !== PROVIDER_ID) return
      bridge.handleTitleHook(input)
    })

    const orchestratorSnapshot = () => {
      const models = bridge.getModels()
      const availableIDs = models.map((model) => model.id)
      const candidates = models
        .filter((model) => !isOrchestratorModel(model.id))
        .map((model) => {
          const info = modelVariantInfo(model, availableIDs)
          return {
            id: model.id,
            name: model.name,
            label: orchestratorRoleLabel(model.id, model.name),
            variants: info.variants.map((variant) => variant.id),
            ...(info.defaultVariant ? { defaultVariant: info.defaultVariant } : {}),
          }
        })
      const saved = readAgyOrchestrator() ?? readUiSettings().orchestrator ?? {}
      const resolveRole = (label?: string) => {
        const value = typeof label === "string" ? label.trim() : ""
        if (!value) return { label: "", modelID: "", effort: "" }
        const candidate = candidates.find((entry) => {
          const base = entry.label
          return value === entry.id || value === entry.name || value === base || value.startsWith(base + " (")
        })
        if (!candidate) return { label: value, modelID: "", effort: "" }
        const suffixMatch = /\(([^()]+)\)\s*$/.exec(value)
        const suffix = suffixMatch ? suffixMatch[1].trim().toLowerCase() : ""
        const effort =
          (suffix && candidate.variants.find((variant) => variant.toLowerCase() === suffix)) ||
          candidate.defaultVariant ||
          candidate.variants[0] ||
          ""
        return { label: value, modelID: candidate.id, effort }
      }
      const planner = resolveRole(saved.planner)
      const executor = resolveRole(saved.executor)
      return {
        current: {
          plannerLabel: planner.label,
          executorLabel: executor.label,
          plannerModelID: planner.modelID,
          plannerEffort: planner.effort,
          executorModelID: executor.modelID,
          executorEffort: executor.effort,
        },
        candidates,
      }
    }

    // RPC for the TUI and for debugging
    // Warm the installed-CLI version cache in the background so the welcome
    // intro and provider status can display it without waiting.
    void detectAgyVersion({ binary, env: buildAgyEnv() }).catch(() => {})
    await ctx.rpc.register(AntigravityRpc, {
      usage: async (input: unknown) => {
        const includeQuota = (input as { includeQuota?: unknown } | undefined)?.includeQuota !== false
        const groups = includeQuota ? await readUsageGroups(binary, buildAgyEnv()) : []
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
      sessions: async (input: unknown) => {
        const rawQuery = typeof (input as any)?.query === "string" ? String((input as any).query) : ""
        const rawLimit = Number((input as any)?.limit)
        const limit = Number.isFinite(rawLimit) ? Math.min(120, Math.max(1, Math.round(rawLimit))) : 60
        const all = await listAntigravitySessions()
        const matches = rawQuery.trim() ? searchAntigravitySessions(all, rawQuery) : all
        return {
          total: matches.length,
          sessions: matches.slice(0, limit).map((session: AntigravitySessionSummary) => ({
            id: session.id,
            store: session.store,
            title: session.title || "(untitled)",
            preview: session.preview || "",
            stepCount: session.stepCount,
            updatedAt: session.updatedAt,
            workspace: session.workspacePaths[0] ?? session.workspaceUris[0] ?? "",
          })),
        }
      },
      importSession: async (input: unknown) => {
        const id = typeof (input as any)?.id === "string" ? String((input as any).id).trim() : ""
        if (!id) throw new Error("Conversation id is required")
        const store =
          typeof (input as any)?.store === "string" ? ((input as any).store as AntigravityStoreId) : undefined
        const all = await listAntigravitySessions()
        const summary = all.find((session) => session.id === id && (!store || session.store === store))
        if (!summary) throw new Error(`Antigravity conversation not found: ${id}`)
        const requestedDir =
          typeof (input as any)?.directory === "string" ? String((input as any).directory).trim() : ""
        const location: any = (ctx as any).location
        const fallbackDir = typeof location?.directory === "string" ? location.directory : ""
        const targetDir = requestedDir || fallbackDir
        if (!targetDir) throw new Error("No target directory is available for the imported session")
        const directory = path.resolve(targetDir)
        let targetExists = false
        try {
          targetExists = fs.statSync(directory).isDirectory()
        } catch {}
        if (!targetExists) throw new Error(`Target directory does not exist: ${directory}`)
        const locationDir = typeof location?.directory === "string" ? path.resolve(location.directory) : ""
        const sameAsLocation =
          Boolean(locationDir) &&
          (process.platform === "win32"
            ? locationDir.toLowerCase() === directory.toLowerCase()
            : locationDir === directory)
        const projectID =
          sameAsLocation && typeof location?.project?.id === "string" && location.project.id
            ? String(location.project.id)
            : "global"
        const built = await loadAntigravitySessionImport(summary, { projectID, directory })
        const imported = await importOpenCodeSession(built.payload)
        const sessionID = String(imported.id || built.payload.info.id)
        const { payload, report } = built
        try {
          const lastMessage = payload.messages[payload.messages.length - 1]
          registerSessionLink({
            conversationID: summary.id,
            store: summary.store,
            openCodeSessionID: sessionID,
            source: "manual",
            importedStepCount: report.sourceSteps,
            importedMessageCount: payload.messages.length,
            importedUpdatedAt: summary.updatedAt,
            ...(lastMessage?.id ? { lastMessageID: String(lastMessage.id) } : {}),
            lastSyncedAt: Date.now(),
          })
        } catch {}
        appendUpdateLog({
          action: "import",
          message: `Manual import ${summary.id} (${summary.store}) -> ${sessionID}`,
        })
        return {
          sessionID,
          title: String(payload.info.title || summary.title || "Imported session"),
          userMessages: report.userMessages,
          assistantMessages: report.assistantMessages,
          toolCalls: report.toolCalls,
          toolResults: report.toolResults,
          skippedSteps: report.skippedSteps ?? 0,
          warnings: [...(report.warnings ?? [])],
        }
      },
      sessionSync: async () => syncStatusSnapshot(),
      setSessionSync: async (input: unknown) => {
        const rawScope =
          typeof (input as any)?.scope === "string" ? String((input as any).scope).trim().toLowerCase() : ""
        if (rawScope) {
          const choices: Record<string, { enabled: boolean; stores: AntigravityStoreId[] }> = {
            off: { enabled: false, stores: [] },
            cli: { enabled: true, stores: ["antigravity-cli"] },
            app: { enabled: true, stores: ["antigravity"] },
            all: { enabled: true, stores: ["antigravity-cli", "antigravity"] },
          }
          const choice = choices[rawScope]
          if (!choice) throw new Error(`Invalid session sync scope: ${String((input as any)?.scope)}`)
          configureSessionSync(choice)
        }
        if (typeof (input as any)?.overwrite === "boolean") {
          setSessionSyncOverwrite((input as any).overwrite === true)
        }
        startServerSyncWatcher()
        return syncStatusSnapshot()
      },
      quotaReport: async (input: unknown) => {
        const sessionID = typeof (input as any)?.sessionID === "string" ? String((input as any).sessionID).trim() : ""
        if (!sessionID) throw new Error("sessionID is required")
        const sessionApi = (ctx as any)?.session
        if (typeof sessionApi?.synthetic !== "function") {
          throw new Error("Synthetic session notices are not supported by this OpenCode server")
        }
        const groups = await readUsageGroups(binary, buildAgyEnv())
        const notices = buildQuotaNotices(groups as any)
        if (notices.length === 0) throw new Error("No Antigravity quota buckets were reported.")
        let posted = 0
        for (const notice of notices) {
          await sessionApi.synthetic({
            sessionID,
            text: notice.text,
            description: notice.description,
            metadata: {
              source: "antigravity",
              command: "atool-quota",
              ...(notice.group ? { group: notice.group } : {}),
              ...(notice.bucket ? { bucket: notice.bucket } : {}),
              ...(typeof notice.remaining === "number" ? { remaining: notice.remaining } : {}),
              ...(notice.resetAt ? { resetAt: notice.resetAt } : {}),
              ...(notice.disabled === true ? { disabled: true } : {}),
            },
            resume: false,
          })
          posted += 1
        }
        return { posted }
      },
      orchestrator: async () => orchestratorSnapshot(),
      setOrchestrator: async (input: unknown) => {
        const snapshot = orchestratorSnapshot()
        const plannerID = typeof (input as any)?.plannerModelID === "string" ? String((input as any).plannerModelID).trim() : ""
        const executorID =
          typeof (input as any)?.executorModelID === "string" ? String((input as any).executorModelID).trim() : ""
        const planner = snapshot.candidates.find((candidate) => candidate.id === plannerID)
        const executor = snapshot.candidates.find((candidate) => candidate.id === executorID)
        if (!planner) throw new Error(`Unknown planner model: ${plannerID || "(empty)"}`)
        if (!executor) throw new Error(`Unknown executor model: ${executorID || "(empty)"}`)
        const pickEffort = (candidate: (typeof snapshot.candidates)[number], raw: unknown) => {
          const wanted = typeof raw === "string" ? raw.trim().toLowerCase() : ""
          if (candidate.variants.length === 0) return ""
          if (!wanted) return candidate.defaultVariant || candidate.variants[0] || ""
          const matched = candidate.variants.find((variant) => variant.toLowerCase() === wanted)
          if (!matched) throw new Error(`Unsupported effort for ${candidate.id}: ${String(raw)}`)
          return matched
        }
        const plannerEffort = pickEffort(planner, (input as any)?.plannerEffort)
        const executorEffort = pickEffort(executor, (input as any)?.executorEffort)
        const plannerLabel = orchestratorRoleLabel(planner.id, planner.name, plannerEffort)
        const executorLabel = orchestratorRoleLabel(executor.id, executor.name, executorEffort)
        const result = writeAgyOrchestrator({ planner: plannerLabel, executor: executorLabel })
        try {
          const ui = readUiSettings()
          const { version: _version, updatedAt: _updatedAt, ...rest } = ui as any
          writeUiSettings({ ...rest, orchestrator: { planner: plannerLabel, executor: executorLabel } })
        } catch {}
        appendUpdateLog({
          action: "orchestrator",
          ok: true,
          message: `Desktop orchestrator: planner ${plannerLabel}; executor ${executorLabel}${
            result.written ? "" : " (Antigravity settings unchanged)"
          }`,
        })
        return { planner: plannerLabel, executor: executorLabel, written: result.written === true }
      },
      status: async () => {
        const lastError = bridge.getLastError()
        const agyVersion = await detectAgyVersion({ binary, env: buildAgyEnv() }).catch(() => undefined)
        return {
          connected: bridge.isConnected(),
          modelCount: bridge.getModels().length,
          binary,
          ...(agyVersion ? { agyVersion } : {}),
          transport: readTransport(),
          ...(lastError ? { lastError } : {}),
        }
      },
      checkUpdate: async () => checkForUpdate(),
      downloadUpdate: async (input: unknown) => {
        const tag = typeof (input as any)?.tag === "string" ? String((input as any).tag).trim() : ""
        const allowDowngrade = (input as any)?.allowDowngrade === true
        return downloadLatestUpdate({
          ...(tag ? { releaseTag: tag, allowDowngrade: true } : {}),
          ...(allowDowngrade ? { allowDowngrade: true } : {}),
        })
      },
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
      intro: async () => {
        const state = readIntroState()
        let version = ""
        try {
          version = resolveCurrentVersion()
        } catch {}
        return {
          shown: state.shown === true,
          body: atoolIntroText(version),
        }
      },
      markIntroShown: async (input: unknown) => {
        const version = typeof (input as any)?.version === "string" ? String((input as any).version).trim() : ""
        markIntroShown(version)
        return { shown: true }
      },
      openRepository: async () => ({
        opened: openExternalUrl(ATOOL_REPOSITORY_URL),
        url: ATOOL_REPOSITORY_URL,
      }),
      gatewaySetContext: async (input: unknown) => {
        const { needsToolReload } = gatewayBridge.set(input as any)
        if (needsToolReload && ctx.tool && typeof (ctx.tool as any).reload === "function") {
          await (ctx.tool as any).reload()
        }
        return { ok: true }
      },
      gatewayClearContext: async (input: unknown) => {
        gatewayBridge.clear(String((input as any)?.sessionID || ""))
        return { ok: true }
      },
    })

    // Start the real-time Antigravity -> OpenCode session sync watcher in the
    // server so it also runs in OpenCode Desktop without a TUI attached.
    void listActiveOpenCodeSessions()
      .then((ids) => {
        for (const id of ids) activeSessions.add(id)
      })
      .catch(() => {})
    startServerSyncWatcher()

    // Warm the quota cache shortly after the plugin loads, off the startup path,
    // so the first `/atool-usage` opens immediately. Opt out with the env flag.
    let usageWarmup: ReturnType<typeof setTimeout> | undefined
    if (process.env.ANTIGRAVITY_DISABLE_USAGE_WARMUP !== "1") {
      usageWarmup = setTimeout(() => {
        void readUsageGroups(binary, buildAgyEnv())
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
          if (event.type === "session.execution.started") activeSessions.add(sid)
          else if (
            event.type === "session.execution.succeeded" ||
            event.type === "session.execution.failed" ||
            event.type === "session.execution.interrupted" ||
            event.type === "session.idle" ||
            event.type === "session.deleted"
          ) {
            activeSessions.delete(sid)
          }
          if (event.type === "session.deleted") {
            hookWaitingForBackground.delete(sid)
            lastIdleAdvanceAt.delete(sid)
            lastExecutionOutcome.delete(sid)
            baselineSessions.delete(sid)
            taskTransports.clearSession(sid)
            bridge.handleSessionDeleted(sid)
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
            bridge.handleSessionInterrupted(sid, String(event.type))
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

    // Register in-process zero-localhost providers (`codex/*` via `codex app-server`
    // stdio and `chatgpt/*` via direct HTTPS) when their local sessions exist.
    try {
      inProcessProviders = await setupInProcessProviders(ctx)
    } catch (error) {
      console.warn(
        "[antigravity] In-process providers unavailable:",
        error instanceof Error ? error.message : String(error),
      )
    }

    console.log(
      `[antigravity] plugin loaded (${bridge.getModels().length} models, mode=${companionOnly ? "companion" : "provider"}, transport=${readTransport()})`,
    )

    return async () => {
      abort.abort()
      if (usageWarmup) clearTimeout(usageWarmup)
      stopServerSyncWatcher()
      await inProcessProviders?.dispose().catch(() => {})
      await disposeDelegateTool?.().catch(() => {})
      await disposeRemoteCommands?.().catch(() => {})
      await disposeMcpTransform?.().catch(() => {})
      for (const dispose of disposers.splice(0)) {
        try {
          await dispose()
        } catch {}
      }
      await bridge.dispose()
    }
  },
})
