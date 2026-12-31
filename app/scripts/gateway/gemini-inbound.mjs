// Native Google Gemini API inbound adapter (`/v1beta/models/{model}:generateContent`
// and `:streamGenerateContent`). Translates Gemini requests into the gateway's
// internal OpenAI Chat Completions route, and translates the answer back.

import crypto from "node:crypto"
import {
  answerStatus,
  applyAuthHeaders,
  geminiBaseUrl,
  geminiModelPath,
  mergeHeaderMaps,
  readChatStream,
  relayRawResponse,
  withOpenCodeSession,
} from "../opencode-gateway-adapters.mjs"
import { attachmentAsText, drained, readPart, textOf, toolCallKey } from "../content-parts.mjs"
import { clientAbortSignal, fetchOwnChatRoute, upstreamFailure } from "./anthropic.mjs"
import { armFetchTimeout, sendJson, sessionIdFor } from "./http-util.mjs"
import { debug, isObject } from "./util.mjs"

const GEMINI_STATUS = {
  400: "INVALID_ARGUMENT",
  401: "UNAUTHENTICATED",
  403: "PERMISSION_DENIED",
  404: "NOT_FOUND",
  402: "FAILED_PRECONDITION",
  413: "INVALID_ARGUMENT",
  429: "RESOURCE_EXHAUSTED",
  500: "INTERNAL",
  502: "UNAVAILABLE",
  503: "UNAVAILABLE",
}

export function parseGeminiModelPath(pathname) {
  const match = /^\/v1(?:beta)?\/models\/(.+):(generateContent|streamGenerateContent)$/.exec(String(pathname || ""))
  if (!match) return undefined
  let model = match[1]
  try {
    model = decodeURIComponent(model)
  } catch {}
  model = model.replace(/^models\//, "")
  if (!model) return undefined
  return { model, stream: match[2] === "streamGenerateContent" }
}

function sendGeminiError(res, status, message) {
  const code = Number(status) || 502
  sendJson(res, code, {
    error: {
      code,
      message: String(message || "Gemini request failed"),
      status: GEMINI_STATUS[code] || "UNKNOWN",
    },
  })
}

function geminiInlinePart(mimeType, data, fallbackName = "file") {
  const mime = String(mimeType || "application/octet-stream").toLowerCase()
  const base64 = String(data || "")
  if (mime.startsWith("image/")) {
    return { type: "image_url", image_url: { url: `data:${mime};base64,${base64}` } }
  }
  if (mime.startsWith("audio/")) {
    const format = mime === "audio/mpeg" ? "mp3" : mime === "audio/mp4" ? "m4a" : mime.slice(6) || "wav"
    return { type: "input_audio", input_audio: { data: base64, format } }
  }
  if (mime.startsWith("video/")) {
    return { type: "video_url", video_url: { url: `data:${mime};base64,${base64}` } }
  }
  return {
    type: "file",
    file: {
      filename: mime === "application/pdf" ? "document.pdf" : fallbackName,
      file_data: `data:${mime};base64,${base64}`,
    },
  }
}

function geminiFilePart(fileUri, mimeType, fallbackName = "file") {
  const mime = String(mimeType || "application/octet-stream").toLowerCase()
  const uri = String(fileUri || "")
  if (mime.startsWith("image/")) return { type: "image_url", image_url: { url: uri } }
  if (mime.startsWith("video/")) return { type: "video_url", video_url: { url: uri } }
  return { type: "file", file: { filename: fallbackName, file_url: uri } }
}

function geminiPartToChat(part) {
  if (typeof part === "string") return part ? { type: "text", text: part } : undefined
  if (!isObject(part)) return undefined
  if (typeof part.text === "string") return part.text ? { type: "text", text: part.text } : undefined
  if (isObject(part.inlineData)) {
    const inline = part.inlineData
    if (inline.data) return geminiInlinePart(inline.mimeType, inline.data)
  }
  if (isObject(part.fileData)) {
    const file = part.fileData
    if (file.fileUri) return geminiFilePart(file.fileUri, file.mimeType)
  }
  return undefined
}

function systemInstructionText(systemInstruction) {
  if (typeof systemInstruction === "string") return systemInstruction.trim()
  if (!isObject(systemInstruction) || !Array.isArray(systemInstruction.parts)) return ""
  return systemInstruction.parts
    .map((part) => {
      if (typeof part?.text === "string") return part.text
      const converted = geminiPartToChat(part)
      if (!converted) return ""
      const read = readPart(converted)
      return read ? attachmentAsText(read) : JSON.stringify(part)
    })
    .filter((text) => text && text.trim())
    .join("\n")
}

function parseArgs(value) {
  if (isObject(value)) return value
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value)
      return isObject(parsed) ? parsed : { value: parsed }
    } catch {
      return { value }
    }
  }
  return {}
}

export function buildOpenAIFromGemini(body, entry) {
  const messages = []
  const system = systemInstructionText(body?.systemInstruction)
  if (system) messages.push({ role: "system", content: system })
  const pendingCalls = new Map()
  const nextCallId = (name) => {
    const id = `call_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`
    const list = pendingCalls.get(name) || []
    list.push(id)
    pendingCalls.set(name, list)
    return id
  }
  const takeCallId = (name) => {
    const list = pendingCalls.get(name) || []
    return list.shift() || `call_${String(name || "tool").replace(/[^\w-]/g, "_")}`
  }

  for (const content of Array.isArray(body?.contents) ? body.contents : []) {
    if (!isObject(content)) continue
    const role = String(content.role || "user").toLowerCase()
    const parts = Array.isArray(content.parts) ? content.parts : []
    if (role === "model" || role === "assistant") {
      const contentParts = []
      const thoughtParts = []
      const toolCalls = []
      for (const part of parts) {
        if (!isObject(part)) continue
        if (typeof part.text === "string" && part.thought === true) {
          if (part.text) thoughtParts.push(part.text)
          continue
        }
        if (isObject(part.functionCall)) {
          const call = part.functionCall
          const name = String(call.name || "tool")
          const id = String(call.id || nextCallId(name))
          if (!pendingCalls.has(name)) pendingCalls.set(name, [])
          if (!(pendingCalls.get(name) || []).includes(id)) pendingCalls.get(name).push(id)
          toolCalls.push({
            id,
            type: "function",
            function: { name, arguments: JSON.stringify(parseArgs(call.args)) },
          })
          continue
        }
        const converted = geminiPartToChat(part)
        if (converted) contentParts.push(converted)
      }
      if (contentParts.length > 0 || toolCalls.length > 0 || thoughtParts.length > 0) {
        const message = {
          role: "assistant",
          content: contentParts.length > 0
            ? contentParts.every((part) => part.type === "text")
              ? contentParts.map((part) => part.text).join("\n")
              : contentParts
            : null,
        }
        if (thoughtParts.length > 0) message.reasoning_content = thoughtParts.join("")
        if (toolCalls.length > 0) message.tool_calls = toolCalls
        messages.push(message)
      }
      continue
    }
    let regular = []
    const flushRegular = () => {
      if (regular.length === 0) return
      const allText = regular.every((part) => part.type === "text")
      messages.push({ role: "user", content: allText ? regular.map((part) => part.text).join("\n") : regular })
      regular = []
    }
    for (const part of parts) {
      if (isObject(part.functionResponse)) {
        flushRegular()
        const response = part.functionResponse
        const name = String(response.name || "tool")
        const value = response.response ?? {}
        const failed = isObject(value) && (Object.keys(value).length === 1 && "error" in value)
        messages.push({
          role: "tool",
          tool_call_id: takeCallId(name),
          name,
          content: typeof value === "string" ? value : JSON.stringify(value),
          ...(failed ? { is_error: true } : {}),
        })
        continue
      }
      if (!isObject(part)) continue
      if (typeof part.text === "string" && part.thought === true) continue
      const converted = geminiPartToChat(part)
      if (converted) regular.push(converted)
    }
    flushRegular()
  }

  const request = {
    model: String(body?.model || ""),
    messages,
    stream: body?.stream === true,
  }
  if (request.stream) request.stream_options = { include_usage: true }
  const config = isObject(body?.generationConfig) ? body.generationConfig : {}
  const temperature = finiteNumber(config.temperature)
  if (temperature !== undefined) request.temperature = temperature
  const topP = finiteNumber(config.topP)
  if (topP !== undefined) request.top_p = topP
  const topK = finiteNumber(config.topK)
  if (topK !== undefined && entry?.protocol !== "openai-chat") request.top_k = topK
  const maxOutputTokens = finiteNumber(config.maxOutputTokens)
  if (maxOutputTokens !== undefined && maxOutputTokens > 0) {
    request.max_tokens = Math.round(maxOutputTokens)
  }
  const presencePenalty = finiteNumber(config.presencePenalty)
  if (presencePenalty !== undefined) request.presence_penalty = presencePenalty
  const frequencyPenalty = finiteNumber(config.frequencyPenalty)
  if (frequencyPenalty !== undefined) request.frequency_penalty = frequencyPenalty
  if (Array.isArray(config.stopSequences) && config.stopSequences.length > 0) {
    request.stop = config.stopSequences.map(String).filter(Boolean)
  }
  if (config.responseMimeType === "application/json") {
    if (isObject(config.responseSchema)) {
      request.response_format = {
        type: "json_schema",
        json_schema: { name: "answer", schema: config.responseSchema },
      }
    } else request.response_format = { type: "json_object" }
  }
  const thinking = isObject(config.thinkingConfig) ? config.thinkingConfig : undefined
  if (thinking) {
    const level = typeof thinking.thinkingLevel === "string" ? thinking.thinkingLevel.toLowerCase() : ""
    const budget = Number(thinking.thinkingBudget)
    let effort = ["low", "medium", "high"].includes(level) ? level : ""
    if (!effort && Number.isFinite(budget) && budget > 0) effort = budget < 2048 ? "low" : budget < 8192 ? "medium" : "high"
    if (effort) request.reasoning_effort = effort
  }

  const tools = []
  for (const tool of Array.isArray(body?.tools) ? body.tools : []) {
    if (!isObject(tool)) continue
    for (const declaration of Array.isArray(tool.functionDeclarations) ? tool.functionDeclarations : []) {
      if (!isObject(declaration) || !declaration.name) continue
      tools.push({
        type: "function",
        function: {
          name: String(declaration.name),
          ...(typeof declaration.description === "string" && declaration.description
            ? { description: declaration.description }
            : {}),
          parameters: isObject(declaration.parameters)
            ? declaration.parameters
            : { type: "object", properties: {} },
        },
      })
    }
  }
  if (tools.length > 0) {
    request.tools = tools
    const calling = isObject(body?.toolConfig?.functionCallingConfig) ? body.toolConfig.functionCallingConfig : {}
    const mode = String(calling.mode || "AUTO").toUpperCase()
    const allowed = Array.isArray(calling.allowedFunctionNames) ? calling.allowedFunctionNames.map(String).filter(Boolean) : []
    if (mode === "NONE") request.tool_choice = "none"
    else if (mode === "ANY") {
      request.tool_choice = allowed.length === 1 ? { type: "function", function: { name: allowed[0] } } : "required"
    } else request.tool_choice = "auto"
  }
  return request
}

function chatUsageToGemini(usage) {
  const prompt = Number(usage?.prompt_tokens ?? 0) || 0
  const completion = Number(usage?.completion_tokens ?? 0) || 0
  const cached = Number(usage?.prompt_tokens_details?.cached_tokens ?? 0) || 0
  const thoughts = Number(usage?.completion_tokens_details?.reasoning_tokens ?? 0) || 0
  const total = Number(usage?.total_tokens ?? prompt + completion) || prompt + completion
  return {
    promptTokenCount: prompt,
    ...(cached > 0 ? { cachedContentTokenCount: cached } : {}),
    candidatesTokenCount: Math.max(0, completion - thoughts),
    ...(thoughts > 0 ? { thoughtsTokenCount: thoughts } : {}),
    totalTokenCount: total,
  }
}

function finiteNumber(value) {
  if (value === null || value === undefined || value === "") return undefined
  const num = Number(value)
  return Number.isFinite(num) ? num : undefined
}

function geminiFinishReason(finishReason, hasToolCalls) {
  if (finishReason === "length") return "MAX_TOKENS"
  if (finishReason === "content_filter") return "SAFETY"
  if (hasToolCalls || finishReason === "tool_calls" || finishReason === "function_call") return "STOP"
  return "STOP"
}

function chatMessageToGeminiParts(message) {
  const parts = []
  const reasoning = typeof message?.reasoning_content === "string" ? message.reasoning_content : ""
  if (reasoning) parts.push({ text: reasoning, thought: true })
  const contentText =
    typeof message?.content === "string" ? message.content : Array.isArray(message?.content) ? textOf(message.content) : ""
  if (contentText) parts.push({ text: contentText })
  for (const image of Array.isArray(message?.images) ? message.images : []) {
    const url = String(image?.image_url?.url || image?.url || "")
    const match = /^data:([^;]+);base64,(.+)$/i.exec(url)
    if (match) parts.push({ inlineData: { mimeType: match[1], data: match[2] } })
  }
  for (const call of Array.isArray(message?.tool_calls) ? message.tool_calls : []) {
    const name = String(call?.function?.name || call?.name || "tool")
    let args = {}
    const raw = call?.function?.arguments ?? call?.arguments
    if (isObject(raw)) args = raw
    else if (typeof raw === "string" && raw.trim()) {
      try {
        const parsed = JSON.parse(raw)
        args = isObject(parsed) ? parsed : { value: parsed }
      } catch {
        args = { raw }
      }
    }
    parts.push({
      functionCall: {
        ...(typeof call?.id === "string" && call.id ? { id: call.id } : {}),
        name,
        args,
      },
    })
  }
  if (parts.length === 0) parts.push({ text: "" })
  return parts
}

export function geminiResponseFromChat(responseBody, requestedModel, { includeUsage = true } = {}) {
  const choice = responseBody?.choices?.[0]
  const message = isObject(choice?.message) ? choice.message : {}
  const hasToolCalls = Array.isArray(message.tool_calls) && message.tool_calls.length > 0
  const candidate = {
    content: { role: "model", parts: chatMessageToGeminiParts(message) },
    finishReason: geminiFinishReason(choice?.finish_reason, hasToolCalls),
    index: 0,
  }
  return {
    candidates: [candidate],
    ...(includeUsage && responseBody?.usage ? { usageMetadata: chatUsageToGemini(responseBody.usage) } : {}),
    modelVersion: requestedModel || responseBody?.model || "",
  }
}

/** Native Gemini passthrough request: preserve all Gemini fields from the caller. */
export function buildNativeGeminiRequest(descriptor, body, sessionId, { stream = false, altSse = false } = {}) {
  const headers = mergeHeaderMaps(descriptor.headers, {
    "content-type": "application/json",
    accept: stream ? "text/event-stream" : "application/json",
    "user-agent": "atool-opencode-gateway",
  })
  applyAuthHeaders(headers, descriptor)
  const base = geminiBaseUrl(descriptor.baseURL)
  const modelPath = geminiModelPath(descriptor.upstreamId)
  const url = stream
    ? `${base}/models/${modelPath}:streamGenerateContent${altSse ? "?alt=sse" : ""}`
    : `${base}/models/${modelPath}:generateContent`
  const merged = { ...(isObject(descriptor.body) ? descriptor.body : {}), ...(isObject(body) ? body : {}) }
  delete merged.model
  delete merged.stream
  const built = { url, headers, body: merged, stream }
  return withOpenCodeSession(descriptor, built, sessionId)
}

async function relayNativeGeminiRequest(req, res, body, { entry, stream, altSse }) {
  const controller = new AbortController()
  res.on("close", () => {
    if (!res.writableEnded) controller.abort()
  })
  const request = buildNativeGeminiRequest(entry, body, sessionIdFor(req, body), {
    stream: stream === true,
    altSse: altSse === true,
  })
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
      sendGeminiError(res, 504, `Upstream ${entry.providerLabel || entry.providerId} did not respond in time.`)
      return true
    }
    sendGeminiError(res, 502, `Could not reach ${entry.providerLabel || entry.providerId}: ${error instanceof Error ? error.message : String(error)}`)
    return true
  } finally {
    clearFetchTimeout()
  }
  if (upstream.status === 400 || upstream.status === 422) {
    debug("native Gemini request rejected", { model: entry.id, detail: (await upstream.text().catch(() => "")).slice(0, 300) })
    return false
  }
  if (!upstream.ok) {
    const text = await upstream.text().catch(() => "")
    const contentType = String(upstream.headers.get("content-type") || "")
    if (contentType.includes("json")) {
      try {
        const parsed = JSON.parse(text)
        if (isObject(parsed?.error)) {
          if (!res.headersSent) res.writeHead(upstream.status || 502, { "content-type": contentType })
          if (!res.writableEnded && !res.destroyed) res.end(text)
          return true
        }
      } catch {}
    }
    sendGeminiError(res, answerStatus(upstream.status || 502, text), upstreamFailure(upstream.status, text))
    return true
  }
  const contentType = String(upstream.headers.get("content-type") || "")
  const rawStream = stream === true && !contentType.includes("application/json")
  if (!rawStream) {
    await relayRawResponse({ upstream, res, stream: false, controller, debug })
    return true
  }
  const errorFrame = (message) =>
    `data: ${JSON.stringify({ error: { code: 502, message, status: "UNAVAILABLE" } })}\n\n`
  await relayRawResponse({
    upstream,
    res,
    stream: true,
    controller,
    debug,
    errorFrame,
    requiredEnd: ["finishReason", "promptFeedback", "blockReason"],
  })
  return true
}

export function geminiModelsList(entries) {
  return {
    models: (Array.isArray(entries) ? entries : []).map((entry) => ({
      name: `models/${entry.antigravity?.modelId || entry.id}`,
      displayName: entry.antigravity?.displayName || entry.id,
      description: entry.antigravity?.description || "",
      inputTokenLimit: entry.antigravity?.maxTokens || 128000,
      outputTokenLimit: entry.antigravity?.maxOutputTokens || 32768,
      supportedGenerationMethods: ["generateContent", "streamGenerateContent"],
    })),
  }
}

async function relayChatStreamToGemini({ upstream, res, requestedModel, sse }) {
  if (!upstream.ok) {
    const text = await upstream.text().catch(() => "")
    const status = upstream.status || 502
    sendGeminiError(res, status, upstreamFailure(status, text))
    return
  }
  if (sse) {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    })
  } else {
    res.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-cache, no-transform",
    })
    res.write("[")
    await drained(res)
    if (res.writableEnded || res.destroyed) return
  }
  const emit = (payload) => {
    if (sse) {
      res.write(`data: ${JSON.stringify(payload)}\n\n`)
    } else {
      if (res._geminiChunkCount) res.write("\n,")
      else res._geminiChunkCount = 1
      res.write(JSON.stringify(payload))
    }
  }
  let reasoning = ""
  let content = ""
  const calls = new Map()
  let finishReason = "stop"
  let usage
  let hasToolCalls = false
  try {
    for await (const chunk of readChatStream(upstream)) {
      if (res.writableEnded || res.destroyed) return
      if (chunk.usage && typeof chunk.usage === "object") usage = chunk.usage
      for (const choice of chunk.choices || []) {
        const delta = isObject(choice.delta) ? choice.delta : {}
        if (choice.finish_reason) finishReason = choice.finish_reason
        const reasoningDelta =
          typeof delta.reasoning_content === "string" && delta.reasoning_content
            ? delta.reasoning_content
            : typeof delta.reasoning === "string" && delta.reasoning
              ? delta.reasoning
              : ""
        if (reasoningDelta) {
          reasoning += reasoningDelta
          emit({
            candidates: [{ content: { role: "model", parts: [{ text: reasoningDelta, thought: true }] }, index: 0 }],
            modelVersion: requestedModel,
          })
        }
        const textDelta =
          typeof delta.content === "string"
            ? delta.content
            : Array.isArray(delta.content)
              ? delta.content.map((part) => part?.text || "").filter(Boolean).join("")
              : ""
        if (textDelta) {
          content += textDelta
          emit({
            candidates: [{ content: { role: "model", parts: [{ text: textDelta }] }, index: 0 }],
            modelVersion: requestedModel,
          })
        }
        for (const toolDelta of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
          hasToolCalls = true
          const key = toolCallKey(toolDelta, calls)
          let call = calls.get(key)
          if (!call) {
            call = { id: "", name: "", arguments: "" }
            calls.set(key, call)
          }
          if (typeof toolDelta?.id === "string" && toolDelta.id) call.id = toolDelta.id
          const fn = isObject(toolDelta?.function) ? toolDelta.function : {}
          if (typeof fn.name === "string" && fn.name !== call.name) call.name += fn.name
          if (typeof fn.arguments === "string") call.arguments += fn.arguments
        }
      }
      await drained(res)
    }
    const toolParts = finishReason === "length"
      ? []
      : [...calls.values()]
          .filter((call) => call.name)
          .map((call) => ({
            functionCall: {
              ...(call.id ? { id: call.id } : {}),
              name: call.name || "tool",
              args: parseArgs(call.arguments),
            },
          }))
    const finalParts = [...toolParts]
    if (finalParts.length === 0 && !content && !reasoning) finalParts.push({ text: "" })
    emit({
      candidates: [
        {
          content: { role: "model", parts: finalParts },
          finishReason: geminiFinishReason(finishReason, hasToolCalls),
          index: 0,
        },
      ],
      ...(usage ? { usageMetadata: chatUsageToGemini(usage) } : {}),
      modelVersion: requestedModel,
    })
    if (sse) {
      res.end()
    } else {
      res.end("]")
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (!res.headersSent) {
      sendGeminiError(res, 502, message)
      return
    }
    const payload = { error: { code: 502, message, status: "UNAVAILABLE" } }
    if (sse) res.end(`data: ${JSON.stringify(payload)}\n\n`)
    else res.end(res._geminiChunkCount ? `\n,${JSON.stringify(payload)}]` : `${JSON.stringify(payload)}]`)
  }
}

export async function handleGeminiGenerate(req, res, body, { token, entry, model, stream, altSse }) {
  if (entry?.protocol === "google-gemini") {
    if (await relayNativeGeminiRequest(req, res, body, { entry, stream, altSse })) return
  }
  const openAIBody = buildOpenAIFromGemini({ ...body, model, stream: stream === true }, entry)
  if (!Array.isArray(openAIBody.messages) || openAIBody.messages.length === 0) {
    sendGeminiError(res, 400, "contents are required")
    return
  }
  const headers = {
    "Content-Type": "application/json",
    "x-opencode-session": sessionIdFor(req, { ...openAIBody, model }),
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
    sendGeminiError(res, 502, `Could not reach local gateway route: ${error instanceof Error ? error.message : String(error)}`)
    return
  }
  if (stream) {
    await relayChatStreamToGemini({ upstream, res, requestedModel: model, sse: altSse === true })
    return
  }
  const text = await upstream.text().catch(() => "")
  if (!upstream.ok) {
    sendGeminiError(res, answerStatus(upstream.status || 502, text), upstreamFailure(upstream.status, text))
    return
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    sendGeminiError(res, 502, "Invalid upstream JSON")
    return
  }
  sendJson(res, 200, geminiResponseFromChat(parsed, model))
}

export { sendGeminiError }
