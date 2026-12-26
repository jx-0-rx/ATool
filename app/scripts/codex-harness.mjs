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
import { resolveCodexBinary, runCodexExecTurn, spawnCodexProcess } from "./codex-runtime.mjs"
import { sendJson, writeChunk } from "./opencode-gateway-adapters.mjs"

const DEFAULT_TIMEOUT_SEC = 180
const SESSION_IDLE_TTL_MS = 10 * 60_000
const MAX_SESSIONS = 16
const PARALLEL_TOOL_FLUSH_FALLBACK_MS = 250
const DEFAULT_BASE_INSTRUCTIONS = "You are a helpful assistant."
const TOOL_IMAGE_MARKER = "Images returned by the tool calls above:"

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

function textFromContent(content) {
  if (typeof content === "string") return content
  if (Array.isArray(content)) {
    const parts = []
    for (const part of content) {
      if (typeof part === "string") parts.push(part)
      else if (part && typeof part === "object") {
        if ((part.type === "text" || part.type === "input_text") && typeof part.text === "string") {
          parts.push(part.text)
        } else if (part.type === "tool_result" && typeof part.content === "string") {
          parts.push(part.content)
        }
      }
    }
    return parts.join("\n")
  }
  if (content && typeof content === "object") return JSON.stringify(content)
  return ""
}

function imageUrlsFromContent(content) {
  if (!Array.isArray(content)) return []
  const urls = []
  for (const part of content) {
    if (!part || typeof part !== "object") continue
    if (part.type === "image_url") {
      const url = typeof part.image_url === "string" ? part.image_url : part.image_url?.url
      if (typeof url === "string" && url.trim()) urls.push(url.trim())
    } else if (part.type === "input_image" && typeof part.image_url === "string" && part.image_url.trim()) {
      urls.push(part.image_url.trim())
    }
  }
  return urls
}

function toUserInputs(content) {
  const inputs = []
  if (typeof content === "string") {
    if (content) inputs.push({ type: "text", text: content, text_elements: [] })
    return inputs
  }
  if (!Array.isArray(content)) {
    const text = textFromContent(content)
    if (text) inputs.push({ type: "text", text, text_elements: [] })
    return inputs
  }
  for (const part of content) {
    if (typeof part === "string") {
      if (part) inputs.push({ type: "text", text: part, text_elements: [] })
      continue
    }
    if (!part || typeof part !== "object") continue
    if ((part.type === "text" || part.type === "input_text") && typeof part.text === "string" && part.text) {
      inputs.push({ type: "text", text: part.text, text_elements: [] })
    } else if (part.type === "image_url") {
      const url = typeof part.image_url === "string" ? part.image_url : part.image_url?.url
      if (typeof url === "string" && url.trim()) {
        const detail = typeof part.image_url === "object" && typeof part.image_url?.detail === "string" ? part.image_url.detail : undefined
        inputs.push(detail ? { type: "image", url: url.trim(), detail } : { type: "image", url: url.trim() })
      }
    } else if (part.type === "input_image" && typeof part.image_url === "string" && part.image_url.trim()) {
      inputs.push({ type: "image", url: part.image_url.trim() })
    }
  }
  return inputs
}

function extractInstructions(messages, toolChoiceNote = "") {
  const systemParts = []
  const developerParts = []
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message || typeof message !== "object") continue
    if (message.role === "system") {
      const text = textFromContent(message.content).trim()
      if (text) systemParts.push(text)
    } else if (message.role === "developer") {
      const text = textFromContent(message.content).trim()
      if (text) developerParts.push(text)
    }
  }
  if (toolChoiceNote) developerParts.push(toolChoiceNote)
  const baseInstructions = systemParts.join("\n\n") || developerParts.shift() || DEFAULT_BASE_INSTRUCTIONS
  const developerInstructions = developerParts.join("\n\n")
  return { baseInstructions, developerInstructions }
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
      name,
      description: typeof tool.function.description === "string" ? tool.function.description : "",
      inputSchema,
    })
  }
  let toolChoiceNote = ""
  if (forcedName) {
    toolChoiceNote = `You must call the tool '${forcedName}' to answer this request.`
  } else if (choice === "required" && dynamicTools.length > 0) {
    toolChoiceNote = "You must call at least one of the declared tools on this turn."
  }
  return { dynamicTools, toolChoiceNote }
}

function formatTranscriptHistory(messages) {
  const lines = []
  for (const message of messages) {
    if (!message || typeof message !== "object") continue
    if (message.role === "system" || message.role === "developer") continue
    const text = textFromContent(message.content).trim()
    if (message.role === "assistant") {
      const calls = Array.isArray(message.tool_calls) ? message.tool_calls : []
      const parts = []
      if (text) parts.push(text)
      for (const call of calls) {
        const name = call?.function?.name || "tool"
        const args = typeof call?.function?.arguments === "string" ? call.function.arguments : JSON.stringify(call?.function?.arguments ?? {})
        parts.push(`[called tool ${name}(${args})]`)
      }
      if (parts.length > 0) lines.push(`Assistant: ${parts.join("\n")}`)
    } else if (message.role === "tool") {
      const id = message.tool_call_id ? ` ${message.tool_call_id}` : ""
      if (text) lines.push(`ToolResult(${id.trim() || "tool"}): ${text}`)
    } else if (text) {
      lines.push(`User: ${text}`)
    }
  }
  return lines.join("\n\n")
}

function buildInitialTurnInput(messages) {
  const conversation = (Array.isArray(messages) ? messages : []).filter(
    (message) => message && typeof message === "object" && message.role !== "system" && message.role !== "developer",
  )
  if (conversation.length === 0) return []
  if (conversation.length === 1 && conversation[0].role === "user") {
    return toUserInputs(conversation[0].content)
  }
  const last = conversation.at(-1)
  if (last?.role === "user") {
    const priorText = formatTranscriptHistory(conversation.slice(0, -1))
    const latestInputs = toUserInputs(last.content)
    const inputs = []
    if (priorText) {
      inputs.push({
        type: "text",
        text: `Prior conversation history:\n\n${priorText}\n\nLatest user message:`,
        text_elements: [],
      })
    }
    inputs.push(...latestInputs)
    return inputs
  }
  const transcript = formatTranscriptHistory(conversation)
  return transcript ? [{ type: "text", text: transcript, text_elements: [] }] : []
}

function extractTrailingToolBatch(messages) {
  const list = Array.isArray(messages) ? messages : []
  if (list.length === 0) return null
  let end = list.length - 1
  let attachedImages = []
  const last = list[end]
  if (last?.role === "user" && Array.isArray(last.content)) {
    const text = textFromContent(last.content)
    const images = imageUrlsFromContent(last.content)
    if (images.length > 0 && text.includes(TOOL_IMAGE_MARKER)) {
      attachedImages = images
      end -= 1
    }
  }
  const toolMessages = []
  while (end >= 0 && list[end]?.role === "tool") {
    toolMessages.unshift(list[end])
    end -= 1
  }
  if (toolMessages.length === 0) return null
  return { toolMessages, attachedImages }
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
  if (["none", "minimal", "low", "medium", "high", "xhigh"].includes(raw)) return raw
  return undefined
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
    const binary = resolveCodexBinary(this.env)
    this.child = spawnCodexProcess(binary, ["app-server", "--stdio"], {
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
      step.timer = setTimeout(() => {
        this.finishStepError(new Error(`Codex did not finish within ${timeoutSec}s`))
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

  evictIfNeeded() {
    if (this.sessionsByKey.size < MAX_SESSIONS) return
    let oldestKey = ""
    let oldest = null
    for (const [key, session] of this.sessionsByKey) {
      if (session.busy) continue
      if (!oldest || session.lastUsedAt < oldest.lastUsedAt) {
        oldest = session
        oldestKey = key
      }
    }
    if (oldest) this.dropSession(oldestKey, oldest)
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

function buildToolCallContentItems(message, extraImages = []) {
  const items = []
  const text = textFromContent(message?.content)
  if (text) items.push({ type: "inputText", text })
  for (const url of [...imageUrlsFromContent(message?.content), ...extraImages]) {
    items.push({ type: "inputImage", imageUrl: url })
  }
  if (items.length === 0) items.push({ type: "inputText", text: "" })
  return items
}

function isIsolatedUnsupportedError(error) {
  const code = Number(error?.rpcCode)
  const msg = String(error?.message || "").toLowerCase()
  return (
    code === -32601 ||
    (code === -32600 && (msg.includes("isolated") || msg.includes("unknown field") || msg.includes("experimental")))
  )
}

function extractResponseSchema(body) {
  const format = body?.response_format
  if (format?.type === "json_schema" && format.json_schema?.schema && typeof format.json_schema.schema === "object") {
    return format.json_schema.schema
  }
  return undefined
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
  const outputSchema = extractResponseSchema(body)
  const { dynamicTools, toolChoiceNote } = mapDynamicTools(body)
  const { baseInstructions, developerInstructions } = extractInstructions(messages, toolChoiceNote)
  const configHash = hashJson({ model: entry.upstreamId, baseInstructions, developerInstructions, dynamicTools })
  const sessionKey = `${sessionId || "default"}::${entry.upstreamId}`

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
          const extraImages = index === trailingTools.toolMessages.length - 1 ? trailingTools.attachedImages : []
          return {
            callId,
            rpcId: pending.rpcId,
            success: true,
            contentItems: buildToolCallContentItems(toolMsg, extraImages),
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
        messages.at(-1)?.role === "user"

      if (canContinue) {
        session = existing
        const input = toUserInputs(messages.at(-1).content)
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
        if (existing) pool.dropSession(sessionKey, existing)
        pool.evictIfNeeded()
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
        try {
          await fresh.start()
        } catch (startError) {
          fresh.close()
          if (isIsolatedUnsupportedError(startError) && dynamicTools.length === 0) {
            debug?.("codex-app-server isolated fallback to codex exec", {
              model: entry.id,
              reason: startError.message,
            })
            const prompt = formatTranscriptHistory(messages) || baseInstructions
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
          pool.sessionsByKey.set(sessionKey, session)
          const input = buildInitialTurnInput(messages)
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
    if (session && session.closed) pool.dropSession(sessionKey, session)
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
      sendJson(res, Number(error?.status) === 400 ? 400 : 502, payload)
      return
    }
    writeChunk(res, payload)
    writeChunk(res, "[DONE]")
    res.end()
  } finally {
    clearInterval(keepAlive)
  }
}
