import type {
  LanguageModelV3,
  LanguageModelV3CallOptions,
  LanguageModelV3FinishReason,
  LanguageModelV3GenerateResult,
  LanguageModelV3StreamPart,
  LanguageModelV3Usage,
} from "@ai-sdk/provider"
import {
  AcpProcess,
  buildCatalog,
  discoverModels,
  resolveAgyBinary,
  type AcpContentBlock,
  type AcpPermissionOutcome,
  type AcpPermissionRequestParams,
  type AcpPromptResult,
  type AcpSessionUpdate,
  type AntigravityModel,
} from "./acp.ts"
import { createAcpClientSurface, withMcpSignIns, type AcpClientSurface } from "./acp-client.ts"
import { buildLanguageUsage, deriveTitleFromMessages } from "./usage.ts"
import { resolveModelMeta, writeCatalogMetadata, type AntigravityModelMeta } from "./model-meta.ts"
import { originalMediaType, readableAttachment } from "./attachments.ts"
import { historyText, missedMessages, syncAfter, type AcpSync } from "./acp-history.ts"
import { antigravityModelSource, googleAgyArgs } from "../scripts/agy-google-dir.mjs"
import {
  enrichCatalogWithAgentMetadata,
  loadAgentModelDetails,
  mergeCatalogMetadata,
} from "./model-catalog-api.ts"

export const PROVIDER_ID = "antigravity"
export const MODEL_PACKAGE = "aisdk:antigravity-local"

// v3: earlier versions could store ATool's OpenCode gateway models here.
const STORAGE_CATALOG_KEY =
  process.env.ANTIGRAVITY_CATALOG_STORAGE_KEY?.trim() || "antigravity-local:catalog:v3"
const STORAGE_SESSION_PREFIX = "antigravity-local:session:"
const STORAGE_SYNC_PREFIX = "antigravity-local:session-sync:"
const CATALOG_TTL_MS = 6 * 60 * 60 * 1000
const DEFAULT_IDLE_TIMEOUT_MS = 15 * 60 * 1000
const TURN_CANCEL_TIMEOUT_MS = 8_000
const MODEL_SOURCE_POLL_MS = 5_000

export interface BridgeOptions {
  readonly command?: string
  /** Arguments before `acp` (for wrappers or test fixtures). */
  readonly launcherArgs?: readonly string[]
  readonly args?: readonly string[]
  readonly authMethod?: "oauth-personal" | "gemini-api-key" | "agent-platform"
  readonly models?: "all" | "gemini"
  readonly idleTimeoutMs?: number
  readonly skipPermissions?: boolean
  readonly extraDirs?: readonly string[]
}

interface ActiveTurn {
  readonly session: BridgeSession
  acpSessionId: string
  readonly controller: ReadableStreamDefaultController<LanguageModelV3StreamPart>
  partSeq: number
  openTextId?: string
  openReasoningId?: string
  readonly activeTools: Map<string, string>
  lastContextUsed?: number
  closed: boolean
  promptSettled: boolean
  promptResult?: AcpPromptResult
  promptError?: Error
  abortCleanup?: () => void
  cancelFallbackTimer?: ReturnType<typeof setTimeout>
}

interface BridgeSession {
  readonly sessionID: string
  acpSessionId?: string
  attachedProc?: AcpProcess
  /** What `agy` has of the conversation; undefined in a new ACP session, "unknown" before v0.6.10. */
  sync?: AcpSync | "unknown"
  lastModelKey?: string
  /** The MCP sign-ins this session was opened with. */
  mcpTokens?: string
  activeTurn?: ActiveTurn
  agent: string
  lastUsedAt: number
  lastTitle?: string
}

function log(level: "debug" | "warn" | "error", message: string, meta?: Record<string, unknown>): void {
  const suffix = meta ? ` ${JSON.stringify(meta)}` : ""
  if (level === "error") console.error(`[antigravity] ${message}${suffix}`)
  else if (level === "warn") console.warn(`[antigravity] ${message}${suffix}`)
  else console.log(`[antigravity] ${message}${suffix}`)
}

function providerMetadata(): any {
  return { [PROVIDER_ID]: { acp: true } }
}

function catalogSignature(models: readonly AntigravityModel[]): string {
  return JSON.stringify(models)
}

function isValidCatalog(raw: unknown): raw is AntigravityModel[] {
  if (!Array.isArray(raw) || raw.length === 0) return false
  return raw.every(
    (item) =>
      item &&
      typeof item === "object" &&
      typeof (item as any).id === "string" &&
      typeof (item as any).name === "string" &&
      Array.isArray((item as any).variants),
  )
}

function filterCatalog(models: readonly AntigravityModel[], mode: "all" | "gemini"): AntigravityModel[] {
  if (mode === "all") return [...models]
  return models.filter((model) => /gemini|orchestrator/i.test(model.id))
}

function dataToBase64(data: unknown): string | undefined {
  if (typeof data === "string") {
    const match = /^data:[^;,]+;base64,(.*)$/s.exec(data)
    if (match) return match[1]
    if (/^https?:\/\//i.test(data)) return undefined
    return data
  }
  if (data instanceof Uint8Array) return Buffer.from(data).toString("base64")
  if (data instanceof ArrayBuffer) return Buffer.from(new Uint8Array(data)).toString("base64")
  return undefined
}

/** agy opens embedded PDFs and texts by itself, so files are sent whole. */
function fileBlock(
  part: { readonly data: unknown; readonly mediaType: string; readonly filename?: string },
  model: Pick<AntigravityModelMeta, "family" | "inputModalities">,
): AcpContentBlock {
  let mimeType = originalMediaType(part.mediaType)
  const name = part.filename || "file"
  const address = part.data instanceof URL ? part.data.href : typeof part.data === "string" ? part.data : ""
  if (/^https?:\/\//i.test(address)) return { type: "resource_link", uri: address, name, mimeType }
  const data = dataToBase64(part.data)
  if (!data) return { type: "text", text: `[Attached file: ${name} (${mimeType})]` }
  const uri = `attachment:///${encodeURIComponent(name)}`
  const file = readableAttachment({ mime: mimeType, data, name }, model)
  if ("text" in file) {
    // agy ignores texts of any type other than text/*, such as JSON, without saying so.
    if (file.content === undefined) return { type: "text", text: file.text }
    return { type: "resource", resource: { uri, mimeType: "text/plain", text: file.content } }
  }
  mimeType = file.mime
  if (mimeType.startsWith("image/")) return { type: "image", data, mimeType }
  if (mimeType.startsWith("audio/")) return { type: "audio", data, mimeType }
  return { type: "resource", resource: { uri, mimeType, blob: data } }
}

export function buildPromptBlocks(
  prompt: LanguageModelV3CallOptions["prompt"],
  model: Pick<AntigravityModelMeta, "family" | "inputModalities"> = resolveModelMeta("", { modelInfo: undefined }),
  missed: readonly any[] = [],
): AcpContentBlock[] {
  const messages = prompt.filter((message) => message.role !== "system")
  let lastUserIndex = messages.length - 1
  while (lastUserIndex >= 0 && messages[lastUserIndex].role !== "user") lastUserIndex--
  const blocks: AcpContentBlock[] = []
  const history = historyText(missed)
  if (history) {
    blocks.push({ type: "text", text: history })
    for (const message of missed) {
      if (message.role !== "user" || !Array.isArray(message.content)) continue
      for (const part of message.content) if (part.type === "file") blocks.push(fileBlock(part, model))
    }
  }
  const current = lastUserIndex >= 0 ? messages[lastUserIndex] : undefined
  if (current && current.role === "user") {
    for (const part of current.content) {
      if (part.type === "text") {
        if (part.text.length > 0) blocks.push({ type: "text", text: part.text })
      } else if (part.type === "file") {
        blocks.push(fileBlock(part, model))
      }
    }
  }
  if (blocks.length === 0) blocks.push({ type: "text", text: "Continue." })
  return blocks
}

function chunkText(update: AcpSessionUpdate): string | undefined {
  const content = update.content
  if (Array.isArray(content)) {
    const chunks: string[] = []
    for (const block of content as any[]) {
      if (block?.type === "text" && typeof block.text === "string") chunks.push(block.text)
    }
    return chunks.length > 0 ? chunks.join("") : undefined
  }
  if (content && typeof content === "object" && typeof (content as any).text === "string") {
    return (content as any).text
  }
  return undefined
}

function extractToolResult(update: AcpSessionUpdate): Record<string, unknown> | string {
  if (update.rawOutput !== undefined && update.rawOutput !== null) {
    if (typeof update.rawOutput === "string") return update.rawOutput
    return { value: update.rawOutput }
  }
  if (Array.isArray(update.content)) {
    const texts: string[] = []
    for (const block of update.content as any[]) {
      if (block?.type === "text" && typeof block.text === "string") texts.push(block.text)
      else if (block?.content?.type === "text" && typeof block.content.text === "string") {
        texts.push(block.content.text)
      } else texts.push(JSON.stringify(block))
    }
    if (texts.length > 0) return texts.join("\n")
  }
  return { status: update.status ?? "completed", title: update.title ?? "" }
}

function sanitizeToolName(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, "_")
  return `acp_${cleaned || "tool"}`
}

export class AntigravityBridge {
  private readonly ctx: any
  private readonly options: BridgeOptions
  private readonly binary: string
  private readonly cwd: string
  private readonly onCatalogChanged?: () => void
  private readonly isDirectEnabled?: () => boolean
  private readonly sessions = new Map<string, BridgeSession>()
  private readonly acpToSession = new Map<string, string>()
  private catalog: AntigravityModel[] = []
  private catalogRefresh?: Promise<readonly AntigravityModel[]>
  private proc?: AcpProcess
  /** Google directory arguments and model source the running process was started with. */
  private procSource?: string
  private modelSource: string
  private sourceTimer?: ReturnType<typeof setInterval>
  private procStarting?: Promise<AcpProcess>
  private clientSurface?: AcpClientSurface
  private mcpServers: readonly unknown[] = []
  private mcpUnsupported = false
  private disposed = false
  private idleTimer?: ReturnType<typeof setInterval>
  private lastError?: string
  private tier?: string
  private readonly generation = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

  constructor(args: {
    readonly ctx: any
    readonly options: BridgeOptions
    readonly onCatalogChanged?: () => void
    readonly isDirectEnabled?: () => boolean
  }) {
    this.ctx = args.ctx
    this.options = args.options
    this.onCatalogChanged = args.onCatalogChanged
    this.isDirectEnabled = args.isDirectEnabled
    this.cwd = String(this.ctx?.location?.directory ?? process.cwd())
    this.binary = resolveAgyBinary({ command: this.options.command })
    this.idleTimer = setInterval(() => {
      void this.maybeDisposeIdleProcess()
    }, 60_000)
    this.idleTimer.unref?.()
    this.modelSource = antigravityModelSource()
    this.sourceTimer = setInterval(() => this.checkModelSource(), MODEL_SOURCE_POLL_MS)
    this.sourceTimer.unref?.()
  }

  /** Refreshes the catalog when Antigravity's config starts offering other models. */
  private checkModelSource(): void {
    const source = antigravityModelSource()
    if (source === this.modelSource || this.catalogRefresh) return
    this.modelSource = source
    void this.refreshCatalog().catch(() => {})
  }

  private hasRunningTurn(): boolean {
    for (const session of this.sessions.values()) {
      const turn = session.activeTurn
      if (turn && !turn.closed && turn.acpSessionId) return true
    }
    return false
  }

  get modelGeneration(): string {
    return this.generation
  }

  getModels(): readonly AntigravityModel[] {
    return this.catalog
  }

  getLastError(): string | undefined {
    return this.lastError
  }

  getTier(): string | undefined {
    return this.tier
  }

  /**
   * MCP servers passed to ACP `session/new` / `session/resume`. OpenCode's MCP
   * config is translated by the caller; changing the list applies to new or
   * resumed ACP sessions and retries if an agent rejects MCP configuration.
   */
  setMcpServers(servers: readonly unknown[]): void {
    const next = Array.isArray(servers) ? [...servers] : []
    if (JSON.stringify(next) === JSON.stringify(this.mcpServers)) return
    this.mcpServers = next
    this.mcpUnsupported = false
  }

  getMcpServers(): readonly unknown[] {
    return this.mcpServers
  }

  isConnected(): boolean {
    return Boolean(this.proc && !this.proc.isClosed)
  }

  setCatalog(models: readonly AntigravityModel[]): void {
    const filtered = filterCatalog(models, this.options.models ?? "all")
    if (catalogSignature(filtered) === catalogSignature(this.catalog)) return
    this.catalog = filtered
    writeCatalogMetadata(filtered)
    this.onCatalogChanged?.()
  }

  async loadCachedCatalog(): Promise<void> {
    try {
      const raw = (await this.ctx.storage.get(STORAGE_CATALOG_KEY)) as
        | { readonly updatedAt?: unknown; readonly models?: unknown }
        | undefined
      if (raw && typeof raw === "object" && isValidCatalog(raw.models)) {
        this.setCatalog(raw.models)
        const updatedAt = typeof raw.updatedAt === "number" ? raw.updatedAt : 0
        if (Date.now() - updatedAt > CATALOG_TTL_MS) {
          void this.refreshCatalog().catch(() => {})
        }
      }
    } catch {}
  }

  async refreshCatalog(): Promise<readonly AntigravityModel[]> {
    if (this.catalogRefresh) return this.catalogRefresh
    const request = this.runCatalogRefresh()
    this.catalogRefresh = request
    try {
      return await request
    } finally {
      if (this.catalogRefresh === request) this.catalogRefresh = undefined
    }
  }

  private async runCatalogRefresh(): Promise<readonly AntigravityModel[]> {
    try {
      const discovered = await discoverModels({
        cwd: this.cwd,
        binary: this.binary,
        launcherArgs: this.options.launcherArgs,
      })
      if (discovered.tier) this.tier = discovered.tier
      if (discovered.models.length > 0) {
        // Only call v1internal:fetchAvailableModels (which reads the local OAuth
        // keychain token) when Direct mode is active. In ACP mode, stay strictly
        // on the official `agy acp` catalog so no OAuth credentials are touched.
        const allowOauthMetadata = this.isDirectEnabled ? this.isDirectEnabled() : true
        const details = allowOauthMetadata ? await loadAgentModelDetails() : undefined
        const enriched = details
          ? enrichCatalogWithAgentMetadata(discovered.models, details)
          : this.catalog.length > 0
            ? mergeCatalogMetadata(discovered.models, this.catalog)
            : enrichCatalogWithAgentMetadata(discovered.models, undefined)
        const filtered = filterCatalog(enriched, this.options.models ?? "all")
        if (catalogSignature(filtered) !== catalogSignature(this.catalog)) {
          this.catalog = filtered
          await this.ctx.storage
            .set(STORAGE_CATALOG_KEY, { version: 2, updatedAt: Date.now(), models: filtered })
            .catch(() => {})
          writeCatalogMetadata(filtered)
          this.onCatalogChanged?.()
        } else {
          // Ensures the file shared with the provider exists even if the
          // catalog in storage was already up to date.
          writeCatalogMetadata(filtered)
        }
      }
      if (this.catalog.length > 0) this.lastError = undefined
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error)
      log("warn", "Could not discover the Antigravity catalog", { error: this.lastError })
    }
    return this.catalog
  }

  // -------------------------------------------------------------------------
  // Provider model
  // -------------------------------------------------------------------------

  createLanguageModel(modelID: string): LanguageModelV3 {
    const bridge = this
    return {
      specificationVersion: "v3",
      provider: PROVIDER_ID,
      modelId: modelID,
      supportedUrls: {},
      async doGenerate(options: LanguageModelV3CallOptions): Promise<LanguageModelV3GenerateResult> {
        const { stream } = await bridge.doStream(modelID, options)
        const reader = stream.getReader()
        const texts: string[] = []
        const reasonings: string[] = []
        let finishReason: LanguageModelV3FinishReason = { unified: "stop", raw: "stop" }
        let usage: LanguageModelV3Usage = buildLanguageUsage()
        try {
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            if (value.type === "text-delta") texts.push(value.delta)
            else if (value.type === "reasoning-delta") reasonings.push(value.delta)
            else if (value.type === "finish") {
              finishReason = value.finishReason
              usage = value.usage
            } else if (value.type === "error") {
              throw value.error instanceof Error ? value.error : new Error(String(value.error))
            }
          }
        } catch (error) {
          try {
            await reader.cancel()
          } catch {}
          throw error
        } finally {
          reader.releaseLock()
        }
        const content: any[] = []
        if (reasonings.length > 0) content.push({ type: "reasoning", text: reasonings.join("") })
        if (texts.length > 0) content.push({ type: "text", text: texts.join("") })
        return { content, finishReason, usage, warnings: [] }
      },
      async doStream(options: LanguageModelV3CallOptions) {
        return bridge.doStream(modelID, options)
      },
    }
  }

  private immediateStream(text: string, rawFinish: string): { stream: ReadableStream<LanguageModelV3StreamPart> } {
    const id = "t_1"
    const meta = providerMetadata()
    return {
      stream: new ReadableStream<LanguageModelV3StreamPart>({
        start: (controller) => {
          controller.enqueue({ type: "stream-start", warnings: [] })
          controller.enqueue({ type: "text-start", id, providerMetadata: meta })
          controller.enqueue({ type: "text-delta", id, delta: text })
          controller.enqueue({ type: "text-end", id, providerMetadata: meta })
          controller.enqueue({
            type: "finish",
            finishReason: { unified: "stop", raw: rawFinish },
            usage: buildLanguageUsage(),
            providerMetadata: meta,
          })
          controller.close()
        },
      }),
    }
  }

  private async doStream(modelID: string, options: LanguageModelV3CallOptions) {
    if (this.disposed) {
      return this.immediateStream(
        "The Antigravity plugin was reloaded or disabled. Send a new message to continue.",
        "plugin_disposed",
      )
    }

    const headers = options.headers ?? {}
    const sessionID = String(headers["x-antigravity-session-id"] ?? headers["x-opencode-session-id"] ?? "__default__")
    const variant = String(headers["x-antigravity-variant"] ?? headers["x-opencode-variant"] ?? "") || undefined
    const agent = String(headers["x-antigravity-agent"] ?? headers["x-opencode-agent"] ?? "build")
    const session = this.getOrCreateSession(sessionID, agent)
    session.lastUsedAt = Date.now()

    // If there was an active turn (e.g. the user interrupted and resent), cancel it.
    if (session.activeTurn && !session.activeTurn.closed) {
      this.cancelTurn(session, "Superseded by new prompt")
      await this.waitForTurnToSettle(session, 3_000)
    }

    const stream = new ReadableStream<LanguageModelV3StreamPart>({
      start: (controller) => {
        void this.runTurn({ session, controller, modelID, variant, options })
      },
      cancel: () => {
        this.cancelTurn(session, "stream cancelled by client")
      },
    })
    return { stream }
  }

  private async runTurn(args: {
    readonly session: BridgeSession
    readonly controller: ReadableStreamDefaultController<LanguageModelV3StreamPart>
    readonly modelID: string
    readonly variant?: string
    readonly options: LanguageModelV3CallOptions
  }): Promise<void> {
    const { session, controller, modelID, variant, options } = args
    const turn: ActiveTurn = {
      session,
      acpSessionId: "",
      controller,
      partSeq: 0,
      activeTools: new Map(),
      closed: false,
      promptSettled: false,
    }
    session.activeTurn = turn
    session.lastUsedAt = Date.now()
    session.agent = String(
      options.headers?.["x-antigravity-agent"] ?? options.headers?.["x-opencode-agent"] ?? session.agent ?? "build",
    )

    try {
      this.emit(turn, { type: "stream-start", warnings: [] })
      const proc = await this.ensureProcess()
      if (turn.closed) return
      const acpSessionId = await this.ensureAcpSession(session, proc)
      if (turn.closed) return
      turn.acpSessionId = acpSessionId

      const targetVariant = this.resolveVariant(modelID, variant)
      const modelKey = `${modelID}#${targetVariant ?? ""}`
      if (session.lastModelKey !== modelKey) {
        await proc.setConfigOption(acpSessionId, "model", modelID)
        if (targetVariant) {
          try {
            await proc.setConfigOption(acpSessionId, "thought_level", targetVariant)
          } catch (error) {
            log("warn", "Could not apply the reasoning level", {
              modelID,
              variant: targetVariant,
              error: error instanceof Error ? error.message : String(error),
            })
          }
        }
        session.lastModelKey = modelKey
      }
      if (turn.closed) return

      if (options.abortSignal) {
        const signal = options.abortSignal
        const onAbort = () => {
          this.cancelTurn(session, "aborted by client")
        }
        if (signal.aborted) {
          onAbort()
          return
        }
        signal.addEventListener("abort", onAbort, { once: true })
        turn.abortCleanup = () => signal.removeEventListener("abort", onAbort)
      }
      // An already-aborted signal cancelled this turn above; never send its prompt.
      if (turn.closed) return

      const missed = session.sync === "unknown" ? [] : missedMessages(options.prompt, session.sync)
      const blocks = buildPromptBlocks(options.prompt, resolveModelMeta(modelID), missed)
      const promptPromise = proc.prompt(acpSessionId, blocks)
      promptPromise
        .then((result) => {
          const sync = syncAfter(options.prompt)
          if (sync && session.acpSessionId === acpSessionId) {
            session.sync = sync
            void this.ctx.storage.set(`${STORAGE_SYNC_PREFIX}${session.sessionID}`, sync).catch(() => {})
          }
          if (turn.closed) return
          turn.promptSettled = true
          turn.promptResult = result
          this.finalizeTurn(turn)
        })
        .catch((error) => {
          if (turn.closed) return
          turn.promptSettled = true
          const err = error instanceof Error ? error : new Error(String(error))
          turn.promptError = err
          this.handleTurnError(turn, err)
        })
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error))
      this.handleTurnError(turn, err)
    }
  }

  // -------------------------------------------------------------------------
  // ACP process and session lifecycle
  // -------------------------------------------------------------------------

  private async ensureProcess(): Promise<AcpProcess> {
    if (this.disposed) throw new Error("The Antigravity plugin is disabled")
    if (this.procStarting) return await this.procStarting
    if (this.proc && !this.proc.isClosed) {
      // `agy` reads its config on startup, so a mode change needs a new process.
      // Sessions resume there because the conversation data is shared.
      if (this.procSource === this.currentProcSource() || this.hasRunningTurn()) return this.proc
      await this.disposeProcess("Antigravity model source changed")
      return await this.ensureProcess()
    }
    const starting = (async () => {
      const procSource = this.currentProcSource()
      const extraArgs = [...googleAgyArgs(), ...(this.options.args ?? [])]
      if (this.options.skipPermissions) extraArgs.push("--dangerously-skip-permissions")
      for (const dir of this.options.extraDirs ?? []) if (dir) extraArgs.push("--add-dir", dir)
      const surface = createAcpClientSurface({
        cwd: this.cwd,
        permission: async (input) => {
          if (typeof this.ctx?.permission?.assert !== "function") {
            throw new Error("OpenCode permission checks are unavailable")
          }
          await this.ctx.permission.assert({
            sessionID: input.sessionID,
            agent: input.agent,
            action: input.action,
            resources: [...input.resources],
            ...(input.metadata ? { metadata: input.metadata } : {}),
          })
        },
        resolveSession: (acpSessionId) => {
          const sessionID = this.acpToSession.get(acpSessionId)
          const session = sessionID ? this.sessions.get(sessionID) : undefined
          return session ? { sessionID: session.sessionID, agent: session.agent || "build" } : undefined
        },
        log: (level, message, meta) => log(level, message, meta),
      })
      const proc = new AcpProcess({
        cwd: this.cwd,
        binary: this.binary,
        launcherArgs: this.options.launcherArgs,
        extraArgs,
        onUpdate: (acpSessionId, update) => this.handleUpdate(acpSessionId, update),
        onPermission: (params) => this.handlePermission(params),
        ...surface.handlers,
        onExit: (code, signal, tail) => this.handleProcExit(proc, code, signal, tail),
        onLog: (level, message, meta) => log(level, message, meta),
      })
      this.clientSurface = surface
      try {
        await proc.initialize()
        const auth = await proc.authenticate(this.options.authMethod ?? "oauth-personal")
        const tier = auth?._meta?.antigravity?.tier?.name
        if (typeof tier === "string") this.tier = tier
        if (this.disposed) {
          await proc.dispose()
          throw new Error("The Antigravity plugin is disabled")
        }
        this.proc = proc
        this.procSource = procSource
        this.procStarting = undefined
        this.lastError = undefined
        return proc
      } catch (error) {
        surface.dispose()
        if (this.clientSurface === surface) this.clientSurface = undefined
        await proc.dispose()
        this.procStarting = undefined
        throw error
      }
    })()
    this.procStarting = starting
    try {
      return await starting
    } catch (error) {
      if (this.procStarting === starting) this.procStarting = undefined
      throw error
    }
  }

  private currentProcSource(): string {
    return JSON.stringify([googleAgyArgs(), antigravityModelSource()])
  }

  private handleProcExit(
    proc: AcpProcess,
    code: number | null,
    signal: NodeJS.Signals | null,
    tail: string,
  ): void {
    if (this.proc !== proc) return
    this.proc = undefined
    this.procStarting = undefined
    this.clientSurface?.dispose()
    this.clientSurface = undefined
    const lastLine = tail.split("\n").filter(Boolean).at(-1)
    const message = `agy acp exited (code=${code}, signal=${signal})${lastLine ? `: ${lastLine}` : ""}`
    this.lastError = message
    for (const session of this.sessions.values()) {
      if (session.attachedProc === proc) {
        session.attachedProc = undefined
        session.lastModelKey = undefined
      }
      if (session.activeTurn && !session.activeTurn.closed) {
        this.handleTurnError(session.activeTurn, new Error(message))
      }
    }
  }

  private async ensureAcpSession(session: BridgeSession, proc: AcpProcess): Promise<string> {
    const mcpServers = this.mcpUnsupported ? [] : await withMcpSignIns(this.ctx, this.mcpServers)
    // Tokens last about an hour. The session gets the new one when OpenCode has renewed it.
    const mcpTokens = JSON.stringify(
      mcpServers.flatMap((server: any) => server?.headers?.find((header: any) => header.name === "Authorization")?.value ?? []),
    )
    if (session.attachedProc === proc && session.acpSessionId && session.mcpTokens === mcpTokens) return session.acpSessionId
    // agy keeps the old sign-in of a session that stays open.
    if (session.attachedProc === proc && session.acpSessionId) await proc.closeSession(session.acpSessionId).catch(() => {})
    session.mcpTokens = mcpTokens
    const storageKey = `${STORAGE_SESSION_PREFIX}${session.sessionID}`
    let storedId = session.acpSessionId
    if (!storedId) {
      try {
        const raw = await this.ctx.storage.get(storageKey)
        if (typeof raw === "string" && raw) storedId = raw
      } catch {}
    }

    const isMcpRejected = (error: unknown) =>
      /-32602|mcpServers|mcp servers|invalid params/i.test(error instanceof Error ? error.message : String(error))
    let result: any
    if (storedId) {
      try {
        result = await proc.resumeSession(storedId, this.cwd, mcpServers)
      } catch (error) {
        if (mcpServers.length > 0 && isMcpRejected(error)) {
          this.mcpUnsupported = true
          log("warn", "agy acp rejected MCP servers on session/resume; retrying without MCP", {
            count: mcpServers.length,
            error: error instanceof Error ? error.message : String(error),
          })
          try {
            result = await proc.resumeSession(storedId, this.cwd, [])
          } catch {
            result = undefined
          }
        } else {
          result = undefined
        }
      }
    }
    if (result?.sessionId) {
      const stored: any = await this.ctx.storage.get(`${STORAGE_SYNC_PREFIX}${session.sessionID}`).catch(() => undefined)
      session.sync ??= typeof stored?.last === "string" && typeof stored.users === "number" ? stored : "unknown"
    } else {
      session.sync = undefined
      const activeMcp = this.mcpUnsupported ? [] : mcpServers
      try {
        result = await proc.newSession(this.cwd, activeMcp)
      } catch (error) {
        if (activeMcp.length > 0 && isMcpRejected(error)) {
          this.mcpUnsupported = true
          log("warn", "agy acp rejected MCP servers on session/new; retrying without MCP", {
            count: activeMcp.length,
            error: error instanceof Error ? error.message : String(error),
          })
          result = await proc.newSession(this.cwd, [])
        } else {
          throw error
        }
      }
    }
    const acpSessionId = String(result?.sessionId ?? "")
    if (!acpSessionId) throw new Error("agy acp did not return a sessionId")

    session.acpSessionId = acpSessionId
    session.attachedProc = proc
    if (this.mcpUnsupported) session.mcpTokens = "[]"
    session.lastModelKey = undefined
    this.acpToSession.set(acpSessionId, session.sessionID)
    await this.ctx.storage.set(storageKey, acpSessionId).catch(() => {})

    const liveModels = buildCatalog(result)
    if (liveModels.length > 0) {
      const enriched =
        this.catalog.length > 0 ? mergeCatalogMetadata(liveModels, this.catalog) : liveModels
      const filtered = filterCatalog(enriched, this.options.models ?? "all")
      writeCatalogMetadata(filtered)
      if (catalogSignature(filtered) !== catalogSignature(this.catalog)) {
        this.catalog = filtered
        void this.ctx.storage
          .set(STORAGE_CATALOG_KEY, { version: 2, updatedAt: Date.now(), models: filtered })
          .catch(() => {})
        queueMicrotask(() => this.onCatalogChanged?.())
      }
    }
    return acpSessionId
  }

  private resolveVariant(modelID: string, requested?: string): string | undefined {
    const model = this.catalog.find((item) => item.id === modelID)
    const variants = model?.variants ?? []
    if (variants.length === 0) return undefined
    if (requested && variants.includes(requested)) return requested
    if (model?.defaultVariant && variants.includes(model.defaultVariant)) return model.defaultVariant
    return variants.includes("medium") ? "medium" : variants.includes("high") ? "high" : variants[0]
  }

  private getOrCreateSession(sessionID: string, agent: string): BridgeSession {
    let session = this.sessions.get(sessionID)
    if (!session) {
      session = { sessionID, agent, lastUsedAt: Date.now() }
      this.sessions.set(sessionID, session)
    }
    return session
  }

  // -------------------------------------------------------------------------
  // Streaming updates from ACP
  // -------------------------------------------------------------------------

  private emit(turn: ActiveTurn, part: LanguageModelV3StreamPart): void {
    if (turn.closed) return
    try {
      turn.controller.enqueue(part)
    } catch {
      turn.closed = true
    }
  }

  private closeTextBlock(turn: ActiveTurn): void {
    if (!turn.openTextId) return
    const id = turn.openTextId
    turn.openTextId = undefined
    this.emit(turn, { type: "text-end", id, providerMetadata: providerMetadata() })
  }

  private closeReasoningBlock(turn: ActiveTurn): void {
    if (!turn.openReasoningId) return
    const id = turn.openReasoningId
    turn.openReasoningId = undefined
    this.emit(turn, { type: "reasoning-end", id, providerMetadata: providerMetadata() })
  }

  private closeOpenBlocks(turn: ActiveTurn): void {
    this.closeTextBlock(turn)
    this.closeReasoningBlock(turn)
  }

  private handleUpdate(acpSessionId: string, update: AcpSessionUpdate): void {
    const sessionID = this.acpToSession.get(acpSessionId)
    const session = sessionID ? this.sessions.get(sessionID) : undefined
    if (!session) return
    session.lastUsedAt = Date.now()

    const kind = update.sessionUpdate

    if (kind === "session_info_update") {
      if (typeof update.title === "string" && update.title.trim() && update.title.trim() !== session.lastTitle) {
        const title = update.title.trim()
        session.lastTitle = title
        void Promise.resolve(this.ctx.session.update({ sessionID: session.sessionID, title })).catch(() => {})
      }
      return
    }

    const turn = session.activeTurn
    if (!turn || turn.closed) return

    if (kind === "usage_update") {
      if (typeof update.used === "number" && Number.isFinite(update.used) && update.used > 0) {
        turn.lastContextUsed = update.used
      }
      return
    }

    if (kind === "agent_thought_chunk") {
      const text = chunkText(update)
      if (!text) return
      this.closeTextBlock(turn)
      if (!turn.openReasoningId) {
        turn.openReasoningId = `r_${++turn.partSeq}`
        this.emit(turn, {
          type: "reasoning-start",
          id: turn.openReasoningId,
          providerMetadata: providerMetadata(),
        })
      }
      this.emit(turn, { type: "reasoning-delta", id: turn.openReasoningId, delta: text })
      return
    }

    if (kind === "agent_message_chunk") {
      const text = chunkText(update)
      if (!text) return
      this.closeReasoningBlock(turn)
      if (!turn.openTextId) {
        turn.openTextId = `t_${++turn.partSeq}`
        this.emit(turn, {
          type: "text-start",
          id: turn.openTextId,
          providerMetadata: providerMetadata(),
        })
      }
      this.emit(turn, { type: "text-delta", id: turn.openTextId, delta: text })
      return
    }

    if (kind === "tool_call" || kind === "tool_call_update") {
      const callId = String(update.toolCallId ?? "")
      if (!callId) return
      const status = String(update.status ?? "")
      let displayName = turn.activeTools.get(callId)
      if (displayName === undefined) {
        if (kind !== "tool_call") return
        this.closeOpenBlocks(turn)
        displayName = sanitizeToolName(String(update.name ?? update.kind ?? "tool"))
        turn.activeTools.set(callId, displayName)
        const rawInput = update.rawInput ?? update.args ?? {}
        const jsonInput = JSON.stringify(rawInput ?? {})
        this.emit(turn, {
          type: "tool-input-start",
          id: callId,
          toolName: displayName,
          providerExecuted: true,
        })
        this.emit(turn, { type: "tool-input-delta", id: callId, delta: jsonInput })
        this.emit(turn, { type: "tool-input-end", id: callId })
        this.emit(turn, {
          type: "tool-call",
          toolCallId: callId,
          toolName: displayName,
          input: jsonInput,
          providerExecuted: true,
          providerMetadata: providerMetadata(),
        })
      }
      if (status === "completed" || status === "failed" || status === "error" || status === "cancelled") {
        turn.activeTools.delete(callId)
        this.emit(turn, {
          type: "tool-result",
          toolCallId: callId,
          toolName: displayName,
          result: extractToolResult(update) as any,
          isError: status !== "completed",
          providerMetadata: providerMetadata(),
        })
      }
    }
  }

  private finalizeTurn(turn: ActiveTurn): void {
    if (turn.closed) return
    this.closeOpenBlocks(turn)
    for (const [callId, toolName] of turn.activeTools) {
      this.emit(turn, {
        type: "tool-result",
        toolCallId: callId,
        toolName,
        result: { status: "unknown", message: "ACP did not report a final status for this tool." },
        isError: true,
        providerMetadata: providerMetadata(),
      })
    }
    turn.activeTools.clear()

    const stopReason = turn.promptResult?.stopReason
    const unified: LanguageModelV3FinishReason["unified"] =
      stopReason === "max_tokens" || stopReason === "max_turn_requests"
        ? "length"
        : stopReason === "refusal"
          ? "content-filter"
          : stopReason === "cancelled" || stopReason === "canceled"
            ? "other"
            : "stop"

    this.emit(turn, {
      type: "finish",
      finishReason: { unified, raw: stopReason ?? "end_turn" },
      usage: buildLanguageUsage(turn.promptResult?.usage, turn.lastContextUsed),
      providerMetadata: providerMetadata(),
    })
    this.closeTurn(turn)
  }

  private handleTurnError(turn: ActiveTurn, error: Error): void {
    if (turn.closed) return
    const message = error.message || String(error)
    this.lastError = message
    const isQuotaOrAuth =
      /RESOURCE_EXHAUSTED|quota|rate.?limit|\(code 429\)|\(code 403\)|PERMISSION_DENIED|exceeded your current quota|429\b/i.test(
        message,
      )

    if (isQuotaOrAuth) {
      // Finish the turn as normal text (without an "error" part) to avoid
      // automatic retries that keep spending quota or trigger blocks.
      this.closeReasoningBlock(turn)
      if (!turn.openTextId) {
        turn.openTextId = `t_${++turn.partSeq}`
        this.emit(turn, { type: "text-start", id: turn.openTextId, providerMetadata: providerMetadata() })
      }
      this.emit(turn, {
        type: "text-delta",
        id: turn.openTextId,
        delta: `Antigravity could not complete the turn (quota, rate limit, or authentication):\n${message}`,
      })
      this.closeTextBlock(turn)
      this.emit(turn, {
        type: "finish",
        finishReason: { unified: "stop", raw: "antigravity_quota_or_auth" },
        usage: buildLanguageUsage(),
        providerMetadata: providerMetadata(),
      })
      this.closeTurn(turn)
      return
    }

    this.closeOpenBlocks(turn)
    this.emit(turn, { type: "error", error })
    this.closeTurn(turn)
  }

  private closeTurn(turn: ActiveTurn): void {
    if (turn.closed) return
    turn.closed = true
    turn.abortCleanup?.()
    turn.abortCleanup = undefined
    if (turn.cancelFallbackTimer) {
      clearTimeout(turn.cancelFallbackTimer)
      turn.cancelFallbackTimer = undefined
    }
    try {
      turn.controller.close()
    } catch {}
    if (turn.session.activeTurn === turn) turn.session.activeTurn = undefined
    turn.session.lastUsedAt = Date.now()
  }

  private cancelTurn(session: BridgeSession, reason: string): void {
    const turn = session.activeTurn
    if (!turn || turn.closed) return
    const proc = this.proc
    if (proc && !proc.isClosed && turn.acpSessionId) proc.cancel(turn.acpSessionId)
    if (!turn.cancelFallbackTimer) {
      turn.cancelFallbackTimer = setTimeout(() => {
        if (turn.closed) return
        this.finalizeCancelledTurn(turn, reason)
      }, TURN_CANCEL_TIMEOUT_MS)
      turn.cancelFallbackTimer.unref?.()
    }
  }

  private finalizeCancelledTurn(turn: ActiveTurn, reason: string): void {
    if (turn.closed) return
    this.closeOpenBlocks(turn)
    for (const [callId, toolName] of turn.activeTools) {
      this.emit(turn, {
        type: "tool-result",
        toolCallId: callId,
        toolName,
        result: { status: "cancelled", message: reason },
        isError: true,
        providerMetadata: providerMetadata(),
      })
    }
    turn.activeTools.clear()
    this.emit(turn, {
      type: "finish",
      finishReason: { unified: "other", raw: "cancelled" },
      usage: buildLanguageUsage(turn.promptResult?.usage, turn.lastContextUsed),
      providerMetadata: providerMetadata(),
    })
    this.closeTurn(turn)
  }

  private async waitForTurnToSettle(session: BridgeSession, timeoutMs: number): Promise<void> {
    const started = Date.now()
    while (session.activeTurn && !session.activeTurn.closed && Date.now() - started < timeoutMs) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    if (session.activeTurn && !session.activeTurn.closed) {
      this.finalizeCancelledTurn(session.activeTurn, "Superseded by new prompt")
    }
  }

  // -------------------------------------------------------------------------
  // Permissions (ACP -> OpenCode permission rules)
  // -------------------------------------------------------------------------

  private async handlePermission(params: AcpPermissionRequestParams): Promise<AcpPermissionOutcome> {
    const options = params.options ?? []
    const allowOption =
      options.find((option) => option.kind === "allow_once") ??
      options.find((option) => option.kind === "allow_always") ??
      options.find((option) => /allow|approve|proceed/i.test(`${option.optionId} ${option.kind ?? ""}`))
    const denyOption =
      options.find((option) => option.kind === "reject_once") ??
      options.find((option) => option.kind === "reject_always") ??
      options.find((option) => /deny|reject|cancel/i.test(`${option.optionId} ${option.kind ?? ""}`))

    const allow = (): AcpPermissionOutcome =>
      allowOption ? { outcome: "selected", optionId: allowOption.optionId } : { outcome: "cancelled" }
    const deny = (): AcpPermissionOutcome =>
      denyOption ? { outcome: "selected", optionId: denyOption.optionId } : { outcome: "cancelled" }

    const acpSessionId = String(params.sessionId ?? "")
    const sessionID = this.acpToSession.get(acpSessionId)
    const session = sessionID ? this.sessions.get(sessionID) : undefined
    if (!session) return deny()

    const toolCall = params.toolCall ?? {}
    const kind = String(toolCall.kind ?? "").toLowerCase()
    const toolName = String(toolCall.name ?? toolCall.kind ?? "tool")
    if (kind === "think") return allow()

    let action = "antigravity"
    if (kind === "edit" || kind === "delete" || kind === "move") action = "edit"
    else if (kind === "execute") action = "bash"
    else if (kind === "read") action = "read"
    else if (kind === "search") action = "grep"
    else if (kind === "fetch") action = "webfetch"

    const title = String(toolCall.title ?? toolName)
    const resources: string[] = []
    if (Array.isArray(toolCall.locations)) {
      for (const location of toolCall.locations) {
        if (location?.path) resources.push(String(location.path))
      }
    }
    if (resources.length === 0) resources.push(title)

    try {
      await this.ctx.permission.assert({
        sessionID: session.sessionID,
        agent: session.agent || "build",
        action,
        resources,
        metadata: {
          tool: toolName,
          title,
          kind,
          rawInput: toolCall.rawInput,
        },
      })
      return allow()
    } catch {
      return deny()
    }
  }

  // -------------------------------------------------------------------------
  // Events, cleanup and maintenance
  // -------------------------------------------------------------------------

  handleSessionDeleted(sessionID: string): void {
    const session = this.sessions.get(sessionID)
    if (!session) return
    if (session.activeTurn && !session.activeTurn.closed) {
      this.cancelTurn(session, "session deleted")
      this.finalizeCancelledTurn(session.activeTurn, "session deleted")
    }
    if (session.acpSessionId) this.acpToSession.delete(session.acpSessionId)
    this.sessions.delete(sessionID)
    void this.ctx.storage.remove(`${STORAGE_SESSION_PREFIX}${sessionID}`).catch(() => {})
  }

  handleSessionInterrupted(sessionID: string, reason: string): void {
    const session = this.sessions.get(sessionID)
    if (!session) return
    this.cancelTurn(session, reason)
  }

  handleTitleHook(input: any): void {
    try {
      if (input.result) return
      const derived = deriveTitleFromMessages(input.messages ?? [])
      if (derived) input.result = derived
    } catch {}
  }

  private async maybeDisposeIdleProcess(): Promise<void> {
    if (!this.proc || this.proc.isClosed) return
    const idleTimeout = this.options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS
    const now = Date.now()
    let lastActivity = 0
    for (const session of this.sessions.values()) {
      if (session.activeTurn && !session.activeTurn.closed) return
      if (session.lastUsedAt > lastActivity) lastActivity = session.lastUsedAt
    }
    if (now - lastActivity < idleTimeout) return
    await this.disposeProcess("idle")
  }

  private async disposeProcess(_reason: string): Promise<void> {
    const proc = this.proc
    this.proc = undefined
    this.procStarting = undefined
    this.clientSurface?.dispose()
    this.clientSurface = undefined
    if (!proc) return
    for (const session of this.sessions.values()) {
      if (session.attachedProc === proc) {
        session.attachedProc = undefined
        session.lastModelKey = undefined
      }
      // Idle sessions resume from storage, so they do not have to stay in memory.
      if (session.acpSessionId && (!session.activeTurn || session.activeTurn.closed)) {
        this.acpToSession.delete(session.acpSessionId)
        this.sessions.delete(session.sessionID)
      }
    }
    await proc.dispose()
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    if (this.idleTimer) clearInterval(this.idleTimer)
    if (this.sourceTimer) clearInterval(this.sourceTimer)
    for (const session of this.sessions.values()) {
      const turn = session.activeTurn
      if (turn && !turn.closed) {
        this.closeOpenBlocks(turn)
        this.emit(turn, {
          type: "finish",
          finishReason: { unified: "other", raw: "plugin_disposed" },
          usage: buildLanguageUsage(),
          providerMetadata: providerMetadata(),
        })
        this.closeTurn(turn)
      }
    }
    await this.disposeProcess("plugin disposed")
  }
}
