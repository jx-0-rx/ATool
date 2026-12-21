import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

export type AntigravityStoreId = "antigravity-cli" | "antigravity"

export interface AntigravityStoreRoots {
  readonly "antigravity-cli"?: string
  readonly "antigravity"?: string
}

export interface AntigravitySessionSummary {
  readonly id: string
  readonly title: string
  readonly preview: string
  readonly stepCount: number
  readonly updatedAt: number
  readonly workspaceUris: readonly string[]
  readonly workspacePaths: readonly string[]
  readonly appDataDir: string
  readonly store: AntigravityStoreId
  readonly parentConversationId?: string
  readonly dbPath: string
}

export interface AntigravityStepRow {
  readonly idx: number
  readonly stepType: number
  readonly status: number
  readonly payload: Buffer
}

export interface OpenCodeModelRef {
  readonly id: string
  readonly providerID: string
  readonly variant?: string
}

export interface OpenCodeImportMessage {
  readonly id: string
  readonly time: Record<string, number>
  readonly type: string
  readonly [key: string]: unknown
}

export interface OpenCodeSessionImportPayload {
  readonly info: {
    readonly id: string
    readonly projectID: string
    readonly agent: string
    readonly model: OpenCodeModelRef
    readonly cost: number
    readonly tokens: {
      readonly input: number
      readonly output: number
      readonly reasoning: number
      readonly cache: { readonly read: number; readonly write: number }
    }
    readonly outcome: "succeeded"
    readonly time: { readonly created: number; readonly updated: number; readonly idle: number }
    readonly title: string
    readonly metadata: Record<string, unknown>
    readonly location: { readonly directory: string }
  }
  readonly messages: readonly OpenCodeImportMessage[]
  readonly location: { readonly directory: string }
}

export interface AntigravityImportReport {
  readonly sourceSteps: number
  readonly userMessages: number
  readonly assistantMessages: number
  readonly toolCalls: number
  readonly toolResults: number
  readonly skippedSteps: number
  readonly skippedUnknownTypes: Readonly<Record<string, number>>
  readonly missingToolResults: number
  readonly orphanToolResults: number
  readonly warnings: readonly string[]
}

export interface AntigravityImportBuildResult {
  readonly payload: OpenCodeSessionImportPayload
  readonly report: AntigravityImportReport
}

export interface ListAntigravitySessionsOptions {
  readonly roots?: AntigravityStoreRoots
  readonly homeDir?: string
}

export interface BuildSessionImportOptions {
  readonly projectID: string
  readonly directory: string
  readonly model?: OpenCodeModelRef
  readonly agent?: string
  readonly sessionID?: string
  readonly now?: number
}

interface SqliteStatement {
  all(...params: unknown[]): unknown[]
}

interface SqliteDatabase {
  prepare(sql: string): SqliteStatement
  close(): void
}

interface ProtoField {
  readonly field: number
  readonly wire: number
  readonly value?: bigint
  readonly data?: Buffer
}

interface DecodedToolCall {
  readonly id: string
  readonly name: string
  readonly input: Record<string, unknown>
}

interface DecodedModelStep {
  readonly reasoning: readonly string[]
  readonly texts: readonly string[]
  readonly tools: readonly DecodedToolCall[]
}

interface ToolCallPartState {
  status: "running" | "completed"
  input: Record<string, unknown>
  metadata?: Record<string, unknown>
  content?: readonly [{ readonly type: "text"; readonly text: string }, ...Array<{ readonly type: "text"; readonly text: string }>]
}

interface ToolCallPart {
  type: "tool"
  id: string
  name: string
  executed: boolean
  state: ToolCallPartState
  time: { created: number; ran?: number; completed?: number }
}

const DEFAULT_IMPORT_MODEL: OpenCodeModelRef = { id: "gemini-4-neon", providerID: "antigravity" }
const APP_DATA_DIRS: readonly AntigravityStoreId[] = ["antigravity-cli", "antigravity"]
const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function defaultRoots(homeDir = os.homedir()): Record<AntigravityStoreId, string> {
  return {
    "antigravity-cli": path.join(homeDir, ".gemini", "antigravity-cli"),
    antigravity: path.join(homeDir, ".gemini", "antigravity"),
  }
}

function resolveRoots(options?: ListAntigravitySessionsOptions): Record<AntigravityStoreId, string> {
  const defaults = defaultRoots(options?.homeDir)
  return {
    "antigravity-cli": options?.roots?.["antigravity-cli"] ?? defaults["antigravity-cli"],
    antigravity: options?.roots?.antigravity ?? defaults.antigravity,
  }
}

export function resolveAntigravityStoreRoots(
  options?: ListAntigravitySessionsOptions,
): Record<AntigravityStoreId, string> {
  return resolveRoots(options)
}

async function openSqliteReadOnly(file: string): Promise<SqliteDatabase> {
  let sqlite: any
  try {
    sqlite = await import("node:sqlite")
  } catch (error) {
    throw new Error(
      `Reading Antigravity sessions requires the node:sqlite runtime available in OpenCode 2.6.x (${error instanceof Error ? error.message : String(error)}).`,
    )
  }
  return new sqlite.DatabaseSync(file, { readOnly: true }) as SqliteDatabase
}

function parseTimestamp(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value < 1e12 ? Math.round(value * 1000) : Math.round(value)
  }
  if (typeof value !== "string" || !value.trim()) return undefined
  const trimmed = value.trim()
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:/.test(trimmed) ? trimmed.replace(" ", "T") : trimmed
  const parsed = Date.parse(normalized)
  if (Number.isFinite(parsed)) return parsed
  const numeric = Number(trimmed)
  if (Number.isFinite(numeric)) return numeric < 1e12 ? Math.round(numeric * 1000) : Math.round(numeric)
  return undefined
}

function parseWorkspaceUris(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
  if (typeof value !== "string" || !value.trim()) return []
  try {
    const parsed = JSON.parse(value)
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    }
  } catch {
    // Fall back to a single URI value.
  }
  return [value.trim()].filter(Boolean)
}

function fileUriToPath(uri: string): string | undefined {
  if (!/^file:/i.test(uri)) return undefined
  try {
    return fileURLToPath(uri)
  } catch {
    try {
      const url = new URL(uri)
      let pathname = decodeURIComponent(url.pathname)
      if (process.platform === "win32") {
        if (/^\/[A-Za-z]:/.test(pathname)) pathname = pathname.slice(1)
        return pathname.replace(/\//g, "\\")
      }
      return pathname
    } catch {
      return undefined
    }
  }
}

function normalizeSummaryRow(raw: unknown, store: AntigravityStoreId, storeDir: string): AntigravitySessionSummary | undefined {
  if (!isRecord(raw)) return undefined
  const id = String(raw.conversation_id ?? "").trim()
  if (!/^[A-Za-z0-9._-]+$/.test(id)) return undefined
  const appDataDir = String(raw.app_data_dir ?? store).trim() || store
  const workspaceUris = parseWorkspaceUris(raw.workspace_uris)
  const workspacePaths = workspaceUris
    .map((uri) => fileUriToPath(uri))
    .filter((value): value is string => Boolean(value))
  const updatedAt = parseTimestamp(raw.last_modified_time) ?? 0
  return {
    id,
    title: String(raw.title ?? "").trim(),
    preview: String(raw.preview ?? "").trim(),
    stepCount: Number.isFinite(Number(raw.step_count)) ? Number(raw.step_count) : 0,
    updatedAt,
    workspaceUris,
    workspacePaths,
    appDataDir,
    store,
    ...(typeof raw.parent_conversation_id === "string" && raw.parent_conversation_id.trim()
      ? { parentConversationId: raw.parent_conversation_id.trim() }
      : {}),
    dbPath: path.join(storeDir, "conversations", `${id}.db`),
  }
}

async function readStoreSummaries(store: AntigravityStoreId, storeDir: string): Promise<AntigravitySessionSummary[]> {
  const summaryDb = path.join(storeDir, "conversation_summaries.db")
  if (!fs.existsSync(summaryDb)) return []
  let db: SqliteDatabase | undefined
  try {
    db = await openSqliteReadOnly(summaryDb)
    const rows = db.prepare("SELECT * FROM conversation_summaries").all()
    const conversationsDir = path.join(storeDir, "conversations")
    let available: Set<string>
    try {
      available = new Set(fs.readdirSync(conversationsDir))
    } catch {
      available = new Set()
    }
    const summaries: AntigravitySessionSummary[] = []
    for (const row of rows) {
      const summary = normalizeSummaryRow(row, store, storeDir)
      if (!summary) continue
      if (!available.has(`${summary.id}.db`)) continue
      summaries.push(summary)
    }
    return summaries
  } catch {
    return []
  } finally {
    try {
      db?.close()
    } catch {}
  }
}

/**
 * Lists Antigravity conversations from both the CLI store (`antigravity-cli`)
 * and the app/IDE store (`antigravity`). Missing or stale summary rows whose
 * conversation database does not exist are ignored.
 */
export async function listAntigravitySessions(
  options?: ListAntigravitySessionsOptions,
): Promise<AntigravitySessionSummary[]> {
  const roots = resolveRoots(options)
  const stores = await Promise.all(APP_DATA_DIRS.map((store) => readStoreSummaries(store, roots[store])))
  const merged = new Map<string, AntigravitySessionSummary>()
  for (const storeSummaries of stores) {
    for (const summary of storeSummaries) {
      const key = `${summary.appDataDir}:${summary.id}`
      const existing = merged.get(key)
      if (!existing || summary.updatedAt > existing.updatedAt || summary.stepCount > existing.stepCount) {
        merged.set(key, summary)
      }
    }
  }
  return [...merged.values()].sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
}

export function searchAntigravitySessions(
  sessions: readonly AntigravitySessionSummary[],
  query: unknown,
): AntigravitySessionSummary[] {
  const needle = typeof query === "string" ? query.trim().toLowerCase() : ""
  if (!needle) return [...sessions]
  return sessions.filter((session) => {
    const haystack = [
      session.id,
      session.title,
      session.preview,
      session.appDataDir,
      ...session.workspaceUris,
      ...session.workspacePaths,
    ]
      .join("\n")
      .toLowerCase()
    return haystack.includes(needle)
  })
}

export async function loadAntigravitySessionSteps(
  session: AntigravitySessionSummary,
): Promise<AntigravityStepRow[]> {
  if (!/^[A-Za-z0-9._-]+$/.test(session.id)) throw new Error("Invalid Antigravity conversation id.")
  if (!fs.existsSync(session.dbPath)) throw new Error(`Antigravity conversation database was not found: ${session.dbPath}`)
  let db: SqliteDatabase | undefined
  try {
    db = await openSqliteReadOnly(session.dbPath)
    const rows = db.prepare("SELECT idx, step_type, status, step_payload FROM steps ORDER BY idx ASC").all()
    const steps: AntigravityStepRow[] = []
    for (const raw of rows) {
      if (!isRecord(raw)) continue
      const payload = raw.step_payload
      if (!(payload instanceof Uint8Array)) continue
      steps.push({
        idx: Number(raw.idx ?? steps.length),
        stepType: Number(raw.step_type ?? 0),
        status: Number(raw.status ?? 0),
        payload: Buffer.from(payload),
      })
    }
    return steps
  } finally {
    try {
      db?.close()
    } catch {}
  }
}

// ---------------------------------------------------------------------------
// Minimal protobuf wire decoder for Antigravity conversation step payloads
// ---------------------------------------------------------------------------

function readVarint(buffer: Buffer, offset: number): readonly [bigint, number] | undefined {
  let result = 0n
  let shift = 0n
  let position = offset
  while (position < buffer.length && shift <= 63n) {
    const byte = buffer[position++]!
    result |= BigInt(byte & 0x7f) << shift
    if ((byte & 0x80) === 0) return [result, position]
    shift += 7n
  }
  return undefined
}

function decodeProtoFields(buffer: Buffer): ProtoField[] {
  const fields: ProtoField[] = []
  let offset = 0
  while (offset < buffer.length) {
    const tag = readVarint(buffer, offset)
    if (!tag) break
    const [tagValue, afterTag] = tag
    offset = afterTag
    const field = Number(tagValue >> 3n)
    const wire = Number(tagValue & 7n)
    if (field <= 0 || field > 536_870_911) break
    if (wire === 0) {
      const value = readVarint(buffer, offset)
      if (!value) break
      fields.push({ field, wire, value: value[0] })
      offset = value[1]
    } else if (wire === 2) {
      const length = readVarint(buffer, offset)
      if (!length) break
      const size = Number(length[0])
      const start = length[1]
      if (!Number.isSafeInteger(size) || size < 0 || start + size > buffer.length) break
      fields.push({ field, wire, data: buffer.subarray(start, start + size) })
      offset = start + size
    } else if (wire === 1) {
      if (offset + 8 > buffer.length) break
      fields.push({ field, wire })
      offset += 8
    } else if (wire === 5) {
      if (offset + 4 > buffer.length) break
      fields.push({ field, wire })
      offset += 4
    } else {
      break
    }
  }
  return fields
}

function fieldData(fields: readonly ProtoField[], field: number): Buffer | undefined {
  return fields.find((item) => item.field === field && item.data)?.data
}

function allFieldData(fields: readonly ProtoField[], field: number): Buffer[] {
  return fields.filter((item) => item.field === field && item.data).map((item) => item.data!)
}

function fieldVarint(fields: readonly ProtoField[], field: number): bigint | undefined {
  return fields.find((item) => item.field === field && item.value !== undefined)?.value
}

function decodeText(buffer: Buffer | undefined): string {
  return buffer ? buffer.toString("utf8") : ""
}

function decodeTimestampMessage(buffer: Buffer | undefined): number | undefined {
  if (!buffer) return undefined
  const fields = decodeProtoFields(buffer)
  const seconds = fieldVarint(fields, 1)
  if (seconds === undefined) return undefined
  const nanos = fieldVarint(fields, 2) ?? 0n
  const millis = Number(seconds) * 1000 + Math.floor(Number(nanos) / 1_000_000)
  return Number.isFinite(millis) ? millis : undefined
}

interface StepTiming {
  readonly created?: number
  readonly firstToken?: number
  readonly streamed?: number
  readonly completed?: number
}

function readStepTiming(fields: readonly ProtoField[]): StepTiming {
  const header = fieldData(fields, 5)
  if (!header) return {}
  const headerFields = decodeProtoFields(header)
  const created = decodeTimestampMessage(fieldData(headerFields, 1))
  const firstToken = decodeTimestampMessage(fieldData(headerFields, 6))
  const streamed = decodeTimestampMessage(fieldData(headerFields, 7))
  const completed = decodeTimestampMessage(fieldData(headerFields, 8))
  return {
    ...(created !== undefined ? { created } : {}),
    ...(firstToken !== undefined ? { firstToken } : {}),
    ...(streamed !== undefined ? { streamed } : {}),
    ...(completed !== undefined ? { completed } : {}),
  }
}

function extractFileUris(fields: readonly ProtoField[]): string[] {
  const uris = new Set<string>()
  for (const item of fields) {
    if (!item.data) continue
    const text = decodeText(item.data)
    for (const match of text.matchAll(/file:\/\/[^\s"'<>]+/gi)) {
      const uri = match[0].replace(/[),.;]+$/, "")
      if (uri) uris.add(uri)
    }
  }
  return [...uris]
}

function extractUserStep(fields: readonly ProtoField[]): { text: string; fileUris: readonly string[] } {
  const container = fieldData(fields, 19)
  if (!container) return { text: "", fileUris: [] }
  const nested = decodeProtoFields(container)
  const texts = allFieldData(nested, 2)
    .map((data) => decodeText(data).trim())
    .filter(Boolean)
  const fileUris = extractFileUris(nested)
  if (texts.length === 0 && fileUris.length > 0) {
    return {
      text: fileUris.map((uri) => `[Attachment: ${uri}]`).join("\n"),
      fileUris,
    }
  }
  return { text: texts.join("\n\n").trim(), fileUris }
}

function parseToolInput(raw: string): Record<string, unknown> {
  const trimmed = raw.trim()
  if (!trimmed) return {}
  try {
    const parsed = JSON.parse(trimmed)
    if (isRecord(parsed)) return parsed
    return { value: parsed }
  } catch {
    return { raw }
  }
}

function randomToolCallId(): string {
  return `call_${crypto.randomBytes(10).toString("hex")}`
}

function extractModelStep(fields: readonly ProtoField[]): DecodedModelStep {
  const container = fieldData(fields, 20)
  if (!container) return { reasoning: [], texts: [], tools: [] }
  const nested = decodeProtoFields(container)
  const reasoning: string[] = []
  const texts: string[] = []
  const tools: DecodedToolCall[] = []
  const seenTexts = new Set<string>()
  for (const item of nested) {
    if (!item.data) continue
    if (item.field === 3) {
      const text = decodeText(item.data).trim()
      if (text) reasoning.push(text)
      continue
    }
    if (item.field === 1 || item.field === 8) {
      const text = decodeText(item.data)
      if (!text.trim() || seenTexts.has(text)) continue
      seenTexts.add(text)
      texts.push(text)
      continue
    }
    if (item.field === 7) {
      const callFields = decodeProtoFields(item.data)
      const id = decodeText(fieldData(callFields, 1)).trim() || randomToolCallId()
      const name = decodeText(fieldData(callFields, 2)).trim() || "unknown_tool"
      const rawArgs = decodeText(fieldData(callFields, 3))
      tools.push({ id, name, input: parseToolInput(rawArgs) })
    }
  }
  return { reasoning, texts, tools }
}

function extractToolResultStep(fields: readonly ProtoField[]): { callId: string; toolName?: string; output: string } {
  const header = fieldData(fields, 5)
  const headerFields = header ? decodeProtoFields(header) : []
  const callContainer = fieldData(headerFields, 4)
  const callFields = callContainer ? decodeProtoFields(callContainer) : []
  const callId = decodeText(fieldData(callFields, 1)).trim()
  const toolName = decodeText(fieldData(callFields, 2)).trim() || undefined
  const resultContainer = fieldData(fields, 140)
  if (!resultContainer) return { callId, toolName, output: "" }
  const resultFields = decodeProtoFields(resultContainer)
  const outputs: string[] = []
  for (const resultItem of allFieldData(resultFields, 2)) {
    const nested = decodeProtoFields(resultItem)
    const textParts = allFieldData(nested, 1)
      .map((data) => decodeText(data).trim())
      .filter(Boolean)
    if (textParts.length > 0) {
      outputs.push(textParts.join("\n"))
      continue
    }
    // Some tool results are plain text rather than a nested protobuf message.
    const direct = decodeText(resultItem).replace(/[^\x20-\x7e\n\r\t]/g, "").trim()
    if (direct) outputs.push(direct)
  }
  return { callId, toolName, output: outputs.join("\n\n").trim() }
}

// ---------------------------------------------------------------------------
// OpenCode session import payload builder
// ---------------------------------------------------------------------------

function randomBase62(length: number): string {
  const bytes = crypto.randomBytes(length)
  let value = ""
  for (let index = 0; index < length; index++) {
    value += BASE62[bytes[index]! % BASE62.length]
  }
  return value
}

function createOpenCodeId(prefix: "ses_" | "msg_", now = Date.now()): string {
  const time = BigInt(now).toString(16).padStart(12, "0").slice(-12)
  return `${prefix}${time}${randomBase62(14)}`
}

function zeroTokens(): { input: number; output: number; reasoning: number; cache: { read: number; write: number } } {
  return { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
}

function deriveTitle(summary: AntigravitySessionSummary, firstUserText?: string): string {
  const existing = summary.title.trim()
  if (existing) return existing
  const preview = summary.preview.trim()
  if (preview) return preview.length > 60 ? `${preview.slice(0, 57)}...` : preview
  const first = (firstUserText ?? "").split(/\r?\n/).map((line) => line.trim()).find(Boolean)
  if (first) return first.length > 60 ? `${first.slice(0, 57)}...` : first
  return "Imported Antigravity session"
}

function toolPartStateFromCall(call: DecodedToolCall, created: number): ToolCallPart {
  return {
    type: "tool",
    id: call.id,
    name: call.name,
    executed: false,
    state: { status: "running", input: call.input, metadata: {} },
    time: { created },
  }
}

/**
 * Converts decoded Antigravity steps into the transcript shape accepted by
 * OpenCode's `session.import` endpoint. Tool results are attached to the tool
 * call emitted by the preceding assistant step.
 */
export function buildSessionImport(
  summary: AntigravitySessionSummary,
  steps: readonly AntigravityStepRow[],
  options: BuildSessionImportOptions,
): AntigravityImportBuildResult {
  const now = options.now ?? Date.now()
  const model: OpenCodeModelRef = options.model ?? DEFAULT_IMPORT_MODEL
  const agent = options.agent ?? "build"
  const messages: OpenCodeImportMessage[] = []
  const pendingToolParts = new Map<string, ToolCallPart>()
  const unknownTypes: Record<string, number> = {}
  const warnings: string[] = []
  let userMessages = 0
  let assistantMessages = 0
  let toolCalls = 0
  let toolResults = 0
  let skippedSteps = 0
  let orphanToolResults = 0
  let firstTimestamp: number | undefined
  let lastTimestamp: number | undefined
  let firstUserText: string | undefined

  const recordTimestamp = (value: number | undefined) => {
    if (value === undefined || !Number.isFinite(value)) return
    if (firstTimestamp === undefined || value < firstTimestamp) firstTimestamp = value
    if (lastTimestamp === undefined || value > lastTimestamp) lastTimestamp = value
  }

  for (const step of steps) {
    const fields = decodeProtoFields(step.payload)
    const timing = readStepTiming(fields)
    recordTimestamp(timing.created ?? timing.completed)

    if (step.stepType === 14) {
      const user = extractUserStep(fields)
      if (!user.text) {
        skippedSteps++
        continue
      }
      const created = timing.created ?? timing.completed ?? summary.updatedAt ?? now
      if (!firstUserText) firstUserText = user.text
      messages.push({
        id: createOpenCodeId("msg_", created),
        time: { created },
        type: "user",
        text: user.text,
        files: [],
        agents: [],
      })
      userMessages++
      continue
    }

    if (step.stepType === 15) {
      const decoded = extractModelStep(fields)
      const content: Array<Record<string, unknown> | ToolCallPart> = []
      const reasoningText = decoded.reasoning.join("\n\n").trim()
      if (reasoningText) {
        content.push({
          type: "reasoning",
          text: reasoningText,
          time: { created: timing.created ?? timing.completed ?? now },
        })
      }
      for (const text of decoded.texts) {
        content.push({ type: "text", text })
      }
      for (const call of decoded.tools) {
        const part = toolPartStateFromCall(call, timing.created ?? timing.completed ?? now)
        pendingToolParts.set(call.id, part)
        content.push(part)
        toolCalls++
      }
      if (content.length === 0) {
        skippedSteps++
        continue
      }
      const created = timing.created ?? timing.completed ?? summary.updatedAt ?? now
      const completed = timing.completed ?? timing.streamed ?? created
      const time: Record<string, number> = { created }
      if (timing.firstToken !== undefined) time.firstToken = timing.firstToken
      if (timing.streamed !== undefined) time.streamed = timing.streamed
      time.completed = completed
      const finish = decoded.tools.length > 0 ? "tool-calls" : "stop"
      messages.push({
        id: createOpenCodeId("msg_", created),
        time,
        type: "assistant",
        agent,
        model,
        content,
        finish,
        cost: 0,
        tokens: zeroTokens(),
      })
      assistantMessages++
      recordTimestamp(completed)
      if (finish === "stop") {
        messages.push({
          id: createOpenCodeId("msg_", completed),
          time: { created: completed },
          type: "idle",
          outcome: "succeeded",
        })
      }
      continue
    }

    if (step.stepType === 132) {
      const result = extractToolResultStep(fields)
      const part = result.callId ? pendingToolParts.get(result.callId) : undefined
      if (!part) {
        orphanToolResults++
        continue
      }
      const ran = timing.created ?? timing.completed ?? now
      const completed = timing.completed ?? timing.streamed ?? ran
      const output = result.output.trim() || "(Antigravity recorded no output for this tool call.)"
      part.state = {
        status: "completed",
        input: part.state.input,
        content: [{ type: "text", text: output }],
        metadata: { atool: { antigravityToolName: result.toolName ?? part.name } },
      }
      part.time = { ...part.time, ran, completed }
      pendingToolParts.delete(result.callId!)
      toolResults++
      recordTimestamp(completed)
      continue
    }

    skippedSteps++
    const key = String(step.stepType)
    unknownTypes[key] = (unknownTypes[key] ?? 0) + 1
  }

  let missingToolResults = 0
  const finishedAt = lastTimestamp ?? summary.updatedAt ?? now
  for (const part of pendingToolParts.values()) {
    const created = part.time?.created ?? finishedAt
    part.state = {
      status: "completed",
      input: part.state.input,
      content: [{ type: "text", text: "(No tool result was recorded in the Antigravity transcript.)" }],
      metadata: { atool: { missingResult: true } },
    }
    part.time = { ...part.time, ran: created, completed: finishedAt }
    missingToolResults++
  }
  if (messages.length === 0) {
    throw new Error(`No importable messages were found in Antigravity conversation ${summary.id}.`)
  }
  if (missingToolResults > 0) warnings.push(`${missingToolResults} tool call(s) had no recorded result.`)
  if (orphanToolResults > 0) warnings.push(`${orphanToolResults} tool result step(s) did not match a tool call.`)

  const created = firstTimestamp ?? summary.updatedAt ?? now
  const updated = Math.max(lastTimestamp ?? summary.updatedAt ?? now, created)
  const directory = path.resolve(options.directory)
  const sessionID = options.sessionID ?? createOpenCodeId("ses_", created)
  const title = deriveTitle(summary, firstUserText)
  const payload: OpenCodeSessionImportPayload = {
    info: {
      id: sessionID,
      projectID: options.projectID,
      agent,
      model,
      cost: 0,
      tokens: zeroTokens(),
      outcome: "succeeded",
      time: { created, updated, idle: updated },
      title,
      metadata: {
        atool: {
          import: {
            source: "antigravity",
            conversationID: summary.id,
            appDataDir: summary.appDataDir,
            store: summary.store,
            originalTitle: summary.title,
            workspaceUris: [...summary.workspaceUris],
            originalUpdatedAt: summary.updatedAt,
            importedAt: now,
          },
        },
      },
      location: { directory },
    },
    messages,
    location: { directory },
  }
  return {
    payload,
    report: {
      sourceSteps: steps.length,
      userMessages,
      assistantMessages,
      toolCalls,
      toolResults,
      skippedSteps,
      skippedUnknownTypes: unknownTypes,
      missingToolResults,
      orphanToolResults,
      warnings,
    },
  }
}

export async function loadAntigravitySessionImport(
  session: AntigravitySessionSummary,
  options: BuildSessionImportOptions,
): Promise<AntigravityImportBuildResult> {
  const steps = await loadAntigravitySessionSteps(session)
  return buildSessionImport(session, steps, options)
}

export async function findAntigravitySession(
  query: string,
  options?: ListAntigravitySessionsOptions,
): Promise<AntigravitySessionSummary | undefined> {
  const sessions = await listAntigravitySessions(options)
  const normalized = query.trim().toLowerCase()
  if (!normalized) return undefined
  const exact = sessions.find((session) => session.id.toLowerCase() === normalized)
  if (exact) return exact
  const matches = sessions.filter(
    (session) =>
      session.id.toLowerCase().includes(normalized) ||
      session.title.toLowerCase().includes(normalized) ||
      session.preview.toLowerCase().includes(normalized),
  )
  return matches.length === 1 ? matches[0] : undefined
}
