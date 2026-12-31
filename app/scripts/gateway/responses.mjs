// OpenAI Responses API translation for Codex CLI / Codex Desktop custom providers.

import crypto from "node:crypto"
import { atoolSignature, readChatStream, reasoningFieldFor } from "../opencode-gateway-adapters.mjs"
import {
  chatContent,
  drained,
  readParts,
  textOf,
  toolCallKey,
} from "../content-parts.mjs"
import {
  answerText,
  clientAbortSignal,
  fetchOwnChatRoute,
  findReasoning,
  fitPart,
  splitToolOutput,
  toolAttachmentParts,
  upstreamFailure,
} from "./anthropic.mjs"
import { buildNativeResponsesRequest, relayNativeResponses } from "./responses-upstream.mjs"
import { armFetchTimeout, sendJson, sessionIdFor } from "./http-util.mjs"
import { debug, isObject } from "./util.mjs"

function responsesInputToOpenAIMessages(body, inputs, toolMap) {
  const messages = []
  let toolAttachments = []
  let reasoning
  const flushToolAttachments = () => {
    if (toolAttachments.length > 0) messages.push({ role: "user", content: chatContent(toolAttachmentParts(toolAttachments)) })
    toolAttachments = []
  }
  const pushAssistant = (message) => {
    messages.push({ role: "assistant", ...message, ...reasoning })
    reasoning = undefined
    return messages.at(-1)
  }
  if (typeof body?.instructions === "string" && body.instructions.trim()) {
    messages.push({ role: "system", content: body.instructions })
  }
  const input = body?.input
  if (typeof input === "string") {
    if (input.trim()) messages.push({ role: "user", content: input })
    return messages
  }
  for (const item of Array.isArray(input) ? input : []) {
    if (!item) continue
    if (typeof item === "string") {
      if (item.trim()) messages.push({ role: "user", content: item })
      continue
    }
    if (typeof item !== "object") continue
    const type = String(item.type ?? "")
    if (!["function_call_output", "custom_tool_call_output", "tool_search_output"].includes(type)) flushToolAttachments()
    if (type === "function_call" || type === "custom_tool_call" || type === "tool_search_call" || (!type && item.call_id && item.name)) {
      let assistant = messages[messages.length - 1]
      if (!assistant || assistant.role !== "assistant") {
        assistant = pushAssistant({ content: null, tool_calls: [] })
      } else if (!Array.isArray(assistant.tool_calls)) {
        assistant.tool_calls = []
      }
      assistant.tool_calls.push({
        id: String(item.call_id || item.id || `call_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`),
        type: "function",
        function: {
          name: type === "tool_search_call" ? TOOL_SEARCH : toolMap.chatName(item.name, item.namespace),
          arguments:
            type === "custom_tool_call"
              ? JSON.stringify({ input: String(item.input ?? "") })
              : typeof item.arguments === "string" ? item.arguments : JSON.stringify(item.arguments ?? {}),
        },
      })
      continue
    }
    if (type === "function_call_output" || type === "custom_tool_call_output") {
      const output = splitToolOutput(item.output, inputs)
      toolAttachments.push(...output.attachments)
      messages.push({
        role: "tool",
        tool_call_id: String(item.call_id || item.id || ""),
        content: output.text,
      })
      continue
    }
    if (type === "tool_search_output") {
      const found = toolMap.namesIn(item.tools)
      messages.push({
        role: "tool",
        tool_call_id: String(item.call_id || item.id || ""),
        content: found.length > 0 ? `You can call these tools now: ${found.join(", ")}` : "No tools were found.",
      })
      continue
    }
    if (type === "reasoning") {
      const field = reasoningFieldFor(item.encrypted_content, body.model)
      const text = field ? textOf(item.summary) : ""
      if (text) reasoning = { [field]: text }
      continue
    }
    if (type === "message" || (!type && typeof item.role === "string")) {
      const role =
        item.role === "assistant"
          ? "assistant"
          : item.role === "system" || item.role === "developer"
            ? "system"
            : "user"
      if (role === "assistant") {
        const text = textOf(item.content).trim()
        if (text) pushAssistant({ content: text })
        continue
      }
      const parts = readParts(item.content).map((part) => fitPart(part, inputs))
      const content = chatContent(parts)
      if (typeof content === "string" ? content.trim() : content.length > 0) messages.push({ role, content })
    }
  }
  flushToolAttachments()
  return messages
}

// Codex sends tools in body.tools or in additional_tools input items, grouped in
// namespaces, and some take free-form text (type "custom"). Chat Completions only
// has flat functions, so remember how each flat name maps back.
//
// Codex keeps the tools of apps and MCP servers out of the request, which can be hundreds
// of KB, and offers `tool_search` to load the ones a task needs. It is a plain function here.
const TOOL_SEARCH = "tool_search"

function collectResponsesTools(body) {
  const tools = []
  const byChatName = new Map()
  const chatNames = new Map()
  const add = (tool, namespace) => {
    if (!tool || typeof tool !== "object") return
    if (tool.type === "namespace") {
      for (const nested of Array.isArray(tool.tools) ? tool.tools : []) add(nested, String(tool.name || ""))
      return
    }
    const search = tool.type === TOOL_SEARCH && tool.execution === "client"
    const name = search ? TOOL_SEARCH : typeof tool.name === "string" ? tool.name.trim() : ""
    if (!name || (!search && tool.type !== "function" && tool.type !== "custom")) return
    const key = `${namespace || ""}\n${name}`
    if (chatNames.has(key)) return
    let chatName = name
    if (byChatName.has(chatName)) chatName = `${namespace || "tool"}__${name}`.replace(/[^\w-]/g, "_").slice(0, 64)
    if (byChatName.has(chatName)) return
    const custom = tool.type === "custom"
    chatNames.set(key, chatName)
    byChatName.set(chatName, { name, namespace, custom, search })
    const description = typeof tool.description === "string" ? tool.description : ""
    const schema = tool.parameters && typeof tool.parameters === "object" ? tool.parameters : { type: "object", properties: {} }
    tools.push({
      type: "function",
      function: {
        name: chatName,
        ...(description ? { description } : {}),
        parameters: custom
          ? {
              type: "object",
              properties: { input: { type: "string", description: "The complete raw input for this tool." } },
              required: ["input"],
            }
          : schema,
        ...(!custom && typeof tool.strict === "boolean" ? { strict: tool.strict } : {}),
      },
    })
  }
  for (const tool of Array.isArray(body?.tools) ? body.tools : []) add(tool)
  for (const item of Array.isArray(body?.input) ? body.input : []) {
    if (item?.type === "additional_tools" || item?.type === "tool_search_output") for (const tool of Array.isArray(item.tools) ? item.tools : []) add(tool)
  }
  const chatName = (name, namespace) => chatNames.get(`${namespace || ""}\n${name}`) || String(name || "tool")
  const namesIn = (list, namespace) =>
    (Array.isArray(list) ? list : []).flatMap((tool) =>
      tool?.type === "namespace" ? namesIn(tool.tools, tool.name) : tool?.name ? [chatName(tool.name, namespace)] : [],
    )
  return { tools, byChatName, chatName, namesIn }
}

// Turns a finished Chat Completions tool call back into the item Codex expects.
function responsesToolCallItem(toolMap, { callId, chatName, args }) {
  const route = toolMap.byChatName.get(chatName) || { name: chatName }
  const common = {
    status: "completed",
    call_id: callId,
    name: route.name,
    ...(route.namespace ? { namespace: route.namespace } : {}),
  }
  const suffix = crypto.randomUUID().replace(/-/g, "")
  if (route.search) {
    let query
    try {
      query = JSON.parse(args)
    } catch {}
    const found = isObject(query) ? query : { query: String(args || "") }
    return { id: `tsc_${suffix}`, type: "tool_search_call", status: "completed", call_id: callId, execution: "client", arguments: found }
  }
  if (!route.custom) return { id: `fc_${suffix}`, type: "function_call", ...common, arguments: args || "{}" }
  let input = args
  try {
    const parsed = JSON.parse(args)
    if (typeof parsed === "string") input = parsed
    else if (typeof parsed?.input === "string") input = parsed.input
  } catch {}
  return { id: `ctc_${suffix}`, type: "custom_tool_call", ...common, input }
}

function responsesToolChoiceToOpenAI(toolChoice, toolMap) {
  if (typeof toolChoice === "string") {
    return ["auto", "none", "required"].includes(toolChoice) ? toolChoice : undefined
  }
  if (!toolChoice || typeof toolChoice !== "object") return undefined
  if (toolChoice.type === "function" || toolChoice.type === "custom") {
    const name =
      typeof toolChoice.name === "string"
        ? toolChoice.name
        : toolChoice.function && typeof toolChoice.function.name === "string"
          ? toolChoice.function.name
          : ""
    if (name.trim()) {
      return { type: "function", function: { name: toolMap.chatName(name.trim(), toolChoice.namespace) } }
    }
  }
  if (toolChoice.type === "auto" || toolChoice.type === "none" || toolChoice.type === "required") {
    return toolChoice.type
  }
  return undefined
}

function buildOpenAIFromResponses(body, inputs, toolMap) {
  const request = {
    model: String(body?.model ?? "").trim(),
    messages: responsesInputToOpenAIMessages(body, inputs, toolMap),
    stream: body?.stream === true,
  }
  if (request.stream) request.stream_options = { include_usage: true }
  const maxOutput = Number(body?.max_output_tokens)
  if (Number.isFinite(maxOutput) && maxOutput > 0) request.max_tokens = Math.round(maxOutput)
  for (const name of ["temperature", "top_p"]) if (Number.isFinite(body?.[name])) request[name] = body[name]
  const format = body?.text?.format
  if (format?.type === "json_object") request.response_format = { type: "json_object" }
  else if (format?.type === "json_schema" && format.schema) {
    const { type, ...schema } = format
    request.response_format = { type, json_schema: { ...schema, name: format.name || "answer" } }
  }
  if (typeof body?.reasoning?.effort === "string" && body.reasoning.effort.trim()) {
    request.reasoning_effort = body.reasoning.effort.trim()
  }
  if (toolMap.tools.length > 0) {
    request.tools = toolMap.tools
    const toolChoice = responsesToolChoiceToOpenAI(body?.tool_choice, toolMap)
    if (toolChoice !== undefined) request.tool_choice = toolChoice
    if (typeof body?.parallel_tool_calls === "boolean") request.parallel_tool_calls = body.parallel_tool_calls
  }
  return request
}

function responsesUsageFromChat(usage) {
  const input = Number(usage?.prompt_tokens ?? usage?.input_tokens ?? 0) || 0
  const output = Number(usage?.completion_tokens ?? usage?.output_tokens ?? 0) || 0
  const total = Number(usage?.total_tokens ?? input + output) || input + output
  return {
    input_tokens: input,
    input_tokens_details: {
      cached_tokens: Number(usage?.prompt_tokens_details?.cached_tokens ?? 0) || 0,
    },
    output_tokens: output,
    output_tokens_details: {
      reasoning_tokens: Number(usage?.completion_tokens_details?.reasoning_tokens ?? 0) || 0,
    },
    total_tokens: total,
  }
}

function responsesItemId(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "")}`
}

// Codex sends these items back, so the reasoning can return to the same model.
function responsesReasoningItem(id, text, field, model) {
  return { id, type: "reasoning", summary: text ? [{ type: "summary_text", text }] : [], encrypted_content: atoolSignature(field, model) }
}

function responsesMessageItem(id, text) {
  return { id, type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] }
}

function wantsReasoning(body) {
  const summary = body?.reasoning?.summary
  return typeof summary === "string" && summary !== "none"
}

const CUT_NOTE = "\n\n[The answer was cut because the model reached its output limit.]"

/** How a Responses answer ends for each Chat Completions finish reason. */
function responsesEnding(finishReason, codexClient) {
  const reason = { length: "max_output_tokens", content_filter: "content_filter" }[finishReason]
  if (!reason) return { status: "completed" }
  // Codex repeats the whole request after an incomplete answer, spending the plan
  // again to reach the same limit, so it gets the text with a visible note.
  if (reason === "max_output_tokens" && codexClient) return { status: "completed", note: CUT_NOTE }
  return { status: "incomplete", incomplete_details: { reason } }
}

function isCodexClient(req) {
  return /codex/i.test(`${req.headers.originator || ""} ${req.headers["user-agent"] || ""}`)
}

function responsesOutputItemsFromChatMessage(message, toolMap, { reasoning, model, note, truncated = false }) {
  const items = []
  const thought = reasoning ? findReasoning(message) : undefined
  if (thought) items.push(responsesReasoningItem(responsesItemId("rs"), thought.text, thought.field, model))
  const text = answerText(message).trim() + (note || "")
  if (text) items.push(responsesMessageItem(responsesItemId("msg"), text))
  // A tool call cut by the output limit has incomplete arguments; do not emit it.
  const toolCalls = truncated ? [] : Array.isArray(message?.tool_calls) ? message.tool_calls : []
  for (const call of toolCalls) {
    const args =
      typeof call?.function?.arguments === "string"
        ? call.function.arguments
        : JSON.stringify(call?.function?.arguments ?? {})
    items.push(
      responsesToolCallItem(toolMap, {
        callId: String(call?.id || `call_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`),
        chatName: String(call?.function?.name || "tool"),
        args,
      }),
    )
  }
  return items
}

function responsesObject({ id, model, status, output, usage, ...extra }) {
  return {
    id,
    object: "response",
    created_at: Math.floor(Date.now() / 1000),
    status,
    model,
    output,
    usage,
    ...extra,
  }
}

async function relayChatStreamToResponses(upstream, res, requestedModel, toolMap, { reasoning, codexClient }) {
  if (!upstream.ok) {
    const text = await upstream.text().catch(() => "")
    sendJson(res, upstream.status || 502, { error: { type: "api_error", message: upstreamFailure(upstream.status, text) } })
    return
  }
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
  })
  const send = (type, payload) => {
    if (!res.writableEnded && !res.destroyed) res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`)
  }
  const base = { id: responsesItemId("resp"), model: requestedModel }
  send("response.created", { response: responsesObject({ ...base, status: "in_progress", output: [], usage: null }) })
  const keepAlive = setInterval(() => {
    if (!res.writableEnded && !res.destroyed) res.write(": keep-alive\n\n")
  }, 15_000)
  keepAlive.unref?.()

  const output = []
  let open
  const closeOpen = () => {
    if (!open) return
    const { kind, id, text, field } = open
    const at = { item_id: id, output_index: output.length }
    let item
    if (kind === "message") {
      item = responsesMessageItem(id, text)
      send("response.output_text.done", { ...at, content_index: 0, text })
      send("response.content_part.done", { ...at, content_index: 0, part: item.content[0] })
    } else {
      item = responsesReasoningItem(id, text, field, requestedModel)
      send("response.reasoning_summary_text.done", { ...at, summary_index: 0, text })
      send("response.reasoning_summary_part.done", { ...at, summary_index: 0, part: item.summary[0] })
    }
    send("response.output_item.done", { output_index: output.length, item })
    output.push(item)
    open = undefined
  }
  const write = (kind, delta, field) => {
    if (open?.kind !== kind) {
      closeOpen()
      open = { kind, field, text: "", id: responsesItemId(kind === "message" ? "msg" : "rs") }
      const at = { item_id: open.id, output_index: output.length }
      if (kind === "message") {
        send("response.output_item.added", { output_index: output.length, item: { id: open.id, type: "message", role: "assistant", status: "in_progress", content: [] } })
        send("response.content_part.added", { ...at, content_index: 0, part: { type: "output_text", text: "", annotations: [] } })
      } else {
        send("response.output_item.added", { output_index: output.length, item: { id: open.id, type: "reasoning", summary: [] } })
        send("response.reasoning_summary_part.added", { ...at, summary_index: 0, part: { type: "summary_text", text: "" } })
      }
    }
    open.text += delta
    const at = { item_id: open.id, output_index: output.length }
    if (kind === "message") send("response.output_text.delta", { ...at, content_index: 0, delta })
    else send("response.reasoning_summary_text.delta", { ...at, summary_index: 0, delta })
  }

  const calls = new Map()
  let usage = responsesUsageFromChat(undefined)
  let finishReason
  try {
    for await (const chunk of readChatStream(upstream)) {
      if (chunk.usage && typeof chunk.usage === "object") usage = responsesUsageFromChat(chunk.usage)
      for (const { delta, finish_reason: reason } of chunk.choices) {
        if (reason) finishReason = reason
        const thought = reasoning ? findReasoning(delta) : undefined
        if (thought) write("reasoning", thought.text, thought.field)
        const text = answerText(delta)
        if (text) write("message", text)
        for (const toolDelta of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
          const key = toolCallKey(toolDelta, calls)
          let call = calls.get(key)
          if (!call) {
            call = { id: `call_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`, name: "", arguments: "" }
            calls.set(key, call)
          }
          const fn = toolDelta?.function && typeof toolDelta.function === "object" ? toolDelta.function : {}
          if (typeof toolDelta?.id === "string" && toolDelta.id) call.id = toolDelta.id
          if (typeof fn.name === "string" && fn.name !== call.name) call.name += fn.name
          if (typeof fn.arguments === "string") call.arguments += fn.arguments
        }
      }
      await drained(res)
      if (res.destroyed) return
    }
    const { note, ...ending } = responsesEnding(finishReason, codexClient)
    if (note) write("message", note)
    closeOpen()
    for (const [, call] of [...calls.entries()].sort((a, b) => a[0] - b[0])) {
      // A call cut by a limit has incomplete arguments and must not run.
      if (finishReason === "length") break
      const item = responsesToolCallItem(toolMap, { callId: call.id, chatName: call.name || "tool", args: call.arguments })
      if (item.type === "tool_search_call") {
        send("response.output_item.added", { output_index: output.length, item: { ...item, status: "in_progress" } })
        send("response.output_item.done", { output_index: output.length, item })
        output.push(item)
        continue
      }
      const custom = item.type === "custom_tool_call"
      const field = custom ? "input" : "arguments"
      const event = custom ? "response.custom_tool_call_input" : "response.function_call_arguments"
      const at = { item_id: item.id, output_index: output.length }
      send("response.output_item.added", { output_index: output.length, item: { ...item, status: "in_progress", [field]: "" } })
      send(`${event}.delta`, { ...at, delta: item[field] })
      send(`${event}.done`, { ...at, ...(custom ? {} : { name: item.name }), [field]: item[field] })
      send("response.output_item.done", { output_index: output.length, item })
      output.push(item)
    }
    send(`response.${ending.status}`, { response: responsesObject({ ...base, ...ending, output, usage }) })
  } catch (error) {
    send("response.failed", {
      response: responsesObject({
        ...base,
        status: "failed",
        output: [],
        usage,
        error: { code: "api_error", message: error instanceof Error ? error.message : String(error) },
      }),
    })
  } finally {
    clearInterval(keepAlive)
    if (!res.writableEnded) res.end()
  }
}

async function relayNativeResponsesRequest(req, res, body, entry) {
  const controller = new AbortController()
  res.on("close", () => {
    if (!res.writableEnded) controller.abort()
  })
  const request = buildNativeResponsesRequest(entry, body, sessionIdFor(req, body))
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
        error: {
          type: "api_error",
          message: `Upstream ${entry.providerLabel || entry.providerId} did not respond in time.`,
        },
      })
      return true
    }
    sendJson(res, 502, {
      error: {
        type: "api_error",
        message: `Could not reach ${entry.providerLabel || entry.providerId}: ${error instanceof Error ? error.message : String(error)}`,
      },
    })
    return true
  } finally {
    clearFetchTimeout()
  }
  if (upstream.status === 400 || upstream.status === 422) {
    debug("native responses request rejected", { model: entry.id, detail: (await upstream.text().catch(() => "")).slice(0, 300) })
    return false
  }
  await relayNativeResponses({ upstream, res, body, controller, debug })
  return true
}

async function handleResponses(req, res, body, { token, entry, inputs }) {
  const requestedModel = String(body?.model ?? "").trim()
  if (!requestedModel) {
    sendJson(res, 400, { error: { type: "invalid_request_error", message: "model is required" } })
    return
  }
  if (entry?.protocol === "responses" && (await relayNativeResponsesRequest(req, res, body, entry))) return
  if (body.previous_response_id) {
    // Answers are not stored, and going on without the history would be worse.
    sendJson(res, 400, {
      error: { type: "invalid_request_error", message: "previous_response_id is not supported; send the whole conversation in input." },
    })
    return
  }
  const toolMap = collectResponsesTools(body)
  const openAIBody = buildOpenAIFromResponses(body, inputs, toolMap)
  if (!Array.isArray(openAIBody.messages) || openAIBody.messages.length === 0) {
    sendJson(res, 400, { error: { type: "invalid_request_error", message: "input is required" } })
    return
  }
  const headers = {
    "Content-Type": "application/json",
    "x-opencode-session": sessionIdFor(req, body),
  }
  if (token) headers.Authorization = `Bearer ${token}`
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
      error: {
        type: "api_error",
        message: `Could not reach local gateway route: ${error instanceof Error ? error.message : String(error)}`,
      },
    })
    return
  }
  if (body.stream === true) {
    await relayChatStreamToResponses(upstream, res, requestedModel, toolMap, { reasoning: wantsReasoning(body), codexClient: isCodexClient(req) })
    return
  }
  const text = await upstream.text().catch(() => "")
  if (!upstream.ok) {
    sendJson(res, upstream.status || 502, { error: { type: "api_error", message: upstreamFailure(upstream.status, text) } })
    return
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    sendJson(res, 502, { error: { type: "api_error", message: "Invalid upstream JSON" } })
    return
  }
  const message = parsed?.choices?.[0]?.message && typeof parsed.choices[0].message === "object" ? parsed.choices[0].message : {}
  const finishReason = parsed?.choices?.[0]?.finish_reason
  const { note, ...ending } = responsesEnding(finishReason, isCodexClient(req))
  const output = responsesOutputItemsFromChatMessage(message, toolMap, {
    reasoning: wantsReasoning(body),
    model: requestedModel,
    note,
    truncated: finishReason === "length" && ending.status === "incomplete",
  })
  sendJson(
    res,
    200,
    responsesObject({
      id: `resp_${crypto.randomUUID().replace(/-/g, "")}`,
      model: requestedModel,
      ...ending,
      output,
      usage: responsesUsageFromChat(parsed?.usage),
    }),
  )
}

export {
  responsesInputToOpenAIMessages,
  collectResponsesTools,
  responsesToolCallItem,
  responsesToolChoiceToOpenAI,
  buildOpenAIFromResponses,
  responsesUsageFromChat,
  responsesItemId,
  responsesReasoningItem,
  responsesMessageItem,
  wantsReasoning,
  responsesEnding,
  isCodexClient,
  responsesOutputItemsFromChatMessage,
  responsesObject,
  relayChatStreamToResponses,
  handleResponses,
}
