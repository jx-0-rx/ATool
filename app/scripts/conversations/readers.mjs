// Read-only access to the conversations of the four harnesses.
//
// Each reader has list() for summaries, read(id) for the whole conversation and
// revision(id), a cheap value that changes when the conversation does.

import fs from "node:fs"
import path from "node:path"
import readline from "node:readline"
import { fileURLToPath } from "node:url"
import {
  HARNESSES,
  addReply,
  closeEarlierTurns,
  describeTool,
  goneError,
  homeDir,
  isAlive,
  isSafeConversationId,
  newTurn,
  oneLine,
  readJson,
  readText,
  splitCopiedReply,
  stateDir,
  toMillis,
} from "./common.mjs"
import { codexHomeDir } from "../codex-runtime.mjs"
import { openCodeReady } from "../opencode-ready.mjs"

// ---------------------------------------------------------------- helpers

async function readLines(file, onEntry) {
  const input = fs.createReadStream(file, { encoding: "utf8" })
  let number = 0
  for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) {
    number += 1
    if (!line.startsWith("{")) continue
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      continue // The last line can be half written.
    }
    onEntry(entry, number)
  }
}

// The first and last part of a file are enough for a title, without loading it whole.
function readEnds(file, size, headBytes = 128 * 1024, tailBytes = 128 * 1024) {
  const handle = fs.openSync(file, "r")
  try {
    const read = (start, length) => {
      const buffer = Buffer.alloc(Math.max(0, Math.min(length, size - start)))
      fs.readSync(handle, buffer, 0, buffer.length, start)
      return buffer.toString("utf8")
    }
    const head = read(0, headBytes).split("\n")
    if (size > headBytes) head.pop()
    const tail = size > headBytes ? read(Math.max(headBytes, size - tailBytes), tailBytes).split("\n").slice(1) : []
    const parse = (lines) =>
      lines.flatMap((line) => {
        try {
          return line.startsWith("{") ? [JSON.parse(line)] : []
        } catch {
          return []
        }
      })
    return { head: parse(head), tail: parse(tail) }
  } finally {
    fs.closeSync(handle)
  }
}

function listFiles(dir, depth, accept, found = []) {
  let entries = []
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return found
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (depth > 0) listFiles(full, depth - 1, accept, found)
    } else if (accept(entry.name)) {
      try {
        const stat = fs.statSync(full)
        found.push({ file: full, size: stat.size, mtime: stat.mtimeMs })
      } catch {}
    }
  }
  return found
}

function statRevision(file) {
  try {
    const stat = fs.statSync(file)
    return `${stat.size}:${Math.round(stat.mtimeMs)}`
  } catch {
    return ""
  }
}

// Summaries of unchanged files are kept while this process runs.
const summaryCache = new Map()
function cachedSummary(entry, build) {
  const key = `${entry.size}:${entry.mtime}`
  const cached = summaryCache.get(entry.file)
  if (cached?.key === key) return cached.value
  const value = build()
  summaryCache.set(entry.file, { key, value })
  return value
}

// ---------------------------------------------------------------- OpenCode

export function openCodeService(env = process.env) {
  const file = env.ATOOL_OPENCODE_SERVICE_FILE?.trim()
    ? path.resolve(env.ATOOL_OPENCODE_SERVICE_FILE.trim())
    : path.join(env.XDG_STATE_HOME?.trim() || path.join(homeDir(env), ".local", "state"), "opencode", "service.json")
  const service = readJson(file, {})
  if (!service.url || !service.password) throw new Error("OpenCode is not running. Open it and try again.")
  return { url: String(service.url).replace(/\/+$/, ""), password: String(service.password) }
}

export async function openCodeRequest(method, pathname, body, { timeoutMs = 60_000 } = {}) {
  const service = openCodeService()
  if (method === "GET") await openCodeReady(service, pathname)
  let response
  try {
    response = await fetch(`${service.url}${pathname}`, {
      method,
      headers: {
        Authorization: `Basic ${Buffer.from(`opencode:${service.password}`, "utf8").toString("base64")}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    if (error?.name === "TimeoutError") throw new Error("OpenCode took too long to answer.")
    throw new Error("OpenCode is not running. Open it and try again.")
  }
  const text = await response.text()
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {}
  if (response.status === 404 && pathname.startsWith("/api/session/")) throw goneError("opencode")
  if (!response.ok) {
    const error = new Error(`OpenCode answered ${response.status}: ${oneLine(parsed?.message || parsed?.error?.message || text, 200)}`)
    error.status = response.status
    throw error
  }
  return parsed
}

/** `enough` can end it early, once it has seen the items it needs. */
async function openCodePages(pathname, query, limit, enough) {
  const items = []
  let cursor = ""
  while (items.length < limit) {
    const search = new URLSearchParams(cursor ? { cursor, limit: "200" } : { ...query, limit: String(Math.min(200, limit)) })
    const page = await openCodeRequest("GET", `${pathname}?${search}`)
    items.push(...(page?.data || []))
    cursor = page?.cursor?.next || ""
    if (!cursor || !page.data?.length || enough?.(items)) break
  }
  return items.slice(0, limit)
}

const openCodeModel = (model) => (model?.id ? `${model.providerID}/${model.id}` : "")

function openCodeSummary(info) {
  return {
    harness: "opencode",
    id: info.id,
    title: info.title || "Untitled",
    directory: info.location?.directory || "",
    model: openCodeModel(info.model),
    createdAt: info.time?.created || 0,
    updatedAt: info.time?.updated || 0,
  }
}

const startsOpenCodeTurn = (message) => message.type === "user" || (message.type === "synthetic" && message.metadata?.atool?.turn)

/** All the messages, or only the pages that hold the latest `last` turns. */
async function openCodeMessages(session, last) {
  if (!last) return openCodePages(`${session}/message`, { order: "asc" }, 100_000)
  const messages = await openCodePages(`${session}/message`, { order: "desc" }, 100_000, (items) => items.filter(startsOpenCodeTurn).length > last)
  return messages.reverse()
}

function openCodeTurns(messages) {
  const turns = []
  for (const message of messages) {
    const at = message.time?.created
    const turn = turns.at(-1)
    if (message.type === "user") {
      const images = (message.files || []).filter((file) => String(file.mime || "").startsWith("image/"))
      turns.push(newTurn(message.id, at, message.text, images.map((file) => ({ mime: file.mime, uri: String(file.uri || file.url || "") }))))
    } else if (message.type === "synthetic" && message.metadata?.atool?.turn) {
      const copy = message.metadata.atool
      turns.push({ ...newTurn(message.id, copy.at || at, copy.turn.user), reply: copy.turn.reply, done: true, from: copy.from })
    } else if (message.type === "assistant" && turn) {
      for (const part of message.content || []) {
        if (part.type === "text") addReply(turn, part.text)
        else if (part.type === "tool") turn.tools.push(describeTool(part.name, part.state?.input))
      }
      turn.model = openCodeModel(message.model) || turn.model
      if (message.error) turn.error = oneLine(message.error.message || message.error.type || "failed")
      turn.done = Boolean(message.time?.completed && message.finish && !/^tool/.test(message.finish)) || Boolean(message.error)
    } else if (message.type === "idle" && turn) {
      turn.done = true
    }
  }
  return closeEarlierTurns(turns)
}

const opencode = {
  async list({ limit, query, directory }) {
    const filters = { parentID: "null", order: "desc" }
    if (query) filters.search = query
    if (directory) filters.directory = directory
    return (await openCodePages("/api/session", filters, limit)).map(openCodeSummary)
  },
  async summary(id) {
    return openCodeSummary((await openCodeRequest("GET", `/api/session/${encodeURIComponent(id)}`)).data)
  },
  async read(id, { last } = {}) {
    const session = `/api/session/${encodeURIComponent(id)}`
    const [summary, messages, inbox] = await Promise.all([
      this.summary(id),
      openCodeMessages(session, last),
      openCodeRequest("GET", `${session}/inbox`).catch(() => undefined),
    ])
    // Turns that ATool added stay in the inbox until the next message is sent.
    const added = (inbox?.data || [])
      .filter((item) => item.type === "synthetic")
      .map((item) => ({ ...item.payload, id: item.id, time: item.time, type: item.type }))
    return { ...summary, turns: [...openCodeTurns(messages), ...openCodeTurns(added)] }
  },
  async revision(id) {
    const info = (await openCodeRequest("GET", `/api/session/${encodeURIComponent(id)}`)).data
    return `${info.time?.updated}:${info.time?.idle || 0}`
  },
}

// ---------------------------------------------------------------- Claude Code

export function claudeDir(env = process.env) {
  return env.CLAUDE_CONFIG_DIR?.trim() ? path.resolve(env.CLAUDE_CONFIG_DIR.trim()) : path.join(homeDir(env), ".claude")
}

export function claudeFile(id) {
  const root = path.join(claudeDir(), "projects")
  let projects = []
  try {
    projects = fs.readdirSync(root)
  } catch {}
  const files = projects.map((name) => path.join(root, name, `${id}.jsonl`)).filter((file) => fs.existsSync(file))
  if (!files.length) throw goneError("claude")
  return files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]
}

/** The running Claude Code process that has this conversation open, if any. */
export function claudeOpenSession(id) {
  const dir = path.join(claudeDir(), "sessions")
  let names = []
  try {
    names = fs.readdirSync(dir)
  } catch {}
  for (const name of names) {
    if (!/^\d+\.json$/.test(name)) continue
    const session = readJson(path.join(dir, name), {})
    if (session.sessionId === id && session.pid && isAlive(session.pid)) return session
  }
  return undefined
}

export const claudeSyncedFile = (id) => path.join(stateDir(), "claude", "synced", `${id}.json`)

function claudeUserText(entry) {
  if (entry.type !== "user" || entry.isMeta || entry.isSidechain || entry.isCompactSummary) return undefined
  const content = entry.message?.content
  const blocks = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : []
  if (blocks.some((block) => block.type === "tool_result")) return undefined
  const text = blocks
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n\n")
    .replace(/<system-reminder>([\s\S]*?)<\/system-reminder>/g, (_, inner) => (inner.includes(" through ATool, hop ") ? inner : ""))
    .trim()
  // A message that ATool's hook delivered arrives inside a notification.
  const delivered = /(\[Message from [^\]\n]+ through ATool, hop [\s\S]*)$/.exec(text)
  if (delivered && text.startsWith("<")) return { text: delivered[1].trim(), images: [] }
  const images = blocks
    .filter((block) => block.type === "image")
    .map((block) => ({ mime: block.source?.media_type || "image/png", data: block.source?.data || "" }))
  if (/^<(local-command|command-name|command-message|bash-(input|stdout|stderr)|task-notification)/.test(text)) return undefined
  return text || images.length ? { text, images } : undefined
}

function claudeTurns(chain) {
  const turns = []
  for (const entry of chain) {
    const turn = turns.at(-1)
    if (entry.type === "assistant" && turn && !entry.isSidechain) {
      if (entry.isApiErrorMessage) {
        turn.error = oneLine(entry.message?.content?.[0]?.text || "failed")
        turn.done = true
        continue
      }
      for (const block of entry.message?.content || []) {
        if (block.type === "text") addReply(turn, block.text)
        else if (block.type === "tool_use") turn.tools.push(describeTool(block.name, block.input))
      }
      const model = entry.message?.model
      if (model && model !== "<synthetic>") turn.model = model
      const stop = entry.message?.stop_reason
      turn.done = Boolean(stop) && stop !== "tool_use" && stop !== "pause_turn"
      if (entry.atoolFrom) turn.from = entry.atoolFrom
      continue
    }
    const user = claudeUserText(entry)
    if (!user) continue
    if (/^\[Request interrupted by user/.test(user.text)) {
      if (turn) Object.assign(turn, { done: true, error: turn.error || "interrupted" })
      continue
    }
    turns.push(newTurn(entry.uuid, entry.timestamp, user.text, user.images))
  }
  return closeEarlierTurns(turns)
}

function claudeSummary(entry) {
  return cachedSummary(entry, () => {
    const { head, tail } = readEnds(entry.file, entry.size)
    const all = [...head, ...tail]
    const last = (type, key) => all.findLast((item) => item.type === type && item[key])?.[key]
    const first = head.find((item) => claudeUserText(item))
    const context = all.find((item) => item.cwd)
    return {
      harness: "claude",
      id: path.basename(entry.file, ".jsonl"),
      title: oneLine(last("custom-title", "customTitle") || last("ai-title", "aiTitle") || last("summary", "summary") || (first && claudeUserText(first).text) || "", 90),
      directory: context?.cwd || "",
      model: all.findLast((item) => item.type === "assistant" && item.message?.model !== "<synthetic>")?.message?.model || "",
      createdAt: toMillis(all.find((item) => item.timestamp)?.timestamp) || entry.mtime,
      updatedAt: entry.mtime,
      // Conversations that OpenCode or another program runs through Claude Code.
      via: context?.entrypoint && !["cli", "claude-vscode", "claude-desktop"].includes(context.entrypoint) ? context.entrypoint : "",
      empty: !first,
    }
  })
}

const claude = {
  async list({ limit, query, directory, all }) {
    const files = listFiles(path.join(claudeDir(), "projects"), 1, (name) => /^[0-9a-f-]{36}\.jsonl$/.test(name))
      .filter((entry) => !entry.file.split(path.sep).some((segment) => segment.startsWith("atool-codex-import-")))
    return pickSummaries(files, claudeSummary, { limit, query, directory, all })
  },
  async summary(id) {
    const file = claudeFile(id)
    const stat = fs.statSync(file)
    return claudeSummary({ file, size: stat.size, mtime: stat.mtimeMs })
  },
  async read(id) {
    const file = claudeFile(id)
    const entries = new Map()
    let previous = ""
    let leaf = ""
    await readLines(file, (entry) => {
      if (!entry.uuid) return
      const useful = entry.type === "user" || entry.type === "assistant"
      // `before` stands in for a parent that is not in this file.
      entries.set(entry.uuid, { parent: entry.parentUuid || entry.logicalParentUuid || "", before: previous, entry: useful ? entry : undefined })
      previous = entry.uuid
      if (useful && !entry.isSidechain) leaf = entry.uuid
    })
    // Rewinding leaves abandoned branches behind. Only the current one is read.
    const chain = []
    const seen = new Set()
    for (let id = leaf; id && !seen.has(id); ) {
      seen.add(id)
      const node = entries.get(id)
      if (node.entry) chain.push(node.entry)
      id = node.parent && !entries.has(node.parent) ? node.before : node.parent
    }
    // Turns that ATool added while the conversation is open wait for the next prompt.
    const added = readJson(claudeSyncedFile(id), { turns: [] }).turns.filter((item) => item.turn)
    const turns = claudeTurns(chain.reverse())
    return { ...(await this.summary(id)), turns: [...turns, ...added.map(({ turn }, index) => ({ ...turn, id: `synced-${turn.at}-${index}`, done: true }))] }
  },
  async revision(id) {
    return `${statRevision(claudeFile(id))}|${statRevision(claudeSyncedFile(id))}`
  },
}

// ---------------------------------------------------------------- Codex

export function codexFile(id) {
  const root = codexHomeDir()
  const accept = (name) => name.endsWith(`-${id}.jsonl`)
  const [found] = [...listFiles(path.join(root, "sessions"), 3, accept), ...listFiles(path.join(root, "archived_sessions"), 3, accept)]
  if (!found) throw goneError("codex")
  return found.file
}

function codexMessage(payload) {
  const parts = Array.isArray(payload.content) ? payload.content : []
  const text = parts
    .filter((part) => /text$/.test(part.type))
    .map((part) => part.text)
    .join("\n\n")
    .trim()
  const images = parts
    .filter((part) => part.type === "input_image")
    .map((part) => {
      const match = /^data:([^;,]+);base64,(.*)$/s.exec(String(part.image_url || ""))
      return match ? { mime: match[1], data: match[2] } : { mime: "image/png", uri: String(part.image_url || "") }
    })
  return { text, images }
}

// Codex stores its own context as user messages.
const CODEX_CONTEXT = /^(<(environment_context|user_instructions|permissions|collaboration_mode|skills?|turn_aborted|subagent_notification|apps_instructions|plugins?_instructions|recommended_plugins)\b|# AGENTS\.md instructions)/

function codexSummary(entry, titles) {
  const summary = cachedSummary(entry, () => {
    const { head } = readEnds(entry.file, entry.size, 512 * 1024, 0)
    const meta = head.find((item) => item.type === "session_meta")?.payload || {}
    let first = ""
    for (const item of head) {
      if (item.type !== "response_item" || item.payload?.type !== "message" || item.payload.role !== "user") continue
      const { text } = codexMessage(item.payload)
      if (text && !CODEX_CONTEXT.test(text)) {
        first = text
        break
      }
    }
    return {
      harness: "codex",
      id: meta.id || /([0-9a-f-]{36})\.jsonl$/.exec(entry.file)?.[1] || "",
      title: oneLine(first, 90),
      directory: meta.cwd || "",
      model: head.find((item) => item.type === "turn_context")?.payload?.model || "",
      createdAt: toMillis(meta.timestamp) || entry.mtime,
      updatedAt: entry.mtime,
      via: meta.source && typeof meta.source === "object" ? "subagent" : meta.source === "exec" ? "exec" : "",
      empty: !first,
    }
  })
  return { ...summary, title: titles?.get(summary.id) || summary.title }
}

function codexTitles() {
  const titles = new Map()
  for (const line of readText(path.join(codexHomeDir(), "session_index.jsonl")).split("\n")) {
    try {
      const entry = JSON.parse(line)
      if (entry.id && entry.thread_name) titles.set(entry.id, entry.thread_name)
    } catch {}
  }
  return titles
}

const codex = {
  async list({ limit, query, directory, all }) {
    const files = listFiles(path.join(codexHomeDir(), "sessions"), 3, (name) => /^rollout-.*\.jsonl$/.test(name))
    const titles = codexTitles()
    return pickSummaries(files, (entry) => codexSummary(entry, titles), { limit, query, directory, all })
  },
  async summary(id) {
    const file = codexFile(id)
    const stat = fs.statSync(file)
    return codexSummary({ file, size: stat.size, mtime: stat.mtimeMs }, codexTitles())
  },
  async read(id) {
    const turns = []
    let model = ""
    await readLines(codexFile(id), (entry, number) => {
      const payload = entry.payload || {}
      const turn = turns.at(-1)
      if (entry.type === "turn_context") model = payload.model || model
      else if (entry.type === "event_msg") {
        if (!turn) return
        if (payload.type === "task_complete" || payload.type === "turn_complete") turn.done = true
        else if (payload.type === "turn_aborted") Object.assign(turn, { done: true, error: turn.error || "interrupted" })
        else if (payload.type === "error") turn.error = oneLine(payload.message || "failed")
        else if (payload.type === "thread_rolled_back") turns.splice(Math.max(0, turns.length - (payload.num_turns || 0)))
      } else if (entry.type === "response_item") {
        if (payload.type === "message" && payload.role === "user") {
          const { text, images } = codexMessage(payload)
          if ((!text && !images.length) || CODEX_CONTEXT.test(text)) return
          turns.push(newTurn(payload.id || `L${number}`, entry.timestamp, text, images))
        } else if (payload.type === "message" && payload.role === "assistant" && turn) {
          addReply(turn, codexMessage(payload).text)
          turn.model = model || turn.model
          if (payload.atool_from) Object.assign(turn, { from: payload.atool_from, done: true })
        } else if (/_call$/.test(payload.type || "") && turn) {
          turn.tools.push(describeTool(payload.name || payload.type.replace(/_call$/, ""), payload.arguments ?? payload.input ?? payload.action))
        }
      }
    })
    return { ...(await this.summary(id)), turns: closeEarlierTurns(turns) }
  },
  async revision(id) {
    return statRevision(codexFile(id))
  },
}

// ---------------------------------------------------------------- Antigravity

export function antigravityDirs(env = process.env) {
  const root = env.ATOOL_GEMINI_DIR?.trim() || path.join(homeDir(env), ".gemini")
  return { app: path.join(root, "antigravity"), cli: path.join(root, "antigravity-cli") }
}

function antigravityTranscript(dir, id) {
  if (!isSafeConversationId(id)) return undefined
  const conversationsDir = path.resolve(dir, "conversations")
  const dbFile = path.resolve(conversationsDir, `${id}.db`)
  const relativeDb = path.relative(conversationsDir, dbFile)
  if (relativeDb.startsWith("..") || path.isAbsolute(relativeDb)) return undefined
  // Deleting a conversation in Antigravity CLI leaves its transcript behind.
  if (!fs.existsSync(dbFile)) return undefined
  const brainDir = path.resolve(dir, "brain")
  const logs = path.resolve(brainDir, id, ".system_generated", "logs")
  const relativeLogs = path.relative(brainDir, logs)
  if (relativeLogs.startsWith("..") || path.isAbsolute(relativeLogs)) return undefined
  // The plain transcript shortens long messages.
  return ["transcript_full.jsonl", "transcript.jsonl"].map((name) => path.join(logs, name)).find((file) => fs.existsSync(file))
}

export function antigravityLocation(id) {
  const dirs = antigravityDirs()
  for (const [kind, dir] of Object.entries(dirs)) {
    const file = antigravityTranscript(dir, id)
    if (file) return { kind, file }
  }
  throw goneError("antigravity")
}

// The tag is on its own line. The sentence before it can mention the same tag.
const tagged = (text, tag) => new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n?</${tag}>`).exec(text)?.[1]

function antigravityTurns(entries) {
  const turns = []
  for (const entry of entries) {
    const turn = turns.at(-1)
    const content = String(entry.content || "")
    if (entry.type === "USER_INPUT") {
      const text = tagged(content, "USER_REQUEST") ?? content
      turns.push(newTurn(`s${entry.step_index}`, entry.created_at, text))
    } else if (entry.type === "SYSTEM_MESSAGE" && turn) {
      const copy = splitCopiedReply((tagged(content, "SYSTEM_MESSAGE") || content).replace(/^The following system message was injected by a \w+ hook:\n/, "").trim())
      if (copy) {
        addReply(turn, copy.text)
        Object.assign(turn, { from: copy.from, done: true })
      }
    } else if (entry.type === "PLANNER_RESPONSE" && turn) {
      addReply(turn, content)
      for (const call of entry.tool_calls || []) turn.tools.push(describeTool(call.name, call.args ?? call.arguments))
      turn.model = entry.model || turn.model
      turn.done = entry.status === "DONE" && !entry.tool_calls?.length
    } else if (entry.type === "ERROR_MESSAGE" && turn) {
      Object.assign(turn, { done: true, error: oneLine(entry.error || content || "failed") })
    }
  }
  return closeEarlierTurns(turns)
}

/** Turns of the transcript that Antigravity names in a hook. The IDE keeps its own folder. */
export async function readAntigravityTranscript(file) {
  const full = path.join(path.dirname(file), "transcript_full.jsonl")
  const entries = []
  await readLines(fs.existsSync(full) ? full : file, (entry) => entries.push(entry))
  return antigravityTurns(entries)
}

async function antigravityIndex() {
  const { app, cli } = antigravityDirs()
  const file = path.join(app, "conversation_summaries.db")
  const rows = new Map()
  let sqlite
  try {
    sqlite = await import("node:sqlite")
  } catch {
    return rows // Older Node.js: titles come from the first message instead.
  }
  for (const source of [path.join(cli, "conversation_summaries.db"), file]) {
    if (!fs.existsSync(source)) continue
    try {
      const db = new sqlite.DatabaseSync(source, { readOnly: true })
      try {
        for (const row of db.prepare("select * from conversation_summaries").all()) rows.set(row.conversation_id, row)
      } finally {
        db.close()
      }
    } catch {}
  }
  return rows
}

function antigravityWorkspace(row) {
  try {
    const [uri] = JSON.parse(row?.workspace_uris || "[]")
    return uri?.startsWith("file:") ? fileURLToPath(uri) : ""
  } catch {
    return ""
  }
}

function antigravitySummary(entry, row) {
  const base = cachedSummary(entry, () => {
    const { head } = readEnds(entry.file, entry.size, 128 * 1024, 0)
    const [first] = antigravityTurns(head)
    return { title: oneLine(first?.user, 90), createdAt: first?.at || entry.mtime, model: head.find((item) => item.model)?.model || "", empty: !first }
  })
  return {
    harness: "antigravity",
    id: entry.id,
    title: row?.title || base.title,
    directory: antigravityWorkspace(row),
    model: base.model,
    createdAt: base.createdAt,
    updatedAt: entry.mtime,
    via: row?.parent_conversation_id ? "subagent" : "",
    place: entry.kind,
    empty: base.empty,
  }
}

const antigravity = {
  async list({ limit, query, directory, all }) {
    const files = []
    for (const [kind, dir] of Object.entries(antigravityDirs())) {
      let ids = []
      try {
        ids = fs.readdirSync(path.join(dir, "brain"))
      } catch {}
      for (const id of ids) {
        const file = antigravityTranscript(dir, id)
        if (!file) continue
        let stat
        try {
          stat = fs.statSync(file)
        } catch {
          continue // Removed while listing.
        }
        files.push({ id, kind, file, size: stat.size, mtime: stat.mtimeMs })
      }
    }
    const index = await antigravityIndex()
    return pickSummaries(files, (entry) => antigravitySummary(entry, index.get(entry.id)), { limit, query, directory, all })
  },
  async summary(id) {
    const { kind, file } = antigravityLocation(id)
    const stat = fs.statSync(file)
    return antigravitySummary({ id, kind, file, size: stat.size, mtime: stat.mtimeMs }, (await antigravityIndex()).get(id))
  },
  async read(id) {
    const entries = []
    await readLines(antigravityLocation(id).file, (entry) => entries.push(entry))
    return { ...(await this.summary(id)), turns: antigravityTurns(entries) }
  },
  async revision(id) {
    return statRevision(antigravityLocation(id).file)
  },
  /** The Antigravity project that already holds conversations from this folder. */
  async projectFor(directory) {
    for (const row of (await antigravityIndex()).values()) {
      if (row.app_data_dir !== "antigravity" || !row.project_id || row.project_id === "outside-of-project") continue
      const workspace = antigravityWorkspace(row)
      if (workspace && samePath(workspace, directory)) return row.project_id
    }
    return ""
  },
}

// ---------------------------------------------------------------- all four

const caseInsensitivePaths = process.platform === "win32" || process.platform === "darwin"
const samePath = (a, b) => {
  const left = path.resolve(a)
  const right = path.resolve(b)
  return caseInsensitivePaths ? left.toLowerCase() === right.toLowerCase() : left === right
}

function pickSummaries(files, build, { limit, query, directory, all }) {
  const wanted = String(query || "").toLowerCase()
  const found = []
  for (const entry of files.sort((a, b) => b.mtime - a.mtime)) {
    let summary
    try {
      summary = build(entry)
    } catch {
      continue // Removed while listing.
    }
    const { empty, ...rest } = summary
    if (empty || (!all && rest.via)) continue
    if (wanted && !rest.title.toLowerCase().includes(wanted)) continue
    if (directory && !(rest.directory && samePath(rest.directory, directory))) continue
    found.push({ ...rest, title: rest.title || "Untitled" })
    if (found.length >= limit) break
  }
  return found
}

export const readers = { opencode, claude, codex, antigravity }

/** Newest first. One app that cannot be read does not hide the others. */
export async function listConversations({ harnesses = HARNESSES, limit = 50, query = "", directory = "", all = false } = {}) {
  const errors = {}
  const groups = await Promise.all(
    harnesses.map(async (harness) => {
      try {
        return await readers[harness].list({ limit, query, directory, all })
      } catch (error) {
        errors[harness] = error instanceof Error ? error.message : String(error)
        return []
      }
    }),
  )
  return { conversations: groups.flat().sort((a, b) => b.updatedAt - a.updatedAt), errors }
}

/** With `last`, only the latest turns, and `more` says if there are earlier ones. */
export async function readConversation({ harness, id }, { last = 0 } = {}) {
  const { empty, ...conversation } = await readers[harness].read(id, { last })
  const turns = last ? conversation.turns.slice(-last) : conversation.turns
  return { ...conversation, title: conversation.title || "Untitled", turns, more: turns.length < conversation.turns.length }
}
