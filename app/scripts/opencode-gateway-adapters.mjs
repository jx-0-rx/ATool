// Protocol adapters for ATool's OpenCode reverse gateway.
// Antigravity always speaks OpenAI Chat Completions to the gateway; these
// helpers translate that request to each upstream protocol and translate
// responses back to OpenAI Chat Completions (JSON or SSE).

import crypto from "node:crypto"
import {
  attachmentAsText,
  attachmentText,
  drained,
  readPart,
  readParts,
  requestedSchema,
  responseFormatNote,
  textOf,
  toChatPart,
} from "./content-parts.mjs"

const USER_AGENT = "atool-opencode-gateway"
const REASONING_FIELDS = ["reasoning_content", "reasoning", "reasoning_text"]

// Browsers and fetch() refuse some low ports (for example 2049), and the OS may
// hand those out for port 0, so ephemeral listeners pick from the dynamic range.
export async function listenOnSafePort(server, host = "127.0.0.1") {
  for (let attempt = 0; ; attempt++) {
    const port = crypto.randomInt(49152, 65536)
    try {
      await new Promise((resolve, reject) => {
        server.once("error", reject)
        server.listen(port, host, () => {
          server.off("error", reject)
          resolve()
        })
      })
      return port
    } catch (error) {
      if (attempt >= 30 || !["EADDRINUSE", "EACCES"].includes(error?.code)) throw error
    }
  }
}

export function mergeHeaderMaps(...maps) {
  const merged = new Map()
  for (const map of maps) {
    if (!map || typeof map !== "object") continue
    for (const [name, value] of Object.entries(map)) {
      if (value === undefined || value === null) continue
      const key = String(name).toLowerCase()
      merged.set(key, { name: String(name), value: String(value) })
    }
  }
  const out = {}
  for (const { name, value } of merged.values()) out[name] = value
  return out
}

function getHeader(headers, name) {
  const target = name.toLowerCase()
  for (const [key, value] of Object.entries(headers || {})) {
    if (key.toLowerCase() === target) return value
  }
  return undefined
}

function setHeader(headers, name, value) {
  const target = name.toLowerCase()
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === target) delete headers[key]
  }
  headers[name] = value
}

export function applyAuthHeaders(headers, descriptor) {
  const apiKey = typeof descriptor.apiKey === "string" ? descriptor.apiKey : ""
  if (!apiKey) return headers
  if (descriptor.protocol === "anthropic-messages") {
    if (!getHeader(headers, "x-api-key") && descriptor.authType !== "bearer") {
      setHeader(headers, "x-api-key", apiKey)
    }
    if (!getHeader(headers, "authorization") && descriptor.authType === "bearer") {
      setHeader(headers, "authorization", `Bearer ${apiKey}`)
    }
    return headers
  }
  if (descriptor.protocol === "google-gemini") {
    if (descriptor.authType === "oauth") {
      if (!getHeader(headers, "authorization")) setHeader(headers, "authorization", `Bearer ${apiKey}`)
    } else if (!getHeader(headers, "x-goog-api-key")) {
      setHeader(headers, "x-goog-api-key", apiKey)
    }
    return headers
  }
  if (descriptor.authType === "azure-key") {
    if (!getHeader(headers, "api-key")) setHeader(headers, "api-key", apiKey)
    return headers
  }
  if (!getHeader(headers, "authorization")) setHeader(headers, "authorization", `Bearer ${apiKey}`)
  return headers
}

function joinUrl(base, suffix) {
  return `${String(base || "").replace(/\/+$/, "")}/${String(suffix || "").replace(/^\/+/, "")}`
}

function normalizeOpenAIBase(baseURL) {
  const base = String(baseURL || "").replace(/\/+$/, "")
  if (/\/chat\/completions$/i.test(base)) return base
  return `${base}/chat/completions`
}

function anthropicMessagesUrl(baseURL) {
  const base = String(baseURL || "https://api.anthropic.com").replace(/\/+$/, "")
  if (/\/v1\/messages$/i.test(base)) return base
  if (/\/v1$/i.test(base)) return `${base}/messages`
  return `${base}/v1/messages`
}

export function geminiBaseUrl(baseURL) {
  let base = String(baseURL || "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "")
  if (!/\/(v1beta|v1alpha|v1)$/i.test(base)) base = `${base}/v1beta`
  return base
}

export function geminiModelPath(model) {
  return String(model || "")
    .replace(/^models\//, "")
    .split("/")
    .filter(Boolean)
    .map((part) => encodeURIComponent(part))
    .join("/")
}

function isStream(body) {
  return body?.stream === true
}

function parseJsonSafe(text) {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function normalizeObjectInput(value) {
  if (isObject(value)) return value
  if (value === undefined || value === null) return {}
  if (typeof value !== "string") return { value }
  if (!value.trim()) return {}
  const parsed = parseJsonSafe(value)
  if (isObject(parsed)) return parsed
  return parsed === null ? {} : { value: parsed ?? value }
}

function randomCallId(prefix) {
  return `${prefix}${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`
}

function chatId() {
  return `chatcmpl-${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`
}

function functionTools(body) {
  return (Array.isArray(body.tools) ? body.tools : []).filter((tool) => tool?.type === "function" && tool.function?.name)
}

function outputLimit(body) {
  const value = Number(body.max_completion_tokens ?? body.max_tokens)
  return Number.isFinite(value) && value > 0 ? Math.round(value) : undefined
}

function stopList(body) {
  const list = (Array.isArray(body.stop) ? body.stop : [body.stop]).filter((item) => typeof item === "string" && item)
  return list.length > 0 ? list : undefined
}

function toolChoiceOf(choice) {
  if (typeof choice === "string") return { mode: { none: "none", required: "required", any: "required", auto: "auto" }[choice] }
  if (!isObject(choice)) return {}
  const name = choice.function?.name || choice.name
  if (typeof name === "string" && name) return { mode: "tool", name }
  return { mode: { none: "none", required: "required", any: "required", auto: "auto" }[choice.type] }
}

// ---------------------------------------------------------------------------
// Anthropic Messages
// ---------------------------------------------------------------------------

function anthropicBlock(part) {
  if (part.kind === "text") return part.text.trim() ? { type: "text", text: part.text } : undefined
  const source = part.data
    ? { type: "base64", media_type: part.mime, data: part.data }
    : /^https?:/i.test(part.url || "")
      ? { type: "url", url: part.url }
      : undefined
  if (source && part.kind === "image") return { type: "image", source }
  if (source && part.kind === "pdf") return { type: "document", source, ...(part.name ? { title: part.name } : {}) }
  return { type: "text", text: attachmentAsText(part) }
}

function anthropicBlocks(content) {
  return readParts(content).map(anthropicBlock).filter(Boolean)
}

// Other providers use characters in their call IDs that Anthropic rejects.
function anthropicToolId(id) {
  return String(id || randomCallId("toolu_")).replace(/[^a-zA-Z0-9_-]/g, "_")
}

function ensureAnthropicSchema(schema) {
  if (!isObject(schema)) return { type: "object", properties: {} }
  const copy = JSON.parse(JSON.stringify(schema))
  if (!copy.type) copy.type = "object"
  if (copy.type === "object" && !copy.properties) copy.properties = {}
  delete copy.$schema
  return copy
}

export function buildAnthropicRequest(descriptor, body) {
  const systemParts = []
  const messages = []
  const pushMessage = (role, blocks) => {
    if (blocks.length === 0) return
    const last = messages[messages.length - 1]
    if (last && last.role === role) last.content.push(...blocks)
    else messages.push({ role, content: [...blocks] })
  }
  for (const message of Array.isArray(body.messages) ? body.messages : []) {
    if (!isObject(message)) continue
    const role = String(message.role || "user").toLowerCase()
    if (role === "system" || role === "developer") {
      const text = textOf(message.content)
      if (text) systemParts.push(text)
    } else if (role === "tool") {
      const blocks = anthropicBlocks(message.content)
      const onlyText = blocks.length === 1 && blocks[0].type === "text"
      pushMessage("user", [
        {
          type: "tool_result",
          tool_use_id: anthropicToolId(message.tool_call_id || message.tool_use_id),
          content: onlyText ? blocks[0].text : blocks,
          ...(message.is_error === true ? { is_error: true } : {}),
        },
      ])
    } else if (role === "assistant") {
      const blocks = anthropicBlocks(message.content)
      for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
        blocks.push({
          type: "tool_use",
          id: anthropicToolId(call?.id),
          name: String(call?.function?.name || call?.name || "tool"),
          input: normalizeObjectInput(call?.function?.arguments ?? call?.arguments),
        })
      }
      pushMessage("assistant", blocks)
    } else {
      pushMessage("user", anthropicBlocks(message.content))
    }
  }
  const formatNote = responseFormatNote(body.response_format)
  if (formatNote) systemParts.push(formatNote)

  const modelLimit = Number(descriptor.limit?.output) > 0 ? Math.round(Number(descriptor.limit.output)) : undefined
  const payload = {
    model: descriptor.upstreamId,
    max_tokens: Math.min(outputLimit(body) ?? modelLimit ?? 8192, modelLimit ?? Infinity),
    messages,
    stream: isStream(body),
  }
  if (systemParts.length > 0) payload.system = systemParts.join("\n\n")
  for (const name of ["temperature", "top_p", "top_k"]) if (body[name] !== undefined) payload[name] = body[name]
  const stop = stopList(body)
  if (stop) payload.stop_sequences = stop
  if (descriptor.efforts?.includes(body.reasoning_effort) && /claude/i.test(descriptor.upstreamId)) {
    payload.output_config = { effort: body.reasoning_effort }
  }
  const tools = functionTools(body)
  if (tools.length > 0) {
    payload.tools = tools.map((tool) => ({
      name: tool.function.name,
      ...(typeof tool.function.description === "string" && tool.function.description
        ? { description: tool.function.description }
        : {}),
      input_schema: ensureAnthropicSchema(tool.function.parameters),
    }))
    const { mode, name } = toolChoiceOf(body.tool_choice)
    const choice = mode === "tool" ? { type: "tool", name } : mode ? { type: mode === "required" ? "any" : mode } : undefined
    const single = body.parallel_tool_calls === false && mode !== "none"
    if (choice || single) payload.tool_choice = { ...(choice || { type: "auto" }), ...(single ? { disable_parallel_tool_use: true } : {}) }
  }

  const headers = mergeHeaderMaps(descriptor.headers, {
    "content-type": "application/json",
    accept: isStream(body) ? "text/event-stream" : "application/json",
    "anthropic-version": "2023-06-01",
    "user-agent": USER_AGENT,
  })
  applyAuthHeaders(headers, descriptor)
  return { url: anthropicMessagesUrl(descriptor.baseURL), headers, body: payload, stream: isStream(body) }
}

/**
 * A Messages request for a provider that already speaks Messages: only the model,
 * the limits and the credentials change, so prompt caching, thinking, documents
 * and server tools keep working.
 */
export function buildNativeAnthropicRequest(descriptor, body, requestHeaders, sessionId) {
  const modelLimit = Number(descriptor.limit?.output) > 0 ? Math.round(Number(descriptor.limit.output)) : Infinity
  const headers = mergeHeaderMaps(descriptor.headers, {
    "content-type": "application/json",
    accept: isStream(body) ? "text/event-stream" : "application/json",
    "anthropic-version": requestHeaders["anthropic-version"] || "2023-06-01",
    ...(requestHeaders["anthropic-beta"] ? { "anthropic-beta": requestHeaders["anthropic-beta"] } : {}),
    "user-agent": USER_AGENT,
  })
  applyAuthHeaders(headers, descriptor)
  const messages = (Array.isArray(body.messages) ? body.messages : []).map((message) =>
    Array.isArray(message?.content) && message.role === "assistant"
      ? // Thinking that ATool relayed from another provider has no valid signature here.
        { ...message, content: message.content.filter((block) => !(block?.type === "thinking" && isAtoolSignature(block.signature))) }
      : message,
  )
  const request = {
    url: anthropicMessagesUrl(descriptor.baseURL),
    headers,
    body: {
      ...body,
      model: descriptor.upstreamId,
      messages: messages.filter((message) => !(Array.isArray(message?.content) && message.content.length === 0)),
      max_tokens: Math.min(Number(body.max_tokens) || 8192, modelLimit),
    },
  }
  return withOpenCodeSession(descriptor, request, sessionId)
}

// ---------------------------------------------------------------------------
// Reasoning relayed through formats that expect a signature
// ---------------------------------------------------------------------------

const SIGNATURE_PREFIX = "atool:"

/** Marks which model wrote a reasoning text and the field its provider uses for it. */
export function atoolSignature(field, model) {
  return `${SIGNATURE_PREFIX}${field}:${model}`
}

export function isAtoolSignature(value) {
  return typeof value === "string" && value.startsWith(SIGNATURE_PREFIX)
}

/** The provider field to send reasoning back in, only to the model that wrote it. */
export function reasoningFieldFor(signature, model) {
  if (!isAtoolSignature(signature)) return undefined
  const [, field, ...rest] = signature.split(":")
  return REASONING_FIELDS.includes(field) && rest.join(":") === model ? field : undefined
}

// ---------------------------------------------------------------------------
// Google Gemini
// ---------------------------------------------------------------------------

const GEMINI_SCHEMA_FIELDS = new Set([
  "type", "format", "description", "nullable", "enum", "minItems", "maxItems", "properties", "required", "minProperties",
  "maxProperties", "minLength", "maxLength", "pattern", "anyOf", "items", "minimum", "maximum",
])
const GEMINI_FORMATS = { string: ["enum", "date-time"], integer: ["int32", "int64"], number: ["float", "double"] }

function schemaReference(root, ref) {
  if (typeof ref !== "string" || !ref.startsWith("#/")) return undefined
  let current = root
  for (const key of ref.slice(2).split("/")) {
    const name = key.replace(/~1/g, "/").replace(/~0/g, "~")
    if (!current || typeof current !== "object" || !Object.hasOwn(current, name)) return undefined
    current = current[name]
  }
  return isObject(current) ? current : undefined
}

/** Rewrites JSON Schema with the subset Gemini accepts; it rejects any other field. */
function cleanGeminiSchema(schema, root = schema, seen = []) {
  if (!isObject(schema)) return { type: "string" }
  let source = schema
  if (schema.$ref) {
    const target = schemaReference(root, schema.$ref)
    // A recursive type cannot be written in full, so it becomes a free object.
    if (!target || seen.includes(target)) return { type: "object", ...(schema.description ? { description: schema.description } : {}) }
    source = { ...target, ...schema }
    seen = [...seen, target]
  }
  if (Array.isArray(source.allOf)) {
    const { allOf, ...own } = source
    source = own
    for (const item of allOf) {
      const part = item?.$ref ? schemaReference(root, item.$ref) : item
      if (!isObject(part) || seen.includes(part)) continue
      source = {
        ...part,
        ...source,
        ...(part.properties || source.properties ? { properties: { ...part.properties, ...source.properties } } : {}),
        ...(part.required || source.required ? { required: [...new Set([...(part.required || []), ...(source.required || [])])] } : {}),
      }
    }
  }
  const out = {}
  for (const [key, value] of Object.entries(source)) if (GEMINI_SCHEMA_FIELDS.has(key)) out[key] = value
  if ("const" in source && source.const !== null) out.enum = [source.const]

  let options = Array.isArray(source.anyOf) ? source.anyOf : Array.isArray(source.oneOf) ? source.oneOf : undefined
  if (Array.isArray(source.type)) {
    const types = source.type.filter((type) => type !== "null")
    if (types.length < source.type.length) out.nullable = true
    if (types.length === 1) out.type = types[0]
    else {
      delete out.type
      options ??= types.map((type) => ({ type, ...(type === "array" && source.items ? { items: source.items } : {}) }))
    }
  }
  if (options) {
    const real = options.filter((option) => option?.type !== "null")
    if (real.length < options.length) out.nullable = true
    delete out.anyOf
    if (real.length === 1) {
      const { description, nullable } = out
      Object.assign(out, cleanGeminiSchema(real[0], root, seen), description ? { description } : {}, nullable ? { nullable } : {})
    } else if (real.length > 1) out.anyOf = real.map((option) => cleanGeminiSchema(option, root, seen))
  }
  if (isObject(out.properties)) {
    out.type = "object"
    out.properties = Object.fromEntries(
      Object.entries(out.properties).map(([name, value]) => [name, cleanGeminiSchema(value, root, seen)]),
    )
  } else delete out.properties
  if (Array.isArray(out.required)) {
    out.required = out.required.filter((name) => out.properties && Object.hasOwn(out.properties, name))
    if (out.required.length === 0) delete out.required
  } else delete out.required
  if (out.enum !== undefined) {
    const values = (Array.isArray(out.enum) ? out.enum : []).filter((value) => value !== null && value !== undefined)
    if (!out.type && values.every((value) => typeof value === "string")) out.type = "string"
    // Gemini only allows enum in strings.
    if (out.type === "string" && values.length > 0) out.enum = values.map(String)
    else {
      if (values.length > 0) out.description = [out.description, `Allowed values: ${values.join(", ")}`].filter(Boolean).join(". ")
      delete out.enum
      if (!out.type && values.length > 0) out.type = typeof values[0] === "number" ? "number" : typeof values[0] === "boolean" ? "boolean" : "string"
    }
  }
  if (out.items !== undefined || out.type === "array") {
    out.type = "array"
    out.items = cleanGeminiSchema(Array.isArray(out.items) ? out.items[0] : out.items, root, seen)
  }
  if (out.format !== undefined && !GEMINI_FORMATS[out.type]?.includes(out.format)) delete out.format
  if (!out.type && !out.anyOf) out.type = "object"
  return out
}

function geminiPart(part) {
  if (part.kind === "text") return { text: part.text }
  if (["image", "pdf", "audio", "video"].includes(part.kind)) {
    if (part.data) return { inlineData: { mimeType: part.mime, data: part.data } }
    if (part.url) return { fileData: { fileUri: part.url, mimeType: part.mime } }
  }
  return { text: attachmentAsText(part) }
}

function geminiParts(content) {
  return readParts(content).map(geminiPart)
}

function geminiFunctionResponse(text, failed) {
  const parsed = parseJsonSafe(text)
  if (failed) return { error: parsed ?? text }
  if (isObject(parsed)) return parsed
  return { result: parsed ?? text }
}

// Gemini wants the signature of each function call back, and Chat Completions has
// no field for it. After a restart Google's documented placeholder is used.
const MAX_GEMINI_SIGNATURES = 2000
const SKIP_THOUGHT_SIGNATURE = "skip_thought_signature_validator"
const geminiSignatures = new Map()

function geminiCallId(part) {
  const id = randomCallId("call_")
  if (typeof part.thoughtSignature === "string" && part.thoughtSignature) {
    geminiSignatures.set(id, part.thoughtSignature)
    if (geminiSignatures.size > MAX_GEMINI_SIGNATURES) geminiSignatures.delete(geminiSignatures.keys().next().value)
  }
  return id
}

function geminiGeneration(model) {
  return Number(/gemini-(\d+(?:\.\d+)?)/i.exec(String(model))?.[1]) || 0
}

function geminiThinking(descriptor, effort) {
  if (!effort || descriptor.antigravity?.supportsThinking !== true) return undefined
  const generation = geminiGeneration(descriptor.upstreamId)
  if (generation >= 3) {
    const thinkingLevel = { minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "high", max: "high" }[effort]
    return thinkingLevel ? { includeThoughts: true, thinkingLevel } : undefined
  }
  const thinkingBudget = { minimal: 512, low: 2048, medium: 8192, high: 24576, xhigh: 24576, max: 24576 }[effort]
  return generation >= 2.5 && thinkingBudget ? { includeThoughts: true, thinkingBudget } : undefined
}

export function buildGeminiRequest(descriptor, body) {
  const systemParts = []
  const contents = []
  const toolCallNames = new Map()
  const generation = geminiGeneration(descriptor.upstreamId)
  const pushContent = (role, parts) => {
    if (parts.length === 0) return
    const last = contents[contents.length - 1]
    if (last && last.role === role) last.parts.push(...parts)
    else contents.push({ role, parts: [...parts] })
  }
  let lastRole = ""
  // Attachments returned by tools go after every function response of the turn.
  let toolAttachments = []
  const flushAttachments = () => {
    pushContent("user", toolAttachments)
    toolAttachments = []
  }
  for (const message of Array.isArray(body.messages) ? body.messages : []) {
    if (!isObject(message)) continue
    const role = String(message.role || "user").toLowerCase()
    if (role !== "tool" && lastRole === "tool") flushAttachments()
    lastRole = role
    if (role === "system" || role === "developer") {
      const text = textOf(message.content)
      if (text) systemParts.push({ text })
    } else if (role === "tool") {
      const id = String(message.tool_call_id || message.tool_use_id || "")
      const parts = readParts(message.content)
      const attachments = parts.map(geminiPart).filter((part) => part.text === undefined)
      const text = parts.map((part) => (part.kind === "text" ? part.text : geminiPart(part).text)).filter(Boolean).join("\n")
      pushContent("user", [
        {
          functionResponse: {
            name: String(toolCallNames.get(id) || message.name || "tool"),
            response: geminiFunctionResponse(text, message.is_error === true),
          },
        },
      ])
      toolAttachments.push(...attachments)
    } else if (role === "assistant") {
      const parts = geminiParts(message.content)
      const calls = Array.isArray(message.tool_calls) ? message.tool_calls : []
      calls.forEach((call, index) => {
        const name = String(call?.function?.name || call?.name || "tool")
        if (call?.id) toolCallNames.set(String(call.id), name)
        const signature = geminiSignatures.get(String(call?.id)) || (generation >= 3 && index === 0 ? SKIP_THOUGHT_SIGNATURE : undefined)
        parts.push({
          functionCall: { name, args: normalizeObjectInput(call?.function?.arguments ?? call?.arguments) },
          ...(signature ? { thoughtSignature: signature } : {}),
        })
      })
      pushContent("model", parts)
    } else {
      pushContent("user", geminiParts(message.content))
    }
  }
  flushAttachments()

  const payload = { contents }
  const tools = functionTools(body)
  const generationConfig = {}
  const maxOutputTokens = outputLimit(body)
  if (maxOutputTokens) generationConfig.maxOutputTokens = maxOutputTokens
  if (body.temperature !== undefined) generationConfig.temperature = body.temperature
  if (body.top_p !== undefined) generationConfig.topP = body.top_p
  if (body.top_k !== undefined) generationConfig.topK = body.top_k
  const stop = stopList(body)
  if (stop) generationConfig.stopSequences = stop
  const thinkingConfig = geminiThinking(descriptor, body.reasoning_effort)
  if (thinkingConfig) generationConfig.thinkingConfig = thinkingConfig
  const schema = requestedSchema(body.response_format)
  if (schema || body.response_format?.type === "json_object") {
    // Before Gemini 3 a JSON answer and function calling cannot be combined.
    if (tools.length > 0 && generation < 3) systemParts.push({ text: responseFormatNote(body.response_format) })
    else {
      generationConfig.responseMimeType = "application/json"
      if (schema) generationConfig.responseSchema = cleanGeminiSchema(schema)
    }
  }
  if (systemParts.length > 0) payload.systemInstruction = { parts: systemParts }
  if (Object.keys(generationConfig).length > 0) payload.generationConfig = generationConfig

  if (tools.length > 0) {
    payload.tools = [
      {
        functionDeclarations: tools.map((tool) => ({
          name: tool.function.name,
          ...(typeof tool.function.description === "string" && tool.function.description
            ? { description: tool.function.description }
            : {}),
          parameters: cleanGeminiSchema(isObject(tool.function.parameters) ? tool.function.parameters : { type: "object", properties: {} }),
        })),
      },
    ]
    if (body.tool_choice !== undefined) {
      const { mode, name } = toolChoiceOf(body.tool_choice)
      payload.toolConfig = {
        functionCallingConfig: {
          mode: mode === "none" ? "NONE" : mode === "required" || mode === "tool" ? "ANY" : "AUTO",
          ...(mode === "tool" ? { allowedFunctionNames: [name] } : {}),
        },
      }
    }
  }

  const headers = mergeHeaderMaps(descriptor.headers, {
    "content-type": "application/json",
    accept: isStream(body) ? "text/event-stream" : "application/json",
    "user-agent": USER_AGENT,
  })
  applyAuthHeaders(headers, descriptor)
  const base = geminiBaseUrl(descriptor.baseURL)
  const modelPath = geminiModelPath(descriptor.upstreamId)
  const url = isStream(body)
    ? `${base}/models/${modelPath}:streamGenerateContent?alt=sse`
    : `${base}/models/${modelPath}:generateContent`
  return { url, headers, body: payload, stream: isStream(body) }
}

// OpenCode Go requires a session ID on every route.
export function withOpenCodeSession(descriptor, request, sessionId) {
  const openCode = descriptor.providerId === "opencode-go" || descriptor.providerId === "opencode"
  if (openCode && !getHeader(request.headers, "x-opencode-session")) {
    setHeader(request.headers, "x-opencode-session", sessionId)
  }
  return request
}

const CHAT_PART_TYPES = new Set(["text", "image_url", "input_audio", "video_url", "refusal"])

// Keeps what the caller sent and only rewrites what Chat Completions does not have.
function standardChatMessage(message) {
  if (!isObject(message)) return message
  const { is_error: failed, ...out } = message
  // OpenAI-compatible upstreams that only know the classic roles reject "developer".
  if (out.role === "developer") out.role = "system"
  if (Array.isArray(out.content)) {
    const standard = (part) =>
      CHAT_PART_TYPES.has(part?.type) || (part?.type === "file" && (part.file?.file_data || part.file?.file_id) && attachmentText(readPart(part)) === undefined)
    if (!out.content.every(standard)) {
      out.content = out.content.flatMap((part) => {
        if (standard(part)) return [part]
        const read = readPart(part)
        if (!read) return []
        const converted = toChatPart(read)
        return [converted.file?.file_url ? { type: "text", text: attachmentAsText(read) } : converted]
      })
    }
  }
  if (failed === true && typeof out.content === "string" && !/^\W*error\b/i.test(out.content)) out.content = `Error: ${out.content}`
  return out
}

export function buildOpenAIChatRequest(descriptor, body) {
  const url = normalizeOpenAIBase(descriptor.baseURL)
  const headers = mergeHeaderMaps(descriptor.headers, {
    "content-type": "application/json",
    accept: isStream(body) ? "text/event-stream" : "application/json",
    "user-agent": USER_AGENT,
  })
  applyAuthHeaders(headers, descriptor)
  const merged = { ...(isObject(descriptor.body) ? descriptor.body : {}), ...(isObject(body) ? body : {}) }
  merged.model = descriptor.upstreamId
  if (Array.isArray(merged.messages)) merged.messages = merged.messages.map(standardChatMessage)
  const maxField = descriptor.compatibility?.maxTokensField
  if (maxField === "max_tokens" && merged.max_completion_tokens !== undefined) {
    merged.max_tokens = merged.max_completion_tokens
    delete merged.max_completion_tokens
  } else if (maxField === "max_completion_tokens" && merged.max_tokens !== undefined) {
    merged.max_completion_tokens = merged.max_tokens
    delete merged.max_tokens
  }
  return { url, headers, body: merged, stream: isStream(body) }
}

export function buildUpstreamRequest(descriptor, body, sessionId) {
  if (descriptor.protocol === "anthropic-messages") return withOpenCodeSession(descriptor, buildAnthropicRequest(descriptor, body), sessionId)
  if (descriptor.protocol === "google-gemini") return withOpenCodeSession(descriptor, buildGeminiRequest(descriptor, body), sessionId)
  return withOpenCodeSession(descriptor, buildOpenAIChatRequest(descriptor, body), sessionId)
}

const MAX_SSE_BUFFER_CHARS = 8 * 1024 * 1024

export async function* readSseFrames(body) {
  if (!body) return
  const decoder = new TextDecoder()
  let buffer = ""
  const parseFrame = (raw) => {
    let event = ""
    const dataLines = []
    for (const line of raw.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim()
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart())
    }
    if (dataLines.length === 0) return undefined
    return { event, data: dataLines.join("\n") }
  }
  for await (const chunk of body) {
    buffer = (buffer + decoder.decode(chunk, { stream: true })).replace(/\r\n/g, "\n")
    if (buffer.length > MAX_SSE_BUFFER_CHARS) throw new Error("Upstream SSE frame exceeded the buffer limit")
    let index
    while ((index = buffer.indexOf("\n\n")) >= 0) {
      const raw = buffer.slice(0, index)
      buffer = buffer.slice(index + 2)
      if (!raw.trim()) continue
      const frame = parseFrame(raw)
      if (frame) yield frame
    }
  }
  buffer = (buffer + decoder.decode()).replace(/\r\n/g, "\n")
  if (buffer.length > MAX_SSE_BUFFER_CHARS) throw new Error("Upstream SSE frame exceeded the buffer limit")
  if (buffer.trim()) {
    const frame = parseFrame(buffer)
    if (frame) yield frame
  }
}

const CUT_OFF = "The provider closed the connection before the answer was complete"

/**
 * Chunks of a Chat Completions answer. Throws when the provider reports an error
 * or stops before finishing, so a cut answer never looks complete.
 */
export async function* readChatStream(upstream) {
  // Some providers ignore `stream` and send the whole answer as JSON.
  if (String(upstream.headers.get("content-type") || "").includes("application/json")) {
    const payload = await upstream.json().catch(() => undefined)
    if (!isObject(payload)) throw new Error("The provider returned an invalid JSON answer")
    if (payload.error) throw new Error(payload.error.message || String(payload.error))
    const choice = payload.choices?.[0]
    const message = isObject(choice?.message) ? choice.message : {}
    const calls = Array.isArray(message.tool_calls) ? message.tool_calls.map((call, index) => ({ ...call, index })) : undefined
    yield { ...payload, choices: [{ index: 0, delta: { ...message, ...(calls ? { tool_calls: calls } : {}) }, finish_reason: choice?.finish_reason || "stop" }] }
    return
  }
  let finished = false
  for await (const frame of readSseFrames(upstream.body)) {
    const whole = parseJsonSafe(frame.data)
    // Some providers separate events with a single line break.
    for (const data of whole === undefined ? frame.data.split("\n") : [frame.data]) {
      if (data.trim() === "[DONE]") return
      const chunk = whole ?? parseJsonSafe(data)
      if (!isObject(chunk)) continue
      if (chunk.error) throw new Error(chunk.error.message || String(chunk.error))
      const choices = (Array.isArray(chunk.choices) ? chunk.choices : []).filter(isObject)
      if (choices.some((choice) => choice.finish_reason)) finished = true
      yield { ...chunk, choices: choices.map((choice) => ({ ...choice, delta: isObject(choice.delta) ? choice.delta : {} })) }
    }
  }
  if (!finished) throw new Error(CUT_OFF)
}

export function sendJson(res, status, payload) {
  if (res.writableEnded || res.destroyed) return
  if (!res.headersSent) res.writeHead(status, { "content-type": "application/json; charset=utf-8" })
  res.end(JSON.stringify(payload))
}

export function writeChunk(res, payload) {
  if (res.writableEnded || res.destroyed) return false
  return res.write(`data: ${typeof payload === "string" ? payload : JSON.stringify(payload)}\n\n`)
}

/** A spent plan answers 402: apps repeat a 429 or a 5xx for minutes, and here that cannot help. */
export function answerStatus(status, text) {
  const spent = /usage limit reached|UsageLimitError|insufficient[_ ](quota|balance|credits|funds)/i.test(String(text))
  return spent && (status === 429 || status >= 500) ? 402 : status
}

function upstreamErrorMessage(text) {
  const parsed = parseJsonSafe(text)
  const message = parsed?.error?.message || parsed?.message
  if (typeof message === "string" && message) return message
  return String(text || "").slice(0, 1000) || "Upstream provider returned an error"
}

function mapAnthropicStopReason(reason, hasToolCalls) {
  // A call cut by the output limit has incomplete arguments, so the limit wins.
  if (reason === "max_tokens" || reason === "model_context_window_exceeded") return "length"
  if (hasToolCalls || reason === "tool_use") return "tool_calls"
  return reason === "refusal" ? "content_filter" : "stop"
}

const GEMINI_FILTER_REASONS = new Set(["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY"])

function mapGeminiFinishReason(reason, hasToolCalls) {
  if (reason === "MAX_TOKENS") return "length"
  if (hasToolCalls) return "tool_calls"
  return GEMINI_FILTER_REASONS.has(reason) ? "content_filter" : "stop"
}

/** Why Gemini produced nothing usable, or an empty string. */
function geminiFailure(payload, reason, hasOutput) {
  const blocked = payload?.promptFeedback?.blockReason
  if (blocked) return `Gemini blocked this request (${blocked}).`
  if (!hasOutput && reason && reason !== "STOP" && reason !== "MAX_TOKENS" && !GEMINI_FILTER_REASONS.has(reason)) {
    return `Gemini stopped without an answer (${reason}).`
  }
  return ""
}

function chatUsage(prompt, completion, cached, reasoning) {
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: prompt + completion,
    ...(cached > 0 ? { prompt_tokens_details: { cached_tokens: cached } } : {}),
    ...(reasoning > 0 ? { completion_tokens_details: { reasoning_tokens: reasoning } } : {}),
  }
}

function anthropicUsage(usage) {
  const cached = Number(usage?.cache_read_input_tokens || 0)
  const input = Number(usage?.input_tokens || 0) + Number(usage?.cache_creation_input_tokens || 0) + cached
  return chatUsage(input, Number(usage?.output_tokens || 0), cached, 0)
}

function geminiUsage(usage) {
  const prompt = Number(usage?.promptTokenCount || 0)
  const thoughts = Number(usage?.thoughtsTokenCount || 0)
  const total = Number(usage?.totalTokenCount || prompt + Number(usage?.candidatesTokenCount || 0) + thoughts)
  return chatUsage(prompt, Math.max(0, total - prompt), Number(usage?.cachedContentTokenCount || 0), thoughts)
}

/** Collects one answer, whether it arrives whole or in pieces. */
class ChatAnswer {
  constructor(res, model, stream) {
    this.res = res
    this.model = model
    this.stream = stream
    this.id = chatId()
    this.created = Math.floor(Date.now() / 1000)
    this.message = { role: "assistant", content: "" }
    this.calls = 0
    this.hasOutput = false
    this.done = false
  }

  chunk(delta, finishReason = null, extra = {}) {
    if (!this.res.headersSent) {
      this.res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      })
      delta = { role: "assistant", content: "", ...delta }
    }
    writeChunk(this.res, {
      id: this.id,
      object: "chat.completion.chunk",
      created: this.created,
      model: this.model,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...extra,
    })
  }

  text(text) {
    if (!text) return
    this.hasOutput = true
    if (this.stream) this.chunk({ content: text })
    else this.message.content += text
  }

  reasoning(text) {
    if (!text) return
    if (this.stream) this.chunk({ reasoning_content: text })
    else this.message.reasoning_content = (this.message.reasoning_content || "") + text
  }

  /** Images written by the model, in the `images` field OpenRouter also uses. */
  image(url) {
    this.hasOutput = true
    const image = { type: "image_url", image_url: { url } }
    if (this.stream) this.chunk({ images: [image] })
    else (this.message.images ??= []).push(image)
  }

  call(id, name, args = "") {
    this.hasOutput = true
    const index = this.calls++
    const call = { id, type: "function", function: { name, arguments: args } }
    if (this.stream) this.chunk({ tool_calls: [{ index, ...call }] })
    else (this.message.tool_calls ??= []).push(call)
    return index
  }

  finish(finishReason, usage) {
    if (this.done) return
    this.done = true
    if (this.stream) {
      this.chunk({}, finishReason, { usage })
      writeChunk(this.res, "[DONE]")
      if (!this.res.writableEnded) this.res.end()
      return
    }
    if (!this.message.content && this.message.tool_calls) this.message.content = null
    sendJson(this.res, 200, {
      id: this.id,
      object: "chat.completion",
      created: this.created,
      model: this.model,
      choices: [{ index: 0, message: this.message, finish_reason: finishReason }],
      usage,
    })
  }

  fail(message, status = 502, type = "upstream_error") {
    if (this.done || this.res.writableEnded || this.res.destroyed) return
    this.done = true
    const payload = { error: { message: String(message), type } }
    if (!this.res.headersSent) return sendJson(this.res, status, payload)
    writeChunk(this.res, payload)
    writeChunk(this.res, "[DONE]")
    this.res.end()
  }
}

function writeAnthropicBlocks(answer, blocks) {
  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (block?.type === "text") answer.text(block.text)
    else if (block?.type === "thinking") answer.reasoning(block.thinking)
    else if (block?.type === "tool_use") {
      answer.call(String(block.id || randomCallId("call_")), String(block.name || "tool"), JSON.stringify(block.input ?? {}))
    }
  }
}

async function relayAnthropicStream(upstream, answer, res) {
  let stopReason = ""
  let stopped = false
  const usage = {}
  const calls = new Map()
  for await (const frame of readSseFrames(upstream.body)) {
    if (res.writableEnded || res.destroyed) return
    const event = parseJsonSafe(frame.data)
    if (!isObject(event)) continue
    const type = event.type || frame.event
    if (type === "message_start") {
      if (typeof event.message?.id === "string" && event.message.id) answer.id = event.message.id
      Object.assign(usage, event.message?.usage)
      answer.chunk({})
    } else if (type === "content_block_start" && event.content_block?.type === "tool_use") {
      const block = event.content_block
      // Some compatible providers send the whole input here instead of in deltas.
      const whole = isObject(block.input) && Object.keys(block.input).length > 0
      const index = answer.call(String(block.id || randomCallId("call_")), String(block.name || "tool"), whole ? JSON.stringify(block.input) : "")
      if (!whole) calls.set(Number(event.index || 0), index)
    } else if (type === "content_block_start" && event.content_block?.type === "text") {
      answer.text(event.content_block.text)
    } else if (type === "content_block_delta") {
      const delta = isObject(event.delta) ? event.delta : {}
      if (delta.type === "text_delta") answer.text(delta.text)
      else if (delta.type === "thinking_delta") answer.reasoning(delta.thinking)
      else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") {
        const index = calls.get(Number(event.index || 0))
        if (index !== undefined) answer.chunk({ tool_calls: [{ index, function: { arguments: delta.partial_json } }] })
      }
    } else if (type === "message_delta") {
      if (event.delta?.stop_reason) stopReason = event.delta.stop_reason
      for (const [name, value] of Object.entries(isObject(event.usage) ? event.usage : {})) if (Number(value) > 0) usage[name] = value
    } else if (type === "message_stop") {
      stopped = true
      break
    } else if (type === "error") {
      return answer.fail(event.error?.message || event.message || "Anthropic stream error")
    }
    await drained(res)
  }
  if (!stopped && !stopReason) return answer.fail(CUT_OFF)
  answer.finish(mapAnthropicStopReason(stopReason, answer.calls > 0), anthropicUsage(usage))
}

function writeGeminiParts(answer, payload) {
  const candidate = isObject(payload.candidates?.[0]) ? payload.candidates[0] : {}
  for (const part of Array.isArray(candidate.content?.parts) ? candidate.content.parts : []) {
    if (!isObject(part)) continue
    if (typeof part.text === "string") {
      if (part.thought === true) answer.reasoning(part.text)
      else answer.text(part.text)
    }
    if (part.inlineData?.data && part.thought !== true) answer.image(`data:${part.inlineData.mimeType || "image/png"};base64,${part.inlineData.data}`)
    if (part.functionCall) answer.call(geminiCallId(part), String(part.functionCall.name || "tool"), JSON.stringify(part.functionCall.args ?? {}))
  }
  return String(candidate.finishReason || "").toUpperCase()
}

async function relayGeminiStream(upstream, answer, res) {
  let reason = ""
  let usage = geminiUsage()
  for await (const frame of readSseFrames(upstream.body)) {
    if (res.writableEnded || res.destroyed) return
    const event = parseJsonSafe(frame.data)
    if (!isObject(event)) continue
    if (event.error) return answer.fail(event.error.message || "Gemini stream error")
    if (event.usageMetadata) usage = geminiUsage(event.usageMetadata)
    reason = writeGeminiParts(answer, event) || reason
    const failure = geminiFailure(event, "", true)
    if (failure) return answer.fail(failure, 400, "content_filter")
    await drained(res)
  }
  if (!reason) return answer.fail(CUT_OFF)
  const failure = geminiFailure(undefined, reason, answer.hasOutput)
  if (failure) return answer.fail(failure)
  answer.finish(mapGeminiFinishReason(reason, answer.calls > 0), usage)
}

/**
 * Copies an upstream answer as it is, without letting a broken one look finished.
 * `requiredEnd` is the event (or list of accepted events) that closes a complete
 * stream in that format.
 */
export async function relayRawResponse({ upstream, res, stream, controller, debug, errorFrame, requiredEnd = "" }) {
  res.writeHead(upstream.status, {
    "content-type": upstream.headers.get("content-type") || "application/json",
    "cache-control": stream ? "no-cache, no-transform" : "no-store",
  })
  if (!upstream.body) {
    res.end()
    return
  }
  const endings = (Array.isArray(requiredEnd) ? requiredEnd : [requiredEnd])
    .map((value) => String(value || ""))
    .filter(Boolean)
  const tailLength = Math.max(0, ...endings.map((value) => value.length))
  let tail = ""
  let complete = !stream || endings.length === 0
  try {
    for await (const value of upstream.body) {
      if (res.writableEnded || res.destroyed) return
      if (!complete) {
        const text = tail + Buffer.from(value).toString("latin1")
        complete = endings.some((ending) => text.includes(ending))
        tail = tailLength > 0 ? text.slice(-tailLength) : ""
      }
      res.write(value)
      await drained(res)
    }
    res.end(complete ? undefined : `\n\n${errorFrame(CUT_OFF)}`)
  } catch (error) {
    if (controller?.signal?.aborted || res.destroyed) return
    const message = error instanceof Error ? error.message : String(error)
    debug?.("stream relay ended", message)
    if (stream) res.end(`\n\n${errorFrame(`${CUT_OFF}: ${message}`)}`)
    else res.destroy()
  }
}

export async function relayUpstreamResponse({ descriptor, requestBody, upstream, res, controller, debug }) {
  if (!upstream.ok) {
    const text = await upstream.text().catch(() => "")
    if (res.headersSent) {
      if (!res.writableEnded) res.end(text)
      return
    }
    if (descriptor.protocol === "openai-chat") {
      const contentType = upstream.headers.get("content-type") || "application/json"
      res.writeHead(answerStatus(upstream.status, text), { "content-type": contentType })
      res.end(text)
      return
    }
    sendJson(res, answerStatus(upstream.status, text), { error: { message: upstreamErrorMessage(text), type: "upstream_error" } })
    return
  }

  const stream = isStream(requestBody)
  if (descriptor.protocol !== "anthropic-messages" && descriptor.protocol !== "google-gemini") {
    const errorFrame = (message) => `data: ${JSON.stringify({ error: { message, type: "upstream_error" } })}\n\ndata: [DONE]\n\n`
    await relayRawResponse({ upstream, res, stream, controller, debug, errorFrame })
    return
  }

  const anthropic = descriptor.protocol === "anthropic-messages"
  const answer = new ChatAnswer(res, descriptor.id, stream)
  try {
    if (stream) {
      await (anthropic ? relayAnthropicStream : relayGeminiStream)(upstream, answer, res)
      return
    }
    const payload = await upstream.json().catch(() => undefined)
    if (!isObject(payload)) return answer.fail(`${anthropic ? "Anthropic" : "Gemini"} provider returned an invalid JSON response`)
    if (anthropic) {
      if (typeof payload.id === "string" && payload.id) answer.id = payload.id
      writeAnthropicBlocks(answer, payload.content)
      return answer.finish(mapAnthropicStopReason(payload.stop_reason, answer.calls > 0), anthropicUsage(payload.usage))
    }
    const reason = writeGeminiParts(answer, payload)
    const failure = geminiFailure(payload, reason, answer.hasOutput)
    if (failure) return answer.fail(failure, payload.promptFeedback?.blockReason ? 400 : 502, "content_filter")
    answer.finish(mapGeminiFinishReason(reason, answer.calls > 0), geminiUsage(payload.usageMetadata))
  } catch (error) {
    if (controller?.signal?.aborted) return
    const message = error instanceof Error ? error.message : String(error)
    debug?.(`${descriptor.protocol} stream error`, message)
    answer.fail(`${anthropic ? "Anthropic" : "Gemini"} stream ended unexpectedly: ${message}`)
  }
}
