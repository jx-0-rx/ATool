// Native OpenAI Responses API upstream adapter: translates the gateway's
// canonical OpenAI Chat Completions request/response format to/from a provider
// that only exposes `/responses` (OpenAI, OpenAI Responses-compatible proxies).

import crypto from "node:crypto"
import {
  answerStatus,
  applyAuthHeaders,
  mergeHeaderMaps,
  readSseFrames,
  relayRawResponse,
  sendJson,
  withOpenCodeSession,
  writeChunk,
} from "../opencode-gateway-adapters.mjs"
import {
  attachmentAsText,
  attachmentText,
  drained,
  readParts,
  textOf,
  toDataUrl,
} from "../content-parts.mjs"
import { debug, isObject } from "./util.mjs"

const USER_AGENT = "atool-opencode-gateway"
const CUT_OFF = "The provider closed the connection before the answer was complete"

function isStream(body) {
  return body?.stream === true
}

export function responsesUpstreamUrl(baseURL) {
  const base = String(baseURL || "").replace(/\/+$/, "")
  if (/\/responses$/i.test(base)) return base
  return `${base}/responses`
}

function inputPart(part) {
  if (part.kind === "text") return { type: "input_text", text: part.text }
  const source = toDataUrl(part)
  if (part.kind === "image" && source) return { type: "input_image", image_url: source, detail: part.detail || "auto" }
  if ((part.kind === "pdf" || part.kind === "file") && attachmentText(part) === undefined && source) {
    return {
      type: "input_file",
      ...(part.name ? { filename: part.name } : {}),
      ...(part.data ? { file_data: source } : { file_url: source }),
    }
  }
  return { type: "input_text", text: attachmentAsText(part) }
}

function inputParts(content) {
  return readParts(content).map(inputPart)
}

function toolOutputContent(message) {
  const parts = inputParts(message.content)
  if (parts.some((part) => part.type !== "input_text")) return parts
  const text = parts.map((part) => part.text).join("\n")
  return message.is_error === true && !/^\W*error\b/i.test(text) ? `Error: ${text}` : text
}

function assistantItems(message) {
  const items = []
  const text = textOf(message.content)
  if (text) items.push({ type: "message", role: "assistant", content: [{ type: "output_text", text }] })
  for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
    const args = call?.function?.arguments ?? call?.arguments
    items.push({
      type: "function_call",
      call_id: String(call?.id || `call_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`),
      name: String(call?.function?.name || call?.name || "tool"),
      arguments: typeof args === "string" ? args || "{}" : JSON.stringify(args ?? {}),
    })
  }
  return items
}

function responseFormat(format) {
  if (!isObject(format)) return undefined
  if (format.type === "json_object") return { format: { type: "json_object" } }
  if (format.type === "json_schema") {
    const schema = isObject(format.json_schema) ? format.json_schema : isObject(format.schema) ? format.schema : undefined
    if (!schema) return undefined
    const { name, strict: nestedStrict, ...rest } = format.json_schema && isObject(format.json_schema) ? format.json_schema : {}
    const strict = typeof nestedStrict === "boolean" ? nestedStrict : typeof format.strict === "boolean" ? format.strict : undefined
    return {
      format: {
        type: "json_schema",
        ...(typeof name === "string" && name ? { name } : { name: format.name || "answer" }),
        ...(isObject(rest.schema) ? { schema: rest.schema } : { schema }),
        ...(strict !== undefined ? { strict } : {}),
      },
    }
  }
  return undefined
}

function mapToolChoice(choice) {
  if (choice === undefined || choice === null) return undefined
  if (choice === "auto" || choice === "none" || choice === "required") return choice
  if (isObject(choice)) {
    const name = choice.function?.name || choice.name
    if (typeof name === "string" && name.trim()) return { type: "function", name: name.trim() }
  }
  return undefined
}

function isGeminiModel(descriptor) {
  return /(?:^|[/:_-])gemini(?:$|[/:_.-])/i.test(`${descriptor?.upstreamId || ""} ${descriptor?.id || ""}`)
}

function lookupRef(root, ref) {
  if (typeof ref !== "string" || !ref.startsWith("#/")) return undefined
  const parts = ref
    .slice(2)
    .split("/")
    .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"))
  let current = root
  for (const part of parts) {
    if (!current || typeof current !== "object" || !(part in current)) return undefined
    current = current[part]
  }
  return current
}

/**
 * Gemini's OpenAI/Responses bridge rejects recursive `$ref` cycles inside `$defs`
 * (such as Codex's JSON-value schemas in `node_repl` / `visualize`). Inline local
 * `$ref`s and break cycles cleanly so Gemini accepts the tool declarations.
 */
export function sanitizeGeminiToolSchema(schema) {
  if (!isObject(schema)) return schema
  const hasRefs =
    isObject(schema.$defs) ||
    isObject(schema.definitions) ||
    JSON.stringify(schema).includes('"$ref"')
  if (!hasRefs) return schema

  const walk = (node, visiting, depth) => {
    if (Array.isArray(node)) return node.map((item) => walk(item, visiting, depth + 1))
    if (!isObject(node)) return node
    if (depth > 16) return { type: "object" }
    if (typeof node.$ref === "string") {
      const ref = node.$ref
      if (visiting.has(ref)) return { type: "object" }
      const target = lookupRef(schema, ref)
      if (!isObject(target)) return { type: "object" }
      const nextVisiting = new Set(visiting)
      nextVisiting.add(ref)
      const { $ref: _ignored, ...siblings } = node
      const inlined = walk(target, nextVisiting, depth + 1)
      if (Object.keys(siblings).length === 0) return inlined
      return { ...(isObject(inlined) ? inlined : {}), ...walk(siblings, nextVisiting, depth + 1) }
    }
    const out = {}
    for (const [key, value] of Object.entries(node)) {
      if (key === "$defs" || key === "definitions") continue
      out[key] = walk(value, visiting, depth + 1)
    }
    return out
  }
  return walk(schema, new Set(), 0)
}

function sanitizeResponsesToolList(tools) {
  if (!Array.isArray(tools)) return tools
  return tools.map((tool) => {
    if (!isObject(tool)) return tool
    if (tool.type === "namespace" && Array.isArray(tool.tools)) {
      return { ...tool, tools: sanitizeResponsesToolList(tool.tools) }
    }
    if (isObject(tool.parameters)) {
      return { ...tool, parameters: sanitizeGeminiToolSchema(tool.parameters) }
    }
    return tool
  })
}

export function buildResponsesUpstreamRequest(descriptor, body, sessionId) {
  const instructions = []
  const input = []
  for (const message of Array.isArray(body?.messages) ? body.messages : []) {
    if (!isObject(message)) continue
    const role = String(message.role || "user").toLowerCase()
    if (role === "system" || role === "developer") {
      const text = textOf(message.content)
      if (!text) continue
      if (input.length === 0) instructions.push(text)
      else input.push({ type: "message", role: "developer", content: [{ type: "input_text", text }] })
    } else if (role === "assistant") {
      input.push(...assistantItems(message))
    } else if (role === "tool") {
      input.push({
        type: "function_call_output",
        call_id: String(message.tool_call_id || message.tool_use_id || ""),
        output: toolOutputContent(message),
      })
    } else {
      const content = inputParts(message.content)
      if (content.length > 0) input.push({ type: "message", role: "user", content })
    }
  }

  const request = {
    model: descriptor.upstreamId,
    input,
    stream: isStream(body),
    store: false,
  }
  if (instructions.length > 0) request.instructions = instructions.join("\n\n")
  const maxOutput = Number(body?.max_completion_tokens ?? body?.max_tokens)
  if (Number.isFinite(maxOutput) && maxOutput > 0) request.max_output_tokens = Math.round(maxOutput)
  for (const name of ["temperature", "top_p"]) {
    if (typeof body?.[name] === "number" && Number.isFinite(body[name])) request[name] = body[name]
  }
  if (typeof body?.reasoning_effort === "string" && body.reasoning_effort.trim()) {
    request.reasoning = { effort: body.reasoning_effort.trim() }
  }
  const text = responseFormat(body?.response_format)
  if (text) request.text = text
  if (typeof body?.parallel_tool_calls === "boolean") request.parallel_tool_calls = body.parallel_tool_calls

  const gemini = isGeminiModel(descriptor)
  const tools = (Array.isArray(body?.tools) ? body.tools : [])
    .filter((tool) => tool?.type === "function" && tool.function?.name)
    .map((tool) => {
      const rawParams = isObject(tool.function.parameters) ? tool.function.parameters : { type: "object", properties: {} }
      return {
        type: "function",
        name: tool.function.name,
        ...(typeof tool.function.description === "string" && tool.function.description
          ? { description: tool.function.description }
          : {}),
        parameters: gemini ? sanitizeGeminiToolSchema(rawParams) : rawParams,
        ...(typeof tool.function.strict === "boolean" ? { strict: tool.function.strict } : {}),
      }
    })
  if (tools.length > 0) {
    request.tools = tools
    const toolChoice = mapToolChoice(body?.tool_choice)
    if (toolChoice !== undefined) request.tool_choice = toolChoice
  }

  const merged = { ...(isObject(descriptor.body) ? descriptor.body : {}), ...request }
  merged.model = descriptor.upstreamId
  const headers = mergeHeaderMaps(descriptor.headers, {
    "content-type": "application/json",
    accept: isStream(body) ? "text/event-stream" : "application/json",
    "user-agent": USER_AGENT,
  })
  applyAuthHeaders(headers, descriptor)
  const built = { url: responsesUpstreamUrl(descriptor.baseURL), headers, body: merged, stream: isStream(body) }
  return withOpenCodeSession(descriptor, built, sessionId)
}

/** Native Responses passthrough request: preserve every Responses field from the caller. */
export function buildNativeResponsesRequest(descriptor, body, sessionId) {
  const headers = mergeHeaderMaps(descriptor.headers, {
    "content-type": "application/json",
    accept: isStream(body) ? "text/event-stream" : "application/json",
    "user-agent": USER_AGENT,
  })
  applyAuthHeaders(headers, descriptor)
  const merged = { ...(isObject(descriptor.body) ? descriptor.body : {}), ...(isObject(body) ? body : {}) }
  merged.model = descriptor.upstreamId
  if (merged.store === undefined && !merged.previous_response_id) merged.store = false
  if (isGeminiModel(descriptor)) {
    if (Array.isArray(merged.tools)) merged.tools = sanitizeResponsesToolList(merged.tools)
    if (Array.isArray(merged.input)) {
      merged.input = merged.input.map((item) =>
        isObject(item) && (item.type === "additional_tools" || item.type === "tool_search_output") && Array.isArray(item.tools)
          ? { ...item, tools: sanitizeResponsesToolList(item.tools) }
          : item,
      )
    }
  }
  const built = { url: responsesUpstreamUrl(descriptor.baseURL), headers, body: merged, stream: isStream(body) }
  return withOpenCodeSession(descriptor, built, sessionId)
}

/** Relays a native Responses answer (JSON or SSE) without converting it through Chat. */
export async function relayNativeResponses({ upstream, res, body, controller, debug }) {
  if (!upstream.ok) {
    const text = await upstream.text().catch(() => "")
    const contentType = upstream.headers.get("content-type") || "application/json"
    if (res.headersSent) {
      if (!res.writableEnded) res.end(text)
      return
    }
    if (contentType.includes("json")) {
      res.writeHead(answerStatus(upstream.status || 502, text), { "content-type": contentType })
      res.end(text)
    } else {
      sendJson(res, answerStatus(upstream.status || 502, text), {
        error: { message: errorMessage(text), type: "upstream_error" },
      })
    }
    return
  }
  const contentType = String(upstream.headers.get("content-type") || "")
  const stream = isStream(body) && !contentType.includes("application/json")
  if (!stream) {
    await relayRawResponse({ upstream, res, stream: false, controller, debug })
    return
  }
  const errorFrame = (message) =>
    `event: response.failed\ndata: ${JSON.stringify({
      type: "response.failed",
      response: { id: "resp_error", object: "response", status: "failed", error: { code: "server_error", message }, output: [] },
    })}\n\n`
  await relayRawResponse({
    upstream,
    res,
    stream: true,
    controller,
    debug,
    errorFrame,
    requiredEnd: ["response.completed", "response.incomplete", "response.failed"],
  })
}

function responsesUsage(usage) {
  const input = Number(usage?.input_tokens ?? usage?.prompt_tokens ?? 0) || 0
  const output = Number(usage?.output_tokens ?? usage?.completion_tokens ?? 0) || 0
  const total = Number(usage?.total_tokens ?? input + output) || input + output
  const cached = Number(usage?.input_tokens_details?.cached_tokens ?? usage?.prompt_tokens_details?.cached_tokens ?? 0) || 0
  const reasoning = Number(usage?.output_tokens_details?.reasoning_tokens ?? usage?.completion_tokens_details?.reasoning_tokens ?? 0) || 0
  return {
    prompt_tokens: input,
    completion_tokens: output,
    total_tokens: total,
    ...(cached > 0 ? { prompt_tokens_details: { cached_tokens: cached } } : {}),
    ...(reasoning > 0 ? { completion_tokens_details: { reasoning_tokens: reasoning } } : {}),
  }
}

function responsesFinishReason(payload, hasToolCalls) {
  if (payload?.status === "incomplete") {
    const reason = payload?.incomplete_details?.reason
    if (reason === "content_filter") return "content_filter"
    if (reason === "max_output_tokens" || reason === "length") return "length"
  }
  if (hasToolCalls) return "tool_calls"
  return "stop"
}

/** Converts a finished Responses JSON object into a Chat Completions response. */
export function chatCompletionFromResponses(payload, descriptor) {
  const id = typeof payload?.id === "string" && payload.id ? payload.id : `chatcmpl-${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`
  const message = { role: "assistant", content: "" }
  const toolCalls = []
  for (const item of Array.isArray(payload?.output) ? payload.output : []) {
    if (!isObject(item)) continue
    if (item.type === "message") {
      const blocks = Array.isArray(item.content) ? item.content : []
      const text = blocks
        .map((block) => (block?.type === "output_text" || block?.type === "text" ? block.text || "" : block?.refusal || ""))
        .filter(Boolean)
        .join("")
      if (text) message.content += text
    } else if (item.type === "reasoning") {
      const summary = Array.isArray(item.summary) ? item.summary : []
      const text = summary.map((block) => block?.text || "").filter(Boolean).join("")
      if (text) message.reasoning_content = (message.reasoning_content || "") + text
    } else if (item.type === "function_call") {
      toolCalls.push({
        id: String(item.call_id || item.id || `call_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`),
        type: "function",
        function: {
          name: String(item.name || "tool"),
          arguments: typeof item.arguments === "string" ? item.arguments : JSON.stringify(item.arguments ?? {}),
        },
      })
    } else if (item.type === "custom_tool_call") {
      toolCalls.push({
        id: String(item.call_id || item.id || `call_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`),
        type: "function",
        function: { name: String(item.name || "tool"), arguments: JSON.stringify({ input: String(item.input ?? "") }) },
      })
    }
  }
  if (toolCalls.length > 0) {
    message.tool_calls = toolCalls
    if (!message.content) message.content = null
  }
  return {
    id,
    object: "chat.completion",
    created: Number(payload?.created_at) || Math.floor(Date.now() / 1000),
    model: descriptor.id || payload?.model,
    choices: [{ index: 0, message, finish_reason: responsesFinishReason(payload, toolCalls.length > 0) }],
    usage: responsesUsage(payload?.usage),
  }
}

function errorMessage(text) {
  try {
    const parsed = JSON.parse(text)
    return parsed?.error?.message || parsed?.message || String(text).slice(0, 1000) || "Upstream provider returned an error"
  } catch {
    return String(text || "").slice(0, 1000) || "Upstream provider returned an error"
  }
}

async function relayResponsesJson({ upstream, res, descriptor, requestBody }) {
  const text = await upstream.text().catch(() => "")
  if (!upstream.ok) {
    sendJson(res, answerStatus(upstream.status || 502, text), {
      error: { message: errorMessage(text), type: "upstream_error" },
    })
    return
  }
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    sendJson(res, 502, { error: { message: "The provider returned an invalid JSON answer", type: "upstream_error" } })
    return
  }
  if (isObject(payload?.error)) {
    sendJson(res, answerStatus(502, JSON.stringify(payload)), {
      error: { message: payload.error.message || "Upstream provider returned an error", type: "upstream_error" },
    })
    return
  }
  const completion = chatCompletionFromResponses(payload, descriptor)
  if (!isStream(requestBody)) {
    sendJson(res, 200, completion)
    return
  }
  // Some providers ignore `stream: true` and return JSON.
  const message = completion.choices[0].message
  const delta = {
    role: "assistant",
    ...(message.content ? { content: message.content } : {}),
    ...(message.reasoning_content ? { reasoning_content: message.reasoning_content } : {}),
    ...(message.tool_calls
      ? {
          tool_calls: message.tool_calls.map((call, index) => ({
            index,
            ...call,
          })),
        }
      : {}),
  }
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
  })
  writeChunk(res, {
    id: completion.id,
    object: "chat.completion.chunk",
    created: completion.created,
    model: completion.model,
    choices: [{ index: 0, delta, finish_reason: null }],
  })
  writeChunk(res, {
    id: completion.id,
    object: "chat.completion.chunk",
    created: completion.created,
    model: completion.model,
    choices: [{ index: 0, delta: {}, finish_reason: completion.choices[0].finish_reason }],
    usage: completion.usage,
  })
  writeChunk(res, "[DONE]")
  res.end()
}

export async function relayResponsesUpstream({ upstream, res, descriptor, requestBody, controller, debug: onDebug }) {
  if (!upstream.ok) {
    const text = await upstream.text().catch(() => "")
    sendJson(res, answerStatus(upstream.status || 502, text), {
      error: { message: errorMessage(text), type: "upstream_error" },
    })
    return
  }
  const contentType = String(upstream.headers.get("content-type") || "")
  if (contentType.includes("application/json")) {
    await relayResponsesJson({ upstream, res, descriptor, requestBody })
    return
  }

  const stream = isStream(requestBody)
  const id = `chatcmpl-${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`
  const created = Math.floor(Date.now() / 1000)
  const message = { role: "assistant", content: "" }
  const headersWritten = () => {
    if (res.headersSent) return
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    })
  }
  const emitDelta = (delta) => {
    if (!stream) {
      if (delta.content) message.content += delta.content
      if (delta.reasoning_content) message.reasoning_content = (message.reasoning_content || "") + delta.reasoning_content
      for (const call of delta.tool_calls || []) {
        message.tool_calls ??= []
        if (call.id) {
          message.tool_calls[call.index] = { id: call.id, type: "function", function: { name: call.function?.name || "tool", arguments: call.function?.arguments || "" } }
        } else if (message.tool_calls[call.index]) {
          message.tool_calls[call.index].function.arguments += call.function?.arguments || ""
        }
      }
      return
    }
    headersWritten()
    const first = !res._atoolStarted
    res._atoolStarted = true
    writeChunk(res, {
      id,
      object: "chat.completion.chunk",
      created,
      model: descriptor.id,
      choices: [{ index: 0, delta: first ? { role: "assistant", content: "", ...delta } : delta, finish_reason: null }],
    })
  }

  const calls = new Map()
  let nextCallIndex = 0
  const ensureCall = (outputIndex, item = {}) => {
    const itemId = item.call_id || item.item_id || item.id
    const key = Number.isInteger(outputIndex) ? outputIndex : String(itemId || "0")
    let call = calls.get(key)
    if (!call) {
      call = {
        index: nextCallIndex++,
        id: String(itemId || `call_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`),
        name: typeof item.name === "string" ? item.name : "",
        arguments: typeof item.arguments === "string" ? item.arguments : "",
        custom: item.type === "custom_tool_call",
        rawInput: typeof item.input === "string" ? item.input : "",
        started: false,
      }
      calls.set(key, call)
    } else {
      if (item.call_id || item.id) call.id = String(item.call_id || item.id)
      if (typeof item.name === "string" && item.name) call.name = item.name
      if (item.type === "custom_tool_call") call.custom = true
      if (typeof item.arguments === "string" && !call.started) call.arguments = item.arguments
    }
    return call
  }
  const startCall = (call) => {
    if (call.started) return
    call.started = true
    emitDelta({
      tool_calls: [
        {
          index: call.index,
          id: call.id,
          type: "function",
          function: { name: call.name || "tool", arguments: call.arguments || "" },
        },
      ],
    })
  }
  const appendArguments = (call, delta) => {
    if (!call || !delta) return
    startCall(call)
    call.arguments += delta
    emitDelta({ tool_calls: [{ index: call.index, function: { arguments: delta } }] })
  }

  let finishReason = "stop"
  let usage = responsesUsage(undefined)
  let completed = false
  try {
    for await (const frame of readSseFrames(upstream.body)) {
      if (res.writableEnded || res.destroyed || controller?.signal?.aborted) return
      let event
      try {
        event = JSON.parse(frame.data)
      } catch {
        continue
      }
      if (!isObject(event)) continue
      const type = event.type || frame.event
      switch (type) {
        case "response.created":
          break
        case "response.output_text.delta":
        case "response.refusal.delta":
          if (typeof event.delta === "string" && event.delta) emitDelta({ content: event.delta })
          break
        case "response.reasoning_summary_text.delta":
        case "response.reasoning_text.delta":
          if (typeof event.delta === "string" && event.delta) emitDelta({ reasoning_content: event.delta })
          break
        case "response.output_item.added": {
          const item = isObject(event.item) ? event.item : {}
          if (item.type === "function_call" || item.type === "custom_tool_call") {
            const call = ensureCall(event.output_index, item)
            if (call.name && !call.custom) startCall(call)
          }
          break
        }
        case "response.function_call_arguments.delta": {
          const call = ensureCall(event.output_index, { item_id: event.item_id })
          appendArguments(call, typeof event.delta === "string" ? event.delta : "")
          break
        }
        case "response.custom_tool_call_input.delta": {
          const call = ensureCall(event.output_index, { item_id: event.item_id, type: "custom_tool_call" })
          if (typeof event.delta === "string") call.rawInput += event.delta
          break
        }
        case "response.output_item.done": {
          const item = isObject(event.item) ? event.item : {}
          if (item.type === "function_call" || item.type === "custom_tool_call") {
            const call = ensureCall(event.output_index, item)
            if (call.custom) {
              const rawInput = typeof item.input === "string" && item.input ? item.input : call.rawInput
              const wrapped = JSON.stringify({ input: rawInput })
              if (!call.started) {
                call.arguments = wrapped
                startCall(call)
              } else if (!call.arguments) {
                appendArguments(call, wrapped)
              }
            } else if (!call.started) {
              if (typeof item.arguments === "string" && item.arguments) call.arguments = item.arguments
              startCall(call)
            } else if (!call.arguments && typeof item.arguments === "string" && item.arguments) {
              appendArguments(call, item.arguments)
            }
          }
          break
        }
        case "response.completed": {
          const response = isObject(event.response) ? event.response : {}
          finishReason = calls.size > 0 ? "tool_calls" : responsesFinishReason(response, false)
          usage = responsesUsage(response.usage)
          completed = true
          break
        }
        case "response.incomplete": {
          const response = isObject(event.response) ? event.response : {}
          finishReason = responsesFinishReason({ ...response, status: "incomplete" }, calls.size > 0)
          usage = responsesUsage(response.usage)
          completed = true
          break
        }
        case "response.failed": {
          const error = event.response?.error || { message: "Responses stream failed" }
          throw new Error(error.message || "Responses stream failed")
        }
        case "error": {
          throw new Error(event.error?.message || event.message || "Responses stream error")
        }
        default:
          break
      }
      if (completed) break
      await drained(res)
    }
    if (!completed) throw new Error(CUT_OFF)
  } catch (error) {
    if (controller?.signal?.aborted || res.writableEnded || res.destroyed) return
    const text = error instanceof Error ? error.message : String(error)
    onDebug?.("responses upstream error", text)
    if (!res.headersSent) {
      sendJson(res, 502, { error: { message: text, type: "upstream_error" } })
      return
    }
    writeChunk(res, { error: { message: text, type: "upstream_error" } })
    writeChunk(res, "[DONE]")
    res.end()
    return
  }

  if (!stream) {
    if (!message.content && message.tool_calls) message.content = null
    sendJson(res, 200, {
      id,
      object: "chat.completion",
      created,
      model: descriptor.id,
      choices: [{ index: 0, message, finish_reason: finishReason }],
      usage,
    })
    return
  }
  if (!res.headersSent) {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    })
    writeChunk(res, {
      id,
      object: "chat.completion.chunk",
      created,
      model: descriptor.id,
      choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }],
    })
  }
  writeChunk(res, {
    id,
    object: "chat.completion.chunk",
    created,
    model: descriptor.id,
    choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
    usage,
  })
  writeChunk(res, "[DONE]")
  res.end()
}
