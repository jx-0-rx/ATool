// Paths, private state and the shared conversation format.
//
// A conversation is { harness, id, title, directory, model, createdAt, updatedAt, turns }.
// A turn is one user message and everything the agent answered to it:
// { id, at, user, reply, tools: [{ name, detail }], images, model, done, error, from }.
// Hidden reasoning is never copied. `from` names the harness a copied turn came from.

import { spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export const HARNESSES = ["opencode", "claude", "codex", "antigravity"]
export const HARNESS_NAMES = {
  opencode: "OpenCode",
  claude: "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
}

export function homeDir(env = process.env) {
  return env.USERPROFILE || env.HOME || os.homedir()
}

export function stateDir(env = process.env) {
  return env.ATOOL_CONVERSATIONS_DIR?.trim()
    ? path.resolve(env.ATOOL_CONVERSATIONS_DIR.trim())
    : path.join(homeDir(env), ".config", "opencode", "atool-conversations")
}

export function isSafeConversationId(value) {
  const id = String(value ?? "")
  // "." / ".." and any ".." segment could escape the brain/<id> folder.
  return Boolean(id) && id !== "." && id !== ".." && !id.includes("..") && /^[\w-]+(?:\.[\w-]+)*$/.test(id)
}

export function parseReference(value) {
  const match = /^(opencode|claude|codex|antigravity):([\w.-]+)$/.exec(String(value || "").trim())
  if (!match || !isSafeConversationId(match[2])) {
    throw new Error(`"${value}" is not a conversation. Use app:ID, for example codex:01a2b0f8-ea10-7d93.`)
  }
  return { harness: match[1], id: match[2] }
}

/** The user deleted the conversation, or it never existed. */
export function goneError(harness) {
  return Object.assign(new Error(`That ${HARNESS_NAMES[harness]} conversation no longer exists.`), { code: "GONE" })
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"))
  } catch {
    return fallback
  }
}

// Written to a temporary file first, so a reader never sees half a file.
export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  fs.writeFileSync(temp, JSON.stringify(value), { encoding: "utf8", mode: 0o600 })
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.renameSync(temp, file)
      return
    } catch (error) {
      // Windows refuses the rename while another process has the file open.
      if (attempt >= 20 || !["EPERM", "EACCES", "EBUSY"].includes(error?.code)) {
        fs.rmSync(temp, { force: true })
        throw error
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25)
    }
  }
}

// Runs `task` while holding a lock file. A lock left by a dead process is taken over.
export async function withLock(name, task, { waitMs = 20_000 } = {}) {
  const file = path.join(stateDir(), `${name}.lock`)
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const token = crypto.randomUUID()
  const content = `${process.pid}\n${token}`
  const deadline = Date.now() + waitMs
  for (;;) {
    try {
      fs.writeFileSync(file, content, { flag: "wx", mode: 0o600 })
      break
    } catch (error) {
      if (!["EEXIST", "EPERM", "EACCES"].includes(error?.code)) throw error
      const ownerText = readText(file).trim()
      const owner = Number(ownerText.split(/\s+/)[0])
      let stale = Boolean(owner) && !isAlive(owner)
      if (!owner) {
        // A crash between creating the file and writing the PID leaves a 0-byte
        // lock; treat it as stale only once it is old enough not to be that window.
        try {
          stale = Date.now() - fs.statSync(file).mtimeMs > 3000
        } catch {}
      }
      if (stale) {
        // Move the stale lock aside first: two waiters must never delete a lock
        // another process has just created.
        const staleFile = `${file}.stale-${process.pid}-${Math.random().toString(36).slice(2)}`
        try {
          fs.renameSync(file, staleFile)
          if (readText(staleFile).trim() === ownerText) {
            fs.rmSync(staleFile, { force: true })
          } else {
            try {
              fs.linkSync(staleFile, file)
            } catch {}
            fs.rmSync(staleFile, { force: true })
          }
        } catch {}
        continue
      }
      if (Date.now() > deadline) throw new Error("ATool is busy with another conversation. Try again in a moment.")
      await sleep(100)
    }
  }
  try {
    return await task()
  } finally {
    // Only remove the lock while it is still ours; a taken-over lock belongs to its new owner.
    try {
      if (readText(file).trim() === content) fs.rmSync(file, { force: true })
    } catch {}
  }
}

export function readText(file) {
  try {
    return fs.readFileSync(file, "utf8")
  } catch {
    return ""
  }
}

export function isAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === "EPERM"
  }
}

/** True while another program holds a lock on the file. The file itself can outlive it. */
export function isLocked(file) {
  if (!fs.existsSync(file)) return false
  if (process.platform !== "win32") {
    const [command, args] = process.platform === "darwin" ? ["lockf", ["-k", "-t", "0", file, "true"]] : ["flock", ["-n", file, "true"]]
    const result = spawnSync(command, args, { stdio: "ignore", timeout: 5000 })
    return !result.error && result.status !== 0
  }
  try {
    fs.readFileSync(file)
    return false
  } catch (error) {
    return error?.code !== "ENOENT"
  }
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function oneLine(value, limit = 160) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim()
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
}

const DETAIL_KEYS = ["command", "CommandLine", "file_path", "filePath", "AbsolutePath", "TargetFile", "path", "pattern", "query", "url", "description", "prompt"]

export function describeTool(name, input) {
  let value = input
  if (typeof value === "string") {
    try {
      value = JSON.parse(value)
    } catch {}
  }
  let detail = ""
  if (typeof value === "string") detail = value
  else if (value && typeof value === "object") {
    const key = DETAIL_KEYS.find((entry) => value[entry] !== undefined)
    const chosen = key ? value[key] : ""
    detail = Array.isArray(chosen) ? chosen.join(" ") : String(chosen ?? "")
  }
  return { name: String(name || "tool"), detail: oneLine(detail) }
}

export function newTurn(id, at, user, images = []) {
  return { id, at: toMillis(at), user: String(user || "").trim(), reply: "", tools: [], images, model: "", done: false, error: "" }
}

export function addReply(turn, text) {
  const value = String(text || "").trim()
  if (value) turn.reply = turn.reply ? `${turn.reply}\n\n${value}` : value
}

// A later user message means the earlier turn is over, even if it was interrupted.
export function closeEarlierTurns(turns) {
  for (const turn of turns.slice(0, -1)) turn.done = true
  return turns
}

export function toMillis(value) {
  if (typeof value === "number") return value
  const parsed = Date.parse(String(value || ""))
  return Number.isFinite(parsed) ? parsed : 0
}

// Copied answers carry this first line, so a copy can be recognized as one.
const COPIED = /^\[Reply from (OpenCode|Claude Code|Codex|Antigravity|another app), copied by ATool\]\n?/

export function copiedReplyHeader(harness) {
  return `[Reply from ${HARNESS_NAMES[harness] || "another app"}, copied by ATool]`
}

export function splitCopiedReply(text) {
  const match = COPIED.exec(text)
  if (!match) return undefined
  return { from: HARNESSES.find((id) => HARNESS_NAMES[id] === match[1]), text: text.slice(match[0].length) }
}

/** Shortens the note that ATool adds to messages between agents. */
export function withoutEnvelope(text) {
  return text.replace(/^\[Message from ([^\]\n]+) through ATool, hop [^\]\n]*\]\n[^\n]*\n\n/, "[Message from the $1 agent]\n\n")
}

export function replyText(turn) {
  const parts = []
  if (turn.reply) parts.push(turn.reply)
  if (turn.tools?.length) {
    const shown = turn.tools.slice(0, 12).map((tool) => `- ${tool.name}${tool.detail ? `: ${tool.detail}` : ""}`)
    if (turn.tools.length > shown.length) shown.push(`- and ${turn.tools.length - shown.length} more`)
    parts.push(`Tools used:\n${shown.join("\n")}`)
  }
  if (!parts.length) parts.push(turn.error ? `(No reply: ${turn.error})` : "(No reply)")
  return parts.join("\n\n")
}

export function userText(turn) {
  const count = turn.images?.length || 0
  const note = count ? `[${count} image${count === 1 ? "" : "s"} in the original conversation]` : ""
  return [turn.user, note].filter(Boolean).join("\n\n") || "(Empty message)"
}
