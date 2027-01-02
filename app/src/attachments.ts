// Makes the files attached in OpenCode readable by Antigravity, in Direct and ACP.
import { attachmentAsText } from "../scripts/content-parts.mjs"
import { resolveModelMeta, type AntigravityModelMeta } from "./model-meta.ts"

// ---------------------------------------------------------------------------
// Audio and video through OpenCode
// ---------------------------------------------------------------------------

/**
 * OpenCode replaces audio and video with an error for every `aisdk:` provider,
 * whatever the model accepts. Under this type it passes them on untouched, and
 * the language model restores the real type before sending anything.
 */
const CARRIED_TYPE = "application/vnd.atool."

function carriedType(mime: unknown): string | undefined {
  const match = /^(audio|video)\/([\w.+-]+)/i.exec(String(mime ?? "").trim())
  return match ? `${CARRIED_TYPE}${match[1]}.${match[2]}`.toLowerCase() : undefined
}

export function originalMediaType(mime: unknown): string {
  const type = String(mime ?? "").split(";")[0].trim().toLowerCase()
  return type.startsWith(CARRIED_TYPE) ? type.slice(CARRIED_TYPE.length).replace(".", "/") : type
}

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

/** The same attachment with another type. OpenCode only accepts instances of its own asset class here. */
function retyped(part: any, mediaType: string): any {
  // ATool's gateway writes plain addresses with the type next to them.
  if (!isRecord(part.media)) return { ...part, mediaType }
  const { source, info, native, constructor: Asset } = part.media as any
  return { ...part, media: new Asset({ source: { ...source, mediaType }, info, native }) }
}

/** Carries the audio and video of a `context` event past OpenCode when the model accepts them. */
export function carryMedia(event: any, inputs: readonly string[]): void {
  if (!Array.isArray(event?.messages)) return
  const carry = (mime: unknown) => {
    const type = carriedType(mime)
    return type && inputs.includes(type.slice(CARRIED_TYPE.length).split(".")[0]) ? type : undefined
  }
  const convert = (part: any): any => {
    if (!isRecord(part)) return part
    if (part.type === "media") {
      const source = part.media?.source
      const mediaType = carry(part.mediaType ?? source?.mediaType ?? part.media?.mediaType)
      return mediaType ? retyped(part, mediaType) : part
    }
    if (part.type === "tool-result" && part.result?.type === "content" && Array.isArray(part.result.value)) {
      const value = part.result.value.map((item: any) => {
        const mime = item?.type === "file" ? carry(item.mime) : undefined
        if (!mime) return item
        return { ...item, mime, uri: String(item.uri ?? "").replace(/^data:[^;,]*/i, `data:${mime}`) }
      })
      return value.some((item: any, index: number) => item !== part.result.value[index])
        ? { ...part, result: { ...part.result, value } }
        : part
    }
    return part
  }
  event.messages.forEach((message: any, index: number) => {
    if (!Array.isArray(message?.content)) return
    const content = message.content.map(convert)
    if (content.some((part: any, at: number) => part !== message.content[at])) {
      event.messages[index] = { ...message, content }
    }
  })
}

// ---------------------------------------------------------------------------
// Files as each model can read them
// ---------------------------------------------------------------------------

const CLAUDE_IMAGES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"])
const SIGNATURES: readonly (readonly [RegExp, string])[] = [
  [/^\x89PNG/, "image/png"],
  [/^\xff\xd8\xff/, "image/jpeg"],
  [/^GIF8/, "image/gif"],
  [/^RIFF....WEBP/s, "image/webp"],
  [/^RIFF....WAVE/s, "audio/wav"],
  [/^RIFF....AVI /s, "video/x-msvideo"],
  [/^%PDF/, "application/pdf"],
  [/^(ID3|\xff[\xfb\xf3\xf2])/, "audio/mpeg"],
  [/^OggS/, "audio/ogg"],
  [/^fLaC/, "audio/flac"],
  [/^....ftypM4A/s, "audio/mp4"],
  [/^....ftypqt/s, "video/quicktime"],
  [/^....ftyp(hei|mif1)/s, "image/heic"],
  [/^....ftypavif/s, "image/avif"],
  [/^....ftyp/s, "video/mp4"],
  [/^\x1aE\xdf\xa3/, "video/webm"],
]

/** The file as UTF-8 text, or undefined when it is binary. */
function textContent(data: string, declaredText: boolean): string | undefined {
  // Text is recognized in the first bytes so large videos are not decoded.
  const head = Buffer.from(data.slice(0, 16_384), "base64")
  const utf16 = head[0] === 0xff && head[1] === 0xfe ? "utf-16le" : head[0] === 0xfe && head[1] === 0xff ? "utf-16be" : ""
  const decode = (bytes: Buffer, encoding: string, stream = false) =>
    new TextDecoder(encoding, { fatal: encoding === "utf-8" }).decode(bytes, { stream })
  const encodings = utf16 ? [utf16] : declaredText ? ["utf-8", "windows-1252"] : ["utf-8"]
  for (const encoding of encodings) {
    try {
      if (/[\x00-\x08\x0e-\x1a]/.test(decode(head, encoding, true))) return undefined
      return decode(Buffer.from(data, "base64"), encoding)
    } catch {}
  }
  return undefined
}

export type ReadableAttachment =
  | { readonly text: string; readonly content?: string }
  | { readonly mime: string; readonly data: string }

/**
 * Decides how a file reaches the model: with its real type, as text, or as a
 * visible note when Antigravity would reject it. One unsupported file makes
 * Antigravity refuse the whole conversation, on every later turn too.
 */
export function readableAttachment(
  file: { readonly mime: unknown; readonly data: string; readonly name?: string },
  model: Pick<AntigravityModelMeta, "family" | "inputModalities">,
): ReadableAttachment {
  const declared = originalMediaType(file.mime)
  const name = file.name ?? ""
  const signature = Buffer.from(file.data.slice(0, 32), "base64").toString("latin1")
  const found = SIGNATURES.find(([pattern]) => pattern.test(signature))?.[1]
  const known = /^(image|audio|video)\/|^application\/pdf$/.test(declared)
  // Code and data files often come with an unknown or wrong type: `.ts` is registered as video/mp2t.
  if (!found && (!known || declared === "image/svg+xml" || declared === "video/mp2t")) {
    const content = textContent(file.data, declared.startsWith("text/"))
    if (content !== undefined) {
      const data = Buffer.from(content, "utf8").toString("base64")
      return { text: attachmentAsText({ kind: "file", mime: "text/plain", name, data }), content }
    }
  }
  const mime = known ? declared : (found ?? declared)
  const kind = mime === "application/pdf" ? "pdf" : mime.split("/")[0]
  // Antigravity takes Office files without an error but never shows them to the model, so they get the note too.
  const accepted =
    model.inputModalities.includes(kind) &&
    (kind !== "image" || (model.family === "claude" ? CLAUDE_IMAGES.has(mime) : mime !== "image/svg+xml"))
  if (accepted) return { mime, data: file.data }
  return { text: attachmentAsText({ kind: ["image", "audio", "video", "pdf"].includes(kind) ? kind : "file", mime: mime || "unknown type", name }) }
}

function base64Of(source: any): string | undefined {
  const { data } = source
  if (typeof data === "string") return /^data:/i.test(data) ? data.slice(data.indexOf(",") + 1) : data
  if (data instanceof Uint8Array) return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64")
  return undefined
}

/** Applies `readableAttachment` to every file of a Direct request, including the history. */
export function readableDirectRequest(request: any, model: Pick<AntigravityModelMeta, "family" | "inputModalities">): any {
  for (const message of Array.isArray(request?.messages) ? request.messages : []) {
    if (!Array.isArray(message?.content)) continue
    message.content = message.content.map((part: any) => {
      if (part?.type === "media") {
        const source = part.media?.source
        const data = isRecord(source) && source.type !== "url" ? base64Of(source) : undefined
        if (!data) return part
        const file = readableAttachment({ mime: source.mediaType, data, name: part.filename }, model)
        if ("text" in file) return { type: "text", text: file.text }
        return { ...part, media: { source: { type: "base64", data: file.data, mediaType: file.mime }, mediaType: file.mime } }
      }
      if (part?.type === "tool-result" && part.result?.type === "content" && Array.isArray(part.result.value)) {
        for (const [index, item] of part.result.value.entries()) {
          const match = item?.type === "file" ? /^data:([^;,]*)[^,]*;base64,/i.exec(String(item.uri ?? "")) : null
          if (!match) continue
          const file = readableAttachment({ mime: item.mime || match[1], data: item.uri.slice(match[0].length), name: item.name }, model)
          part.result.value[index] =
            "text" in file
              ? { type: "text", text: file.text }
              : { ...item, mime: file.mime, uri: `data:${file.mime};base64,${file.data}` }
        }
      }
      return part
    })
  }
  return request
}

/** What a model accepts. Without `modelInfo` it is read from the synced catalog. */
export function modelInputs(modelID: string): Pick<AntigravityModelMeta, "family" | "inputModalities"> {
  return resolveModelMeta(modelID)
}
