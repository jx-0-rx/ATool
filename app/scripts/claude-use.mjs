// OpenCode's and Antigravity's models in Claude Code, the Claude app and Remote Control.
//
// ATool's mod (claude-code-plugin/hooks/models.js) answers a turn in place of Claude when
// the user chose another model. A mod has no Node.js, so it starts this file:
//
//   --list    prints the models once
//   --serve   answers the turns of one Claude session, one JSON message per line
//
// `opencode acp` or `agy acp` run the turns. Claude Code stays signed in to claude.ai, no
// request of these turns goes to Anthropic's API and nothing listens on a port.

import fs from "node:fs"
import path from "node:path"
import readline from "node:readline"
import { pathToFileURL } from "node:url"
import { ANTIGRAVITY_PROVIDER_ID, discoverAntigravityModels, disposeAntigravityAcpRuntime, hasAgyBinary, runAntigravityTurn } from "./antigravity-harness.mjs"
import { atoolIntroMarkdown } from "./atool-intro.mjs"
import { withOpenCode } from "./antigravity-use.mjs"
import { describeTool, homeDir, isAlive, oneLine, readJson, stateDir, writeJson } from "./conversations/common.mjs"
import { openCodeRequest } from "./conversations/readers.mjs"
import { disposeOpenCodeAcpRuntime, listOpenCodeModels, runOpenCodeTurn } from "./opencode-acp.mjs"

// Claude is already in the app that asks, and Antigravity's models run in agy.
const ELSEWHERE = /^(antigravity.*|claude-agent)$/
const MAX_FILE_BYTES = 20 * 1024 * 1024

const cacheFile = () => path.join(stateDir(), "claude", "models.json")

function antigravityModels() {
  try {
    if (!hasAgyBinary()) return []
    return discoverAntigravityModels().map((model) => ({
      id: `${ANTIGRAVITY_PROVIDER_ID}/${model.id}`,
      upstreamId: model.id,
      name: model.name,
      group: "Antigravity",
      runner: "Antigravity",
      modelInfo: model.modelInfo,
    }))
  } catch {
    return []
  }
}

/** Every model that can answer. OpenCode is only started when there is no earlier list. */
export async function listClaudeModels() {
  const saved = readJson(cacheFile(), undefined)
  let models = saved
  try {
    models = await (saved?.length ? listOpenCodeModels(ELSEWHERE) : withOpenCode(() => listOpenCodeModels(ELSEWHERE)))
    if (models.length) writeJson(cacheFile(), models)
    else models = saved
  } catch {}
  return [...(models || []), ...antigravityModels()]
}

// What Claude Code records of its own commands says nothing to another model.
const COMMAND_ROWS = /<(command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat)>[\s\S]*?<\/\1>/g

/** The transcript as `$.session.messages()` gives it, in the shape the ACP runtime reads. */
export function claudeMessages(rows) {
  const messages = []
  for (const row of Array.isArray(rows) ? rows : []) {
    const text = String(row?.text || "").replace(COMMAND_ROWS, "").trim()
    const tools = (row?.toolUses || []).map((use) => {
      const { name, detail } = describeTool(use.tool, use.input)
      const said = typeof use.text === "string" ? use.text.slice(0, 2000) : ""
      return `[Used ${name}${detail ? `: ${detail}` : ""}${use.isError ? ", which failed" : ""}]${said ? `\n${said}` : ""}`
    })
    const content = [text, ...tools].filter(Boolean).join("\n")
    if (content) messages.push({ role: row.role === "assistant" ? "assistant" : "user", content })
  }
  return messages
}

/** What a model that answered `lastUser` before has not seen yet. */
export function unseenMessages(messages, lastUser) {
  const current = messages.findLastIndex((message) => message.role === "user")
  for (let index = current - 1; index >= 0 && lastUser; index -= 1) {
    if (messages[index].role !== "user" || messages[index].content !== lastUser) continue
    // Its own answer follows.
    return messages.slice(messages[index + 1]?.role === "assistant" ? index + 2 : index + 1)
  }
  return messages
}

/** The images of this message, and a note for what cannot be passed on. */
function withAttachments(content, attachments) {
  const parts = [{ type: "text", text: content }]
  for (const item of Array.isArray(attachments) ? attachments : []) {
    try {
      if (!item.file_path || fs.statSync(item.file_path).size > MAX_FILE_BYTES) throw new Error("not readable")
      const mime = String(item.media_type || "").trim() || (item.type === "document" ? "application/pdf" : "image/png")
      const data = fs.readFileSync(item.file_path).toString("base64")
      if (mime.toLowerCase().startsWith("image/")) {
        parts.push({ type: "image", source: { type: "base64", media_type: mime, data } })
      } else {
        // Text/PDF/other files must not become ACP image blocks (they require an image/* MIME type).
        parts.push({ type: "document", source: { type: "base64", media_type: mime, data } })
      }
    } catch {
      parts.push({ type: "text", text: `[The user attached ${item.type === "document" ? "a document" : "an image"} that Claude Code does not pass on. Ask for its path if you need it.]` })
    }
  }
  return parts.length > 1 ? parts : content
}

function toolTitle(toolCall) {
  const input = toolCall?.rawInput ?? {}
  return oneLine(input.CommandLine ?? input.command ?? toolCall?.locations?.[0]?.path ?? toolCall?.title ?? toolCall?.name ?? "a tool", 300)
}

/** Follows the session's permission mode; "ask" is for the person in front of Claude. */
export function permissionFor(mode, toolCall) {
  if (mode === "bypassPermissions") return "allow"
  if (mode === "plan" || mode === "dontAsk") return "deny"
  return mode === "acceptEdits" && toolCall?.kind === "edit" ? "allow" : "ask"
}

export class ClaudeTurns {
  constructor({ send, models = listClaudeModels, runTurn } = {}) {
    this.send = send
    this.models = models
    this.runTurn = runTurn ?? ((turn) => (turn.entry.runner === "OpenCode" ? runOpenCodeTurn(turn) : runAntigravityTurn(turn)))
    this.lastUser = new Map()
    this.waiting = new Map()
    this.known = new Map()
    this.current = undefined
  }

  receive(message) {
    if (message.op === "turn") {
      this.stop()
      void this.turn(message)
    } else if (message.op === "answer") {
      this.waiting.get(message.key)?.(message.allowed === true)
    } else if (message.op === "stop") {
      this.stop()
    }
  }

  stop() {
    this.current?.abort()
    for (const answer of this.waiting.values()) answer(false)
  }

  async find(ref) {
    if (!this.known.has(ref)) this.known = new Map((await this.models()).map((model) => [model.id, model]))
    const entry = this.known.get(ref)
    if (!entry) throw new Error("this model is no longer available")
    return entry
  }

  async turn({ id, ref, cwd, mode, session, messages: rows, attachments, effort }) {
    const abort = new AbortController()
    this.current = abort
    const reply = (value) => abort.signal.aborted || this.send({ id, ...value })
    const tools = new Set()
    let declined = 0
    let said = false
    let error = ""
    try {
      const entry = await this.find(ref)
      if (entry.runner === "OpenCode") await withOpenCode(() => openCodeRequest("GET", "/api/provider"))
      const messages = claudeMessages(rows)
      const last = messages.findLastIndex((message) => message.role === "user")
      if (last < 0) throw new Error("there is no message to answer")
      const asked = messages[last].content
      const seenKey = `${entry.runner}:${session}`
      const missed = unseenMessages(messages, this.lastUser.get(seenKey))
      const complete = (list) => list.map((message) => (message === messages[last] ? { ...message, content: withAttachments(asked, attachments) } : message))
      await this.runTurn({
        entry,
        cwd: cwd && fs.existsSync(cwd) ? cwd : homeDir(),
        sessionKey: `claude:${session}`,
        mode: mode === "plan" ? "plan" : "default",
        effort: typeof effort === "string" ? effort : "",
        fullAccess: mode === "bypassPermissions",
        signal: abort.signal,
        messages: (continues) => complete(continues ? missed : messages),
        onUpdate: (update) => {
          const kind = update?.sessionUpdate
          const text = update?.content?.text
          if (kind === "agent_message_chunk" && text) {
            said = true
            reply({ text })
          } else if (kind === "agent_thought_chunk" && text) {
            reply({ thought: text })
          } else if ((kind === "tool_call" || kind === "tool_call_update") && !tools.has(update.toolCallId)) {
            // OpenCode announces a tool before the model has written what to do with it.
            if (update.status === "pending" && Object.keys(update.rawInput ?? {}).length === 0) return
            tools.add(update.toolCallId)
            reply({ tool: `${update.kind === "execute" ? "Command" : "Tool"}: ${toolTitle(update)}` })
          }
        },
        onPermission: async ({ toolCall }) => {
          let decision = permissionFor(mode, toolCall)
          if (decision === "ask") {
            const key = `${id}:${toolCall?.toolCallId}`
            decision = await new Promise((resolve) => {
              this.waiting.set(key, (allowed) => resolve(allowed ? "allow" : "deny"))
              reply({ ask: { key, kind: toolCall?.kind === "edit" ? "edit" : toolCall?.kind === "execute" ? "command" : "tool", title: toolTitle(toolCall), runner: entry.runner } })
            })
            this.waiting.delete(key)
          }
          if (decision !== "allow") declined += 1
          return decision === "allow"
        },
      })
      if (!abort.signal.aborted) this.lastUser.set(seenKey, asked)
      if (!said) {
        error = declined
          ? "an action was not allowed"
          : "it ended without an answer"
      }
    } catch (failure) {
      error = (failure instanceof Error ? failure.message : String(failure)).replace(/\.\s*$/, "")
    }
    reply({ done: true, ...(error ? { error } : {}) })
    if (this.current === abort) this.current = undefined
  }
}

async function serve() {
  const turns = new ClaudeTurns({ send: (value) => process.stdout.write(`${JSON.stringify(value)}\n`) })
  process.stdout.on("error", () => {})
  let closing = false
  const close = () => {
    if (closing) return
    closing = true
    turns.stop()
    // The agents get a moment to stop their work before their programs are closed.
    setTimeout(() => {
      disposeAntigravityAcpRuntime()
      disposeOpenCodeAcpRuntime()
      setTimeout(() => process.exit(0), 300)
    }, 1_000)
  }
  readline.createInterface({ input: process.stdin }).on("line", (line) => {
    try {
      turns.receive(JSON.parse(line))
    } catch {}
  }).on("close", close)
  // Claude Code can end without closing this input.
  const parent = process.ppid
  setInterval(() => isAlive(parent) || close(), 2_000).unref()
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  if (process.argv[2] === "--serve") await serve()
  else if (process.argv[2] === "--intro") {
    process.stdout.write(atoolIntroMarkdown(), () => process.exit(0))
  } else if (process.argv[2] === "--list") {
    const models = (await listClaudeModels()).map(({ id, name, group }) => ({ ref: id, id: id.slice(id.indexOf("/") + 1), name, group }))
    process.stdout.write(JSON.stringify(models), () => process.exit(0))
  }
}
