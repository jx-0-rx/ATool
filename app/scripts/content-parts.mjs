// One reader for every attachment shape the connected apps send (Chat Completions,
// Anthropic Messages and OpenAI Responses). Each backend converts the result to its
// own format; what a backend cannot take becomes visible text, never nothing.

const MIME_BY_EXTENSION = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  heic: "image/heic",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  flac: "audio/flac",
  m4a: "audio/mp4",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  html: "text/html",
  json: "application/json",
  xml: "application/xml",
}
const AUDIO_MIME = { mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", pcm16: "audio/pcm" }
const TEXT_APPLICATION = /^application\/(json|xml|yaml|x-yaml|toml|javascript|typescript|x-sh|sql|x-ndjson|[\w.-]+\+(json|xml))$/i
// Reasoning belongs to the model that wrote it, so other backends skip it on purpose.
const REASONING_TYPES = new Set(["thinking", "redacted_thinking", "reasoning", "signature"])

export const TOOL_ATTACHMENTS_TEXT = "Images returned by the tool calls above:"

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

export function parseDataUrl(url) {
  const text = String(url ?? "").trim()
  if (!/^data:/i.test(text)) return undefined
  const comma = text.indexOf(",")
  if (comma < 0) return undefined
  const [mime, ...options] = text.slice(5, comma).split(";")
  const payload = text.slice(comma + 1)
  if (options.some((option) => option.trim().toLowerCase() === "base64")) {
    return { mime: mime.trim().toLowerCase(), data: payload.replace(/\s+/g, "") }
  }
  try {
    return { mime: mime.trim().toLowerCase() || "text/plain", data: Buffer.from(decodeURIComponent(payload), "utf8").toString("base64") }
  } catch {
    return undefined
  }
}

function extensionOf(name) {
  return /\.([a-z0-9]+)$/i.exec(String(name || "").split(/[?#]/)[0])?.[1]?.toLowerCase() || ""
}

function kindOf(mime, fallback) {
  if (mime.startsWith("image/")) return "image"
  if (mime.startsWith("audio/")) return "audio"
  if (mime.startsWith("video/")) return "video"
  if (mime === "application/pdf") return "pdf"
  return fallback || "file"
}

/** Builds an attachment from a data URL, a web address or bare base64. */
function media(source, { mime = "", name = "", kind = "", fileId = "", ...extra } = {}) {
  const text = typeof source === "string" ? source.trim() : ""
  const inline = parseDataUrl(text)
  const url = !inline && /^(https?|gs|file):/i.test(text) ? text : ""
  const guessed = MIME_BY_EXTENSION[extensionOf(name) || extensionOf(url)] || ""
  let type = String(mime || inline?.mime || "").toLowerCase()
  if (!type || type === "application/octet-stream") type = guessed || type
  const result = {
    kind: kindOf(type, kind),
    mime: type || { image: "image/png", audio: "audio/wav", video: "video/mp4", pdf: "application/pdf" }[kind] || "application/octet-stream",
    name: String(name || ""),
    ...extra,
  }
  if (inline) result.data = inline.data
  else if (url) result.url = url
  else if (text && !/^data:/i.test(text)) result.data = text
  if (fileId) result.fileId = String(fileId)
  return result.data || result.url || result.fileId ? result : { kind: "unknown", type: kind || "file" }
}

function anthropicSource(part, kind) {
  const source = isObject(part.source) ? part.source : {}
  const name = part.title || part.filename || ""
  const more = { ...(typeof part.context === "string" && part.context ? { context: part.context } : {}) }
  if (source.type === "text") {
    return { kind: "file", mime: source.media_type || "text/plain", name, data: Buffer.from(String(source.data ?? ""), "utf8").toString("base64"), ...more }
  }
  if (source.type === "content") {
    const text = typeof source.content === "string" ? source.content : textOf(source.content)
    return { kind: "file", mime: "text/plain", name, data: Buffer.from(text, "utf8").toString("base64"), ...more }
  }
  if (source.type === "file") return media("", { kind, name, fileId: source.file_id, ...more })
  return media(source.type === "url" ? source.url : source.data, { mime: source.media_type, kind, name, ...more })
}

/**
 * Normalizes one content part to `{ kind: "text", text }`, an attachment
 * (`image`, `pdf`, `audio`, `video` or `file`, with `data`, `url` or `fileId`),
 * `{ kind: "unknown", type }`, or undefined when there is nothing to send.
 */
export function readPart(part) {
  if (typeof part === "string") return part ? { kind: "text", text: part } : undefined
  if (!isObject(part)) return undefined
  const type = String(part.type ?? "")
  if (REASONING_TYPES.has(type)) return undefined
  if (type === "refusal") return part.refusal ? { kind: "text", text: String(part.refusal) } : undefined
  if (typeof part.text === "string" && !isObject(part.source)) return part.text ? { kind: "text", text: part.text } : undefined
  if (type === "text" || type === "input_text" || type === "output_text") return undefined

  if (type === "image_url" || type === "input_image") {
    const image = isObject(part.image_url) ? part.image_url : {}
    const url = typeof part.image_url === "string" ? part.image_url : image.url || part.url
    const detail = part.detail || image.detail
    return media(url, { kind: "image", fileId: part.file_id, ...(detail ? { detail } : {}) })
  }
  if (type === "image") return anthropicSource(part, "image")
  if (type === "document") return anthropicSource(part, "pdf")
  if (type === "file" || type === "input_file") {
    const file = isObject(part.file) ? part.file : part
    return media(file.file_data || file.file_url, { name: file.filename, fileId: file.file_id })
  }
  if (type === "input_audio") {
    const audio = isObject(part.input_audio) ? part.input_audio : part
    const format = String(audio.format || "wav").toLowerCase()
    return media(audio.data, { mime: AUDIO_MIME[format] || `audio/${format}`, kind: "audio" })
  }
  if (type === "audio_url" || type === "video_url") {
    const kind = type.slice(0, 5)
    const value = part[type]
    return media(isObject(value) ? value.url : value, { kind })
  }
  // Search results and similar blocks carry their own readable content.
  if (Array.isArray(part.content) || typeof part.content === "string") {
    const text = [part.title, part.source, typeof part.content === "string" ? part.content : textOf(part.content)]
      .filter((item) => typeof item === "string" && item)
      .join("\n")
    if (text) return { kind: "text", text }
  }
  return { kind: "unknown", type: type || "part" }
}

/** Every readable part of a message, whatever format it came in. */
export function readParts(content) {
  if (typeof content === "string") return content ? [{ kind: "text", text: content }] : []
  if (Array.isArray(content)) return content.map(readPart).filter(Boolean)
  if (isObject(content)) return [content.type ? readPart(content) : { kind: "text", text: JSON.stringify(content) }].filter(Boolean)
  return []
}

export function textOf(content) {
  return readParts(content)
    .map((part) => (part.kind === "text" ? part.text : ""))
    .filter(Boolean)
    .join("\n")
}

/** The content of a text attachment, or undefined when it is not text. */
export function attachmentText(part) {
  if (!part.data || !(part.mime.startsWith("text/") || TEXT_APPLICATION.test(part.mime))) return undefined
  return Buffer.from(part.data, "base64").toString("utf8")
}

/** What the model reads when an attachment cannot be sent in its own format. */
export function attachmentAsText(part) {
  if (part.kind === "text") return part.text
  if (part.kind === "unknown") return `[Attachment omitted: content of type "${part.type}" is not supported here]`
  const text = attachmentText(part)
  const label = part.name || part.kind
  if (text !== undefined) return `<attachment name="${label.replace(/"/g, "'")}">\n${text}\n</attachment>`
  const accepted = { image: "images", pdf: "PDF files", audio: "audio", video: "video" }[part.kind] || "this kind of file"
  const where = part.url ? ` It is available at ${part.url}` : ""
  return `[Attachment omitted: ${label} (${part.mime}). This model does not accept ${accepted}.${where}]`
}

export function toDataUrl(part) {
  return part.data ? `data:${part.mime};base64,${part.data}` : part.url || ""
}

/** Back to a Chat Completions part, the format used between ATool's routes. */
export function toChatPart(part) {
  if (part.kind === "text") return { type: "text", text: part.text }
  const text = attachmentText(part)
  if (part.kind === "unknown" || text !== undefined) return { type: "text", text: attachmentAsText(part) }
  if (part.kind === "image" && !part.fileId) {
    return { type: "image_url", image_url: { url: toDataUrl(part), ...(part.detail ? { detail: part.detail } : {}) } }
  }
  if (part.kind === "audio" && part.data) {
    const format = { "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/x-wav": "wav" }[part.mime] || part.mime.slice(6)
    return { type: "input_audio", input_audio: { data: part.data, format } }
  }
  if (part.kind === "video") return { type: "video_url", video_url: { url: toDataUrl(part) } }
  return {
    type: "file",
    file: {
      filename: part.name || (part.kind === "pdf" ? "document.pdf" : "file"),
      ...(part.data ? { file_data: toDataUrl(part) } : part.url ? { file_url: part.url } : { file_id: part.fileId }),
    },
  }
}

/** Joins plain text parts so simple messages stay simple strings. */
export function chatContent(parts) {
  const list = parts.map(toChatPart)
  return list.every((part) => part.type === "text") ? list.map((part) => part.text).join("\n") : list
}

/** The JSON Schema a caller asked the answer to follow. */
export function requestedSchema(format) {
  if (format?.type === "json_schema" && isObject(format.json_schema?.schema)) return format.json_schema.schema
  return undefined
}

/** Instruction for backends that cannot enforce a response format themselves. */
export function responseFormatNote(format) {
  const schema = requestedSchema(format)
  if (schema) {
    return `Answer only with a JSON value that follows this JSON Schema, without Markdown fences or any other text:\n${JSON.stringify(schema)}`
  }
  return format?.type === "json_object" ? "Answer only with a valid JSON object, without Markdown fences or any other text." : ""
}

/** Reasoning text under any of the names compatible providers use. */
export function reasoningOf(message) {
  for (const name of ["reasoning_content", "reasoning", "reasoning_text"]) {
    if (typeof message?.[name] === "string" && message[name]) return message[name]
  }
  return ""
}

/** Waits for a slow client instead of storing the whole answer in memory. */
export async function drained(res) {
  if (!res.writableNeedDrain || res.writableEnded || res.destroyed) return
  await new Promise((resolve) => {
    const done = () => {
      for (const event of ["drain", "close", "error"]) res.off(event, done)
      resolve()
    }
    for (const event of ["drain", "close", "error"]) res.once(event, done)
  })
}

/**
 * Which call a streamed tool delta belongs to. Some providers leave out `index`,
 * and then a new id means a new call.
 */
export function toolCallKey(delta, calls) {
  if (Number.isInteger(delta?.index)) return delta.index
  const keys = [...calls.keys()]
  if (delta?.id) {
    const known = keys.find((key) => calls.get(key).id === delta.id)
    return known ?? keys.length
  }
  return keys.at(-1) ?? 0
}
