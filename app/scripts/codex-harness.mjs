// Full-harness bridge for native Codex CLI models (`codex/*`) using
// `codex app-server --stdio` with `isolatedDynamicTools: true`.
//
// Each session starts an isolated ephemeral thread with zero Codex built-in
// tools and zero inherited Codex instructions: the calling harness (OpenCode,
// Antigravity, Claude Code) supplies the exact system prompt (`baseInstructions`
// + `developerInstructions`) and tool declarations (`dynamicTools`). When the
// model invokes one or more dynamic tools (`item/tool/call`), the gateway
// pauses the JSON-RPC response, returns standard OpenAI `tool_calls` to the
// calling harness, waits for the next HTTP request carrying `role: "tool"`
// results, and sends `DynamicToolCallResponse` back into the live thread so the
// model resumes with prompt caching intact.

import crypto from "node:crypto"
import { spawn } from "node:child_process"
import { nativeCodexArgs, resolveCodexBinary, runCodexExecTurn, spawnCodexProcess } from "./codex-runtime.mjs"
import { sendJson, writeChunk } from "./opencode-gateway-adapters.mjs"
import { attachmentAsText, readParts, requestedSchema, responseFormatNote, textOf, toDataUrl, TOOL_ATTACHMENTS_TEXT } from "./content-parts.mjs"

const DEFAULT_TIMEOUT_SEC = 180
const SESSION_IDLE_TTL_MS = 10 * 60_000
const MAX_SESSIONS = 32
const MAX_IDLE_SESSIONS = 6
const PARALLEL_TOOL_FLUSH_FALLBACK_MS = 250
const DEFAULT_BASE_INSTRUCTIONS = "You are a helpful assistant."

function hashJson(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 24)
}

function killProcess(child) {
  if (!child || child.exitCode !== null) return
  try {
    if (process.platform === "win32" && child.pid) {
      spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" })
    } else {
      child.kill()
    }
  } catch {}
}

function textInput(text) {
  return { type: "text", text, text_elements: [] }
}

/** Codex takes text and images; audio only in models that declare it. */
function toUserInput(part, audio) {
  if (part.kind === "text") return textInput(part.text)
  if (part.kind === "image" && toDataUrl(part)) {
    return { type: "image", url: toDataUrl(part), ...(part.detail ? { detail: part.detail } : {}) }
  }
  if (part.kind === "audio" && audio && toDataUrl(part)) return { type: "audio", url: toDataUrl(part) }
  return textInput(attachmentAsText(part))
}

function toUserInputs(content, audio) {
  return readParts(content).map((part) => toUserInput(part, audio))
}

function extractInstructions(messages, toolChoiceNote = "") {
  const systemParts = []
  const developerParts = []
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message || typeof message !== "object") continue
    if (message.role === "system") {
      const text = textOf(message.content).trim()
      if (text) systemParts.push(text)
    } else if (message.role === "developer") {
      const text = textOf(message.content).trim()
      if (text) developerParts.push(text)
    }
  }
  if (toolChoiceNote) developerParts.push(toolChoiceNote)
  const baseInstructions = systemParts.join("\n\n") || developerParts.shift() || DEFAULT_BASE_INSTRUCTIONS
  const developerInstructions = developerParts.join("\n\n")
  return { baseInstructions, developerInstructions }
}

// Codex refuses the whole request if a tool has one of its own names (`exec_command`,
// `mcp__...`), as those of Claude Code and Codex do, or characters it does not accept.
function codexToolName(name) {
  return name
    .replace(/^mcp__/, "mcp-")
    .replace(/^exec_command$/, "exec-command")
    .replace(/[^a-zA-Z0-9_-]/g, "-")
}

function callerToolName(name, body) {
  if (!name.includes("-")) return name
  const names = (Array.isArray(body?.tools) ? body.tools : []).map((tool) => String(tool?.function?.name || "").trim())
  if (names.includes(name)) return name
  return names.find((candidate) => codexToolName(candidate) === name) || name
}

function mapDynamicTools(body) {
  const choice = body?.tool_choice
  if (choice === "none") return { dynamicTools: [], toolChoiceNote: "Do not call any tools on this turn." }
  const forcedName =
    choice && typeof choice === "object" ? String(choice?.function?.name || choice?.name || "").trim() : ""
  const rawTools = Array.isArray(body?.tools) ? body.tools : []
  const seen = new Set()
  const dynamicTools = []
  for (const tool of rawTools) {
    if (!tool || tool.type !== "function" || !tool.function?.name) continue
    const name = String(tool.function.name).trim()
    if (!name || seen.has(name)) continue
    if (forcedName && name !== forcedName) continue
    seen.add(name)
    const inputSchema =
      tool.function.parameters && typeof tool.function.parameters === "object" && !Array.isArray(tool.function.parameters)
        ? tool.function.parameters
        : { type: "object", properties: {} }
    dynamicTools.push({
      type: "function",
      name: codexToolName(name),
      description: typeof tool.function.description === "string" ? tool.function.description : "",
      inputSchema,
    })
  }
  let toolChoiceNote = ""
  if (forcedName) {
    toolChoiceNote = `You must call the tool '${codexToolName(forcedName)}' to answer this request.`
  } else if (choice === "required" && dynamicTools.length > 0) {
    toolChoiceNote = "You must call at least one of the declared tools on this turn."
  }
  return { dynamicTools, toolChoiceNote }
}

/** Earlier turns as text, plus their attachments in the order they are mentioned. */
function formatTranscriptHistory(messages) {
  const lines = []
  const attachments = []
  const textWithMarks = (content) =>
    readParts(content)
      .map((part) => {
        if (part.kind !== "image" && part.kind !== "audio") return attachmentAsText(part)
        attachments.push(part)
        return `[${part.kind} ${attachments.length}, attached below]`
      })
      .join("\n")
      .trim()
  for (const message of messages) {
    if (!message || typeof message !== "object") continue
    if (message.role === "system" || message.role === "developer") continue
    const text = textWithMarks(message.content)
    if (message.role === "assistant") {
      const calls = Array.isArray(message.tool_calls) ? message.tool_calls : []
      const parts = []
      if (text) parts.push(text)
      for (const call of calls) {
        const name = codexToolName(String(call?.function?.name || "tool"))
        const args = typeof call?.function?.arguments === "string" ? call.function.arguments : JSON.stringify(call?.function?.arguments ?? {})
        parts.push(`[called tool ${name}(${args})]`)
      }
      if (parts.length > 0) lines.push(`Assistant: ${parts.join("\n")}`)
    } else if (message.role === "tool") {
      if (text) lines.push(`ToolResult(${message.tool_call_id || "tool"}): ${text}`)
    } else if (text) {
      lines.push(`User: ${text}`)
    }
  }
  return { text: lines.join("\n\n"), attachments }
}

function buildInitialTurnInput(messages, audio) {
  const conversation = messages.filter(
    (message) => message && typeof message === "object" && message.role !== "system" && message.role !== "developer",
  )
  const latest = conversation.at(-1)?.role === "user" ? conversation.pop() : undefined
  const latestInputs = latest ? toUserInputs(latest.content, audio) : []
  if (conversation.length === 0) return latestInputs
  const prior = formatTranscriptHistory(conversation)
  const attachments = prior.attachments.map((part) => toUserInput(part, audio))
  if (!latest) return prior.text ? [textInput(prior.text), ...attachments] : []
  if (!prior.text) return latestInputs
  return [
    textInput(`Prior conversation history:\n\n${prior.text}${attachments.length > 0 ? "" : "\n\nLatest user message:"}`),
    ...attachments,
    ...(attachments.length > 0 ? [textInput("Latest user message:")] : []),
    ...latestInputs,
  ]
}

/** Tool results at the end of the conversation, with anything the user sent after them. */
function extractTrailingToolBatch(messages) {
  let end = messages.length - 1
  const extraParts = []
  while (end >= 0 && messages[end]?.role === "user") {
    extraParts.unshift(...readParts(messages[end].content).filter((part) => part.text !== TOOL_ATTACHMENTS_TEXT))
    end -= 1
  }
  const toolMessages = []
  while (end >= 0 && messages[end]?.role === "tool") {
    toolMessages.unshift(messages[end])
    end -= 1
  }
  return toolMessages.length > 0 ? { toolMessages, extraParts } : null
}

/** Identifies the conversation a thread belongs to, not just its length. */
function conversationMark(messages) {
  const first = messages.find((message) => message?.role === "user")
  return hashJson(readParts(first?.content).map(attachmentAsText))
}

function plainWords(text) {
  return String(text || "").replace(/\s+/g, " ").trim()
}

function toOpenAIUsage(tokenUsage) {
  const last = tokenUsage?.last || tokenUsage?.total || tokenUsage || {}
  const input = Number(last.inputTokens ?? last.input_tokens ?? 0) || 0
  const output = Number(last.outputTokens ?? last.output_tokens ?? 0) || 0
  const cached = Number(last.cachedInputTokens ?? last.cached_input_tokens ?? 0) || 0
  const reasoning = Number(last.reasoningOutputTokens ?? last.reasoning_output_tokens ?? 0) || 0
  const total = Number(last.totalTokens ?? last.total_tokens ?? input + output) || input + output
  return {
    prompt_tokens: input,
    completion_tokens: output,
    total_tokens: total,
    prompt_tokens_details: { cached_tokens: cached },
    completion_tokens_details: { reasoning_tokens: reasoning },
  }
}

function normalizeEffort(value) {
  const raw = String(value || "").trim().toLowerCase()
  // Codex defines its own levels per model and rejects unknown ones by itself.
  return /^[a-z]{2,12}$/.test(raw) ? raw : undefined
}

class CodexAppServerSession {
  constructor({ sessionKey, model, baseInstructions, developerInstructions, dynamicTools, configHash, env, debug }) {
    this.sessionKey = sessionKey
    this.model = model
    this.baseInstructions = baseInstructions
    this.developerInstructions = developerInstructions
    this.dynamicTools = dynamicTools
    this.configHash = configHash
    this.env = env
    this.debug = debug
    this.child = null
    this.buffer = ""
    this.stderr = ""
    this.nextId = 1
    this.threadId = ""
    this.rpcWaiters = new Map()
    this.pendingToolCalls = new Map() // callId -> { rpcId, tool, arguments }
    this.activeStep = null
    this.busy = false
    this.closed = false
    this.messageCount = 0
    this.conversation = ""
    this.lastAnswer = ""
    this.lastUsedAt = Date.now()
  }

  send(payload) {
    if (this.closed || !this.child || this.child.stdin.destroyed) {
      throw new Error("Codex app-server connection is closed")
    }
    this.child.stdin.write(`${JSON.stringify(payload)}\n`)
  }

  request(method, params, timeoutMs = 30_000) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.rpcWaiters.delete(id)
        reject(new Error(`Codex app-server '${method}' timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      timer.unref?.()
      this.rpcWaiters.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      })
      try {
        this.send({ jsonrpc: "2.0", id, method, params })
      } catch (error) {
        clearTimeout(timer)
        this.rpcWaiters.delete(id)
        reject(error)
      }
    })
  }

  async start() {
    if (this.closed) throw new Error("Codex session closed")
    const binary = resolveCodexBinary(this.env)
    this.child = spawnCodexProcess(binary, ["app-server", "--stdio", ...nativeCodexArgs(this.env)], {
      env: this.env,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    })
    this.child.stdin.on("error", (error) => {
      this.failAll(new Error(`Codex app-server input closed: ${error instanceof Error ? error.message : String(error)}`))
    })
    this.child.stderr.setEncoding("utf8")
    this.child.stderr.on("data", (chunk) => {
      this.stderr = (this.stderr + chunk).slice(-4000)
    })
    this.child.stdout.setEncoding("utf8")
    this.child.stdout.on("data", (chunk) => this.onStdout(chunk))
    this.child.on("error", (error) => this.failAll(new Error(`Codex app-server failed to start (${binary}): ${error.message}`)))
    this.child.once("exit", (code) => {
      const detail = this.stderr.trim().split(/\r?\n/).slice(-4).join(" | ")
      this.failAll(new Error(`Codex app-server exited (code ${code ?? "?"})${detail ? `: ${detail}` : ""}`))
    })
    await this.request(
      "initialize",
      {
        clientInfo: { name: "atool", title: "ATool", version: "0.6.0" },
        capabilities: { experimentalApi: true, requestAttestation: false },
      },
      15_000,
    )
    this.send({ jsonrpc: "2.0", method: "initialized", params: {} })
    const started = await this.request(
      "thread/start",
      {
        model: this.model,
        ephemeral: true,
        isolatedDynamicTools: true,
        experimentalRawEvents: true,
        environments: [],
        baseInstructions: this.baseInstructions,
        developerInstructions: this.developerInstructions,
        dynamicTools: this.dynamicTools,
      },
      20_000,
    )
    this.threadId = String(started?.thread?.id || started?.threadId || "")
    if (!this.threadId) throw new Error("Codex app-server thread/start did not return a thread id")
    this.lastUsedAt = Date.now()
    return this.threadId
  }

  onStdout(chunk) {
    this.buffer += chunk
    let newline
    while ((newline = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, newline).trim()
      this.buffer = this.buffer.slice(newline + 1)
      if (!line) continue
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        continue
      }
      this.onMessage(msg)
    }
  }

  onMessage(msg) {
    if (!msg || typeof msg !== "object") return
    // Server requests and notifications always carry `method`; responses do not.
    if (typeof msg.method === "string") {
      if (msg.id !== undefined) {
        this.onServerRequest(msg)
      } else {
        this.onServerNotification(msg)
      }
      return
    }
    if (msg.id !== undefined && this.rpcWaiters.has(msg.id)) {
      const waiter = this.rpcWaiters.get(msg.id)
      this.rpcWaiters.delete(msg.id)
      if (msg.error) {
        const err = new Error(msg.error.message || JSON.stringify(msg.error))
        err.rpcCode = msg.error.code
        waiter.reject(err)
      } else {
        waiter.resolve(msg.result)
      }
    }
  }

  onServerRequest(msg) {
    if (msg.method === "item/tool/call") {
      const params = msg.params || {}
      const callId = String(params.callId || `call_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`)
      const tool = String(params.tool || "")
      const args =
        typeof params.arguments === "string" ? params.arguments : JSON.stringify(params.arguments ?? {})
      const record = { rpcId: msg.id, callId, tool, arguments: args }
      this.pendingToolCalls.set(callId, record)
      if (this.activeStep) {
        this.activeStep.toolCalls.push(record)
        this.maybeFlushTools()
      }
      return
    }
    // Isolated dynamic-tools mode should not trigger built-in approvals; reject safely if any ever arrives.
    try {
      this.send({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32601, message: `Unsupported server request '${msg.method}' in isolated gateway mode` },
      })
    } catch {}
  }

  onServerNotification(msg) {
    const step = this.activeStep
    if (!step) return
    step.timer?.refresh?.()
    const params = msg.params || {}
    switch (msg.method) {
      case "item/agentMessage/delta":
        if (typeof params.delta === "string" && params.delta) {
          step.onDelta({ content: params.delta })
        }
        break
      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/textDelta":
        if (typeof params.delta === "string" && params.delta) {
          step.onDelta({ reasoning_content: params.delta })
        }
        break
      case "thread/tokenUsage/updated":
        if (params.tokenUsage) {
          step.usage = toOpenAIUsage(params.tokenUsage)
        }
        break
      case "rawResponseItem/completed": {
        const item = params.item
        if (item && (item.type === "function_call" || item.type === "custom_tool_call")) {
          step.expectedToolCalls += 1
        }
        break
      }
      case "rawResponse/completed":
        step.rawResponseCompleted = true
        this.maybeFlushTools()
        break
      case "turn/completed": {
        const status = params.turn?.status
        if (status === "failed") {
          const message = params.turn?.error?.message || "Codex turn failed"
          this.finishStepError(new Error(message))
          return
        }
        if (status === "interrupted") {
          this.finishStepError(new Error("Codex turn was interrupted"))
          return
        }
        this.finishStepSuccess({ finishReason: step.toolCalls.length > 0 ? "tool_calls" : "stop" })
        break
      }
      case "error": {
        if (params.willRetry === true) return
        const message = params.error?.message || params.message || "Codex app-server error"
        this.finishStepError(new Error(message))
        break
      }
      default:
        break
    }
  }

  maybeFlushTools() {
    const step = this.activeStep
    if (!step || step.toolCalls.length === 0) return
    if (step.rawResponseCompleted && step.toolCalls.length >= Math.max(1, step.expectedToolCalls)) {
      this.flushToolBatch()
      return
    }
    if (step.rawResponseCompleted && !step.flushTimer) {
      step.flushTimer = setTimeout(() => this.flushToolBatch(), PARALLEL_TOOL_FLUSH_FALLBACK_MS)
      step.flushTimer.unref?.()
    }
  }

  flushToolBatch() {
    const step = this.activeStep
    if (!step) return
    for (let index = 0; index < step.toolCalls.length; index++) {
      const call = step.toolCalls[index]
      step.onDelta({
        tool_calls: [
          {
            index,
            id: call.callId,
            type: "function",
            function: { name: call.tool, arguments: call.arguments },
          },
        ],
      })
    }
    this.finishStepSuccess({ finishReason: "tool_calls", pausedForTools: true })
  }

  beginStep({ onDelta, timeoutSec, signal }) {
    this.busy = true
    this.lastUsedAt = Date.now()
    return new Promise((resolve, reject) => {
      const step = {
        onDelta,
        resolve,
        reject,
        toolCalls: [],
        expectedToolCalls: 0,
        rawResponseCompleted: false,
        usage: undefined,
        timer: null,
        flushTimer: null,
        onAbort: null,
        signal,
      }
      // Long answers are fine; the limit is the time without any sign of life.
      step.timer = setTimeout(() => {
        this.finishStepError(new Error(`Codex sent nothing for ${timeoutSec}s`))
        this.close()
      }, Math.max(10, Number(timeoutSec) || DEFAULT_TIMEOUT_SEC) * 1000)
      step.timer.unref?.()
      if (signal) {
        step.onAbort = () => {
          this.finishStepError(Object.assign(new Error("Request cancelled"), { aborted: true }))
          this.close()
        }
        if (signal.aborted) {
          step.onAbort()
          return
        }
        signal.addEventListener("abort", step.onAbort, { once: true })
      }
      this.activeStep = step
    })
  }

  cleanupStep(step) {
    if (!step) return
    if (step.timer) clearTimeout(step.timer)
    if (step.flushTimer) clearTimeout(step.flushTimer)
    if (step.signal && step.onAbort) step.signal.removeEventListener("abort", step.onAbort)
    this.activeStep = null
    this.busy = false
    this.lastUsedAt = Date.now()
  }

  finishStepSuccess({ finishReason, pausedForTools = false }) {
    const step = this.activeStep
    if (!step) return
    const result = {
      finishReason,
      pausedForTools,
      usage: step.usage || {
        prompt_tokens: 0,
        completion_tokens: 0,
        total_tokens: 0,
        prompt_tokens_details: { cached_tokens: 0 },
        completion_tokens_details: { reasoning_tokens: 0 },
      },
    }
    this.cleanupStep(step)
    step.resolve(result)
  }

  finishStepError(error) {
    const step = this.activeStep
    if (!step) return
    this.cleanupStep(step)
    step.reject(error)
  }

  async runTurn({ input, effort, outputSchema, onDelta, timeoutSec, signal }) {
    const stepPromise = this.beginStep({ onDelta, timeoutSec, signal })
    const params = {
      threadId: this.threadId,
      input,
      ...(effort ? { effort } : {}),
      ...(outputSchema ? { outputSchema } : {}),
    }
    try {
      await this.request("turn/start", params, 20_000)
    } catch (error) {
      this.finishStepError(error)
    }
    return stepPromise
  }

  async resumeToolCalls({ toolResults, onDelta, timeoutSec, signal }) {
    const stepPromise = this.beginStep({ onDelta, timeoutSec, signal })
    try {
      for (const item of toolResults) {
        this.pendingToolCalls.delete(item.callId)
        this.send({
          jsonrpc: "2.0",
          id: item.rpcId,
          result: {
            success: item.success !== false,
            contentItems: item.contentItems,
          },
        })
      }
    } catch (error) {
      this.finishStepError(error)
    }
    return stepPromise
  }

  failAll(error) {
    this.closed = true
    for (const waiter of this.rpcWaiters.values()) waiter.reject(error)
    this.rpcWaiters.clear()
    this.pendingToolCalls.clear()
    this.finishStepError(error)
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.pendingToolCalls.clear()
    if (this.activeStep) {
      this.finishStepError(new Error("Codex session closed"))
    }
    for (const waiter of this.rpcWaiters.values()) {
      waiter.reject(new Error("Codex session closed"))
    }
    this.rpcWaiters.clear()
    killProcess(this.child)
  }
}

class CodexHarnessPool {
  constructor() {
    this.sessionsByKey = new Map()
    this.callIdToSession = new Map()
    this.reaper = setInterval(() => this.reapIdle(), 60_000)
    this.reaper.unref?.()
    process.once("exit", () => this.closeAll())
  }

  reapIdle() {
    const now = Date.now()
    for (const [key, session] of this.sessionsByKey) {
      if (session.closed || (!session.busy && now - session.lastUsedAt > SESSION_IDLE_TTL_MS)) {
        this.dropSession(key, session)
      }
    }
  }

  dropSession(key, session) {
    if (this.sessionsByKey.get(key) === session) this.sessionsByKey.delete(key)
    for (const [callId, owner] of this.callIdToSession) {
      if (owner === session) this.callIdToSession.delete(callId)
    }
    session.close()
  }

  /** Closes the oldest idle threads: every one is a whole Codex process. */
  evictIdle(limit = MAX_IDLE_SESSIONS) {
    // Threads waiting for their tool results only count when there is no room left.
    const idle = [...this.sessionsByKey].filter(([, session]) => !session.busy && (limit === 0 || session.pendingToolCalls.size === 0))
    idle.sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt)
    for (const [key, session] of idle.slice(0, Math.max(0, idle.length - limit))) this.dropSession(key, session)
  }

  /** Registers the thread before it starts so it can always be found and closed. */
  add(session) {
    if (this.sessionsByKey.size >= MAX_SESSIONS) this.evictIdle(0)
    if (this.sessionsByKey.size >= MAX_SESSIONS) {
      throw Object.assign(new Error(`too many Codex answers at the same time (limit ${MAX_SESSIONS}); try again in a moment`), { status: 503 })
    }
    this.sessionsByKey.set(session.sessionKey, session)
  }

  registerPendingCalls(session) {
    for (const callId of session.pendingToolCalls.keys()) {
      this.callIdToSession.set(callId, session)
    }
  }

  findPausedSession(toolMessages) {
    let matched = null
    for (const msg of toolMessages) {
      const id = String(msg?.tool_call_id || "").trim()
      if (!id) continue
      const owner = this.callIdToSession.get(id)
      if (!owner || owner.closed || owner.busy) continue
      if (!matched) matched = owner
      else if (matched !== owner) return null
    }
    if (!matched) return null
    const provided = new Set(toolMessages.map((msg) => String(msg?.tool_call_id || "").trim()).filter(Boolean))
    for (const pendingId of matched.pendingToolCalls.keys()) {
      if (!provided.has(pendingId)) return null
    }
    return matched
  }

  closeAll() {
    for (const session of this.sessionsByKey.values()) session.close()
    this.sessionsByKey.clear()
    this.callIdToSession.clear()
  }
}

const pool = new CodexHarnessPool()

export function closeAllCodexHarnessSessions() {
  pool.closeAll()
}

function buildToolCallContentItems(message, extraParts, audio) {
  const parts = readParts(message?.content)
  if (extraParts.some((part) => part.kind === "text")) {
    parts.push({ kind: "text", text: "The user sent this together with the tool results:" })
  }
  const items = [...parts, ...extraParts].map((part) => {
    const input = toUserInput(part, audio)
    if (input.type === "image") return { type: "inputImage", imageUrl: input.url }
    if (input.type === "audio") return { type: "inputAudio", audioUrl: input.url }
    return { type: "inputText", text: input.text }
  })
  return items.length > 0 ? items : [{ type: "inputText", text: "" }]
}

function isIsolatedUnsupportedError(error) {
  const code = Number(error?.rpcCode)
  const msg = String(error?.message || "").toLowerCase()
  return (
    code === -32601 ||
    (code === -32600 && (msg.includes("isolated") || msg.includes("unknown field") || msg.includes("experimental")))
  )
}

/**
 * Handle an OpenAI `/v1/chat/completions` request against a native Codex model
 * (`codex/*`) with full target-harness support: system prompt, dynamic tools,
 * parallel tool calls, images, reasoning and SSE streaming.
 */
export async function handleCodexHarnessChat({ entry, body, res, sessionId, signal, debug, env = process.env }) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  if (messages.length === 0) {
    sendJson(res, 400, { error: { message: "At least one message is required", type: "invalid_request_error" } })
    return
  }
  const rawTimeout = Number(env.ATOOL_CODEX_GATEWAY_TIMEOUT_SEC)
  const timeoutSec =
    Number.isFinite(rawTimeout) && rawTimeout >= 10 && rawTimeout <= 600 ? Math.round(rawTimeout) : DEFAULT_TIMEOUT_SEC
  const effort = normalizeEffort(body?.reasoning_effort || env.ATOOL_CODEX_GATEWAY_REASONING_EFFORT)
  const outputSchema = requestedSchema(body?.response_format)
  const { dynamicTools, toolChoiceNote } = mapDynamicTools(body)
  const audio = entry.inputs?.includes("audio") === true
  const notes = [toolChoiceNote, outputSchema ? "" : responseFormatNote(body?.response_format)].filter(Boolean).join("\n")
  const { baseInstructions, developerInstructions } = extractInstructions(messages, notes)
  const configHash = hashJson({ model: entry.upstreamId, baseInstructions, developerInstructions, dynamicTools })
  let sessionKey = `${sessionId || "default"}::${entry.upstreamId}`
  let answer = ""

  const id = `chatcmpl-${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`
  const created = Math.floor(Date.now() / 1000)
  const streaming = body?.stream === true
  const message = { role: "assistant", content: "" }
  const emitDelta = (delta) => {
    if (delta.content) answer += delta.content
    for (const call of delta.tool_calls || []) call.function.name = callerToolName(call.function.name, body)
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
    for (const call of delta.tool_calls || []) {
      message.tool_calls ??= []
      if (call.id) message.tool_calls[call.index] = { id: call.id, type: call.type, function: { ...call.function } }
      else message.tool_calls[call.index].function.arguments += call.function.arguments
    }
  }

  const keepAlive = setInterval(() => {
    if (!streaming || res.writableEnded || res.destroyed) return
    if (res.headersSent) res.write(": keep-alive\n\n")
  }, 15_000)
  keepAlive.unref?.()

  let session = null
  try {
    let result
    const trailingTools = extractTrailingToolBatch(messages)
    const paused = trailingTools ? pool.findPausedSession(trailingTools.toolMessages) : null

    if (paused) {
      session = paused
      const toolResults = trailingTools.toolMessages
        .map((toolMsg, index) => {
          const callId = String(toolMsg.tool_call_id || "").trim()
          const pending = session.pendingToolCalls.get(callId)
          if (!pending) return null
          pool.callIdToSession.delete(callId)
          const extraParts = index === trailingTools.toolMessages.length - 1 ? trailingTools.extraParts : []
          return {
            callId,
            rpcId: pending.rpcId,
            success: toolMsg.is_error !== true,
            contentItems: buildToolCallContentItems(toolMsg, extraParts, audio),
          }
        })
        .filter(Boolean)
      debug?.("codex-app-server resume tools", {
        model: entry.id,
        threadId: session.threadId,
        tools: toolResults.length,
      })
      result = await session.resumeToolCalls({ toolResults, onDelta: emitDelta, timeoutSec, signal })
      session.messageCount = messages.length + 1
      if (result.pausedForTools) pool.registerPendingCalls(session)
    } else {
      const existing = pool.sessionsByKey.get(sessionKey)
      const canContinue =
        existing &&
        !existing.closed &&
        !existing.busy &&
        existing.pendingToolCalls.size === 0 &&
        existing.configHash === configHash &&
        messages.length === existing.messageCount + 1 &&
        messages.at(-1)?.role === "user" &&
        // Same length is not enough: another conversation can share this session ID.
        existing.conversation === conversationMark(messages) &&
        existing.lastAnswer === plainWords(textOf(messages.at(-2)?.content))

      if (canContinue) {
        session = existing
        const input = toUserInputs(messages.at(-1).content, audio)
        if (input.length === 0) {
          sendJson(res, 400, { error: { message: "User message cannot be empty", type: "invalid_request_error" } })
          return
        }
        debug?.("codex-app-server continue thread", {
          model: entry.id,
          threadId: session.threadId,
          messages: messages.length,
        })
        result = await session.runTurn({ input, effort, outputSchema, onDelta: emitDelta, timeoutSec, signal })
        session.messageCount = messages.length + 1
        if (result.pausedForTools) pool.registerPendingCalls(session)
      } else {
        // Apps run side requests (titles, summaries) while the main one is still
        // working, so a busy thread is left alone and this one gets its own.
        if (existing?.busy) sessionKey += `::${crypto.randomUUID()}`
        else if (existing) pool.dropSession(sessionKey, existing)
        const fresh = new CodexAppServerSession({
          sessionKey,
          model: entry.upstreamId,
          baseInstructions,
          developerInstructions,
          dynamicTools,
          configHash,
          env,
          debug,
        })
        fresh.busy = true
        pool.add(fresh)
        try {
          await fresh.start()
          if (signal?.aborted) throw Object.assign(new Error("Request cancelled"), { aborted: true })
        } catch (startError) {
          pool.dropSession(sessionKey, fresh)
          if (isIsolatedUnsupportedError(startError) && dynamicTools.length === 0) {
            debug?.("codex-app-server isolated fallback to codex exec", {
              model: entry.id,
              reason: startError.message,
            })
            const prompt = formatTranscriptHistory(messages).text || baseInstructions
            const configuredSandbox = String(env.ATOOL_CODEX_GATEWAY_SANDBOX || "read-only").trim()
            const sandbox = ["read-only", "workspace-write", "danger-full-access"].includes(configuredSandbox)
              ? configuredSandbox
              : "read-only"
            const fallback = await runCodexExecTurn({
              prompt,
              model: entry.upstreamId,
              env,
              timeoutSec,
              sandbox,
              signal,
            })
            if (fallback.text) emitDelta({ content: fallback.text })
            result = {
              finishReason: "stop",
              pausedForTools: false,
              usage: {
                prompt_tokens: fallback.usage.input,
                completion_tokens: fallback.usage.output,
                total_tokens: fallback.usage.total,
                prompt_tokens_details: { cached_tokens: 0 },
                completion_tokens_details: { reasoning_tokens: 0 },
              },
            }
          } else {
            throw startError
          }
        }
        if (!result) {
          session = fresh
          const input = buildInitialTurnInput(messages, audio)
          if (input.length === 0) {
            pool.dropSession(sessionKey, session)
            sendJson(res, 400, { error: { message: "At least one user message is required", type: "invalid_request_error" } })
            return
          }
          debug?.("codex-app-server start isolated thread", {
            model: entry.id,
            threadId: session.threadId,
            tools: dynamicTools.length,
            messages: messages.length,
          })
          result = await session.runTurn({ input, effort, outputSchema, onDelta: emitDelta, timeoutSec, signal })
          session.messageCount = messages.length + 1
          if (result.pausedForTools) pool.registerPendingCalls(session)
        }
      }
    }

    if (session) {
      session.conversation = conversationMark(messages)
      session.lastAnswer = plainWords(answer)
      session.busy = false
      pool.evictIdle()
    }
    if (signal?.aborted || res.writableEnded || res.destroyed) return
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
        choices: [{ index: 0, delta: {}, finish_reason: result.finishReason }],
        usage: result.usage,
      })
      writeChunk(res, "[DONE]")
      res.end()
      return
    }
    if (message.tool_calls && !message.content) message.content = null
    sendJson(res, 200, {
      id,
      object: "chat.completion",
      created,
      model: entry.id,
      choices: [{ index: 0, message, finish_reason: result.finishReason }],
      usage: result.usage,
    })
  } catch (error) {
    // A thread that failed is in an unknown state and must not be reused.
    if (session) pool.dropSession(session.sessionKey, session)
    if (signal?.aborted || error?.aborted || res.writableEnded || res.destroyed) return
    const text = error instanceof Error ? error.message : String(error)
    debug?.("codex-app-server error", { model: entry.id, error: text })
    const payload = {
      error: {
        message: `Codex model '${entry.id}' failed: ${text}`,
        type: "upstream_error",
      },
    }
    if (!res.headersSent) {
      sendJson(res, Number(error?.status) || 502, payload)
      return
    }
    writeChunk(res, payload)
    writeChunk(res, "[DONE]")
    res.end()
  } finally {
    clearInterval(keepAlive)
  }
}
