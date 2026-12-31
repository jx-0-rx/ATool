// Anthropic Messages translation and local relay for Claude Code.

import crypto from "node:crypto"
import http from "node:http"
import { Readable } from "node:stream"
import {
  answerStatus,
  atoolSignature,
  buildNativeAnthropicRequest,
  readChatStream,
  reasoningFieldFor,
  relayRawResponse,
} from "../opencode-gateway-adapters.mjs"
import {
  attachmentAsText,
  attachmentText,
  chatContent,
  drained,
  readParts,
  textOf,
  toolCallKey,
  TOOL_ATTACHMENTS_TEXT,
} from "../content-parts.mjs"
import { armFetchTimeout, sendJson, sessionIdFor } from "./http-util.mjs"
import { getPrivateSocket } from "./state.mjs"
import { debug } from "./util.mjs"

function anthropicSystemText(system) {
  if (typeof system === "string") return system
  if (!Array.isArray(system)) return ""
  return system
    .map((block) => (block && typeof block === "object" && typeof block.text === "string" ? block.text : ""))
    .filter(Boolean)
    .join("\n")
}

/** Turns attachments this model does not accept into text it can read. */
function fitPart(part, inputs) {
  if (part.kind === "text" || part.kind === "unknown" || attachmentText(part) !== undefined) return part
  return inputs.has(part.kind === "file" ? "pdf" : part.kind) ? part : { kind: "text", text: attachmentAsText(part) }
}

/** Whether a Messages request only carries attachments its model accepts. */
function fitsNatively(body, inputs) {
  const fits = (content) =>
    !Array.isArray(content) ||
    content.every((block) => (block?.type === "tool_result" ? fits(block.content) : readParts([block]).every((part) => fitPart(part, inputs) === part)))
  return (Array.isArray(body?.messages) ? body.messages : []).every((message) => fits(message?.content))
}

// Chat Completions tool messages only carry text, so attachments returned by tools
// travel in a user message placed right after the tool results.
function splitToolOutput(content, inputs) {
  if (typeof content === "string") return { text: content, attachments: [] }
  if (!Array.isArray(content)) return { text: content == null ? "" : JSON.stringify(content), attachments: [] }
  const texts = []
  const attachments = []
  for (const item of content) {
    for (const part of readParts([item]).map((read) => fitPart(read, inputs))) {
      if (part.kind === "unknown") texts.push(JSON.stringify(item))
      else if (part.kind === "text" || attachmentText(part) !== undefined) texts.push(attachmentAsText(part))
      else {
        attachments.push(part)
        texts.push(`[${part.name || part.kind} attached in the next message]`)
      }
    }
  }
  return { text: texts.join("\n"), attachments }
}

function toolAttachmentParts(attachments) {
  return attachments.length > 0 ? [{ kind: "text", text: TOOL_ATTACHMENTS_TEXT }, ...attachments] : []
}

function anthropicMessagesToOpenAI(body, inputs) {
  const messages = []
  const system = anthropicSystemText(body?.system).trim()
  if (system) messages.push({ role: "system", content: system })
  for (const message of Array.isArray(body?.messages) ? body.messages : []) {
    if (!message || typeof message !== "object") continue
    const role = message.role === "assistant" ? "assistant" : message.role === "system" ? "system" : "user"
    if (typeof message.content === "string") {
      if (message.content.trim()) messages.push({ role, content: message.content })
      continue
    }
    if (!Array.isArray(message.content)) continue
    const blocks = message.content.filter((block) => block && typeof block === "object")
    if (role === "assistant") {
      const assistant = { role: "assistant", content: textOf(blocks) || null }
      const toolCalls = blocks
        .filter((block) => block.type === "tool_use")
        .map((block) => ({
          id: block.id || `toolu_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`,
          type: "function",
          function: { name: String(block.name || "tool"), arguments: JSON.stringify(block.input ?? {}) },
        }))
      if (toolCalls.length > 0) assistant.tool_calls = toolCalls
      for (const block of blocks) {
        const field = block.type === "thinking" ? reasoningFieldFor(block.signature, body.model) : undefined
        if (field && block.thinking) assistant[field] = (assistant[field] || "") + block.thinking
      }
      if (assistant.content !== null || toolCalls.length > 0) messages.push(assistant)
      continue
    }
    const attachments = []
    for (const block of blocks.filter((item) => item.type === "tool_result")) {
      const output = splitToolOutput(block.content, inputs)
      attachments.push(...output.attachments)
      messages.push({
        role: "tool",
        tool_call_id: String(block.tool_use_id || block.id || ""),
        content: output.text,
        ...(block.is_error === true ? { is_error: true } : {}),
      })
    }
    const own = readParts(blocks.filter((item) => item.type !== "tool_result")).map((part) => fitPart(part, inputs))
    const parts = [...toolAttachmentParts(attachments), ...own]
    if (parts.length > 0) messages.push({ role, content: chatContent(parts) })
  }
  return messages
}

function anthropicToolsToOpenAI(tools) {
  const out = []
  for (const tool of Array.isArray(tools) ? tools : []) {
    if (!tool || typeof tool !== "object") continue
    if (tool.type && tool.type !== "custom" && !tool.name) continue
    if (typeof tool.name !== "string" || !tool.name.trim()) continue
    const schema =
      tool.input_schema && typeof tool.input_schema === "object"
        ? tool.input_schema
        : { type: "object", properties: {} }
    out.push({
      type: "function",
      function: {
        name: tool.name,
        ...(typeof tool.description === "string" ? { description: tool.description } : {}),
        parameters: schema,
        ...(typeof tool.strict === "boolean" ? { strict: tool.strict } : {}),
      },
    })
  }
  return out
}

function anthropicToolChoiceToOpenAI(toolChoice) {
  if (!toolChoice || typeof toolChoice !== "object") return undefined
  if (toolChoice.type === "auto") return "auto"
  if (toolChoice.type === "any") return "required"
  if (toolChoice.type === "none") return "none"
  if (toolChoice.type === "tool" && typeof toolChoice.name === "string") {
    return { type: "function", function: { name: toolChoice.name } }
  }
  return undefined
}

function finiteNumber(value) {
  if (value === null || value === undefined || value === "") return undefined
  const num = Number(value)
  return Number.isFinite(num) ? num : undefined
}

function buildOpenAIFromAnthropic(body, inputs, entry) {
  const request = {
    model: String(body?.model ?? ""),
    messages: anthropicMessagesToOpenAI(body, inputs),
    stream: body?.stream === true,
  }
  // Many providers only report streaming usage when asked.
  if (request.stream) request.stream_options = { include_usage: true }
  const maxTokens = finiteNumber(body?.max_tokens)
  if (maxTokens !== undefined && maxTokens > 0) request.max_tokens = Math.round(maxTokens)
  const temperature = finiteNumber(body?.temperature)
  if (temperature !== undefined) request.temperature = temperature
  const topP = finiteNumber(body?.top_p)
  if (topP !== undefined) request.top_p = topP
  if (Array.isArray(body?.stop_sequences) && body.stop_sequences.length > 0) request.stop = body.stop_sequences
  const effort =
    typeof body?.output_config?.effort === "string" && body.output_config.effort.trim()
      ? body.output_config.effort.trim()
      : typeof body?.reasoning_effort === "string" && body.reasoning_effort.trim()
        ? body.reasoning_effort.trim()
        : ""
  if (effort) request.reasoning_effort = effort
  const tools = anthropicToolsToOpenAI(body?.tools)
  if (tools.length > 0) request.tools = tools
  const toolChoice = anthropicToolChoiceToOpenAI(body?.tool_choice)
  if (toolChoice !== undefined) request.tool_choice = toolChoice
  if (tools.length > 0 && body?.tool_choice?.disable_parallel_tool_use === true) request.parallel_tool_calls = false
  const format = body?.output_config?.format ?? body?.output_format
  if (format?.type === "json_schema" && format.schema) {
    request.response_format = { type: "json_schema", json_schema: { name: "answer", schema: format.schema } }
  }
  // Not a Chat Completions field, so strict compatible providers reject it.
  if (entry && entry.protocol !== "openai-chat" && Number.isFinite(body?.top_k)) request.top_k = body.top_k
  return request
}

function anthropicStopReason(finishReason, hasToolUse) {
  // A call cut by the output limit has incomplete arguments, so the limit wins.
  if (finishReason === "length") return "max_tokens"
  if (hasToolUse || finishReason === "tool_calls" || finishReason === "function_call") return "tool_use"
  return finishReason === "content_filter" ? "refusal" : "end_turn"
}

const REASONING_FIELDS = ["reasoning_content", "reasoning", "reasoning_text"]

/** Reasoning in a message or delta, with the field name its provider uses. */
function findReasoning(message) {
  const field = REASONING_FIELDS.find((name) => typeof message?.[name] === "string" && message[name])
  return field ? { field, text: message[field] } : undefined
}

function generatedImageNote(image) {
  const url = String(image?.image_url?.url || "")
  return url.startsWith("data:") ? "[The model returned an image that this app cannot show]" : `[Image: ${url}]`
}

/** Text of an answer, naming the images this app has no way to display. */
function answerText(message) {
  const images = Array.isArray(message?.images) ? message.images.map(generatedImageNote) : []
  return [typeof message?.content === "string" ? message.content : textOf(message?.content), ...images].filter(Boolean).join("\n")
}

function wantsThinking(body) {
  return body?.thinking?.type === "enabled" || body?.thinking?.type === "adaptive"
}

// OpenAI counts cached tokens inside prompt_tokens; Anthropic reports them apart.
function anthropicUsageFromChat(usage) {
  const prompt = Number(usage?.prompt_tokens) || 0
  const cached = Math.min(prompt, Number(usage?.prompt_tokens_details?.cached_tokens) || 0)
  return {
    input_tokens: prompt - cached,
    cache_read_input_tokens: cached,
    output_tokens: Number(usage?.completion_tokens) || 0,
  }
}

function openAIResponseToAnthropic(responseBody, requestedModel, thinking) {
  const choice = responseBody?.choices?.[0]
  const message = choice?.message && typeof choice.message === "object" ? choice.message : {}
  const content = []
  const reasoning = thinking ? findReasoning(message) : undefined
  if (reasoning) content.push({ type: "thinking", thinking: reasoning.text, signature: atoolSignature(reasoning.field, requestedModel) })
  const text = answerText(message)
  if (text) content.push({ type: "text", text })
  for (const toolCall of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
    const rawArguments = toolCall?.function?.arguments
    let input = {}
    if (typeof rawArguments === "string" && rawArguments.trim()) {
      try {
        const parsed = JSON.parse(rawArguments)
        input = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : { value: parsed }
      } catch {
        input = { raw: rawArguments }
      }
    }
    content.push({
      type: "tool_use",
      id: toolCall?.id || `toolu_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`,
      name: String(toolCall?.function?.name || "tool"),
      input,
    })
  }
  const hasToolUse = content.some((block) => block.type === "tool_use")
  return {
    id: `msg_${crypto.randomUUID().replace(/-/g, "")}`,
    type: "message",
    role: "assistant",
    model: requestedModel || responseBody?.model || "",
    content,
    stop_reason: anthropicStopReason(choice?.finish_reason, hasToolUse),
    stop_sequence: null,
    usage: anthropicUsageFromChat(responseBody?.usage),
  }
}

function upstreamFailure(status, text) {
  let message = text || `Upstream returned ${status}`
  try {
    const parsed = JSON.parse(text)
    message = parsed?.error?.message || parsed?.message || message
  } catch {}
  return String(message).slice(0, 500)
}

async function relayOpenAIToAnthropicStream({ upstream, res, requestedModel, thinking }) {
  if (!upstream.ok) {
    const text = await upstream.text().catch(() => "")
    sendJson(res, upstream.status || 502, {
      type: "error",
      error: { type: "api_error", message: upstreamFailure(upstream.status, text) },
    })
    return
  }
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    connection: "keep-alive",
  })
  const send = (type, payload) => {
    if (!res.writableEnded && !res.destroyed) res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`)
  }
  send("message_start", {
    message: {
      id: `msg_${crypto.randomUUID().replace(/-/g, "")}`,
      type: "message",
      role: "assistant",
      model: requestedModel,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 0 },
    },
  })
  // Models can think for minutes without writing anything.
  const ping = setInterval(() => send("ping", {}), 15_000)
  ping.unref?.()
  let blocks = 0
  let open
  const closeOpen = () => {
    if (!open) return
    if (open.type === "thinking") send("content_block_delta", { index: open.index, delta: { type: "signature_delta", signature: open.signature } })
    send("content_block_stop", { index: open.index })
    open = undefined
  }
  const write = (type, text, signature) => {
    if (open?.type !== type) {
      closeOpen()
      open = { type, index: blocks++, signature }
      send("content_block_start", { index: open.index, content_block: type === "thinking" ? { type, thinking: "", signature: "" } : { type, text: "" } })
    }
    send("content_block_delta", { index: open.index, delta: type === "thinking" ? { type: "thinking_delta", thinking: text } : { type: "text_delta", text } })
  }
  const calls = new Map()
  // Anthropic blocks are sequential, but upstream parallel tool calls can
  // interleave argument deltas. Buffer each call and emit its whole block
  // (start -> delta -> stop) only when the stream ends, in creation order.
  const flushCall = (call) => {
    if (call.emitted) return
    call.emitted = true
    call.index = blocks++
    send("content_block_start", { index: call.index, content_block: { type: "tool_use", id: call.id, name: call.name || "tool", input: {} } })
    send("content_block_delta", { index: call.index, delta: { type: "input_json_delta", partial_json: call.arguments || "{}" } })
    send("content_block_stop", { index: call.index })
  }
  let finishReason = null
  let usage
  try {
    for await (const chunk of readChatStream(upstream)) {
      if (chunk.usage && typeof chunk.usage === "object") usage = chunk.usage
      for (const { delta, finish_reason: reason } of chunk.choices) {
        if (reason) finishReason = reason
        const reasoning = thinking ? findReasoning(delta) : undefined
        if (reasoning) write("thinking", reasoning.text, atoolSignature(reasoning.field, requestedModel))
        const text = answerText(delta)
        if (text) write("text", text)
        for (const toolDelta of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
          const key = toolCallKey(toolDelta, calls)
          let call = calls.get(key)
          if (!call) {
            closeOpen()
            call = { id: `toolu_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`, name: "", arguments: "", emitted: false }
            calls.set(key, call)
          }
          const fn = toolDelta?.function && typeof toolDelta.function === "object" ? toolDelta.function : {}
          if (typeof toolDelta?.id === "string" && toolDelta.id) call.id = toolDelta.id
          // Names can come in pieces, but some providers repeat the whole name.
          if (typeof fn.name === "string" && fn.name !== call.name) call.name += fn.name
          if (typeof fn.arguments === "string" && fn.arguments) call.arguments += fn.arguments
        }
      }
      await drained(res)
      if (res.destroyed) return
    }
    closeOpen()
    for (const call of calls.values()) flushCall(call)
    send("message_delta", {
      delta: { stop_reason: anthropicStopReason(finishReason, calls.size > 0), stop_sequence: null },
      usage: anthropicUsageFromChat(usage),
    })
    send("message_stop", {})
  } catch (error) {
    send("error", { error: { type: "api_error", message: error instanceof Error ? error.message : String(error) } })
  } finally {
    clearInterval(ping)
    if (!res.writableEnded) res.end()
  }
}

/**
 * Sends a Messages request unchanged to a provider that speaks Messages. Returns
 * false when the provider rejects the request, to retry it in the reduced form.
 */
async function relayNativeAnthropic(req, res, body, entry) {
  const controller = new AbortController()
  res.on("close", () => {
    if (!res.writableEnded) controller.abort()
  })
  const request = buildNativeAnthropicRequest(entry, body, req.headers, sessionIdFor(req, body))
  let upstream
  const clearFetchTimeout = armFetchTimeout(controller)
  try {
    upstream = await fetch(request.url, {
      method: "POST",
      headers: request.headers,
      body: JSON.stringify(request.body),
      signal: controller.signal,
    })
  } catch (error) {
    if (controller.signal.aborted) {
      if (res.destroyed || res.writableEnded) return true
      sendJson(res, 504, {
        type: "error",
        error: { type: "api_error", message: `Upstream ${entry.providerLabel || entry.providerId} did not respond in time.` },
      })
      return true
    }
    sendJson(res, 502, {
      type: "error",
      error: { type: "api_error", message: `Could not reach ${entry.providerLabel || entry.providerId}: ${error instanceof Error ? error.message : String(error)}` },
    })
    return true
  } finally {
    clearFetchTimeout()
  }
  if (upstream.status === 400 || upstream.status === 422) {
    debug("native messages request rejected", { model: entry.id, detail: (await upstream.text().catch(() => "")).slice(0, 300) })
    return false
  }
  if (!upstream.ok) {
    const text = await upstream.text().catch(() => "")
    sendJson(res, answerStatus(upstream.status, text), { type: "error", error: { type: "api_error", message: upstreamFailure(upstream.status, text) } })
    return true
  }
  await relayRawResponse({
    upstream,
    res,
    stream: body.stream === true,
    controller,
    debug,
    requiredEnd: "message_stop",
    errorFrame: (message) => `event: error\ndata: ${JSON.stringify({ type: "error", error: { type: "api_error", message } })}\n\n`,
  })
  return true
}

// Stops upstream work (and plan usage) when the calling app cancels.
function clientAbortSignal(res) {
  const controller = new AbortController()
  res.on("close", () => {
    if (!res.writableEnded) controller.abort()
  })
  return controller.signal
}

// Set when this gateway serves one app over a private socket instead of a port.

function ownChatHost(req) {
  const raw = String(req.socket.localAddress || "127.0.0.1").replace(/^::ffff:/, "")
  if (raw === "0.0.0.0") return "127.0.0.1"
  if (raw === "::") return "[::1]"
  return raw.includes(":") ? `[${raw}]` : raw
}

/** Calls this gateway's own Chat Completions route over the transport it is listening on. */
function fetchOwnChatRoute(req, init) {
  const route = "/v1/chat/completions"
  if (!getPrivateSocket()) return fetch(`http://${ownChatHost(req)}:${req.socket.localPort}${route}`, init)
  if (process.versions.bun) return fetch(`http://atool.invalid${route}`, { ...init, unix: getPrivateSocket() })
  return new Promise((resolve, reject) => {
    const request = http.request(
      { socketPath: getPrivateSocket(), path: route, method: init.method, headers: init.headers, signal: init.signal },
      (response) => {
        const headers = Object.entries(response.headers).filter(([, value]) => typeof value === "string")
        resolve(new Response(Readable.toWeb(response), { status: response.statusCode, headers }))
      },
    )
    request.on("error", reject)
    request.end(init.body)
  })
}

async function handleAnthropicMessages(req, res, body, { token, entry, inputs }) {
  const requestedModel = String(body?.model ?? "").trim()
  if (!requestedModel) {
    sendJson(res, 400, {
      type: "error",
      error: { type: "invalid_request_error", message: "model is required" },
    })
    return
  }
  if (req.method === "POST" && req.url?.includes("/count_tokens")) {
    // Base64 media costs far fewer tokens than its text length suggests.
    const estimated = JSON.stringify(body, (key, value) =>
      key === "data" && typeof value === "string" && value.length > 6400 ? "x".repeat(6400) : value,
    )
    const approx = Math.max(1, Math.ceil(estimated.length / 4))
    sendJson(res, 200, { input_tokens: approx })
    return
  }
  if (entry?.protocol === "anthropic-messages" && fitsNatively(body, inputs) && (await relayNativeAnthropic(req, res, body, entry))) return
  const openAIBody = buildOpenAIFromAnthropic(body, inputs, entry)
  if (!Array.isArray(openAIBody.messages) || openAIBody.messages.length === 0) {
    sendJson(res, 400, {
      type: "error",
      error: { type: "invalid_request_error", message: "messages are required" },
    })
    return
  }
  const headers = { "Content-Type": "application/json" }
  if (token) headers.Authorization = `Bearer ${token}`
  const sid = sessionIdFor(req, body)
  if (sid) headers["x-opencode-session"] = sid
  let upstream
  try {
    upstream = await fetchOwnChatRoute(req, {
      method: "POST",
      headers,
      body: JSON.stringify(openAIBody),
      signal: clientAbortSignal(res),
    })
  } catch (error) {
    sendJson(res, 502, {
      type: "error",
      error: {
        type: "api_error",
        message: `Could not reach local gateway route: ${error instanceof Error ? error.message : String(error)}`,
      },
    })
    return
  }
  if (body.stream === true) {
    await relayOpenAIToAnthropicStream({ upstream, res, requestedModel, thinking: wantsThinking(body) })
    return
  }
  const text = await upstream.text().catch(() => "")
  if (!upstream.ok) {
    sendJson(res, upstream.status || 502, {
      type: "error",
      error: { type: "api_error", message: upstreamFailure(upstream.status, text) },
    })
    return
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    sendJson(res, 502, { type: "error", error: { type: "api_error", message: "Invalid upstream JSON" } })
    return
  }
  sendJson(res, 200, openAIResponseToAnthropic(parsed, requestedModel, wantsThinking(body)))
}

// ---------------------------------------------------------------------------
// OpenAI Responses API (Codex CLI / Codex Desktop custom provider)
// ---------------------------------------------------------------------------

export {
  anthropicSystemText,
  fitPart,
  fitsNatively,
  splitToolOutput,
  toolAttachmentParts,
  anthropicMessagesToOpenAI,
  anthropicToolsToOpenAI,
  anthropicToolChoiceToOpenAI,
  buildOpenAIFromAnthropic,
  anthropicStopReason,
  findReasoning,
  generatedImageNote,
  answerText,
  wantsThinking,
  anthropicUsageFromChat,
  openAIResponseToAnthropic,
  upstreamFailure,
  relayOpenAIToAnthropicStream,
  relayNativeAnthropic,
  clientAbortSignal,
  ownChatHost,
  fetchOwnChatRoute,
  handleAnthropicMessages,
}
