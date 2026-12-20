import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect, Stream } from "effect"
import { StreamEvent } from "@opencode/ai"
import {
  AcpProcess,
  resolveAgyBinary,
  type AcpContentBlock,
  type AcpPermissionOutcome,
  type AcpPermissionRequestParams,
  type AcpPromptResult,
  type AcpSessionUpdate,
} from "../src/acp.ts"
import { buildNativeUsage, recordProviderTurn, type NativeUsage } from "../src/usage.ts"
import { resolveTransport } from "../src/mode.ts"
import { resolveCatalogModelInfo, resolveModelMeta } from "../src/model-meta.ts"
import { getDirectManager } from "./direct.ts"

const PROVIDER_ID = "antigravity"
const DEFAULT_IDLE_TIMEOUT_MS = 15 * 60 * 1000
const CANCEL_FALLBACK_MS = 8_000
const SESSION_STORE = path.join(os.homedir(), ".config", "opencode", "antigravity-provider-sessions.json")
const PERMISSION_BRIDGE_FILE = path.join(
  os.homedir(),
  ".config",
  "opencode",
  `antigravity-permission-bridge-${process.pid}.json`,
)

type StreamEventValue = ReturnType<typeof StreamEvent.finish> | ReturnType<typeof StreamEvent.textDelta> | any

// ---------------------------------------------------------------------------
// Async queue to convert ACP notifications into an async generator
// ---------------------------------------------------------------------------

function createQueue<T>() {
  const values: T[] = []
  let done = false
  let failure: unknown
  let hasFailure = false
  let wake: (() => void) | undefined

  const notify = () => {
    const current = wake
    wake = undefined
    current?.()
  }

  return {
    push(value: T): void {
      if (done) return
      values.push(value)
      notify()
    },
    end(): void {
      if (done) return
      done = true
      notify()
    },
    fail(error: unknown): void {
      if (done) return
      failure = error
      hasFailure = true
      done = true
      notify()
    },
    async *[Symbol.asyncIterator](): AsyncGenerator<T> {
      while (true) {
        while (values.length > 0) yield values.shift()!
        if (hasFailure) throw failure
        if (done) return
        await new Promise<void>((resolve) => {
          wake = resolve
        })
      }
    },
  }
}

// ---------------------------------------------------------------------------
// Input utilities (native OpenCode requests)
// ---------------------------------------------------------------------------

function readHeader(request: any, name: string): string | undefined {
  const headers = request?.http?.headers
  if (!headers) return undefined
  if (typeof headers.get === "function") {
    const value = headers.get(name)
    return typeof value === "string" ? value : undefined
  }
  const target = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== target) continue
    if (typeof value === "string") return value
    if (Array.isArray(value) && typeof value[0] === "string") return value[0]
  }
  return undefined
}

function dataToBase64(data: unknown): string | undefined {
  if (typeof data === "string") {
    const match = /^data:[^;,]+;base64,(.*)$/s.exec(data)
    return match ? match[1] : data
  }
  if (data instanceof Uint8Array) return Buffer.from(data).toString("base64")
  if (data instanceof ArrayBuffer) return Buffer.from(new Uint8Array(data)).toString("base64")
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64")
  }
  return undefined
}

function messageText(message: any): string {
  const content = Array.isArray(message?.content)
    ? message.content
    : typeof message?.content === "string"
      ? [{ type: "text", text: message.content }]
      : []
  const parts: string[] = []
  for (const part of content) {
    if (part?.type === "text" && typeof part.text === "string" && part.text.trim()) parts.push(part.text.trim())
  }
  return parts.join("\n")
}

/**
 * Context text for when the ACP session is new (first turn with Antigravity
 * in an OpenCode session, switching from another provider, or a failed
 * `session/resume`): resends a plain-text summary of the previous history.
 */
export function buildHistoryHandoffText(messages: readonly any[]): string | undefined {
  let lastUserIndex = messages.length - 1
  while (lastUserIndex >= 0 && messages[lastUserIndex]?.role !== "user") lastUserIndex--
  if (lastUserIndex <= 0) return undefined

  const lines: string[] = []
  for (let i = 0; i < lastUserIndex; i++) {
    const message = messages[i]
    if (!message || (message.role !== "user" && message.role !== "assistant")) continue
    const text = messageText(message)
    if (!text) continue
    lines.push(`${message.role === "user" ? "User" : "Assistant"}: ${text}`)
  }
  if (lines.length === 0) return undefined

  return [
    "[Previous conversation history in OpenCode; text only, no tools or reasoning. Use it as context.]",
    ...lines,
  ].join("\n")
}

export function buildNativePromptBlocks(messages: readonly any[], historyText?: string): AcpContentBlock[] {
  const blocks: AcpContentBlock[] = []
  let index = messages.length - 1
  while (index >= 0 && messages[index]?.role !== "user") index--
  const message = index >= 0 ? messages[index] : undefined
  const content = Array.isArray(message?.content)
    ? message.content
    : typeof message?.content === "string"
      ? [{ type: "text", text: message.content }]
      : []

  for (const part of content) {
    if (!part || typeof part !== "object") continue
    if (part.type === "text" && typeof part.text === "string") {
      if (part.text.length > 0) blocks.push({ type: "text", text: part.text })
      continue
    }
    if (part.type === "media") {
      const source = part.media?.source ?? {}
      const mediaType = String(
        source.mediaType ?? part.media?.mediaType ?? part.mediaType ?? "application/octet-stream",
      )
      if (mediaType.startsWith("image/")) {
        const b64 = dataToBase64(source.data)
        if (b64) {
          blocks.push({ type: "image", data: b64, mimeType: mediaType })
          continue
        }
      }
      blocks.push({
        type: "text",
        text: `[Attached file: ${part.filename ?? part.media?.filename ?? "file"} (${mediaType})]`,
      })
    }
  }
  if (blocks.length === 0) blocks.push({ type: "text", text: "Continue." })
  if (historyText) {
    return [
      { type: "text", text: `${historyText}\n\n[Current user message]\n` },
      ...blocks,
    ]
  }
  return blocks
}

function defaultThoughtFromResult(result: any): string | undefined {
  const options = result?.configOptions
  if (!Array.isArray(options)) return undefined
  const thought = options.find((option: any) => option?.id === "thought_level")
  return typeof thought?.currentValue === "string" && thought.currentValue ? thought.currentValue : undefined
}

function extractCwd(request: any, fallback: string): string {
  const system = Array.isArray(request?.system) ? request.system : []
  for (const part of system) {
    const text = typeof part?.text === "string" ? part.text : ""
    const match = /Working directory:\s*([^\r\n]+)/.exec(text)
    if (match?.[1]) {
      const value = match[1].trim()
      if (value && fs.existsSync(value)) return value
    }
  }
  return fallback
}

export function extractSystemText(systemParts: unknown): string | undefined {
  if (!Array.isArray(systemParts)) return undefined
  const texts: string[] = []
  for (const part of systemParts) {
    const text = typeof (part as any)?.text === "string" ? (part as any).text.trim() : ""
    if (text) texts.push(text)
  }
  return texts.length > 0 ? texts.join("\n\n") : undefined
}

/**
 * OpenCode context/instructions injected as `systemPrompt.append` into the
 * ACP session (harness prompt, active agent, AGENTS.md/rules, etc.).
 */
export function buildOpenCodeContextText(systemParts: unknown): string | undefined {
  const text = extractSystemText(systemParts)
  if (!text) return undefined
  return [
    "# OpenCode context",
    "This context and instructions come from OpenCode (the harness running this session): its system prompt, active agent instructions, and project/user instructions such as AGENTS.md. Antigravity keeps its own system prompt and native agent tools; use your native Antigravity tools in the workspace and follow the project/user instructions below. If tool names below refer to OpenCode tools, use the equivalent native Antigravity tool instead.",
    text,
  ].join("\n\n")
}

export function buildOpenCodeContextUpdateText(contextText: string): string {
  return `# OpenCode context update\n\n${contextText}`
}

export function systemPromptMeta(append: string | undefined): Record<string, unknown> | undefined {
  return append ? { antigravity: { systemPrompt: { append } } } : undefined
}

function toolResultItemText(item: any): string {
  if (item === undefined || item === null) return ""
  if (typeof item === "string") return item
  if (typeof item !== "object") return String(item)
  if (item.type === "text" && typeof item.text === "string") return item.text
  if (item.type === "file") {
    const label = item.filename ?? item.name ?? item.uri ?? "file"
    return `[file ${label}${item.mime ? ` (${item.mime})` : ""}]`
  }
  if (item.type === "image" || item.type === "audio" || item.type === "video") return `[${item.type}]`
  return JSON.stringify(item)
}

function toolResultValueText(result: any): string {
  if (result === undefined || result === null) return ""
  if (typeof result === "string") return result
  if (typeof result !== "object") return String(result)
  const value = result.value
  if (result.type === "content" && Array.isArray(value)) {
    return value.map(toolResultItemText).filter(Boolean).join("\n")
  }
  if (result.type === "text" || result.type === "error") {
    if (typeof value === "string") return value
    if (value && typeof value === "object" && "value" in value) {
      return typeof value.value === "string" ? value.value : JSON.stringify(value.value)
    }
    return value === undefined ? "" : JSON.stringify(value)
  }
  if (Array.isArray(value)) return value.map(toolResultItemText).filter(Boolean).join("\n")
  if ("value" in result) return toolResultValueText(value)
  try {
    return JSON.stringify(result)
  } catch {
    return String(result)
  }
}

function messageContentText(message: any): string {
  const content = Array.isArray(message?.content)
    ? message.content
    : typeof message?.content === "string"
      ? [{ type: "text", text: message.content }]
      : []
  const chunks: string[] = []
  for (const part of content) {
    if (!part || typeof part !== "object") continue
    if (part.type === "text" && typeof part.text === "string") {
      if (part.text) chunks.push(part.text)
      continue
    }
    if (part.type === "tool-call") {
      const name = part.name ?? part.toolName ?? "tool"
      let input = ""
      try {
        input = JSON.stringify(part.input ?? part.args ?? {})
      } catch {
        input = String(part.input ?? part.args ?? "")
      }
      chunks.push(`[tool-call ${name}]\n${input}`)
      continue
    }
    if (part.type === "tool-result") {
      const name = part.name ?? part.toolName ?? "tool"
      chunks.push(`[tool-result ${name}]\n${toolResultValueText(part.result ?? part.output)}`)
      continue
    }
    if (part.type === "media") {
      chunks.push("[attached media file]")
      continue
    }
    if (part.type === "reasoning") continue
  }
  return chunks.join("\n")
}

/**
 * Flattens an OpenCode request (compaction/generate) into a single prompt for
 * an ephemeral ACP session; keeps the system instructions via `_meta`.
 */
export function buildOneShotPrompt(messages: readonly any[]): string {
  const sections: string[] = []
  for (const message of Array.isArray(messages) ? messages : []) {
    const role = String(message?.role ?? "user")
    const label =
      role === "assistant" ? "Assistant" : role === "tool" ? "Tool" : role === "system" ? "System" : "User"
    const text = messageContentText(message)
    if (text.trim()) sections.push(`### ${label}\n${text}`)
  }
  if (sections.length === 0) return "Continue."
  return [
    "The following is the OpenCode conversation/request to process. Follow the system instructions exactly. Do not call tools unless the instructions strictly require it.",
    sections.join("\n\n"),
  ].join("\n\n")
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

function toolResultText(update: AcpSessionUpdate): string {
  if (typeof update.rawOutput === "string") return update.rawOutput
  if (update.rawOutput !== undefined && update.rawOutput !== null) return JSON.stringify(update.rawOutput)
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
  return String(update.status ?? "completed")
}

function sanitizeToolName(raw: string): string {
  return `acp_${raw.replace(/[^a-zA-Z0-9_-]/g, "_") || "tool"}`
}

// ---------------------------------------------------------------------------
// Active turn: translates ACP updates into native StreamEvents
// ---------------------------------------------------------------------------

class NativeTurn {
  readonly sessionID: string
  readonly acpSessionId: string
  readonly queue = createQueue<StreamEventValue>()
  partSeq = 0
  openTextId?: string
  openReasoningId?: string
  readonly activeTools = new Map<string, string>()
  contextUsed?: number
  contextSize?: number
  turnUsageRaw?: unknown
  finished = false
  readonly controller: { cancelFallback?: ReturnType<typeof setTimeout> } = {}

  constructor(sessionID: string, acpSessionId: string) {
    this.sessionID = sessionID
    this.acpSessionId = acpSessionId
  }

  push(event: StreamEventValue): void {
    if (this.finished) return
    this.queue.push(event)
  }

  closeText(): void {
    if (!this.openTextId) return
    const id = this.openTextId
    this.openTextId = undefined
    this.push(StreamEvent.textEnd({ id }))
  }

  closeReasoning(): void {
    if (!this.openReasoningId) return
    const id = this.openReasoningId
    this.openReasoningId = undefined
    this.push(StreamEvent.reasoningEnd({ id }))
  }

  closeBlocks(): void {
    this.closeText()
    this.closeReasoning()
  }

  handleUpdate(update: AcpSessionUpdate): void {
    if (this.finished) return
    const kind = update.sessionUpdate
    if (kind === "usage_update") {
      if (typeof update.used === "number" && Number.isFinite(update.used) && update.used >= 0) {
        this.contextUsed = update.used
      }
      if (typeof update.size === "number" && Number.isFinite(update.size) && update.size > 0) {
        this.contextSize = update.size
      }
      const meta = (update as any)?._meta?.antigravity?.turnUsage ?? (update as any)?._meta?.["antigravity"]?.turnUsage
      if (meta !== undefined) this.turnUsageRaw = meta
      return
    }
    if (kind === "agent_thought_chunk") {
      const text = chunkText(update)
      if (!text) return
      this.closeText()
      if (!this.openReasoningId) {
        this.openReasoningId = `r_${++this.partSeq}`
        this.push(StreamEvent.reasoningStart({ id: this.openReasoningId }))
      }
      this.push(StreamEvent.reasoningDelta({ id: this.openReasoningId, text }))
      return
    }
    if (kind === "agent_message_chunk") {
      const text = chunkText(update)
      if (!text) return
      this.closeReasoning()
      if (!this.openTextId) {
        this.openTextId = `t_${++this.partSeq}`
        this.push(StreamEvent.textStart({ id: this.openTextId }))
      }
      this.push(StreamEvent.textDelta({ id: this.openTextId, text }))
      return
    }
    if (kind === "tool_call" || kind === "tool_call_update") {
      const callId = String(update.toolCallId ?? "")
      if (!callId) return
      const status = String(update.status ?? "")
      let name = this.activeTools.get(callId)
      if (name === undefined) {
        if (kind !== "tool_call") return
        this.closeBlocks()
        name = sanitizeToolName(String(update.name ?? update.kind ?? "tool"))
        this.activeTools.set(callId, name)
        const input = update.rawInput ?? update.args ?? {}
        this.push(StreamEvent.toolInputStart({ id: callId, name, providerExecuted: true }))
        this.push(StreamEvent.toolInputDelta({ id: callId, name, text: JSON.stringify(input ?? {}) }))
        this.push(StreamEvent.toolInputEnd({ id: callId, name }))
        this.push(StreamEvent.toolCall({ id: callId, name, input: input ?? {}, providerExecuted: true }))
      }
      if (status === "completed" || status === "failed" || status === "error" || status === "cancelled") {
        this.activeTools.delete(callId)
        const text = toolResultText(update)
        this.push(
          StreamEvent.toolResult({
            id: callId,
            name,
            result: status === "completed" ? { type: "text", value: text } : { type: "error", value: text },
            providerExecuted: true,
          }),
        )
      }
    }
  }

  finish(rawReason: string | undefined, rawUsage: AcpPromptResult["usage"] | undefined, forcedReason?: string): void {
    if (this.finished) return
    this.closeBlocks()
    for (const [id, name] of this.activeTools) {
      this.push(
        StreamEvent.toolResult({
          id,
          name,
          result: { type: "error", value: "ACP did not report a final status for this tool." },
          providerExecuted: true,
        }),
      )
    }
    this.activeTools.clear()
    const reason =
      forcedReason ??
      (rawReason === "max_tokens" || rawReason === "max_turn_requests"
        ? "length"
        : rawReason === "refusal"
          ? "content-filter"
          : rawReason === "cancelled" || rawReason === "canceled"
            ? "unknown"
            : "stop")
    const usage: NativeUsage = buildNativeUsage(rawUsage, this.contextUsed)
    this.push(StreamEvent.finish({ reason: reason as any, raw: rawReason, usage: usage as any }))
    this.finished = true
    this.queue.end()
  }

  errorText(message: string, rawReason: string): void {
    if (this.finished) return
    this.closeReasoning()
    if (!this.openTextId) {
      this.openTextId = `t_${++this.partSeq}`
      this.push(StreamEvent.textStart({ id: this.openTextId }))
    }
    this.push(StreamEvent.textDelta({ id: this.openTextId, text: message }))
    this.closeText()
    this.push(StreamEvent.finish({ reason: "stop", raw: rawReason, usage: buildNativeUsage() as any }))
    this.finished = true
    this.queue.end()
  }

  fail(error: unknown): void {
    if (this.finished) return
    this.finished = true
    this.queue.fail(error)
  }
}

// ---------------------------------------------------------------------------
// Manager: shared agy acp process + sessions per OpenCode session
// ---------------------------------------------------------------------------

interface ProviderSession {
  readonly sessionID: string
  acpSessionId?: string
  attachedProc?: AcpProcess
  lastModelKey?: string
  lastAppendedContext?: string
  lastMode?: string
  agent: string
  lastUsedAt: number
  activeTurn?: NativeTurn
  defaultThought?: string
  oneShot?: boolean
}

interface BridgeInfo {
  port: number
  token: string
}

class AntigravityNativeManager {
  private readonly binary: string
  private proc?: AcpProcess
  private procStarting?: Promise<AcpProcess>
  private readonly sessions = new Map<string, ProviderSession>()
  private readonly acpToSession = new Map<string, string>()
  private readonly storedSessions = new Map<string, string>()
  private loadedStore = false
  private idleTimer?: ReturnType<typeof setInterval>
  private lastActivityAt = Date.now()
  private autoApprove = true
  private injectContext = true
  private idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS
  private bridgeCache?: { info: BridgeInfo; at: number }

  constructor() {
    this.binary = resolveAgyBinary()
    this.idleTimer = setInterval(() => {
      void this.maybeDisposeIdle()
    }, 60_000)
    this.idleTimer.unref?.()
  }

  configure(settings: Record<string, unknown> | undefined): void {
    if (!settings) return
    if (typeof settings.autoApprovePermissions === "boolean") this.autoApprove = settings.autoApprovePermissions
    if (typeof settings.injectOpenCodeContext === "boolean") this.injectContext = settings.injectOpenCodeContext
    if (typeof settings.idleTimeoutMs === "number" && Number.isFinite(settings.idleTimeoutMs)) {
      this.idleTimeoutMs = Math.max(30_000, settings.idleTimeoutMs)
    }
  }

  private loadStore(): void {
    if (this.loadedStore) return
    this.loadedStore = true
    try {
      const raw = JSON.parse(fs.readFileSync(SESSION_STORE, "utf8"))
      if (raw && typeof raw === "object") {
        for (const [key, value] of Object.entries(raw)) {
          if (typeof value === "string" && value) this.storedSessions.set(key, value)
        }
      }
    } catch {}
  }

  private persistStore(): void {
    try {
      fs.mkdirSync(path.dirname(SESSION_STORE), { recursive: true })
      fs.writeFileSync(SESSION_STORE, JSON.stringify(Object.fromEntries(this.storedSessions), null, 2))
    } catch {}
  }

  private getSession(sessionID: string, agent: string): ProviderSession {
    let session = this.sessions.get(sessionID)
    if (!session) {
      session = { sessionID, agent, lastUsedAt: Date.now() }
      this.sessions.set(sessionID, session)
    }
    if (agent) session.agent = agent
    session.lastUsedAt = Date.now()
    return session
  }

  private async ensureProcess(spawnCwd: string): Promise<AcpProcess> {
    if (this.proc && !this.proc.isClosed) return this.proc
    if (this.procStarting) return await this.procStarting
    const starting = (async () => {
      const cwd = fs.existsSync(spawnCwd) ? spawnCwd : os.homedir()
      const proc = new AcpProcess({
        cwd,
        binary: this.binary,
        onUpdate: (acpSessionId, update) => this.handleUpdate(acpSessionId, update),
        onPermission: (params) => this.handlePermission(params),
        onExit: (code, signal, tail) => this.handleProcExit(proc, code, signal, tail),
        onLog: () => {},
      })
      try {
        await proc.initialize()
        await proc.authenticate("oauth-personal")
        this.proc = proc
        this.procStarting = undefined
        return proc
      } catch (error) {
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

  private handleProcExit(proc: AcpProcess, code: number | null, signal: NodeJS.Signals | null, tail: string): void {
    if (this.proc !== proc) return
    this.proc = undefined
    this.procStarting = undefined
    const lastLine = tail.split("\n").filter(Boolean).at(-1)
    const message = `agy acp exited (code=${code}, signal=${signal})${lastLine ? `: ${lastLine}` : ""}`
    for (const session of this.sessions.values()) {
      if (session.attachedProc === proc) {
        session.attachedProc = undefined
        session.lastModelKey = undefined
        session.lastMode = undefined
      }
      const turn = session.activeTurn
      if (turn && !turn.finished) {
        if (turn.controller.cancelFallback) clearTimeout(turn.controller.cancelFallback)
        turn.fail(new Error(message))
        session.activeTurn = undefined
      }
    }
  }

  private async ensureAcpSession(
    session: ProviderSession,
    proc: AcpProcess,
    cwd: string,
    contextText?: string,
  ): Promise<{ readonly acpSessionId: string; readonly fresh: boolean; readonly defaultThought?: string }> {
    if (session.attachedProc === proc && session.acpSessionId) {
      return { acpSessionId: session.acpSessionId, fresh: false, defaultThought: session.defaultThought }
    }
    this.loadStore()
    const storedId = session.acpSessionId ?? this.storedSessions.get(session.sessionID)
    const meta = systemPromptMeta(contextText)
    let result: any
    if (storedId) {
      try {
        result = await proc.resumeSession(storedId, cwd, [], meta)
      } catch {
        result = undefined
      }
    }
    const fresh = !result?.sessionId
    if (fresh) result = await proc.newSession(cwd, [], meta)
    const acpSessionId = String(result?.sessionId ?? "")
    if (!acpSessionId) throw new Error("agy acp did not return a sessionId")
    session.acpSessionId = acpSessionId
    session.attachedProc = proc
    session.lastModelKey = undefined
    session.lastMode =
      typeof result?.modes?.currentModeId === "string" ? result.modes.currentModeId : undefined
    session.lastAppendedContext = contextText
    session.defaultThought = defaultThoughtFromResult(result) ?? session.defaultThought
    this.acpToSession.set(acpSessionId, session.sessionID)
    this.storedSessions.set(session.sessionID, acpSessionId)
    this.persistStore()
    return { acpSessionId, fresh, defaultThought: session.defaultThought }
  }

  private async applyAgentMode(
    proc: AcpProcess,
    session: ProviderSession,
    acpSessionId: string,
    agent: string,
  ): Promise<string> {
    const desired = agent === "plan" ? "plan" : "default"
    if (session.lastMode === desired) return desired
    try {
      await proc.setMode(acpSessionId, desired)
      session.lastMode = desired
      return desired
    } catch {
      try {
        await proc.setConfigOption(acpSessionId, "mode", desired)
        session.lastMode = desired
        return desired
      } catch {
        return session.lastMode ?? "default"
      }
    }
  }

  private recordTurnStats(args: {
    readonly session: ProviderSession
    readonly acpSessionId: string
    readonly modelID: string
    readonly agent: string
    readonly mode: string
    readonly kind: string
    readonly variant?: string
    readonly turn: NativeTurn
    readonly rawUsage?: AcpPromptResult["usage"]
  }): void {
    const usage = buildNativeUsage(args.rawUsage, args.turn.contextUsed)
    const contextUsed = args.turn.contextUsed
    const contextSize = args.turn.contextSize
    let rawUsageJson: string | undefined
    let turnUsageJson: string | undefined
    try {
      if (args.rawUsage !== undefined) rawUsageJson = JSON.stringify(args.rawUsage)
    } catch {}
    try {
      if (args.turn.turnUsageRaw !== undefined) turnUsageJson = JSON.stringify(args.turn.turnUsageRaw)
    } catch {}
    recordProviderTurn({
      sessionID: args.session.sessionID,
      ...(args.acpSessionId ? { acpSessionId: args.acpSessionId } : {}),
      updatedAt: Date.now(),
      kind: args.kind,
      agent: args.agent,
      mode: args.mode,
      transport: "acp",
      modelID: args.modelID,
      ...(args.variant ? { variant: args.variant } : {}),
      ...(contextUsed !== undefined ? { contextUsed } : {}),
      ...(contextSize !== undefined ? { contextSize } : {}),
      ...(usage.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
      ...(usage.nonCachedInputTokens !== undefined ? { nonCachedInputTokens: usage.nonCachedInputTokens } : {}),
      ...(usage.cacheReadInputTokens !== undefined ? { cacheReadInputTokens: usage.cacheReadInputTokens } : {}),
      ...(usage.cacheWriteInputTokens !== undefined ? { cacheWriteInputTokens: usage.cacheWriteInputTokens } : {}),
      ...(usage.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}),
      ...(usage.reasoningTokens !== undefined ? { reasoningTokens: usage.reasoningTokens } : {}),
      ...(usage.totalTokens !== undefined ? { totalTokens: usage.totalTokens } : {}),
      ...(rawUsageJson !== undefined ? { rawUsageJson } : {}),
      ...(turnUsageJson !== undefined ? { turnUsageJson } : {}),
    })
  }

  private handleUpdate(acpSessionId: string, update: AcpSessionUpdate): void {
    const sessionID = this.acpToSession.get(acpSessionId)
    const session = sessionID ? this.sessions.get(sessionID) : undefined
    if (!session) return
    session.lastUsedAt = Date.now()
    this.lastActivityAt = Date.now()
    const turn = session.activeTurn
    if (turn && turn.acpSessionId === acpSessionId) turn.handleUpdate(update)
  }

  private readBridgeInfo(): BridgeInfo | undefined {
    const now = Date.now()
    if (this.bridgeCache && now - this.bridgeCache.at < 2000) return this.bridgeCache.info
    try {
      const raw = JSON.parse(fs.readFileSync(PERMISSION_BRIDGE_FILE, "utf8"))
      const info: BridgeInfo = { port: Number(raw.port), token: String(raw.token ?? "") }
      if (Number.isInteger(info.port) && info.port > 0 && info.token) {
        this.bridgeCache = { info, at: now }
        return info
      }
    } catch {}
    this.bridgeCache = { info: undefined as any, at: now }
    return undefined
  }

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
    if (session?.oneShot) return deny()
    const bridge = this.readBridgeInfo()
    if (bridge && session) {
      try {
        const response = await fetch(`http://127.0.0.1:${bridge.port}/permission`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${bridge.token}`,
          },
          body: JSON.stringify({
            sessionID: session.sessionID,
            agent: session.agent || "build",
            toolCall: params.toolCall,
            options,
          }),
          signal: AbortSignal.timeout(10 * 60 * 1000),
        })
        if (response.ok) {
          const data = (await response.json()) as { allow?: boolean; outcome?: AcpPermissionOutcome }
          if (data.outcome && typeof data.outcome.outcome === "string") return data.outcome
          if (data.allow === true) return allow()
          return deny()
        }
      } catch {}
    }
    if (session?.agent === "plan") return deny()
    if (this.autoApprove) return allow()
    return deny()
  }

  private cancelTurn(session: ProviderSession, reason: string): void {
    const turn = session.activeTurn
    if (!turn || turn.finished) return
    const proc = this.proc
    if (proc && !proc.isClosed) proc.cancel(turn.acpSessionId)
    if (!turn.controller.cancelFallback) {
      turn.controller.cancelFallback = setTimeout(() => {
        if (turn.finished) return
        turn.errorText(`Antigravity cancelled the turn (${reason}).`, "cancelled")
        if (session.activeTurn === turn) session.activeTurn = undefined
      }, CANCEL_FALLBACK_MS)
      turn.controller.cancelFallback.unref?.()
    }
  }

  async *stream(args: {
    readonly modelID: string
    readonly variant?: string
    readonly defaultVariant?: string
    readonly request: any
    readonly options: any
  }): AsyncGenerator<StreamEventValue> {
    const { modelID, request, options } = args
    const sessionID = readHeader(request, "x-opencode-session-id") ?? String(request?.affinity ?? "default")
    const agent = readHeader(request, "x-opencode-agent") ?? readHeader(request, "x-antigravity-agent") ?? "build"
    const kind =
      readHeader(request, "x-opencode-kind") ?? readHeader(request, "x-antigravity-kind") ?? "primary"
    const cwd = extractCwd(request, process.cwd())
    const variant = args.variant ?? args.defaultVariant

    if (options?.signal?.aborted) {
      yield StreamEvent.finish({ reason: "unknown", raw: "cancelled", usage: buildNativeUsage() as any })
      return
    }

    if (kind !== "primary") {
      yield* this.streamOneShot({ sessionID, agent, cwd, variant, defaultVariant: args.defaultVariant, modelID, request, options, kind })
      return
    }

    const session = this.getSession(sessionID, agent)
    this.lastActivityAt = Date.now()

    if (session.activeTurn && !session.activeTurn.finished) {
      this.cancelTurn(session, "Superseded by new prompt")
      const started = Date.now()
      while (session.activeTurn && !session.activeTurn.finished && Date.now() - started < 3000) {
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    }

    const messages = request?.messages ?? []
    let proc: AcpProcess | undefined
    let acpSessionId: string | undefined
    let turn: NativeTurn | undefined

    try {
      proc = await this.ensureProcess(cwd)
      const contextText = this.injectContext ? buildOpenCodeContextText(request?.system) : undefined
      const ensured = await this.ensureAcpSession(session, proc, cwd, contextText)
      acpSessionId = ensured.acpSessionId
      if (options?.signal?.aborted) {
        yield StreamEvent.finish({ reason: "unknown", raw: "cancelled", usage: buildNativeUsage() as any })
        return
      }

      const historyText = ensured.fresh ? buildHistoryHandoffText(messages) : undefined
      const blocks = buildNativePromptBlocks(messages, historyText)
      if (contextText && session.lastAppendedContext !== contextText) {
        blocks.push({ type: "text", text: buildOpenCodeContextUpdateText(contextText) })
        session.lastAppendedContext = contextText
      }
      const mode = await this.applyAgentMode(proc, session, acpSessionId, agent)

      const orchestrator = /orchestrator/i.test(modelID)
      const effectiveVariant = orchestrator ? undefined : (variant ?? ensured.defaultThought)
      const modelKey = `${modelID}#${effectiveVariant ?? ""}`
      if (session.lastModelKey !== modelKey) {
        await proc.setConfigOption(acpSessionId, "model", modelID)
        if (effectiveVariant) {
          try {
            await proc.setConfigOption(acpSessionId, "thought_level", effectiveVariant)
          } catch {}
        }
        session.lastModelKey = modelKey
      }

      const activeTurn = new NativeTurn(sessionID, acpSessionId)
      session.activeTurn = activeTurn
      turn = activeTurn

      const onAbort = () => this.cancelTurn(session, "aborted by client")
      if (options?.signal) options.signal.addEventListener("abort", onAbort, { once: true })
      const cleanup = () => options?.signal?.removeEventListener("abort", onAbort)

      const promptPromise = proc.prompt(acpSessionId, blocks)
      promptPromise
        .then((result) => {
          if (activeTurn.finished) return
          if (activeTurn.controller.cancelFallback) {
            clearTimeout(activeTurn.controller.cancelFallback)
            activeTurn.controller.cancelFallback = undefined
          }
          cleanup()
          activeTurn.finish(result?.stopReason, result?.usage)
          this.recordTurnStats({
            session,
            acpSessionId: activeTurn.acpSessionId,
            modelID,
            agent,
            mode,
            kind,
            ...(effectiveVariant ? { variant: effectiveVariant } : {}),
            turn: activeTurn,
            rawUsage: result?.usage,
          })
          if (session.activeTurn === activeTurn) session.activeTurn = undefined
          session.lastUsedAt = Date.now()
          this.lastActivityAt = Date.now()
        })
        .catch((error) => {
          if (activeTurn.finished) return
          if (activeTurn.controller.cancelFallback) {
            clearTimeout(activeTurn.controller.cancelFallback)
            activeTurn.controller.cancelFallback = undefined
          }
          cleanup()
          const err = error instanceof Error ? error : new Error(String(error))
          const message = err.message || String(err)
          const quotaOrAuth =
            /RESOURCE_EXHAUSTED|quota|rate.?limit|\(code 429\)|\(code 403\)|PERMISSION_DENIED|exceeded your current quota|429\b/i.test(
              message,
            )
          if (quotaOrAuth) {
            activeTurn.errorText(
              `Antigravity could not complete the turn (quota, rate limit, or authentication):\n${message}`,
              "antigravity_quota_or_auth",
            )
          } else {
            activeTurn.fail(err)
          }
          if (session.activeTurn === activeTurn) session.activeTurn = undefined
          session.lastUsedAt = Date.now()
          this.lastActivityAt = Date.now()
        })

      for await (const event of activeTurn.queue) {
        yield event
      }
      cleanup()
    } catch (error) {
      if (turn && !turn.finished) {
        turn.fail(error)
        for await (const event of turn.queue) yield event
      } else {
        throw error
      }
    } finally {
      if (session.activeTurn === turn) session.activeTurn = undefined
    }
  }

  /**
   * Auxiliary OpenCode requests (compaction, generate, fallback title): run in
   * an ephemeral ACP session with OpenCode's system prompt and the flattened
   * transcript, without touching the main ACP session.
   */
  private async *streamOneShot(args: {
    readonly sessionID: string
    readonly agent: string
    readonly cwd: string
    readonly modelID: string
    readonly variant?: string
    readonly defaultVariant?: string
    readonly request: any
    readonly options: any
    readonly kind: string
  }): AsyncGenerator<StreamEventValue> {
    const { sessionID, agent, cwd, modelID, request, options, kind } = args
    const tempKey = `${sessionID}::oneshot::${kind}::${Date.now()}::${Math.random().toString(36).slice(2, 8)}`
    const tempSession: ProviderSession = {
      sessionID: tempKey,
      agent,
      lastUsedAt: Date.now(),
      oneShot: true,
    }
    let proc: AcpProcess | undefined
    let acpSessionId: string | undefined
    let turn: NativeTurn | undefined
    const cleanup = async () => {
      if (this.sessions.get(tempKey) === tempSession) this.sessions.delete(tempKey)
      if (acpSessionId) {
        if (this.acpToSession.get(acpSessionId) === tempKey) this.acpToSession.delete(acpSessionId)
        if (proc && !proc.isClosed) {
          try {
            await proc.closeSession(acpSessionId)
          } catch {}
        }
      }
    }
    try {
      proc = await this.ensureProcess(cwd)
      const systemText = extractSystemText(request?.system)
      const meta = systemPromptMeta(systemText)
      const result = await proc.newSession(cwd, [], meta)
      acpSessionId = String(result?.sessionId ?? "")
      if (!acpSessionId) throw new Error("agy acp did not return a sessionId")
      tempSession.acpSessionId = acpSessionId
      tempSession.attachedProc = proc
      tempSession.lastMode =
        typeof result?.modes?.currentModeId === "string" ? result.modes.currentModeId : undefined
      this.sessions.set(tempKey, tempSession)
      this.acpToSession.set(acpSessionId, tempKey)

      const orchestrator = /orchestrator/i.test(modelID)
      const effectiveVariant = orchestrator
        ? undefined
        : (args.variant ?? args.defaultVariant ?? defaultThoughtFromResult(result))
      try {
        await proc.setConfigOption(acpSessionId, "model", modelID)
      } catch {}
      if (effectiveVariant) {
        try {
          await proc.setConfigOption(acpSessionId, "thought_level", effectiveVariant)
        } catch {}
      }

      const promptText = buildOneShotPrompt(request?.messages ?? [])
      const blocks: AcpContentBlock[] = [{ type: "text", text: promptText }]
      const activeTurn = new NativeTurn(tempKey, acpSessionId)
      tempSession.activeTurn = activeTurn
      turn = activeTurn
      const targetSessionId = acpSessionId
      const onAbort = () => this.cancelTurn(tempSession, "aborted by client")
      if (options?.signal) {
        const signal = options.signal as AbortSignal
        if (signal.aborted) onAbort()
        else signal.addEventListener("abort", onAbort, { once: true })
      }
      const removeAbort = () => options?.signal?.removeEventListener?.("abort", onAbort)
      const promptPromise = proc.prompt(targetSessionId, blocks)
      promptPromise
        .then((result2) => {
          if (activeTurn.finished) return
          if (activeTurn.controller.cancelFallback) {
            clearTimeout(activeTurn.controller.cancelFallback)
            activeTurn.controller.cancelFallback = undefined
          }
          removeAbort()
          activeTurn.finish(result2?.stopReason, result2?.usage)
          if (tempSession.activeTurn === activeTurn) tempSession.activeTurn = undefined
        })
        .catch((error) => {
          if (activeTurn.finished) return
          if (activeTurn.controller.cancelFallback) {
            clearTimeout(activeTurn.controller.cancelFallback)
            activeTurn.controller.cancelFallback = undefined
          }
          removeAbort()
          const err = error instanceof Error ? error : new Error(String(error))
          const message = err.message || String(err)
          const quotaOrAuth =
            /RESOURCE_EXHAUSTED|quota|rate.?limit|\(code 429\)|\(code 403\)|PERMISSION_DENIED|exceeded your current quota|429\b/i.test(
              message,
            )
          if (quotaOrAuth) {
            activeTurn.errorText(
              `Antigravity could not complete the request (quota, rate limit, or authentication):\n${message}`,
              "antigravity_quota_or_auth",
            )
          } else {
            activeTurn.fail(err)
          }
          if (tempSession.activeTurn === activeTurn) tempSession.activeTurn = undefined
        })

      for await (const event of activeTurn.queue) {
        yield event
      }
      removeAbort()
    } catch (error) {
      if (turn && !turn.finished) {
        turn.fail(error)
        for await (const event of turn.queue) yield event
      } else {
        throw error
      }
    } finally {
      if (tempSession.activeTurn === turn) tempSession.activeTurn = undefined
      await cleanup()
    }
  }

  private async maybeDisposeIdle(): Promise<void> {
    if (!this.proc || this.proc.isClosed) return
    for (const session of this.sessions.values()) {
      if (session.activeTurn && !session.activeTurn.finished) return
    }
    if (Date.now() - this.lastActivityAt < this.idleTimeoutMs) return
    const proc = this.proc
    this.proc = undefined
    this.procStarting = undefined
    for (const session of this.sessions.values()) {
      if (session.attachedProc === proc) {
        session.attachedProc = undefined
        session.lastModelKey = undefined
        session.lastMode = undefined
      }
    }
    await proc.dispose()
  }
}

let manager: AntigravityNativeManager | undefined
function getManager(): AntigravityNativeManager {
  if (!manager) manager = new AntigravityNativeManager()
  return manager
}

// ---------------------------------------------------------------------------
// OpenCode native package contract: model(modelID, settings)
// ---------------------------------------------------------------------------

export function model(modelID: string, settings: Record<string, unknown> = {}) {
  const instance = getManager()
  instance.configure(settings)
  const variant =
    typeof settings.reasoningEffort === "string" && settings.reasoningEffort ? settings.reasoningEffort : undefined
  const defaultVariant =
    typeof settings.defaultVariant === "string" && settings.defaultVariant ? settings.defaultVariant : undefined
  const cwdOverride = typeof settings.cwd === "string" && settings.cwd ? settings.cwd : undefined

  // OpenCode 2.6+ expects provider-package APIs to carry `run` (the Api.Custom shape).
  // Building the record directly keeps the raw request contract ATool used with 2.5.x,
  // instead of routing through the newer Api.make request normalization.
  const api: any = {
    name: PROVIDER_ID,
    kind: "language",
    metadataKey: "antigravity",
    compact: undefined,
    baseURL: "https://antigravity.local",
    run(request: any, _runtime: any, _options: any) {
      return Stream.unwrap(
        Effect.gen(function* () {
          const controller = yield* Effect.acquireRelease(
            Effect.sync(() => new AbortController()),
            (current) => Effect.sync(() => current.abort()),
          )
          const effectiveRequest = cwdOverride
            ? {
                ...request,
                system: [{ type: "text", text: `Working directory: ${cwdOverride}` }, ...(request?.system ?? [])],
              }
            : request
          const transport = resolveTransport(settings.transport)
          const events =
            transport === "direct"
              ? getDirectManager().stream({
                  modelID,
                  variant,
                  defaultVariant,
                  request: effectiveRequest,
                  options: { signal: controller.signal },
                  modelInfo: resolveCatalogModelInfo(modelID),
                })
              : instance.stream({
                  modelID,
                  variant,
                  defaultVariant,
                  request: effectiveRequest,
                  options: { signal: controller.signal },
                })
          return Stream.fromAsyncIterable(
            events,
            (error) => (error instanceof Error ? error : new Error(String(error))),
          )
        }),
      )
    },
    with(patch: Record<string, unknown>) {
      return { ...api, ...patch }
    },
  }

  const modelInfo = resolveCatalogModelInfo(modelID)
  const meta = resolveModelMeta(modelID, { modelInfo })
  return {
    kind: "language",
    id: modelID,
    provider: PROVIDER_ID,
    auth: { type: "none" as const },
    api,
    options: undefined,
    capabilities: {
      tools: { supported: true, choice: ["auto", "none", "required", "tool"] as const },
      reasoning: { supported: true },
      cache: { implicit: true as const, affinity: true as const },
      temperature: true,
    },
    limits: { context: meta.context, output: meta.output },
    modalities: { input: [...meta.inputModalities], output: [...meta.outputModalities] },
  }
}
export { getDirectManager } from "./direct.ts"
