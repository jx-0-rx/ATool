// Protocol adapters for ATool's OpenCode reverse gateway.
// Antigravity always speaks OpenAI Chat Completions to the gateway; these
// helpers translate that request to each upstream protocol and translate
// responses back to OpenAI Chat Completions (JSON or SSE).

import crypto from "node:crypto"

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

function applyAuthHeaders(headers, descriptor) {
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

function geminiBaseUrl(baseURL) {
  let base = String(baseURL || "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "")
  if (!/\/(v1beta|v1alpha|v1)$/i.test(base)) base = `${base}/v1beta`
  return base
}

function geminiModelPath(model) {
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

function parseMaybeJsonString(value) {
  if (typeof value !== "string") return value
  const trimmed = value.trim()
  if (!trimmed) return undefined
  try {
    return JSON.parse(trimmed)
  } catch {
    return value
  }
}

function normalizeObjectInput(value) {
  let parsed = parseMaybeJsonString(value)
  if (parsed === undefined || parsed === null) return {}
  if (typeof parsed === "object" && !Array.isArray(parsed)) return parsed
  return { value: parsed }
}

function randomCallId(prefix) {
  return `${prefix}${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`
}

function textFromContent(content) {
  if (typeof content === "string") return content
  if (Array.isArray(content)) {
    const parts = []
    for (const part of content) {
      if (typeof part === "string") {
        parts.push(part)
        continue
      }
      if (!part || typeof part !== "object") continue
      if ((part.type === "text" || part.type === "input_text") && typeof part.text === "string") {
        parts.push(part.text)
      }
    }
    return parts.join("\n")
  }
  if (content && typeof content === "object") return JSON.stringify(content)
  return ""
}

function parseDataUrl(url) {
  const match = /^data:([^;,]+)?(?:;([^,]*))?,(.*)$/is.exec(String(url || ""))
  if (!match) return undefined
  const mime = match[1] || "application/octet-stream"
  const meta = match[2] || ""
  const payload = match[3] || ""
  if (/;base64/i.test(`;${meta}`)) return { mime, data: payload }
  let decoded
  try {
    decoded = decodeURIComponent(payload)
  } catch {
    return undefined
  }
  return { mime, data: Buffer.from(decoded, "utf8").toString("base64") }
}

function anthropicImageBlock(url) {
  const dataUrl = parseDataUrl(url)
  if (dataUrl) {
    return { type: "image", source: { type: "base64", media_type: dataUrl.mime, data: dataUrl.data } }
  }
  if (/^https?:\/\//i.test(String(url || ""))) {
    return { type: "image", source: { type: "url", url: String(url) } }
  }
  return undefined
}

function contentToAnthropicBlocks(content) {
  if (typeof content === "string") {
    return content ? [{ type: "text", text: content }] : []
  }
  if (!Array.isArray(content)) {
    if (content && typeof content === "object") return [{ type: "text", text: JSON.stringify(content) }]
    return []
  }
  const blocks = []
  for (const part of content) {
    if (typeof part === "string") {
      if (part) blocks.push({ type: "text", text: part })
      continue
    }
    if (!part || typeof part !== "object") continue
    if (part.type === "text" || part.type === "input_text") {
      if (typeof part.text === "string" && part.text) blocks.push({ type: "text", text: part.text })
      continue
    }
    if (part.type === "image_url") {
      const url = typeof part.image_url === "string" ? part.image_url : part.image_url?.url
      const image = anthropicImageBlock(url)
      if (image) blocks.push(image)
      continue
    }
    if (part.type === "image" && part.source) {
      blocks.push({ type: "image", source: part.source })
    }
  }
  return blocks
}

function toolResultContent(content) {
  if (typeof content === "string") return content
  if (Array.isArray(content)) {
    const blocks = contentToAnthropicBlocks(content)
    return blocks.length > 0 ? blocks : ""
  }
  if (content === undefined || content === null) return ""
  return JSON.stringify(content)
}

function ensureAnthropicSchema(schema) {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    return { type: "object", properties: {} }
  }
  const copy = JSON.parse(JSON.stringify(schema))
  if (!copy.type) copy.type = "object"
  if (copy.type === "object" && !copy.properties) copy.properties = {}
  delete copy.$schema
  return copy
}

function mapAnthropicToolChoice(choice) {
  if (!choice) return undefined
  if (typeof choice === "string") {
    if (choice === "auto") return { type: "auto" }
    if (choice === "none") return { type: "none" }
    if (choice === "required") return { type: "any" }
    return undefined
  }
  if (typeof choice === "object") {
    if (choice.type === "tool" && typeof choice.name === "string") return { type: "tool", name: choice.name }
    const name = choice.function?.name || choice.name
    if (typeof name === "string" && name) return { type: "tool", name }
    if (choice.type === "auto") return { type: "auto" }
    if (choice.type === "any" || choice.type === "required") return { type: "any" }
    if (choice.type === "none") return { type: "none" }
  }
  return undefined
}

export function buildAnthropicRequest(descriptor, body) {
  const systemParts = []
  const messages = []
  const pushMessage = (role, blocks) => {
    if (!blocks || blocks.length === 0) return
    const last = messages[messages.length - 1]
    if (last && last.role === role) last.content.push(...blocks)
    else messages.push({ role, content: [...blocks] })
  }
  for (const message of Array.isArray(body.messages) ? body.messages : []) {
    if (!message || typeof message !== "object") continue
    const role = String(message.role || "user").toLowerCase()
    if (role === "system" || role === "developer") {
      const text = textFromContent(message.content)
      if (text) systemParts.push(text)
      continue
    }
    if (role === "tool") {
      const block = {
        type: "tool_result",
        tool_use_id: String(message.tool_call_id || message.tool_use_id || randomCallId("toolu_")),
        content: toolResultContent(message.content),
      }
      if (message.is_error === true) block.is_error = true
      pushMessage("user", [block])
      continue
    }
    if (role === "assistant") {
      const blocks = contentToAnthropicBlocks(message.content)
      for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
        const fn = call?.function || {}
        const name = String(fn.name || call?.name || "tool")
        blocks.push({
          type: "tool_use",
          id: String(call?.id || randomCallId("toolu_")),
          name,
          input: normalizeObjectInput(fn.arguments ?? call?.arguments),
        })
      }
      pushMessage("assistant", blocks)
      continue
    }
    pushMessage("user", contentToAnthropicBlocks(message.content))
  }

  const hasTools = Array.isArray(body.tools) && body.tools.length > 0
  const maxTokensCandidate = Number(body.max_completion_tokens ?? body.max_tokens)
  const modelLimit = Number(descriptor.limit?.output)
  let maxTokens =
    Number.isFinite(maxTokensCandidate) && maxTokensCandidate > 0
      ? Math.round(maxTokensCandidate)
      : Number.isFinite(modelLimit) && modelLimit > 0
        ? Math.round(modelLimit)
        : 8192
  if (Number.isFinite(modelLimit) && modelLimit > 0 && maxTokens > modelLimit) maxTokens = Math.round(modelLimit)
  const payload = {
    model: descriptor.upstreamId,
    max_tokens: maxTokens,
    messages,
    stream: isStream(body),
  }
  if (systemParts.length > 0) payload.system = systemParts.join("\n\n")
  if (body.temperature !== undefined) payload.temperature = body.temperature
  if (body.top_p !== undefined) payload.top_p = body.top_p
  if (body.top_k !== undefined) payload.top_k = body.top_k
  if (body.stop !== undefined) {
    payload.stop_sequences = Array.isArray(body.stop) ? body.stop : [body.stop]
  }
  if (hasTools) {
    payload.tools = body.tools
      .filter((tool) => tool?.type === "function" && tool.function?.name)
      .map((tool) => ({
        name: tool.function.name,
        ...(typeof tool.function.description === "string" && tool.function.description
          ? { description: tool.function.description }
          : {}),
        input_schema: ensureAnthropicSchema(tool.function.parameters),
      }))
    const toolChoice = mapAnthropicToolChoice(body.tool_choice)
    if (toolChoice) payload.tool_choice = toolChoice
    if (payload.tools.length === 0) {
      delete payload.tools
      delete payload.tool_choice
    }
  }

  const headers = mergeHeaderMaps(descriptor.headers, {
    "content-type": "application/json",
    accept: isStream(body) ? "text/event-stream" : "application/json",
    "anthropic-version": "2023-06-01",
    "user-agent": "atool-opencode-gateway/0.5.7",
  })
  applyAuthHeaders(headers, descriptor)
  return { url: anthropicMessagesUrl(descriptor.baseURL), headers, body: payload, stream: isStream(body) }
}

function cleanGeminiSchema(schema) {
  if (!schema || typeof schema !== "object") return schema
  if (Array.isArray(schema)) return schema.map(cleanGeminiSchema)
  const out = {}
  for (const [key, value] of Object.entries(schema)) {
    if (["$schema", "$id", "$defs", "definitions", "additionalProperties", "strict", "default", "examples", "title"].includes(key)) {
      continue
    }
    if (key === "type" && Array.isArray(value)) {
      const nonNull = value.filter((item) => item !== "null")
      if (nonNull.length === 1) out.type = nonNull[0]
      else if (nonNull.length > 1) out.type = nonNull
      if (value.includes("null")) out.nullable = true
      continue
    }
    if (key === "properties" && value && typeof value === "object") {
      const props = {}
      for (const [prop, subschema] of Object.entries(value)) props[prop] = cleanGeminiSchema(subschema)
      out.properties = props
      continue
    }
    if (key === "items" || key === "anyOf" || key === "oneOf" || key === "allOf") {
      out[key] = Array.isArray(value) ? value.map(cleanGeminiSchema) : cleanGeminiSchema(value)
      continue
    }
    if (key === "enum" && Array.isArray(value)) {
      const filtered = value.filter((item) => item !== null && item !== undefined)
      out.enum = filtered.map((item) => String(item))
      continue
    }
    out[key] = value
  }
  if (!out.type && out.properties) out.type = "object"
  return out
}

function geminiTextParts(content) {
  if (typeof content === "string") return content ? [{ text: content }] : []
  if (!Array.isArray(content)) {
    if (content && typeof content === "object") return [{ text: JSON.stringify(content) }]
    return []
  }
  const parts = []
  for (const part of content) {
    if (typeof part === "string") {
      if (part) parts.push({ text: part })
      continue
    }
    if (!part || typeof part !== "object") continue
    if ((part.type === "text" || part.type === "input_text") && typeof part.text === "string") {
      if (part.text) parts.push({ text: part.text })
      continue
    }
    if (part.type === "image_url") {
      const url = typeof part.image_url === "string" ? part.image_url : part.image_url?.url
      const dataUrl = parseDataUrl(url)
      if (dataUrl) {
        parts.push({ inlineData: { mimeType: dataUrl.mime, data: dataUrl.data } })
      } else if (/^https?:\/\//i.test(String(url || ""))) {
        parts.push({ fileData: { fileUri: String(url), mimeType: "application/octet-stream" } })
      }
    }
  }
  return parts
}

function geminiFunctionResponse(content) {
  if (content && typeof content === "object" && !Array.isArray(content)) return content
  const text = textFromContent(content)
  const parsed = parseJsonSafe(text)
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed
  if (parsed !== undefined && parsed !== null) return { result: parsed }
  return { result: text }
}

export function buildGeminiRequest(descriptor, body) {
  const systemParts = []
  const contents = []
  const toolCallNames = new Map()
  const pushContent = (role, parts) => {
    if (!parts || parts.length === 0) return
    const last = contents[contents.length - 1]
    if (last && last.role === role) last.parts.push(...parts)
    else contents.push({ role, parts: [...parts] })
  }
  for (const message of Array.isArray(body.messages) ? body.messages : []) {
    if (!message || typeof message !== "object") continue
    const role = String(message.role || "user").toLowerCase()
    if (role === "system" || role === "developer") {
      const text = textFromContent(message.content)
      if (text) systemParts.push({ text })
      continue
    }
    if (role === "tool") {
      const id = String(message.tool_call_id || message.tool_use_id || "")
      const name = String(toolCallNames.get(id) || message.name || "tool")
      const parts = [
        {
          functionResponse: {
            name,
            response: geminiFunctionResponse(message.content),
          },
        },
      ]
      pushContent("user", parts)
      continue
    }
    if (role === "assistant") {
      const parts = geminiTextParts(message.content)
      for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
        const fn = call?.function || {}
        const name = String(fn.name || call?.name || "tool")
        if (call?.id) toolCallNames.set(String(call.id), name)
        parts.push({
          functionCall: {
            name,
            args: normalizeObjectInput(fn.arguments ?? call?.arguments),
          },
        })
      }
      pushContent("model", parts)
      continue
    }
    pushContent("user", geminiTextParts(message.content))
  }

  const payload = { contents }
  if (systemParts.length > 0) payload.systemInstruction = { parts: systemParts }
  const generationConfig = {}
  const maxCandidate = Number(body.max_completion_tokens ?? body.max_tokens)
  if (Number.isFinite(maxCandidate) && maxCandidate > 0) generationConfig.maxOutputTokens = Math.round(maxCandidate)
  if (body.temperature !== undefined) generationConfig.temperature = body.temperature
  if (body.top_p !== undefined) generationConfig.topP = body.top_p
  if (body.top_k !== undefined) generationConfig.topK = body.top_k
  if (body.stop !== undefined) {
    generationConfig.stopSequences = Array.isArray(body.stop) ? body.stop : [body.stop]
  }
  if (Object.keys(generationConfig).length > 0) payload.generationConfig = generationConfig

  if (Array.isArray(body.tools) && body.tools.length > 0) {
    const declarations = body.tools
      .filter((tool) => tool?.type === "function" && tool.function?.name)
      .map((tool) => ({
        name: tool.function.name,
        ...(typeof tool.function.description === "string" && tool.function.description
          ? { description: tool.function.description }
          : {}),
        parameters: cleanGeminiSchema(
          tool.function.parameters && typeof tool.function.parameters === "object"
            ? tool.function.parameters
            : { type: "object", properties: {} },
        ),
      }))
    if (declarations.length > 0) payload.tools = [{ functionDeclarations: declarations }]
    if (body.tool_choice !== undefined && declarations.length > 0) {
      let mode = "AUTO"
      let allowedFunctionNames
      if (typeof body.tool_choice === "string") {
        if (body.tool_choice === "none") mode = "NONE"
        else if (body.tool_choice === "required") mode = "ANY"
      } else if (body.tool_choice && typeof body.tool_choice === "object") {
        const name = body.tool_choice.function?.name || body.tool_choice.name
        if (body.tool_choice.type === "function" && name) {
          mode = "ANY"
          allowedFunctionNames = [String(name)]
        } else if (body.tool_choice.type === "tool" && name) {
          mode = "ANY"
          allowedFunctionNames = [String(name)]
        } else if (body.tool_choice.type === "none") {
          mode = "NONE"
        } else if (body.tool_choice.type === "any" || body.tool_choice.type === "required") {
          mode = "ANY"
        }
      }
      payload.toolConfig = {
        functionCallingConfig: {
          mode,
          ...(allowedFunctionNames ? { allowedFunctionNames } : {}),
        },
      }
    }
  }

  const headers = mergeHeaderMaps(descriptor.headers, {
    "content-type": "application/json",
    accept: isStream(body) ? "text/event-stream" : "application/json",
    "user-agent": "atool-opencode-gateway/0.5.7",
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
function withOpenCodeSession(descriptor, request, sessionId) {
  const openCode = descriptor.providerId === "opencode-go" || descriptor.providerId === "opencode"
  if (openCode && !getHeader(request.headers, "x-opencode-session")) {
    setHeader(request.headers, "x-opencode-session", sessionId)
  }
  return request
}

export function buildOpenAIChatRequest(descriptor, body) {
  const url = normalizeOpenAIBase(descriptor.baseURL)
  const headers = mergeHeaderMaps(descriptor.headers, {
    "content-type": "application/json",
    accept: isStream(body) ? "text/event-stream" : "application/json",
    "user-agent": "atool-opencode-gateway/0.5.7",
  })
  applyAuthHeaders(headers, descriptor)
  const merged = {
    ...(descriptor.body && typeof descriptor.body === "object" ? descriptor.body : {}),
    ...(body && typeof body === "object" ? body : {}),
  }
  merged.model = descriptor.upstreamId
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

export function sendJson(res, status, payload) {
  if (res.writableEnded || res.destroyed) return
  if (!res.headersSent) res.writeHead(status, { "content-type": "application/json; charset=utf-8" })
  res.end(JSON.stringify(payload))
}

export function writeChunk(res, payload) {
  if (res.writableEnded || res.destroyed) return false
  return res.write(`data: ${typeof payload === "string" ? payload : JSON.stringify(payload)}\n\n`)
}

async function writeWithBackpressure(res, chunk) {
  if (res.writableEnded || res.destroyed) return false
  if (res.write(chunk)) return true
  await new Promise((resolve) => {
    const done = () => {
      res.off("drain", done)
      res.off("close", done)
      res.off("error", done)
      resolve()
    }
    res.once("drain", done)
    res.once("close", done)
    res.once("error", done)
  })
  return !res.writableEnded && !res.destroyed
}

function upstreamErrorMessage(text, protocol) {
  const parsed = parseJsonSafe(text)
  if (protocol === "anthropic-messages") {
    const message = parsed?.error?.message || parsed?.message
    if (typeof message === "string" && message) return message
  }
  if (protocol === "google-gemini") {
    const message = parsed?.error?.message || parsed?.message
    if (typeof message === "string" && message) return message
  }
  const openaiMessage = parsed?.error?.message || parsed?.message
  if (typeof openaiMessage === "string" && openaiMessage) return openaiMessage
  return String(text || "").slice(0, 1000) || "Upstream provider returned an error"
}

function mapAnthropicStopReason(reason, hasToolCalls) {
  if (hasToolCalls) return "tool_calls"
  switch (reason) {
    case "max_tokens":
      return "length"
    case "refusal":
      return "content_filter"
    case "tool_use":
      return "tool_calls"
    case "end_turn":
    case "stop_sequence":
    case "pause_turn":
    default:
      return "stop"
  }
}

function mapGeminiFinishReason(reason, hasToolCalls) {
  if (hasToolCalls) return "tool_calls"
  switch (String(reason || "").toUpperCase()) {
    case "MAX_TOKENS":
      return "length"
    case "SAFETY":
    case "RECITATION":
    case "BLOCKLIST":
    case "PROHIBITED_CONTENT":
    case "SPII":
    case "IMAGE_SAFETY":
      return "content_filter"
    case "STOP":
    case "":
    default:
      return "stop"
  }
}

function anthropicUsage(usage) {
  const input =
    Number(usage?.input_tokens || 0) +
    Number(usage?.cache_creation_input_tokens || 0) +
    Number(usage?.cache_read_input_tokens || 0)
  const output = Number(usage?.output_tokens || 0)
  return {
    prompt_tokens: input,
    completion_tokens: output,
    total_tokens: input + output,
  }
}

function geminiUsage(usage) {
  const prompt = Number(usage?.promptTokenCount || 0)
  const candidates = Number(usage?.candidatesTokenCount || 0)
  const thoughts = Number(usage?.thoughtsTokenCount || 0)
  const total = Number(usage?.totalTokenCount || prompt + candidates + thoughts)
  return {
    prompt_tokens: prompt,
    completion_tokens: Math.max(0, total - prompt),
    total_tokens: total,
  }
}

function convertAnthropicResponse(payload, requestedModel) {
  const blocks = Array.isArray(payload?.content) ? payload.content : []
  let text = ""
  let reasoning = ""
  const toolCalls = []
  for (const block of blocks) {
    if (!block || typeof block !== "object") continue
    if (block.type === "text" && typeof block.text === "string") text += block.text
    else if (block.type === "thinking" && typeof block.thinking === "string") reasoning += block.thinking
    else if (block.type === "tool_use") {
      toolCalls.push({
        id: String(block.id || randomCallId("call_")),
        type: "function",
        function: {
          name: String(block.name || "tool"),
          arguments: JSON.stringify(block.input ?? {}),
        },
      })
    }
  }
  const message = {
    role: "assistant",
    content: text.length > 0 ? text : toolCalls.length > 0 ? null : "",
  }
  if (reasoning) message.reasoning_content = reasoning
  if (toolCalls.length > 0) message.tool_calls = toolCalls
  return {
    id: String(payload?.id || `chatcmpl-${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`),
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: requestedModel,
    choices: [
      {
        index: 0,
        message,
        finish_reason: mapAnthropicStopReason(payload?.stop_reason, toolCalls.length > 0),
      },
    ],
    usage: anthropicUsage(payload?.usage),
  }
}

async function relayAnthropicStream({ upstream, requestedModel, res, controller, debug }) {
  let streamStarted = false
  const startStream = () => {
    if (streamStarted) return
    streamStarted = true
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    })
  }
  let id = `chatcmpl-${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`
  const created = Math.floor(Date.now() / 1000)
  let started = false
  let finished = false
  let stopReason = null
  let sawToolCall = false
  let nextToolIndex = 0
  const toolsByBlock = new Map()
  const usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
  const sendDelta = (delta, finishReason = null, extra = {}) => {
    startStream()
    writeChunk(res, {
      id,
      object: "chat.completion.chunk",
      created,
      model: requestedModel,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...extra,
    })
  }
  const ensureStarted = () => {
    if (started) return
    started = true
    sendDelta({ role: "assistant", content: "" })
  }
  const finalize = () => {
    if (finished) return
    finished = true
    ensureStarted()
    const finishReason = mapAnthropicStopReason(stopReason, sawToolCall)
    const usagePayload = {
      prompt_tokens: usage.prompt_tokens,
      completion_tokens: usage.completion_tokens,
      total_tokens: usage.prompt_tokens + usage.completion_tokens,
    }
    writeChunk(res, {
      id,
      object: "chat.completion.chunk",
      created,
      model: requestedModel,
      choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
      usage: usagePayload,
    })
    writeChunk(res, "[DONE]")
    if (!res.writableEnded) res.end()
  }
  try {
    for await (const frame of readSseFrames(upstream.body)) {
      if (res.writableEnded || res.destroyed) break
      const data = frame.data.trim()
      if (!data || data === "[DONE]") continue
      const event = parseJsonSafe(data)
      debug?.("anthropic sse", { type: event?.type || frame.event })
      if (!event || typeof event !== "object") continue
      const type = event.type || frame.event
      if (type === "message_start") {
        if (typeof event.message?.id === "string" && event.message.id) id = event.message.id
        const inputUsage = anthropicUsage(event.message?.usage)
        usage.prompt_tokens = Math.max(usage.prompt_tokens, inputUsage.prompt_tokens)
        if (inputUsage.completion_tokens > 0) usage.completion_tokens = inputUsage.completion_tokens
        ensureStarted()
      } else if (type === "content_block_start") {
        ensureStarted()
        const contentBlock = event.content_block || {}
        if (contentBlock.type === "tool_use") {
          const toolIndex = nextToolIndex++
          const blockIndex = Number(event.index || 0)
          const callId = String(contentBlock.id || randomCallId("call_"))
          toolsByBlock.set(blockIndex, { index: toolIndex, id: callId })
          sawToolCall = true
          sendDelta({
            tool_calls: [
              {
                index: toolIndex,
                id: callId,
                type: "function",
                function: { name: String(contentBlock.name || "tool"), arguments: "" },
              },
            ],
          })
        }
      } else if (type === "content_block_delta") {
        const delta = event.delta || {}
        if (delta.type === "text_delta" && typeof delta.text === "string") {
          ensureStarted()
          if (delta.text) sendDelta({ content: delta.text })
        } else if (delta.type === "input_json_delta") {
          const blockIndex = Number(event.index || 0)
          const tool = toolsByBlock.get(blockIndex)
          if (tool && typeof delta.partial_json === "string") {
            sendDelta({
              tool_calls: [{ index: tool.index, function: { arguments: delta.partial_json } }],
            })
          }
        } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
          ensureStarted()
          if (delta.thinking) sendDelta({ reasoning_content: delta.thinking })
        }
      } else if (type === "message_delta") {
        if (event.delta?.stop_reason) stopReason = event.delta.stop_reason
        if (event.usage && typeof event.usage === "object") {
          const input =
            Number(event.usage.input_tokens || 0) +
            Number(event.usage.cache_creation_input_tokens || 0) +
            Number(event.usage.cache_read_input_tokens || 0)
          const output = Number(event.usage.output_tokens || 0)
          if (input > 0) usage.prompt_tokens = Math.max(usage.prompt_tokens, input)
          if (output > 0) usage.completion_tokens = output
        }
      } else if (type === "message_stop") {
        finalize()
      } else if (type === "error") {
        const message = event.error?.message || event.message || "Anthropic stream error"
        startStream()
        writeChunk(res, { error: { message: String(message), type: "upstream_error" } })
        writeChunk(res, "[DONE]")
        if (!res.writableEnded) res.end()
        finished = true
        break
      }
    }
    finalize()
  } catch (error) {
    if (controller?.signal?.aborted) return
    debug?.("anthropic stream error", error instanceof Error ? error.message : String(error))
    if (!res.writableEnded) {
      if (!res.headersSent) {
        sendJson(res, 502, { error: { message: `Anthropic stream ended unexpectedly: ${error instanceof Error ? error.message : String(error)}`, type: "upstream_error" } })
      } else {
        writeChunk(res, { error: { message: error instanceof Error ? error.message : String(error), type: "upstream_error" } })
        writeChunk(res, "[DONE]")
        res.end()
      }
    }
  }
}

function convertGeminiResponse(payload, requestedModel) {
  const candidate = Array.isArray(payload?.candidates) ? payload.candidates[0] : undefined
  const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : []
  let text = ""
  let reasoning = ""
  const toolCalls = []
  for (const part of parts) {
    if (!part || typeof part !== "object") continue
    if (typeof part.text === "string") {
      if (part.thought === true) reasoning += part.text
      else text += part.text
    }
    if (part.functionCall) {
      toolCalls.push({
        id: randomCallId("call_"),
        type: "function",
        function: {
          name: String(part.functionCall.name || "tool"),
          arguments: JSON.stringify(part.functionCall.args ?? {}),
        },
      })
    }
  }
  const message = {
    role: "assistant",
    content: text.length > 0 ? text : toolCalls.length > 0 ? null : "",
  }
  if (reasoning) message.reasoning_content = reasoning
  if (toolCalls.length > 0) message.tool_calls = toolCalls
  return {
    id: `chatcmpl-${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: requestedModel,
    choices: [
      {
        index: 0,
        message,
        finish_reason: mapGeminiFinishReason(candidate?.finishReason, toolCalls.length > 0),
      },
    ],
    usage: geminiUsage(payload?.usageMetadata),
  }
}

async function relayGeminiStream({ upstream, requestedModel, res, controller, debug }) {
  let streamStarted = false
  const startStream = () => {
    if (streamStarted) return
    streamStarted = true
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    })
  }
  const id = `chatcmpl-${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`
  const created = Math.floor(Date.now() / 1000)
  let started = false
  let finished = false
  let finishReasonRaw = ""
  let sawToolCall = false
  let nextToolIndex = 0
  let usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
  const sendDelta = (delta, finishReason = null, extra = {}) => {
    startStream()
    writeChunk(res, {
      id,
      object: "chat.completion.chunk",
      created,
      model: requestedModel,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...extra,
    })
  }
  const ensureStarted = () => {
    if (started) return
    started = true
    sendDelta({ role: "assistant", content: "" })
  }
  const finalize = () => {
    if (finished) return
    finished = true
    ensureStarted()
    writeChunk(res, {
      id,
      object: "chat.completion.chunk",
      created,
      model: requestedModel,
      choices: [
        {
          index: 0,
          delta: {},
          finish_reason: mapGeminiFinishReason(finishReasonRaw, sawToolCall),
        },
      ],
      usage,
    })
    writeChunk(res, "[DONE]")
    if (!res.writableEnded) res.end()
  }
  try {
    for await (const frame of readSseFrames(upstream.body)) {
      if (res.writableEnded || res.destroyed) break
      const data = frame.data.trim()
      if (!data || data === "[DONE]") continue
      const event = parseJsonSafe(data)
      if (!event || typeof event !== "object") continue
      if (event.error) {
        const message = event.error.message || "Gemini stream error"
        startStream()
        writeChunk(res, { error: { message: String(message), type: "upstream_error" } })
        writeChunk(res, "[DONE]")
        if (!res.writableEnded) res.end()
        finished = true
        break
      }
      if (event.usageMetadata) usage = geminiUsage(event.usageMetadata)
      const candidate = Array.isArray(event.candidates) ? event.candidates[0] : undefined
      if (candidate?.finishReason) finishReasonRaw = candidate.finishReason
      const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : []
      for (const part of parts) {
        if (!part || typeof part !== "object") continue
        if (typeof part.text === "string" && part.text) {
          ensureStarted()
          if (part.thought === true) sendDelta({ reasoning_content: part.text })
          else sendDelta({ content: part.text })
        }
        if (part.functionCall) {
          ensureStarted()
          sawToolCall = true
          const toolIndex = nextToolIndex++
          sendDelta({
            tool_calls: [
              {
                index: toolIndex,
                id: randomCallId("call_"),
                type: "function",
                function: {
                  name: String(part.functionCall.name || "tool"),
                  arguments: JSON.stringify(part.functionCall.args ?? {}),
                },
              },
            ],
          })
        }
      }
    }
    finalize()
  } catch (error) {
    if (controller?.signal?.aborted) return
    debug?.("gemini stream error", error instanceof Error ? error.message : String(error))
    if (!res.writableEnded) {
      if (!res.headersSent) {
        sendJson(res, 502, { error: { message: `Gemini stream ended unexpectedly: ${error instanceof Error ? error.message : String(error)}`, type: "upstream_error" } })
      } else {
        writeChunk(res, { error: { message: error instanceof Error ? error.message : String(error), type: "upstream_error" } })
        writeChunk(res, "[DONE]")
        res.end()
      }
    }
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
      res.writeHead(upstream.status, { "content-type": contentType })
      res.end(text)
      return
    }
    sendJson(res, upstream.status, {
      error: {
        message: upstreamErrorMessage(text, descriptor.protocol),
        type: "upstream_error",
      },
    })
    return
  }

  if (descriptor.protocol === "anthropic-messages") {
    if (isStream(requestBody)) {
      await relayAnthropicStream({ upstream, requestedModel: descriptor.id, res, controller, debug })
      return
    }
    const payload = await upstream.json().catch(() => undefined)
    if (!payload) {
      sendJson(res, 502, { error: { message: "Anthropic provider returned an invalid JSON response", type: "upstream_error" } })
      return
    }
    sendJson(res, 200, convertAnthropicResponse(payload, descriptor.id))
    return
  }

  if (descriptor.protocol === "google-gemini") {
    if (isStream(requestBody)) {
      await relayGeminiStream({ upstream, requestedModel: descriptor.id, res, controller, debug })
      return
    }
    const payload = await upstream.json().catch(() => undefined)
    if (!payload) {
      sendJson(res, 502, { error: { message: "Gemini provider returned an invalid JSON response", type: "upstream_error" } })
      return
    }
    sendJson(res, 200, convertGeminiResponse(payload, descriptor.id))
    return
  }

  const contentType = upstream.headers.get("content-type") || "application/json"
  res.writeHead(upstream.status, {
    "content-type": contentType,
    "cache-control": isStream(requestBody) ? "no-cache, no-transform" : "no-store",
  })
  if (!upstream.body) {
    res.end()
    return
  }
  const reader = upstream.body.getReader()
  try {
    while (true) {
      if (res.writableEnded || res.destroyed) break
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      if (!(await writeWithBackpressure(res, value))) break
    }
  } catch (error) {
    if (!controller?.signal?.aborted) {
      debug?.("stream relay ended", error instanceof Error ? error.message : String(error))
    }
  } finally {
    try {
      await reader.cancel()
    } catch {}
    if (!res.writableEnded) res.end()
  }
}
