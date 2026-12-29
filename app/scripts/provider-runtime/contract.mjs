// Canonical request/response contract shared by every model-only transport.
// A host harness supplies the system prompt, messages and tools; a provider
// runtime only translates them to one backend and streams normalized events.

export const HARNESS_OWNERS = Object.freeze(["host", "antigravity", "opencode", "codex", "claude-code"])

export const CONNECTION_MODES = Object.freeze([
  "direct-native",
  "model-only-bridge",
  "gateway-proxy",
  "delegated-harness",
])

export const MESSAGE_ROLES = Object.freeze(["system", "developer", "user", "assistant", "tool"])

export const CONTENT_PART_KINDS = Object.freeze(["text", "image", "pdf", "audio", "video", "file"])

export const STREAM_EVENT_KINDS = Object.freeze([
  "text-delta",
  "reasoning-delta",
  "tool-call-start",
  "tool-call-delta",
  "tool-call-end",
  "usage",
  "finish",
  "error",
])

export const DEFAULT_CAPABILITIES = Object.freeze({
  tools: false,
  parallelTools: false,
  images: false,
  pdf: false,
  audio: false,
  video: false,
  reasoning: false,
  caching: false,
  structuredOutputs: false,
  toolSearch: false,
  customTools: false,
  streaming: true,
})

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function trimmedString(value) {
  return typeof value === "string" ? value.trim() : ""
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

/** Builds a complete capability record, rejecting unknown keys or non-boolean values. */
export function createCapabilities(overrides = {}) {
  assert(isRecord(overrides), "capabilities must be an object")
  for (const [key, value] of Object.entries(overrides)) {
    assert(key in DEFAULT_CAPABILITIES, `unknown capability '${key}'`)
    assert(typeof value === "boolean", `capability '${key}' must be boolean`)
  }
  return { ...DEFAULT_CAPABILITIES, ...overrides }
}

export function normalizeContentPart(part) {
  if (typeof part === "string") return { type: "text", text: part }
  assert(isRecord(part), "content part must be a string or object")
  const type = trimmedString(part.type || part.kind)
  if (type === "text") {
    assert(typeof (part.text ?? part.value) === "string", "text part requires text")
    return { type: "text", text: String(part.text ?? part.value) }
  }
  if (type === "image" || type === "pdf" || type === "audio" || type === "video" || type === "file") {
    const normalized = { type }
    if (typeof part.url === "string" && part.url.trim()) normalized.url = part.url.trim()
    if (typeof part.data === "string" && part.data) normalized.data = part.data
    if (typeof part.mediaType === "string" && part.mediaType.trim()) normalized.mimeType = part.mediaType.trim()
    else if (typeof part.mimeType === "string" && part.mimeType.trim()) normalized.mimeType = part.mimeType.trim()
    if (typeof part.name === "string" && part.name.trim()) normalized.name = part.name.trim()
    if (typeof part.detail === "string" && part.detail.trim()) normalized.detail = part.detail.trim()
    assert(normalized.url || normalized.data, `${type} part requires url or data`)
    if (normalized.data) assert(normalized.mimeType, `${type} part with data requires mimeType`)
    return normalized
  }
  if (type === "unknown") {
    return { type: "file", name: typeof part.name === "string" ? part.name : "attachment" }
  }
  throw new Error(`unknown content part type '${type || "(missing)"}'`)
}

export function normalizeMessage(message) {
  assert(isRecord(message), "message must be an object")
  const role = trimmedString(message.role || "user").toLowerCase()
  assert(MESSAGE_ROLES.includes(role), `unknown message role '${role}'`)
  const rawContent = message.content
  const parts =
    typeof rawContent === "string"
      ? rawContent
        ? [{ type: "text", text: rawContent }]
        : []
      : Array.isArray(rawContent)
        ? rawContent.map(normalizeContentPart)
        : rawContent === undefined || rawContent === null
          ? []
          : [normalizeContentPart(rawContent)]
  const normalized = { role, content: parts }
  if (Array.isArray(message.toolCalls) && message.toolCalls.length > 0) {
    normalized.toolCalls = message.toolCalls.map((call) => {
      assert(isRecord(call), "tool call must be an object")
      const name = trimmedString(call.name)
      const id = trimmedString(call.id)
      assert(name, "tool call requires a name")
      assert(id, "tool call requires an id")
      return {
        id,
        name,
        arguments: typeof call.arguments === "string" ? call.arguments : JSON.stringify(call.arguments ?? {}),
      }
    })
  }
  if (typeof message.toolCallId === "string" && message.toolCallId.trim()) {
    normalized.toolCallId = message.toolCallId.trim()
  }
  if (message.isError === true) normalized.isError = true
  return normalized
}

export function normalizeTool(tool) {
  assert(isRecord(tool), "tool must be an object")
  const source = isRecord(tool.function) ? { ...tool, ...tool.function } : tool
  const name = trimmedString(source.name)
  assert(name, "tool requires a name")
  const inputSchema = isRecord(source.inputSchema)
    ? source.inputSchema
    : isRecord(source.parameters)
      ? source.parameters
      : { type: "object", properties: {} }
  const normalized = {
    name,
    description: typeof source.description === "string" ? source.description : "",
    inputSchema,
  }
  if (typeof source.namespace === "string" && source.namespace.trim()) normalized.namespace = source.namespace.trim()
  if (source.custom === true) normalized.custom = true
  return normalized
}

export function normalizeToolChoice(choice) {
  if (choice === undefined || choice === null || choice === "auto" || choice === "none" || choice === "required") {
    return choice ?? null
  }
  if (typeof choice === "string") assert(choice.trim(), "tool choice name must not be empty")
  if (typeof choice === "string") return { name: choice.trim() }
  assert(isRecord(choice), "tool choice must be auto, none, required or { name }")
  const name = trimmedString(choice.name)
  assert(name, "tool choice object requires a name")
  return { name }
}

export function normalizeResponseFormat(format) {
  if (format === undefined || format === null) return null
  if (typeof format === "string") {
    assert(["text", "json_object", "json_schema"].includes(format), `unknown response format '${format}'`)
    return { type: format }
  }
  assert(isRecord(format), "response format must be an object")
  const type = trimmedString(format.type || format.kind) || "text"
  assert(["text", "json_object", "json_schema"].includes(type), `unknown response format '${type}'`)
  const normalized = { type }
  if (isRecord(format.schema)) normalized.schema = format.schema
  else if (isRecord(format.jsonSchema)) normalized.schema = format.jsonSchema
  if (typeof format.name === "string" && format.name.trim()) normalized.name = format.name.trim()
  if (typeof format.strict === "boolean") normalized.strict = format.strict
  return normalized
}

/**
 * Normalizes the host request into the transport-independent shape every
 * provider runtime consumes. Throws on invalid input so host errors surface early.
 */
export function createModelRequest(input = {}) {
  assert(isRecord(input), "model request must be an object")
  const providerId = trimmedString(input.providerId)
  const modelId = trimmedString(input.modelId)
  assert(providerId, "model request requires providerId")
  assert(modelId, "model request requires modelId")
  const system = Array.isArray(input.system)
    ? input.system.map((item) => String(item)).filter(Boolean)
    : typeof input.system === "string" && input.system.trim()
      ? [input.system]
      : []
  const messages = (Array.isArray(input.messages) ? input.messages : []).map(normalizeMessage)
  const tools = (Array.isArray(input.tools) ? input.tools : []).map(normalizeTool)
  const toolChoice = normalizeToolChoice(input.toolChoice)
  if (isRecord(toolChoice)) assert(tools.some((tool) => tool.name === toolChoice.name), `tool choice references unknown tool '${toolChoice.name}'`)
  const responseFormat = normalizeResponseFormat(input.responseFormat)
  const reasoningEffort =
    typeof input.reasoningEffort === "string" && input.reasoningEffort.trim()
      ? input.reasoningEffort.trim()
      : null
  let maxTokens = null
  if (input.maxTokens !== undefined && input.maxTokens !== null) {
    assert(Number.isFinite(Number(input.maxTokens)) && Number(input.maxTokens) > 0, "maxTokens must be a positive number")
    maxTokens = Math.round(Number(input.maxTokens))
  }
  return {
    providerId,
    modelId,
    system,
    messages,
    tools,
    toolChoice,
    responseFormat,
    reasoningEffort,
    maxTokens,
    sessionId: trimmedString(input.sessionId),
    metadata: isRecord(input.metadata) ? { ...input.metadata } : {},
  }
}

export function validateModelRequest(request) {
  createModelRequest(request)
  return true
}

export function streamEvent(kind, data = {}) {
  assert(STREAM_EVENT_KINDS.includes(kind), `unknown stream event '${kind}'`)
  assert(isRecord(data), "stream event data must be an object")
  const event = { kind, ...data }
  if (kind === "text-delta" || kind === "reasoning-delta") {
    assert(typeof data.text === "string", `${kind} requires text`)
  } else if (kind === "tool-call-start") {
    assert(trimmedString(data.id), "tool-call-start requires id")
    assert(trimmedString(data.name), "tool-call-start requires name")
  } else if (kind === "tool-call-delta") {
    assert(trimmedString(data.id), "tool-call-delta requires id")
    assert(typeof data.argumentsDelta === "string", "tool-call-delta requires argumentsDelta")
  } else if (kind === "tool-call-end") {
    assert(trimmedString(data.id), "tool-call-end requires id")
  } else if (kind === "usage") {
    assert(isRecord(data.usage), "usage event requires usage")
  } else if (kind === "finish") {
    assert(typeof data.finishReason === "string" && data.finishReason, "finish event requires finishReason")
  } else if (kind === "error") {
    assert(typeof data.message === "string" && data.message, "error event requires message")
  }
  return event
}

export function validateStreamEvent(event) {
  assert(isRecord(event), "stream event must be an object")
  streamEvent(event.kind, event)
  return true
}
