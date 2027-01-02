// Official Antigravity ACP bridge for Claude Code (`/v1/messages`), Codex CLI
// (`/v1/responses`) and OpenAI Chat Completions (`/v1/chat/completions`).
//
// Runs the unmodified Google Antigravity CLI (`agy acp --stdio
// --process-per-session --disable-telemetry`) over JSON-RPC 2.0 with persistent
// session reuse, thinking level selection (`thought_level`), streaming text and
// reasoning deltas, cancellation and real token usage reporting.
//
// Antigravity lists them too when it uses ATool's gateway instead of Google sign-in:
// there they run in this separate `agy`, which stays on the user's Google account.

import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import readline from "node:readline"
import { agyProcessCwd, googleAgyArgs, googleGeminiDir, withoutAtoolGatewayEnv } from "./agy-google-dir.mjs"
import { killTree, spawnPortable } from "./windows-shim.mjs"
import { sendJson, writeChunk } from "./opencode-gateway-adapters.mjs"
import { attachmentAsText, attachmentText, readParts, textOf } from "./content-parts.mjs"
import { callerDirectory } from "./opencode-harness.mjs"
import { ATOOL_VERSION } from "./gateway/version.mjs"

export const ANTIGRAVITY_PROVIDER_ID = "antigravity"
export const ANTIGRAVITY_ACP_MODES = new Set(["plan", "accept-edits", "auto"])

const MAX_ACP_SESSIONS = 64
const CANCEL_GRACE_MS = 10_000
const OAUTH_COLLIDING_ENV_KEYS = ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS"]

let activeAcpRuntime = null

export function resolveAntigravityAcpMode(value, env = process.env) {
  const raw = String(value ?? env?.ATOOL_ANTIGRAVITY_ACP_MODE ?? "accept-edits")
    .trim()
    .toLowerCase()
  return ANTIGRAVITY_ACP_MODES.has(raw) ? raw : "accept-edits"
}

function defaultCatalogFile(env = process.env) {
  const override = env.ATOOL_ANTIGRAVITY_MODEL_CATALOG?.trim()
  if (override) return path.resolve(override)
  const configDir = env.OPENCODE_CONFIG_DIR?.trim()
  if (configDir) return path.join(path.resolve(configDir), "antigravity-model-catalog.json")
  const home = env.USERPROFILE || env.HOME || os.homedir()
  return path.join(home, ".config", "opencode", "antigravity-model-catalog.json")
}

function isOrchestratorModelId(id) {
  return String(id || "").toLowerCase().includes("orchestrator")
}

function canonicalProvider(model) {
  const family = String(model?.protocolFamily || model?.family || model?.id || "").toLowerCase()
  if (family.includes("claude") || family.includes("anthropic")) return "anthropic"
  if (family.includes("gpt") || family.includes("openai")) return "openai"
  return "google"
}

function familyDefaults(id) {
  if (/claude/i.test(id)) return { context: 1000000, output: 128000, input: ["text", "image", "pdf"] }
  if (/gemini/i.test(id)) return { context: 1048576, output: 65536, input: ["text", "image", "audio", "video", "pdf"] }
  return { context: 200000, output: 32768, input: ["text"] }
}

/**
 * Dynamically discover Antigravity models from ATool's synced catalog file
 * (`antigravity-model-catalog.json`). Never hardcodes model lists or limits.
 */
export function discoverAntigravityModels({ env = process.env, catalogFile } = {}) {
  const file = catalogFile ? path.resolve(catalogFile) : defaultCatalogFile(env)
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"))
  } catch (error) {
    if (error?.code === "ENOENT") return []
    throw error
  }
  const rawModels = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.models)
      ? parsed.models
      : parsed?.models && typeof parsed.models === "object"
        ? Object.values(parsed.models)
        : []
  const models = []
  for (const model of rawModels) {
    if (!model || typeof model !== "object") continue
    const id = String(model.id || "").trim()
    if (!id || isOrchestratorModelId(id)) continue
    const name = typeof model.name === "string" && model.name.trim() ? model.name.trim() : id
    // ACP mode never reads the limits, so use what Antigravity gives each family.
    const defaults = familyDefaults(id)
    const inputModalities = Array.isArray(model.inputModalities) ? model.inputModalities : defaults.input
    const variants = Array.isArray(model.variants) ? model.variants.map((v) => String(v)) : []
    const defaultVariant =
      typeof model.defaultVariant === "string" && model.defaultVariant ? model.defaultVariant : variants[0] || ""
    models.push({
      id,
      name,
      family: typeof model.family === "string" ? model.family : id,
      provider: canonicalProvider(model),
      context: Number(model.context) || defaults.context,
      output: Number(model.output) || defaults.output,
      supportsImages: inputModalities.includes("image"),
      supportsPdf: inputModalities.includes("pdf"),
      supportsVideo: inputModalities.includes("video"),
      supportsThinking: model.supportsThinking !== false,
      variants,
      defaultVariant,
      modelInfo: model,
    })
  }
  return models
}

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

// ---------------------------------------------------------------------------
// Antigravity ACP runtime (`agy acp --stdio --process-per-session`)
// ---------------------------------------------------------------------------

function isExecutable(file) {
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile()) return false
    if (process.platform !== "win32") fs.accessSync(file, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

function resolveAgyBinary(env = process.env) {
  const override = env.ATOOL_ANTIGRAVITY_ACP_BIN?.trim() || env.AGY_BIN?.trim()
  if (override) return override
  const names = process.platform === "win32" ? ["agy.exe", "agy.cmd", "agy"] : ["agy"]
  const pathValue = env.PATH ?? env.Path ?? ""
  const dirs = pathValue.split(path.delimiter).filter(Boolean)
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name)
      if (isExecutable(candidate)) return candidate
    }
  }
  const home = env.HOME || env.USERPROFILE || os.homedir()
  const localAppData = env.LOCALAPPDATA || (home ? path.join(home, "AppData", "Local") : undefined)
  const fallbacks =
    process.platform === "win32"
      ? [
          ...(localAppData ? [path.join(localAppData, "agy", "bin", "agy.exe")] : []),
          ...(localAppData ? [path.join(localAppData, "Programs", "Antigravity", "bin", "agy.exe")] : []),
          ...(home ? [path.join(home, ".local", "bin", "agy.exe")] : []),
        ]
      : [
          ...(home ? [path.join(home, ".local", "bin", "agy"), path.join(home, "bin", "agy")] : []),
          "/opt/homebrew/bin/agy",
          "/usr/local/bin/agy",
          "/opt/Antigravity/bin/agy",
          "/usr/bin/agy",
        ]
  for (const candidate of fallbacks) {
    if (isExecutable(candidate)) return candidate
  }
  return "agy"
}

/** Without the CLI nothing can run these models, not even Antigravity 2.0. */
export function hasAgyBinary(env = process.env) {
  const binary = resolveAgyBinary(env)
  return binary !== "agy" && (!path.isAbsolute(binary) || isExecutable(binary))
}

function parseLauncherArgs(env = process.env) {
  const raw = env.ATOOL_ANTIGRAVITY_ACP_LAUNCHER_ARGS?.trim()
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.map((item) => String(item)) : []
  } catch {
    return []
  }
}

function buildAgyEnv(source = process.env) {
  const env = withoutAtoolGatewayEnv(source)
  if (process.platform === "win32") {
    const doomed = new Set(OAUTH_COLLIDING_ENV_KEYS.map((key) => key.toLowerCase()))
    for (const key of Object.keys(env)) {
      if (doomed.has(key.toLowerCase())) delete env[key]
    }
  } else {
    for (const key of OAUTH_COLLIDING_ENV_KEYS) delete env[key]
  }
  return env
}

function acpChunkText(update) {
  const content = update?.content
  if (typeof content === "string") return content
  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (typeof item === "string") return item
        if (isRecord(item) && typeof item.text === "string") return item.text
        return ""
      })
      .join("")
  }
  if (isRecord(content) && typeof content.text === "string") return content.text
  return ""
}

function stripHarnessBoilerplate(text) {
  return String(text || "")
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "")
    .replace(/<environment_context>[\s\S]*?<\/environment_context>/gi, "")
    .trim()
}

function extractWorkingDirFromMessages(messages, fallbackCwd = process.cwd()) {
  const patterns = [
    /<cwd>\s*([^<\r\n]+?)\s*<\/cwd>/i,
    /Primary working directory:\s*([^\r\n]+)/i,
    /Working directory:\s*([^\r\n]+)/i,
  ]
  for (const msg of Array.isArray(messages) ? messages : []) {
    const text = textOf(msg?.content)
    if (!text) continue
    for (const pattern of patterns) {
      const match = pattern.exec(text)
      if (!match?.[1]) continue
      const candidate = match[1].trim().replace(/^["'`]|["'`]$/g, "")
      if (!candidate) continue
      try {
        if (fs.statSync(candidate).isDirectory()) return path.resolve(candidate)
      } catch {}
    }
  }
  return path.resolve(fallbackCwd)
}

/** An attachment as the ACP block agy reads: it opens PDFs and texts by itself. */
function attachmentBlock(part, capabilities) {
  const name = part.name || { pdf: "document.pdf", image: "image" }[part.kind] || "file"
  if (part.data) {
    if (part.kind === "image") return { type: "image", data: part.data, mimeType: part.mime }
    if (part.kind === "audio" && capabilities.audio) return { type: "audio", data: part.data, mimeType: part.mime }
    if (part.kind !== "audio" && capabilities.embeddedContext) {
      const uri = `attachment:///${encodeURIComponent(name)}`
      const text = attachmentText(part)
      return { type: "resource", resource: { uri, ...(text === undefined ? { mimeType: part.mime, blob: part.data } : { mimeType: "text/plain", text }) } }
    }
  }
  // Every ACP agent accepts links; the model sees the address, not the content.
  if (/^https?:/i.test(part.url || "")) return { type: "resource_link", uri: part.url, name: part.name || part.url.split("/").pop() || part.url, mimeType: part.mime }
  return { type: "text", text: attachmentAsText(part) }
}

function promptBlocks(messages, capabilities) {
  const blocks = []
  const onlyBoilerplate = []
  for (const message of messages) {
    for (const part of readParts(message?.content)) {
      if (part.kind !== "text") {
        blocks.push(attachmentBlock(part, capabilities))
        continue
      }
      const cleaned = stripHarnessBoilerplate(part.text)
      if (cleaned) blocks.push({ type: "text", text: cleaned })
      else if (part.text.trim()) onlyBoilerplate.push(part.text.trim())
    }
  }
  if (blocks.length === 0 && onlyBoilerplate.length > 0) blocks.push({ type: "text", text: onlyBoilerplate.join("\n\n") })
  return blocks
}

/** Turns as text, with their attachments in the order they are mentioned. */
function historyBlocks(messages, title, capabilities) {
  const lines = []
  const attachments = []
  for (const message of messages) {
    const text = readParts(message?.content)
      .map((part) => {
        if (part.kind === "text") return stripHarnessBoilerplate(part.text)
        const block = attachmentBlock(part, capabilities)
        if (block.type === "text") return block.text
        attachments.push(block)
        return `[${part.name || part.kind}, attached below]`
      })
      .filter(Boolean)
      .join("\n")
    const calls = (Array.isArray(message?.tool_calls) ? message.tool_calls : [])
      .map((call) => `[called tool ${call?.function?.name || "tool"}(${call?.function?.arguments ?? ""})]`)
      .join("\n")
    const line = [text, calls].filter(Boolean).join("\n")
    const role = String(message?.role || "user").toLowerCase()
    if (line) lines.push(`${role === "assistant" ? "Assistant" : role === "tool" ? "Tool" : "User"}: ${line}`)
  }
  return lines.length > 0 ? [{ type: "text", text: `${title}\n${lines.join("\n\n")}` }, ...attachments] : []
}

function buildAcpPromptBlocks(messages, isContinuation, capabilities = {}) {
  const conversation = (Array.isArray(messages) ? messages : []).filter(
    (message) => isRecord(message) && !["system", "developer"].includes(String(message.role || "").toLowerCase()),
  )
  const isUser = (message) => String(message?.role || "").toLowerCase() === "user"
  // Codex sends environment_context as one user message followed by the real
  // prompt in the next one, so the last run of user messages goes together.
  let end = conversation.length
  while (end > 0 && !isUser(conversation[end - 1])) end -= 1
  let start = end
  while (start > 0 && isUser(conversation[start - 1])) start -= 1

  const blocks = promptBlocks(conversation.slice(start, end), capabilities)
  // A new agy session receiving an older conversation needs its earlier turns.
  const history = isContinuation ? [] : historyBlocks(conversation.slice(0, start), "[Prior conversation context]", capabilities)
  if (history.length > 0) blocks.unshift(...history, { type: "text", text: "[Current user message]" })
  // Work another model already did for this message, such as its tool results.
  blocks.push(...historyBlocks(conversation.slice(end), "[Work already done for this message; continue from here]", capabilities))
  return blocks.length > 0 ? blocks : [{ type: "text", text: "Continue." }]
}

function asFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function acpUsageToOpenAI(raw, contextUsed) {
  const r = isRecord(raw) ? raw : undefined
  const rawInput = asFiniteNumber(r?.inputTokens) ?? asFiniteNumber(r?.input_tokens)
  const rawOutput = asFiniteNumber(r?.outputTokens) ?? asFiniteNumber(r?.output_tokens)
  const rawTotal = asFiniteNumber(r?.totalTokens) ?? asFiniteNumber(r?.total_tokens)
  const rawCacheRead = asFiniteNumber(r?.cachedReadTokens) ?? asFiniteNumber(r?.cached_read_tokens) ?? 0
  const rawCacheWrite = asFiniteNumber(r?.cachedWriteTokens) ?? asFiniteNumber(r?.cached_write_tokens) ?? 0
  const reasoning = asFiniteNumber(r?.thoughtTokens) ?? asFiniteNumber(r?.thought_tokens) ?? 0

  const derivedInput =
    rawTotal !== undefined && rawOutput !== undefined ? Math.max(0, rawTotal - rawOutput) : undefined
  const uncachedInput = rawInput ?? derivedInput
  const context = asFiniteNumber(contextUsed)

  const promptTokens =
    uncachedInput !== undefined
      ? uncachedInput + rawCacheRead + rawCacheWrite
      : context !== undefined && context > 0
        ? context
        : 0
  const completionTokens = rawOutput ?? 0

  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
    prompt_tokens_details: { cached_tokens: Math.min(promptTokens, rawCacheRead) },
    completion_tokens_details: { reasoning_tokens: reasoning },
  }
}

function mapAcpStopReason(stopReason) {
  const normalized = String(stopReason || "").toLowerCase()
  if (normalized === "max_tokens" || normalized === "length") return "length"
  if (normalized === "refusal" || normalized === "content_filter") return "content_filter"
  return "stop"
}

const thoughtOption = (configOptions) =>
  (Array.isArray(configOptions) ? configOptions : []).find((opt) => opt?.id === "thought_level" || opt?.category === "thought_level")

function resolveAcpThoughtLevel(requested, sessionConfigOptions, entry) {
  const thoughtOpt = thoughtOption(sessionConfigOptions)
  const allowed = Array.isArray(thoughtOpt?.options)
    ? thoughtOpt.options.map((opt) => String(opt?.value ?? "").trim().toLowerCase()).filter(Boolean)
    : []

  const raw = String(requested || entry?.variant || entry?.modelInfo?.defaultVariant || "")
    .trim()
    .toLowerCase()
  if (!raw) return ""
  if (allowed.length === 0) return raw
  if (allowed.includes(raw)) return raw
  if (raw === "max" && allowed.includes("xhigh")) return "xhigh"
  if (raw === "xhigh" && allowed.includes("max")) return "max"
  if (raw === "minimal" && allowed.includes("low")) return "low"
  return ""
}

// What is particular to agy. `opencode-acp.mjs` describes OpenCode in the same way.
const AGY_AGENT = {
  name: "agy acp",
  needsLogin: true,
  configSignature(env) {
    return googleGeminiDir(env) || ""
  },
  start(cwd, env) {
    const args = [...parseLauncherArgs(env), "acp", "--stdio", "--process-per-session", "--disable-telemetry", ...googleAgyArgs(env)]
    return spawnPortable(resolveAgyBinary(env), args, {
      cwd: agyProcessCwd(cwd, env),
      env: buildAgyEnv(env),
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    })
  },
  notFound: (env) => `Antigravity CLI (${resolveAgyBinary(env)}) was not found. Install it and sign in with "agy".`,
  async prepare(runtime, session, { mode, fullAccess }) {
    // "default" is the calling harness's asking mode; agy only knows plan/accept-edits/auto.
    const base = resolveAntigravityAcpMode(mode === "default" || !mode ? undefined : mode, runtime.env)
    const requested = fullAccess && base !== "plan" ? "auto" : base
    if (session.lastMode === requested) return
    await runtime.request(
      "session/set_mode",
      { sessionId: session.acpSessionId, modeId: requested },
      { timeoutMs: 10_000 },
    )
    session.lastMode = requested
  },
}

export class AcpGatewayRuntime {
  constructor(env = process.env, agent = AGY_AGENT) {
    this.env = env
    this.agent = agent
    this.child = null
    this.rl = null
    this.pending = new Map()
    this.sessions = new Map()
    this.activeTurns = new Map()
    this.nextId = 1
    this.closed = false
    this.stderrTail = ""
    this.startPromise = null
    this.promptCapabilities = {}
    this.configSignature = ""
  }

  async ensureStarted(cwd) {
    if (this.startPromise) return this.startPromise
    const nextSignature =
      typeof this.agent.configSignature === "function" ? String(this.agent.configSignature(this.env) ?? "") : ""
    if (this.child && !this.closed) {
      if (nextSignature === this.configSignature || this.activeTurns.size > 0) return
      // Antigravity switched between Google sign-in and ATool gateway mode while this
      // runtime was alive; respawn with the updated `--gemini_dir` so `--process-per-session`
      // workers do not read the gateway's model list as Google's.
      this.dispose()
    }
    this.startPromise = this.#spawnAndInit(cwd, nextSignature).finally(() => {
      this.startPromise = null
    })
    return this.startPromise
  }

  async #spawnAndInit(cwd, signature = "") {
    this.closed = false
    this.stderrTail = ""
    this.configSignature = signature
    const child = this.agent.start(cwd, this.env)
    this.child = child
    const rl = readline.createInterface({ input: child.stdout })
    this.rl = rl

    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (chunk) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-4000)
    })
    child.stdin.on("error", () => {})
    child.stdout.on("error", () => {})
    child.stderr.on("error", () => {})

    rl.on("line", (line) => this.#handleLine(line))
    child.on("error", (error) => {
      this.#handleExit(child, error?.code === "ENOENT" ? new Error(this.agent.notFound(this.env)) : error)
    })
    child.on("close", (code, signal) => {
      const tail = this.stderrTail.trim().split(/\r?\n/).slice(-4).join(" | ")
      this.#handleExit(
        child,
        new Error(
          `${this.agent.name} exited unexpectedly (code=${code ?? "?"}, signal=${signal ?? "none"})${tail ? `: ${tail}` : ""}`,
        ),
      )
    })

    try {
      const initialized = await this.request(
        "initialize",
        {
          protocolVersion: 1,
          clientInfo: { name: "atool-gateway", version: ATOOL_VERSION },
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        },
        { timeoutMs: 30_000 },
      )
      const declared = initialized?.agentCapabilities?.promptCapabilities
      this.promptCapabilities = isRecord(declared) ? declared : {}
      if (!this.agent.needsLogin) return
      try {
        await this.request("authenticate", { methodId: "oauth-personal" }, { timeoutMs: 30_000 })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (!/Method not found|Unsupported client method|-32601|already (authenticated|logged in|signed in)/i.test(message)) {
          throw error
        }
      }
    } catch (error) {
      this.dispose()
      throw error
    }
  }

  #handleExit(child, error) {
    if (this.child !== child) return
    this.closed = true
    this.child = null
    try {
      this.rl?.close()
    } catch {}
    this.rl = null
    this.sessions.clear()
    for (const entry of this.pending.values()) {
      if (entry.timer) clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pending.clear()
    this.activeTurns.clear()
  }

  #write(payload) {
    if (this.closed || !this.child?.stdin?.writable) return false
    try {
      this.child.stdin.write(`${JSON.stringify(payload)}\n`)
      return true
    } catch {
      return false
    }
  }

  #handleLine(line) {
    const trimmed = String(line || "").trim()
    if (!trimmed) return
    let message
    try {
      message = JSON.parse(trimmed)
    } catch {
      return
    }
    // `null` or a bare number is valid JSON but not a message.
    if (!isRecord(message)) return
    if (message.id !== undefined && message.method === undefined) {
      const entry = this.pending.get(Number(message.id))
      if (!entry) return
      if (entry.timer) clearTimeout(entry.timer)
      this.pending.delete(Number(message.id))
      if (message.error) {
        const text =
          typeof message.error?.message === "string" ? message.error.message : JSON.stringify(message.error)
        entry.reject(
          new Error(`${text}${message.error?.code !== undefined ? ` (ACP code ${message.error.code})` : ""}`),
        )
      } else {
        entry.resolve(message.result)
      }
      return
    }
    if (message.id !== undefined && typeof message.method === "string") {
      this.#handleServerRequest(message.id, message.method, message.params)
      return
    }
    if (message.method === "session/update" && isRecord(message.params?.update)) {
      const acpSessionId = String(message.params.sessionId ?? "")
      const listener = this.activeTurns.get(acpSessionId)
      if (listener) listener(message.params.update)
    }
  }

  #handleServerRequest(id, method, params) {
    if (method === "session/request_permission") {
      const acpSessionId = String(params?.sessionId ?? "")
      const sessionMeta = [...this.sessions.values()].find((item) => item.acpSessionId === acpSessionId)
      const acpMode = sessionMeta?.acpMode || resolveAntigravityAcpMode(undefined, this.env)
      const allowCommands = this.env.ATOOL_ANTIGRAVITY_ACP_ALLOW_COMMANDS === "1" || acpMode === "auto"
      const options = Array.isArray(params?.options) ? params.options : []
      const allow =
        options.find((option) => option?.kind === "allow_always") ??
        options.find((option) => option?.kind === "allow_once") ??
        options.find((option) => /allow|approve|proceed/i.test(`${option?.optionId ?? ""} ${option?.kind ?? ""}`))
      const deny =
        options.find((option) => option?.kind === "reject_once") ??
        options.find((option) => option?.kind === "reject_always") ??
        options.find((option) => /deny|reject|cancel/i.test(`${option?.optionId ?? ""} ${option?.kind ?? ""}`))
      const toolCall = params?.toolCall ?? {}
      const kind = String(toolCall.kind ?? "").toLowerCase()
      const title = String(toolCall.title ?? toolCall.name ?? "")
      const isDangerous = kind === "execute" || kind === "delete" || /\b(delete|remove|rm -|del )\b/i.test(title)
      const isWrite = kind === "edit" || kind === "write" || isDangerous
      const shouldDeny =
        acpMode === "plan" ? isWrite : acpMode === "accept-edits" ? !allowCommands && isDangerous : false
      if (sessionMeta?.onPermission) {
        const answer = (allowed) => {
          const option = allowed ? options.find((item) => item?.kind === "allow_once") ?? allow : deny
          this.#write({
            jsonrpc: "2.0",
            id,
            result: { outcome: option ? { outcome: "selected", optionId: option.optionId } : { outcome: "cancelled" } },
          })
        }
        sessionMeta.onPermission({ toolCall }).then(answer, () => answer(false))
        return
      }
      const outcome = shouldDeny
        ? deny
          ? { outcome: "selected", optionId: deny.optionId }
          : { outcome: "cancelled" }
        : allow
          ? { outcome: "selected", optionId: allow.optionId }
          : { outcome: "cancelled" }
      this.#write({ jsonrpc: "2.0", id, result: { outcome } })
      return
    }
    this.#write({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Unsupported client method: ${method}` },
    })
  }

  request(method, params, options = {}) {
    if (this.closed || !this.child) {
      return Promise.reject(new Error(`Cannot call ${method}: the ${this.agent.name} process is not running`))
    }
    const id = this.nextId++
    const timeoutMs = options.timeoutMs ?? 30_000
    return new Promise((resolve, reject) => {
      let timer
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          if (!this.pending.has(id)) return
          this.pending.delete(id)
          reject(new Error(`ACP request ${method} timed out (${timeoutMs} ms)`))
        }, timeoutMs)
      }
      this.pending.set(id, { resolve, reject, timer })
      if (!this.#write({ jsonrpc: "2.0", id, method, params })) {
        if (timer) clearTimeout(timer)
        this.pending.delete(id)
        reject(new Error(`Could not write to ${this.agent.name} (${method})`))
      }
    })
  }

  notify(method, params) {
    this.#write({ jsonrpc: "2.0", method, params })
  }

  async ensureSession(sessionKey, cwd, acpMode) {
    const existing = this.sessions.get(sessionKey)
    if (existing && existing.acpSessionId) {
      this.sessions.delete(sessionKey)
      this.sessions.set(sessionKey, existing)
      return { session: existing, isContinuation: existing.turns > 0 }
    }
    const created = await this.request("session/new", { cwd, mcpServers: [] }, { timeoutMs: 30_000 })
    const acpSessionId = String(created?.sessionId ?? "")
    if (!acpSessionId) throw new Error(`${this.agent.name} did not return a sessionId`)
    const session = {
      sessionKey,
      acpSessionId,
      cwd,
      acpMode,
      configOptions: Array.isArray(created?.configOptions) ? created.configOptions : [],
      lastModelKey: "",
      lastMode: "",
      turns: 0,
      queue: Promise.resolve(),
    }
    if (this.sessions.size >= MAX_ACP_SESSIONS) {
      const oldest = [...this.sessions.values()].find((item) => !this.activeTurns.has(item.acpSessionId))
      if (oldest) this.closeSession(oldest)
    }
    this.sessions.set(sessionKey, session)
    return { session, isContinuation: false }
  }

  /** Starts the session over, in place so the turns already waiting for it keep their order. */
  async renewSession(session) {
    const previous = session.acpSessionId
    const created = await this.request("session/new", { cwd: session.cwd, mcpServers: [] }, { timeoutMs: 30_000 })
    const acpSessionId = String(created?.sessionId ?? "")
    if (!acpSessionId) throw new Error(`${this.agent.name} did not return a sessionId`)
    Object.assign(session, {
      acpSessionId,
      configOptions: Array.isArray(created?.configOptions) ? created.configOptions : [],
      lastModelKey: "",
      lastMode: "",
      turns: 0,
      seen: undefined,
    })
    void this.request("session/close", { sessionId: previous }, { timeoutMs: 5_000 }).catch(() => {})
  }

  closeSession(session) {
    if (this.sessions.get(session.sessionKey) === session) this.sessions.delete(session.sessionKey)
    void this.request("session/close", { sessionId: session.acpSessionId }, { timeoutMs: 5_000 }).catch(() => {})
  }

  dispose() {
    if (this.closed && !this.child) return
    const child = this.child
    this.closed = true
    this.child = null
    try {
      this.rl?.close()
    } catch {}
    this.rl = null
    this.sessions.clear()
    this.activeTurns.clear()
    const error = new Error(`${this.agent.name} was closed`)
    for (const entry of this.pending.values()) {
      if (entry.timer) clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pending.clear()
    try {
      child?.stdin?.end()
    } catch {}
    killTree(child)
  }
}

function getAcpRuntime(env = process.env) {
  if (!activeAcpRuntime) activeAcpRuntime = new AcpGatewayRuntime(env)
  return activeAcpRuntime
}

export function disposeAntigravityAcpRuntime() {
  if (!activeAcpRuntime) return
  activeAcpRuntime.dispose()
  activeAcpRuntime = null
}

/**
 * Run one turn in the official `agy acp` runtime. `messages` may be a function
 * that receives whether agy already holds this conversation. Returns undefined
 * when the caller cancelled.
 */
export function runAntigravityTurn({ env = process.env, ...turn }) {
  return runAcpTurn(getAcpRuntime(env), turn)
}

const plain = (text) => String(text || "").replace(/\s+/g, " ").trim()
const isRole = (message, role) => String(message?.role || "").toLowerCase() === role

/** The user messages of a conversation, without what each app adds around them. */
function userTexts(messages) {
  return messages.filter((message) => isRole(message, "user")).map((message) => plain(stripHarnessBoilerplate(textOf(message.content))))
}

/**
 * Whether these messages continue what the agent's session already holds. Chats that
 * start the same way, turns answered by another model and compacted conversations do
 * not, and get a new session with the whole history.
 */
function continuesSession(seen, messages) {
  if (!seen) return true
  const users = userTexts(messages)
  if (users.length <= seen.users.length || seen.users.some((text, index) => text !== users[index])) return false
  let count = 0
  let reply = ""
  let replies = 0
  for (const message of messages) {
    if (isRole(message, "user")) count += 1
    else if (isRole(message, "assistant") && count >= seen.users.length) {
      // Another reply after a later user message was not written in this session.
      if (count > seen.users.length) return false
      reply += ` ${textOf(message.content)}`
      replies += 1
    }
  }
  const sent = plain(reply).slice(0, 200)
  const own = plain(seen.reply).slice(0, 200)
  return replies === 0 ? !own : sent === own || (sent.length > 0 && own.startsWith(sent))
}

export async function runAcpTurn(runtime, {
  entry,
  messages,
  cwd,
  sessionKey,
  mode,
  effort,
  signal,
  onUpdate,
  onPermission,
  fullAccess = false,
  isCancelled = () => signal?.aborted,
}) {
  const { agent, env } = runtime
  await runtime.ensureStarted(cwd)
  const { session } = await runtime.ensureSession(`${sessionKey}::${cwd}`, cwd, mode)

  // Serialize turns on the same ACP session so session/update streams never interleave.
  const previousTurn = session.queue
  let releaseQueue
  session.queue = new Promise((resolve) => {
    releaseQueue = resolve
  })
  await previousTurn

  let abortCleanup
  let cancelTimer
  try {
    // Per-turn callbacks and mode must not be overwritten while the previous turn is running.
    session.acpMode = mode
    session.onPermission = onPermission
    if (Array.isArray(messages) && session.turns > 0 && !continuesSession(session.seen, messages)) await runtime.renewSession(session)
    const isContinuation = session.turns > 0
    if (isCancelled()) return

    await agent.prepare(runtime, session, { mode, fullAccess, cwd })

    const requestedVariant =
      (typeof effort === "string" && effort.trim().toLowerCase()) ||
      (typeof env?.ATOOL_ANTIGRAVITY_VARIANT === "string" && env.ATOOL_ANTIGRAVITY_VARIANT.trim().toLowerCase()) ||
      ""
    const modelKey = `${entry.upstreamId}#${requestedVariant}`
    if (session.lastModelKey !== modelKey) {
      // The thinking levels depend on the model, so the reply to the first change matters.
      const setOption = async (configId, value) => {
        const changed = await runtime.request("session/set_config_option", { sessionId: session.acpSessionId, configId, value }, { timeoutMs: 10_000 })
        if (Array.isArray(changed?.configOptions)) session.configOptions = changed.configOptions
      }
      await setOption("model", entry.upstreamId)
      const thoughtLevel = resolveAcpThoughtLevel(requestedVariant, session.configOptions, entry)
      const option = thoughtOption(session.configOptions)
      if (thoughtLevel && (option || agent === AGY_AGENT)) {
        try {
          await setOption(option?.id ?? "thought_level", thoughtLevel)
        } catch {}
      }
      session.lastModelKey = modelKey
    }

    const prompt =
      typeof messages === "function"
        ? buildAcpPromptBlocks(messages(isContinuation), false, runtime.promptCapabilities)
        : buildAcpPromptBlocks(messages, isContinuation, runtime.promptCapabilities)
    let lastContextUsed
    let reply = ""
    runtime.activeTurns.set(session.acpSessionId, (update) => {
      if (isCancelled()) return
      const used = update?.sessionUpdate === "usage_update" ? asFiniteNumber(update.used) : undefined
      if (used > 0) lastContextUsed = used
      if (update?.sessionUpdate === "agent_message_chunk") reply += acpChunkText(update) || ""
      onUpdate(update)
    })

    // The agent confirms a cancelled turn. If it never does, its session is given up so
    // the next message does not wait forever behind it.
    let giveUp
    const cancelled = new Promise((resolve) => (giveUp = resolve))
    if (signal) {
      const onAbort = () => {
        runtime.notify("session/cancel", { sessionId: session.acpSessionId })
        cancelTimer = setTimeout(() => {
          runtime.closeSession(session)
          giveUp()
        }, CANCEL_GRACE_MS)
        cancelTimer.unref?.()
      }
      if (signal.aborted) onAbort()
      else {
        signal.addEventListener("abort", onAbort, { once: true })
        abortCleanup = () => signal.removeEventListener("abort", onAbort)
      }
    }

    const turn = runtime.request("session/prompt", { sessionId: session.acpSessionId, prompt }, { timeoutMs: 0 })
    turn.catch(() => {})
    const result = await Promise.race([turn, cancelled])
    session.turns += 1
    if (Array.isArray(messages)) session.seen = { users: userTexts(messages), reply }
    if (isCancelled()) return
    return { usage: acpUsageToOpenAI(result?.usage, lastContextUsed), contextUsed: lastContextUsed, finishReason: mapAcpStopReason(result?.stopReason) }
  } finally {
    abortCleanup?.()
    clearTimeout(cancelTimer)
    runtime.activeTurns.delete(session.acpSessionId)
    releaseQueue()
  }
}

/** Side requests (titles, summaries) share the app's session ID but not its history. */
function conversationKey(sessionId, messages) {
  const users = messages.filter((message) => message?.role === "user")
  const first = users.map((message) => stripHarnessBoilerplate(textOf(message.content))).find(Boolean) || ""
  return `${sessionId || "__default__"}::${crypto.createHash("sha256").update(first).digest("hex").slice(0, 16)}`
}

/**
 * Handle an OpenAI `/v1/chat/completions` request (including translated Claude
 * Code `/v1/messages` and Codex `/v1/responses`) through any ACP stdio runtime.
 */
export async function handleAcpChat({
  entry,
  body,
  res,
  sessionId,
  signal,
  debug,
  env = process.env,
  runTurn,
  modeFor,
  cwdFor,
  label = "acp",
}) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  if (messages.length === 0) {
    sendJson(res, 400, { error: { message: "At least one message is required", type: "invalid_request_error" } })
    return
  }

  const id = `chatcmpl-${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`
  const created = Math.floor(Date.now() / 1000)
  const streaming = body?.stream === true
  const message = { role: "assistant", content: "" }
  const emitDelta = (delta) => {
    if (streaming) {
      if (!res.headersSent) {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
        })
        delta = { role: "assistant", content: "", ...delta }
      }
      writeChunk(res, {
        id,
        object: "chat.completion.chunk",
        created,
        model: entry.id,
        choices: [{ index: 0, delta, finish_reason: null }],
      })
      return
    }
    if (delta.content) message.content += delta.content
    if (delta.reasoning_content) message.reasoning_content = (message.reasoning_content || "") + delta.reasoning_content
  }

  const keepAlive = setInterval(() => {
    if (!streaming || res.writableEnded || res.destroyed) return
    if (res.headersSent) res.write(": keep-alive\n\n")
  }, 15_000)
  keepAlive.unref?.()

  try {
    const result = await runTurn({
      entry,
      messages,
      cwd: cwdFor
        ? cwdFor(messages)
        : callerDirectory(messages) || extractWorkingDirFromMessages(messages, process.cwd()),
      sessionKey: conversationKey(sessionId, messages),
      mode: modeFor(entry, env),
      effort: body?.reasoning_effort,
      signal,
      env,
      isCancelled: () => signal?.aborted || res.writableEnded || res.destroyed,
      onUpdate: (update) => {
        const kind = update?.sessionUpdate
        if (kind !== "agent_message_chunk" && kind !== "agent_thought_chunk") return
        const text = acpChunkText(update)
        if (text) emitDelta(kind === "agent_message_chunk" ? { content: text } : { reasoning_content: text })
      },
    })
    if (!result) return
    const { usage, finishReason } = result

    if (streaming) {
      if (!res.headersSent) {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
        })
      }
      writeChunk(res, {
        id,
        object: "chat.completion.chunk",
        created,
        model: entry.id,
        choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
        usage,
      })
      writeChunk(res, "[DONE]")
      res.end()
      return
    }
    sendJson(res, 200, {
      id,
      object: "chat.completion",
      created,
      model: entry.id,
      choices: [{ index: 0, message, finish_reason: finishReason }],
      usage,
    })
  } catch (error) {
    if (signal?.aborted || res.writableEnded || res.destroyed) return
    const text = error instanceof Error ? error.message : String(error)
    debug?.(`${label} error`, { model: entry.id, message: text })
    if (streaming && res.headersSent) {
      writeChunk(res, { error: { message: text, type: "upstream_error" } })
      writeChunk(res, "[DONE]")
      res.end()
      return
    }
    sendJson(res, 502, { error: { message: text, type: "upstream_error" } })
  } finally {
    clearInterval(keepAlive)
  }
}

/**
 * Handle an OpenAI `/v1/chat/completions` request (including translated Claude
 * Code `/v1/messages` and Codex `/v1/responses`) via the official `agy acp`
 * Agent Client Protocol stdio runtime.
 */
export async function handleAntigravityAcpChat({ entry, body, res, sessionId, signal, debug, env = process.env }) {
  return handleAcpChat({
    entry,
    body,
    res,
    sessionId,
    signal,
    debug,
    env,
    runTurn: runAntigravityTurn,
    modeFor: (item, runtimeEnv) => resolveAntigravityAcpMode(item?.acpMode, runtimeEnv),
    label: "antigravity-acp",
  })
}
