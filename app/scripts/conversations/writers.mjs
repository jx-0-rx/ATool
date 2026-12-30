// Creates copies of conversations and adds turns to them, without calling a model.
//
// create({ title, directory, turns, from }) returns the new ID.
// append(id, turns) returns false when the app cannot take the turns now, for
// example because it is answering. The caller keeps them and tries again.
// Turns are { at, user, reply, tools, images, from }.

import { spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import readline from "node:readline"
import { HARNESS_NAMES, copiedReplyHeader, homeDir, isAlive, isLocked, oneLine, readJson, replyText, sleep, stateDir, userText, writeJson } from "./common.mjs"
import { antigravityApp, antigravityCli, antigravityCliIsOpen, prepareSteps } from "./antigravity-app.mjs"
import { claudeDir, claudeFile, claudeOpenSession, claudeSyncedFile, codexFile, openCodeRequest, readers } from "./readers.mjs"
import { codexHomeDir, resolveCodexBinary, spawnCodexProcess } from "../codex-runtime.mjs"

const usableDirectory = (directory) => (directory && fs.existsSync(directory) ? directory : homeDir())

// ---------------------------------------------------------------- OpenCode

let lastId = 0
const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
const randomText = (length) => Array.from(crypto.randomBytes(length), (byte) => BASE62[byte % 62]).join("")

// OpenCode sorts messages by ID, which starts with the time. Sessions sort backwards.
function openCodeId(prefix, at) {
  lastId = Math.max(lastId + 1, Math.round(at) * 4096)
  let value = BigInt(lastId) & 0xffffffffffffn
  if (prefix === "ses") value = ~value & 0xffffffffffffn
  return `${prefix}_${value.toString(16).padStart(12, "0")}${randomText(14)}`
}

const opencode = {
  async create({ title, directory, turns }) {
    const folder = usableDirectory(directory)
    const project = (await openCodeRequest("GET", `/api/session?${new URLSearchParams({ directory: folder, limit: "1" })}`)).data?.[0]?.projectID
    const tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
    const now = Date.now()
    lastId = 0
    const messages = turns.flatMap((turn, index) => {
      const at = turn.at || now - (turns.length - index) * 1000
      const model = String(turn.model || "")
      return [
        { id: openCodeId("msg", at), time: { created: at }, type: "user", text: userText(turn) },
        {
          id: openCodeId("msg", at + 1),
          time: { created: at + 1, completed: at + 1 },
          type: "assistant",
          agent: "build",
          model: { providerID: turn.from || "atool", id: model.replace(/^.*\//, "") || "copied" },
          content: [{ type: "text", text: replyText(turn) }],
          finish: "stop",
          cost: 0,
          tokens,
        },
      ]
    })
    lastId = 0
    const id = openCodeId("ses", now)
    const info = { id, projectID: project || "global", cost: 0, tokens, time: { created: now, updated: now }, title, location: { directory: folder } }
    await openCodeRequest("POST", "/api/experimental/session/import", { info, messages, location: { directory: folder } })
    return id
  },
  async append(id, turns) {
    for (const turn of turns) {
      const app = HARNESS_NAMES[turn.from] || "another app"
      await openCodeRequest("POST", `/api/session/${encodeURIComponent(id)}/synthetic`, {
        text: `The user continued this conversation in ${app}. ATool copied this turn.\n\nUser: ${userText(turn)}\n\n${app}: ${replyText(turn)}`,
        description: `From ${app}: ${oneLine(userText(turn), 100)}`,
        metadata: { atool: { from: turn.from, at: turn.at, turn: { user: userText(turn), reply: replyText(turn) } } },
        resume: false,
      })
    }
    return true
  },
}

// ---------------------------------------------------------------- Claude Code

function claudeEntries(turns, { sessionId, directory, parent = null }) {
  const lines = []
  const base = (at) => {
    const uuid = crypto.randomUUID()
    const entry = { parentUuid: parent, isSidechain: false, userType: "external", cwd: directory, sessionId, uuid, timestamp: new Date(at).toISOString() }
    parent = uuid
    return entry
  }
  for (const turn of turns) {
    const at = turn.at || Date.now()
    const images = (turn.images || []).filter((image) => image.data)
    const text = images.length ? turn.user : userText(turn)
    const content = images.length
      ? [
          ...(text ? [{ type: "text", text }] : []),
          ...images.map((image) => ({ type: "image", source: { type: "base64", media_type: image.mime, data: image.data } })),
        ]
      : text
    lines.push({ ...base(at), type: "user", message: { role: "user", content } })
    lines.push({
      ...base(at + 1),
      type: "assistant",
      atoolFrom: turn.from,
      message: {
        id: `msg_atool_${crypto.randomBytes(8).toString("hex")}`,
        type: "message",
        role: "assistant",
        model: "<synthetic>",
        content: [{ type: "text", text: replyText(turn) }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    })
  }
  return lines
}

const toLines = (entries) => `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`

function appendLines(file, text) {
  // O_APPEND ("a+") makes each append land at the end even with concurrent writers.
  const handle = fs.openSync(file, "a+")
  try {
    const { size } = fs.fstatSync(handle)
    const last = Buffer.alloc(1)
    if (size) fs.readSync(handle, last, 0, 1, size - 1)
    fs.writeSync(handle, `${size && last[0] !== 10 ? "\n" : ""}${text}`)
  } finally {
    fs.closeSync(handle)
  }
}

const claudeListens = (id) => fs.existsSync(path.join(stateDir(), "claude", "listening", id))

/** Turns that were waiting for a prompt when Claude Code closed. */
export const claudeHasLeftovers = (id) => fs.existsSync(claudeSyncedFile(id)) && !claudeOpenSession(id)

// Serializes synced-file updates with the Claude Code hook, which claims the
// file by rename under the same `<id>.json.lock` lock.
async function withClaudeSyncedLock(id, task) {
  const file = claudeSyncedFile(id)
  const lock = `${file}.lock`
  fs.mkdirSync(path.dirname(lock), { recursive: true, mode: 0o700 })
  const token = `${process.pid}\n${crypto.randomUUID()}`
  const deadline = Date.now() + 5000
  for (;;) {
    try {
      fs.writeFileSync(lock, token, { flag: "wx", mode: 0o600 })
      break
    } catch (error) {
      if (error?.code !== "EEXIST") throw error
      try {
        const owner = Number(fs.readFileSync(lock, "utf8").trim().split(/\s+/)[0])
        const staleByAge = Date.now() - fs.statSync(lock).mtimeMs > 10_000
        if ((owner && !isAlive(owner)) || staleByAge) fs.rmSync(lock, { force: true })
      } catch {}
      if (Date.now() > deadline) throw new Error("ATool is busy updating that Claude conversation. Try again in a moment.")
      await sleep(25)
    }
  }
  try {
    return await task()
  } finally {
    try {
      if (fs.readFileSync(lock, "utf8").trim() === token) fs.rmSync(lock, { force: true })
    } catch {}
  }
}

async function takeClaudeSynced(id) {
  return withClaudeSyncedLock(id, () => {
    const file = claudeSyncedFile(id)
    const { turns } = readJson(file, { turns: [] })
    fs.rmSync(file, { force: true })
    return turns.map((item) => item.turn).filter(Boolean)
  })
}

const claude = {
  async create({ title, directory, turns }) {
    const folder = usableDirectory(directory)
    const sessionId = crypto.randomUUID()
    const file = path.join(claudeDir(), "projects", folder.replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const entries = claudeEntries(turns, { sessionId, directory: folder })
    entries.push({ type: "custom-title", customTitle: title, sessionId })
    fs.writeFileSync(file, toLines(entries), { flag: "wx", mode: 0o600 })
    return sessionId
  },
  async append(id, turns) {
    if (claudeOpenSession(id)) {
      if (!claudeListens(id)) return false
      // The hook shows them now and gives them to Claude with the next prompt.
      await withClaudeSyncedLock(id, () => {
        const file = claudeSyncedFile(id)
        const waiting = readJson(file, { turns: [] }).turns
        const added = turns.map((turn) => {
          const app = HARNESS_NAMES[turn.from] || "another app"
          return { app, preview: oneLine(userText(turn), 100), text: `User: ${userText(turn)}\n${app}: ${replyText(turn)}`, turn: { ...turn, images: [] } }
        })
        writeJson(file, { turns: [...waiting, ...added] })
      })
      return true
    }
    const left = await takeClaudeSynced(id)
    const file = claudeFile(id)
    let parent = null
    let directory = ""
    let title
    const input = fs.createReadStream(file, { encoding: "utf8" })
    for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) {
      let entry
      try {
        entry = JSON.parse(line)
      } catch {
        continue
      }
      if (entry.type === "custom-title") title = entry
      if (entry.cwd) directory = entry.cwd
      if (entry.uuid && !entry.isSidechain) parent = entry.uuid
    }
    const entries = claudeEntries([...left, ...turns], { sessionId: id, directory, parent })
    // Claude Code looks for the title near the end of the file.
    appendLines(file, toLines(title ? [...entries, title] : entries))
    return true
  },
}

// ---------------------------------------------------------------- Codex

/** Runs `task(request, waitFor)` against a private `codex app-server` process. */
export async function withCodex(task, { timeoutMs = 60_000 } = {}) {
  const child = spawnCodexProcess(resolveCodexBinary(), ["app-server"], { cwd: homeDir(), windowsHide: true, stdio: ["pipe", "pipe", "ignore"] })
  const waiting = new Map()
  const events = []
  const watchers = new Set()
  let next = 0
  let failure
  const fail = (error) => {
    failure ??= error
    for (const { reject } of waiting.values()) reject(failure)
    for (const watcher of watchers) watcher.reject(failure)
  }
  child.on("error", () => fail(new Error("Codex is not installed or could not start.")))
  child.on("exit", () => fail(new Error("Codex closed before it finished.")))
  child.stdin.on("error", () => {})
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (message.id !== undefined && !message.method) {
      const entry = waiting.get(message.id)
      waiting.delete(message.id)
      if (message.error) entry?.reject(new Error(`Codex: ${oneLine(message.error.message, 200)}`))
      else entry?.resolve(message.result)
      return
    }
    events.push(message)
    for (const watcher of watchers) watcher.check()
  })
  const request = (method, params = {}) =>
    new Promise((resolve, reject) => {
      if (failure) return reject(failure)
      next += 1
      waiting.set(next, { resolve, reject })
      child.stdin.write(`${JSON.stringify({ id: next, method, params })}\n`)
    })
  const waitFor = (accept) =>
    new Promise((resolve, reject) => {
      const watcher = {
        reject,
        check: () => {
          const found = events.find(accept)
          if (!found) return
          watchers.delete(watcher)
          resolve(found)
        },
      }
      watchers.add(watcher)
      watcher.check()
    })
  const timer = setTimeout(() => fail(new Error("Codex took too long to answer.")), timeoutMs)
  try {
    await request("initialize", { clientInfo: { name: "atool", title: "ATool", version: "1" }, capabilities: { experimentalApi: true } })
    child.stdin.write('{"method":"initialized"}\n')
    return await task(request, waitFor)
  } finally {
    clearTimeout(timer)
    failure ??= new Error("closed")
    if (process.platform === "win32" && child.pid && child.exitCode === null) {
      spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" })
    } else child.kill()
  }
}

/** True while a Codex window has this conversation open. */
export function codexIsOpen(id) {
  return isLocked(path.join(codexHomeDir(), "thread-writer-locks", `${id}.lock`))
}

/** The number for the next line when Codex numbers the lines of this conversation, otherwise undefined. */
function nextCodexOrdinal(file) {
  const lines = fs.readFileSync(file, "utf8").split("\n").filter((line) => line.trim())
  if (lines.length === 0) throw new Error("This Codex conversation is empty, so nothing was added.")
  let first
  let last
  try {
    first = JSON.parse(lines[0])
    last = JSON.parse(lines.at(-1))
  } catch {
    throw new Error("This Codex conversation has a line ATool does not recognize, so nothing was added.")
  }
  if (first?.payload?.history_mode !== "paginated") return undefined
  // Codex refuses to continue a conversation whose last line has no number.
  const ordinal = last?.ordinal
  if (!Number.isInteger(ordinal)) throw new Error("This Codex conversation has a line ATool does not recognize, so nothing was added.")
  return ordinal + 1
}

function codexEntries(turns, { threadId, ordinal } = {}) {
  const paginated = ordinal !== undefined
  const at = (time) => new Date(time).toISOString()
  return turns.flatMap((turn) => {
    const turnId = `atool-${crypto.randomUUID()}`
    const time = turn.at || Date.now()
    const seconds = Math.floor(time / 1000)
    const user = userText(turn)
    const reply = replyText(turn)
    const completed = (item) => ({ type: "event_msg", payload: { type: "item_completed", thread_id: threadId, turn_id: turnId, item: { id: crypto.randomUUID(), ...item }, completed_at_ms: time } })
    return [
      { type: "event_msg", payload: { type: "task_started", turn_id: turnId, started_at: seconds, model_context_window: null, collaboration_mode_kind: "default" } },
      paginated
        ? completed({ type: "UserMessage", content: [{ type: "text", text: user, text_elements: [] }] })
        : { type: "event_msg", payload: { type: "user_message", message: user, local_images: [], local_audio: [], text_elements: [] } },
      { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: user }] } },
      paginated
        ? completed({ type: "AgentMessage", content: [{ type: "Text", text: reply }], phase: "final_answer" })
        : { type: "event_msg", payload: { type: "agent_message", message: reply, phase: null, memory_citation: null } },
      { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: reply }], atool_from: turn.from } },
      { type: "event_msg", payload: { type: "task_complete", turn_id: turnId, last_agent_message: null, started_at: seconds, completed_at: seconds } },
    ].map((entry) => ({ timestamp: at(time), ...(paginated && { ordinal: ordinal++ }), ...entry }))
  })
}

const codex = {
  async create({ title, directory, turns }) {
    const folder = usableDirectory(directory)
    // Codex imports Claude Code conversations, so ATool hands it one in that format.
    const temp = path.join(claudeDir(), "projects", `atool-codex-import-${process.pid}-${crypto.randomUUID()}`, `${crypto.randomUUID()}.jsonl`)
    fs.mkdirSync(path.dirname(temp), { recursive: true })
    try {
      const sessionId = path.basename(temp, ".jsonl")
      const plain = turns.map((turn) => ({ ...turn, user: userText(turn), images: [] }))
      fs.writeFileSync(temp, toLines([...claudeEntries(plain, { sessionId, directory: folder }), { type: "custom-title", customTitle: title, sessionId }]), { mode: 0o600 })
      return await withCodex(async (request, waitFor) => {
        const none = { plugins: [], skills: [], mcpServers: [], hooks: [], subagents: [], commands: [] }
        const { importId } = await request("externalAgentConfig/import", {
          migrationItems: [{ itemType: "SESSIONS", description: title, cwd: null, details: { ...none, sessions: [{ path: temp, cwd: folder, title }] } }],
        })
        const done = await waitFor((event) => event.method === "externalAgentConfig/import/completed" && event.params.importId === importId)
        const results = done.params.itemTypeResults || []
        const target = results.flatMap((result) => result.successes || [])[0]?.target
        if (!target) throw new Error(`Codex did not import it: ${oneLine(JSON.stringify(results.flatMap((result) => result.failures || [])), 200)}`)
        await request("thread/name/set", { threadId: target, name: title }).catch(() => {})
        return target
      })
    } finally {
      fs.rmSync(path.dirname(temp), { recursive: true, force: true })
    }
  },
  async append(id, turns) {
    if (codexIsOpen(id)) return false
    const file = codexFile(id)
    appendLines(file, toLines(codexEntries(turns, { threadId: id, ordinal: nextCodexOrdinal(file) })))
    return true
  },
}

// ---------------------------------------------------------------- Antigravity

const MAX_DIRECT_TEXT = 6000

// The first message is sent as the user; the hook adds the rest and stops before
// Antigravity calls a model.
async function addAntigravityTurns(id, turns, send) {
  const [first] = turns
  const direct = userText(first).length <= MAX_DIRECT_TEXT
  const text = direct ? userText(first) : `Copied from ${HARNESS_NAMES[first.from] || "another app"} by ATool`
  const steps = turns.flatMap((turn, index) => {
    const reply = replyText(turn)
    const app = HARNESS_NAMES[turn.from] || "Another app"
    return [
      ...(index || !direct ? [{ userMessage: userText(turn) }] : []),
      { systemMessage: { systemMessage: `${copiedReplyHeader(turn.from)}\n${reply}`, metadata: { user_markdown: `**${app}**\n\n${reply}` } } },
    ]
  })
  const prepared = prepareSteps(id, { match: text, steps, stop: true })
  try {
    await send(text)
    for (let waited = 0; waited < 20_000 && !prepared.used(); waited += 200) await sleep(200)
    if (!prepared.used()) throw new Error("Antigravity did not run ATool's hook. Reinstall ATool and reopen Antigravity.")
  } finally {
    prepared.cancel()
  }
}

async function waitUntilIdle(id, timeoutMs) {
  for (let waited = 0; ; waited += 400) {
    if (!(await antigravityApp("state", { id })).running) return true
    if (waited >= timeoutMs) return false
    await sleep(400)
  }
}

const antigravity = {
  async create({ title, directory, turns }) {
    const projectId = directory ? await readers.antigravity.projectFor(directory) : ""
    const { id } = await antigravityApp("create", { title, projectId })
    try {
      await addAntigravityTurns(id, turns, (text) => antigravityApp("send", { id, text }))
      await waitUntilIdle(id, 20_000)
      // The transcript is written a moment later.
      for (let waited = 0; waited < 10_000; waited += 200) {
        const copy = await readers.antigravity.read(id).catch(() => undefined)
        if (copy?.turns.length >= turns.length && copy.turns.at(-1).done) break
        await sleep(200)
      }
    } catch (error) {
      await antigravityApp("remove", { id }).catch(() => {})
      throw error
    }
    return id
  },
  async append(id, turns) {
    const { place, directory } = await readers.antigravity.summary(id)
    if (place === "cli") {
      if (antigravityCliIsOpen(id)) return false
      await addAntigravityTurns(id, turns, (text) => antigravityCli({ id, text, directory }))
      return true
    }
    if (!(await waitUntilIdle(id, 0))) return false
    await addAntigravityTurns(id, turns, (text) => antigravityApp("send", { id, text }))
    await waitUntilIdle(id, 20_000)
    return true
  },
}

export const writers = { opencode, claude, codex, antigravity }
