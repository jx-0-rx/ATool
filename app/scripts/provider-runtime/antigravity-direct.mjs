// Antigravity model-only runtime: host harness supplies system prompt, messages
// and tools; Cloud Code supplies only the model and quota. Reuses the Direct
// Core bundled in app/provider/provider.mjs (lazy loaded only when this
// transport is actually used) and adapts the canonical model contract.
import { attachmentAsText, readParts, textOf } from "../content-parts.mjs"
import { createModelRequest } from "./contract.mjs"

const DIRECT_MANAGER_MODULE = "../../provider/provider.mjs"

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function mapOpenAIToolChoice(choice) {
  if (choice === undefined || choice === null || choice === "auto" || choice === "none" || choice === "required") {
    return choice ?? null
  }
  if (isRecord(choice)) {
    const name = choice.function?.name ?? choice.name ?? (choice.type === "tool" ? choice.toolName : undefined)
    if (typeof name === "string" && name.trim()) return { name: name.trim() }
  }
  return null
}

function mapOpenAIResponseFormat(format) {
  if (!isRecord(format)) return null
  if (format.type === "json_object") return { type: "json_object" }
  if (format.type === "json_schema") {
    const schema = format.json_schema?.schema ?? format.schema
    const name = format.json_schema?.name ?? format.name
    return {
      type: "json_schema",
      ...(isRecord(schema) ? { schema } : {}),
      ...(typeof name === "string" && name ? { name } : {}),
      ...(typeof format.json_schema?.strict === "boolean" ? { strict: format.json_schema.strict } : {}),
    }
  }
  return null
}

function canonicalPartFromReadPart(part) {
  if (part.kind === "text") return part.text ? { type: "text", text: part.text } : null
  if (["image", "pdf", "audio", "video"].includes(part.kind)) {
    if (part.data) {
      return { type: part.kind, data: part.data, mimeType: part.mime || "application/octet-stream", ...(part.name ? { name: part.name } : {}) }
    }
    if (part.url) {
      return { type: part.kind, url: part.url, mimeType: part.mime || undefined, ...(part.name ? { name: part.name } : {}) }
    }
  }
  return { type: "text", text: attachmentAsText(part) }
}

function contentParts(content) {
  return readParts(content)
    .map(canonicalPartFromReadPart)
    .filter(Boolean)
}

/** Converts an OpenAI Chat Completions body into the canonical contract request. */
export function canonicalRequestFromOpenAI(body, options = {}) {
  const source = isRecord(body) ? body : {}
  const system = []
  const messages = []
  for (const raw of Array.isArray(source.messages) ? source.messages : []) {
    if (!isRecord(raw)) continue
    const role = String(raw.role || "user").toLowerCase()
    if (role === "system" || role === "developer") {
      const text = textOf(raw.content).trim()
      if (text) system.push(text)
      continue
    }
    if (role === "assistant") {
      const text = textOf(raw.content)
      const content = text ? [{ type: "text", text }] : []
      const toolCalls = []
      for (const call of Array.isArray(raw.tool_calls) ? raw.tool_calls : []) {
        if (!isRecord(call)) continue
        const fn = isRecord(call.function) ? call.function : {}
        const id = typeof call.id === "string" && call.id ? call.id : ""
        const name = typeof fn.name === "string" && fn.name ? fn.name : ""
        if (!id || !name) continue
        toolCalls.push({
          id,
          name,
          arguments: typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
        })
      }
      if (content.length > 0 || toolCalls.length > 0) {
        messages.push({ role: "assistant", content, ...(toolCalls.length > 0 ? { toolCalls } : {}) })
      }
      continue
    }
    if (role === "tool" || role === "function") {
      const parts = contentParts(raw.content)
      const toolCallId = String(raw.tool_call_id ?? raw.id ?? "")
      if (parts.length > 0 || toolCallId) {
        messages.push({ role: "tool", toolCallId, content: parts.length > 0 ? parts : [{ type: "text", text: "" }] })
      }
      continue
    }
    const parts = contentParts(raw.content)
    if (parts.length > 0) messages.push({ role: "user", content: parts })
  }
  return createModelRequest({
    providerId: "antigravity",
    modelId: options.modelId || source.model || "antigravity-model",
    system,
    messages,
    tools: Array.isArray(source.tools) ? source.tools : [],
    toolChoice: mapOpenAIToolChoice(source.tool_choice),
    responseFormat: mapOpenAIResponseFormat(source.response_format),
    reasoningEffort: source.reasoning_effort ?? source.reasoning?.effort ?? null,
    maxTokens: source.max_tokens ?? source.max_completion_tokens ?? null,
    sessionId: options.sessionId || "",
    metadata: { source: "openai-chat", ...(isRecord(options.metadata) ? options.metadata : {}) },
  })
}

function directMediaPart(part) {
  if (!part.data && part.url) {
    // Cloud Code requires inline media. Never fetch arbitrary URLs blindly here,
    // and never place a URL (http/https/file/gs...) into base64 `data` either;
    // keep the reference visible as text instead of silently dropping it.
    return { type: "text", text: `[${part.type} attachment from URL not inlined: ${part.url}]` }
  }
  const mimeType = part.mimeType || "application/octet-stream"
  const data = part.data || ""
  if (!data) return { type: "text", text: `[${part.type} attachment unavailable]` }
  return {
    type: "media",
    media: { source: { type: "base64", data, mediaType: mimeType }, mediaType: mimeType },
    ...(part.name ? { filename: part.name } : {}),
  }
}

function canonicalPartToDirect(part) {
  if (part.type === "text") return part.text ? { type: "text", text: part.text } : null
  if (part.type === "image" || part.type === "pdf" || part.type === "audio" || part.type === "video" || part.type === "file") {
    return directMediaPart(part)
  }
  return { type: "text", text: attachmentAsText(part) }
}

function parseToolArguments(raw) {
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== "string") return isRecord(raw) || Array.isArray(raw) ? raw : { value: raw }
  try {
    const parsed = JSON.parse(raw)
    return isRecord(parsed) || Array.isArray(parsed) ? parsed : { value: raw }
  } catch {
    return { value: raw }
  }
}

function canonicalToolResult(message) {
  const parts = Array.isArray(message.content) ? message.content : []
  const textParts = []
  const contentItems = []
  let hasAttachments = false
  for (const part of parts) {
    if (part.type === "text") {
      if (part.text) {
        textParts.push(part.text)
        contentItems.push({ type: "text", text: part.text })
      }
      continue
    }
    if (part.data) {
      hasAttachments = true
      const mime = part.mimeType || "application/octet-stream"
      contentItems.push({
        type: "file",
        uri: `data:${mime};base64,${part.data}`,
        mime,
        ...(part.name ? { name: part.name } : {}),
      })
    } else if (part.url) {
      hasAttachments = true
      contentItems.push({ type: "text", text: `[file ${part.name || part.url} (${part.mimeType || "application/octet-stream"})]` })
    }
  }
  if (!hasAttachments) {
    const text = textParts.join("\n")
    return {
      type: "text",
      value: message.isError === true && text && !/^\W*error\b/i.test(text) ? `Error: ${text}` : text,
    }
  }
  if (message.isError === true) contentItems.unshift({ type: "text", text: "Error:" })
  return { type: "content", value: contentItems }
}

function directToolChoice(choice) {
  if (!choice) return undefined
  if (choice === "none") return { type: "none" }
  if (choice === "required") return { type: "required" }
  if (typeof choice === "string") return undefined
  if (isRecord(choice) && typeof choice.name === "string" && choice.name) {
    return { type: "tool", name: choice.name }
  }
  return undefined
}

/** Converts the canonical contract request into the shape Direct's core expects. */
export function directRequestFromCanonical(canonical, options = {}) {
  const toolNames = options.toolNames instanceof Map ? options.toolNames : new Map()
  const messages = []
  for (const message of canonical.messages) {
    if (message.role === "user") {
      const content = message.content.map(canonicalPartToDirect).filter(Boolean)
      if (content.length > 0) messages.push({ role: "user", content })
      continue
    }
    if (message.role === "assistant") {
      const content = []
      for (const part of message.content) {
        if (part.type === "text" && part.text) content.push({ type: "text", text: part.text })
        else if (part.type !== "text") content.push(canonicalPartToDirect(part))
      }
      for (const call of Array.isArray(message.toolCalls) ? message.toolCalls : []) {
        toolNames.set(call.id, call.name)
        content.push({ type: "tool-call", id: call.id, name: call.name, input: parseToolArguments(call.arguments) })
      }
      const filtered = content.filter(Boolean)
      if (filtered.length > 0) messages.push({ role: "assistant", content: filtered })
      continue
    }
    if (message.role === "tool") {
      const name = toolNames.get(message.toolCallId) || "tool"
      messages.push({
        role: "tool",
        content: [
          {
            type: "tool-result",
            id: message.toolCallId || undefined,
            name,
            result: canonicalToolResult(message),
          },
        ],
      })
      continue
    }
    if (message.role === "system" || message.role === "developer") {
      const text = message.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n")
      if (text) messages.push({ role: "system", content: [{ type: "text", text }] })
    }
  }
  if (canonical.reasoningEffort) {
    // Direct's resolveEffortVariant reads Effort parts from system messages.
    messages.push({ role: "system", content: [{ type: "effort", effort: canonical.reasoningEffort }] })
  }
  const responseFormat = canonical.responseFormat
  if (responseFormat && responseFormat.type === "json_object") {
    messages.push({
      role: "system",
      content: [{ type: "text", text: "Respond with a single valid JSON object and nothing else." }],
    })
  } else if (responseFormat && responseFormat.type === "json_schema" && isRecord(responseFormat.schema)) {
    messages.push({
      role: "system",
      content: [{
        type: "text",
        text: `Respond with a single valid JSON value matching this JSON Schema and nothing else:\n${JSON.stringify(responseFormat.schema)}`,
      }],
    })
  }
  const tools = canonical.tools.map((tool) => ({
    name: tool.namespace ? `${tool.namespace}_${tool.name}` : tool.name,
    ...(tool.namespace ? { namespace: tool.namespace } : {}),
    description: tool.description || "",
    inputSchema: isRecord(tool.inputSchema) ? tool.inputSchema : { type: "object", properties: {} },
  }))
  const toolChoice = directToolChoice(canonical.toolChoice)
  const sessionId = canonical.sessionId || ""
  return {
    ...(canonical.system.length > 0 ? { system: canonical.system.map((text) => ({ type: "text", text })) } : {}),
    messages,
    tools,
    ...(canonical.maxTokens ? { maxTokens: canonical.maxTokens } : {}),
    ...(toolChoice ? { toolChoice } : {}),
    affinity: sessionId || "__default__",
    ...(sessionId ? { http: { headers: { "x-antigravity-session-id": sessionId } } } : {}),
  }
}

export function buildAntigravityDirectRequest(body, options = {}) {
  const entry = options.entry
  const canonical = canonicalRequestFromOpenAI(body, {
    modelId: entry?.upstreamId || entry?.id || body?.model || "antigravity-model",
    sessionId: options.sessionId || "",
  })
  const toolNames = new Map()
  const request = directRequestFromCanonical(canonical, { toolNames })
  return { canonical, request, toolNames }
}

export function directUsageToOpenAI(usage) {
  if (!isRecord(usage)) return undefined
  const promptTokens = Number.isFinite(Number(usage.inputTokens)) ? Number(usage.inputTokens) : 0
  const completionTokens = Number.isFinite(Number(usage.outputTokens)) ? Number(usage.outputTokens) : 0
  const totalTokens = Number.isFinite(Number(usage.totalTokens)) ? Number(usage.totalTokens) : promptTokens + completionTokens
  const result = {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: totalTokens,
  }
  if (usage.cacheReadInputTokens !== undefined || usage.cacheWriteInputTokens !== undefined) {
    result.prompt_tokens_details = {
      cached_tokens: Number(usage.cacheReadInputTokens) || 0,
      ...(usage.cacheWriteInputTokens !== undefined ? { cache_write_tokens: Number(usage.cacheWriteInputTokens) || 0 } : {}),
    }
  }
  if (usage.reasoningTokens !== undefined) {
    result.completion_tokens_details = { reasoning_tokens: Number(usage.reasoningTokens) || 0 }
  }
  return result
}

export function finishReasonToOpenAI(reason, hasToolCalls) {
  const normalized = String(reason || "").toLowerCase()
  if (normalized === "length") return "length"
  if (normalized === "tool-calls" || normalized === "tool_calls" || hasToolCalls) return "tool_calls"
  if (normalized === "content-filter" || normalized === "content_filter") return "content_filter"
  return "stop"
}

export function classifyAntigravityDirectError(error) {
  const reason = isRecord(error?.reason) ? error.reason : {}
  const message =
    (typeof reason.message === "string" && reason.message) ||
    (typeof error?.message === "string" && error.message) ||
    String(error || "Antigravity direct request failed")
  const tag = String(reason._tag || reason.tag || "")
  const classification = String(reason.classification || "")
  const base = { message, retryable: false }
  if (tag === "ContextOverflow" || classification === "context-overflow") {
    return { ...base, status: 400, type: "context_length_exceeded" }
  }
  if (tag === "PayloadTooLarge" || classification === "payload-too-large") {
    return { ...base, status: 413, type: "request_too_large" }
  }
  if (tag === "MediaLimit" || classification === "media-limit") {
    return { ...base, status: 400, type: "invalid_request_error" }
  }
  if (tag === "RateLimit" || tag === "QuotaExceeded") {
    return { ...base, status: 429, type: "rate_limit_error" }
  }
  if (tag === "Authentication") {
    return { ...base, status: 401, type: "authentication_error" }
  }
  if (tag === "Network" || tag === "Timeout" || tag === "Transport") {
    return { ...base, status: 503, type: "upstream_error", retryable: true }
  }
  if (tag === "ProviderInternal" || (tag === "Provider" && reason.problem === "internal")) {
    return { ...base, status: 503, type: "upstream_error", retryable: true }
  }
  if (tag === "Provider" && reason.problem === "incomplete-stream") {
    return { ...base, status: 502, type: "upstream_error", retryable: true }
  }
  if (["InvalidRequest", "Unsupported", "UnsupportedOperation", "InvalidReasoning", "ContentFilter", "InvalidOutput", "InvalidProviderOutput"].includes(tag)) {
    return { ...base, status: 400, type: tag === "ContentFilter" ? "content_filter" : "invalid_request_error" }
  }
  // Canonical-contract validation failures are the caller's fault, not the upstream's.
  if (/^(model request|tool call|tool choice)\b/.test(message) || /\bmust be\b/.test(message)) {
    return { ...base, status: 400, type: "invalid_request_error" }
  }
  return { ...base, status: 502, type: "upstream_error", retryable: true }
}

/**
 * Streams normalized Direct events for an Antigravity model. The Direct bundle
 * is loaded lazily so ACP-only gateways never pay for it at startup.
 */
export async function* streamAntigravityDirect({ entry, body, sessionId, signal, debug, manager } = {}) {
  const { request } = buildAntigravityDirectRequest(body, { entry, sessionId })
  let directManager = manager
  if (!directManager) {
    const loaded = await import(DIRECT_MANAGER_MODULE)
    directManager = loaded.getDirectManager()
  }
  const modelID = String(entry?.upstreamId || body?.model || "").replace(/^antigravity\//, "")
  const variant = entry?.variant || undefined
  const defaultVariant = entry?.variant || entry?.modelInfo?.defaultVariant || undefined
  for await (const event of directManager.stream({
    modelID,
    ...(variant ? { variant } : {}),
    ...(defaultVariant ? { defaultVariant } : {}),
    request,
    options: { signal },
    ...(entry?.modelInfo ? { modelInfo: entry.modelInfo } : {}),
  })) {
    if (event && typeof event === "object") yield event
  }
}
