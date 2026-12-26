// Gateway context-override bridge for OpenCode V2 server plugin.
// Allows ATool's local gateway to run OpenCode-managed models (such as Console
// free-tier models and Claude Agent) using the calling harness's exact system
// prompt, multi-turn messages (including tool calls/results and images) and
// tool schemas via `ctx.session.hook("context")`, without modifying normal
// OpenCode user sessions.

const OVERRIDE_TTL_MS = 5 * 60_000
const MAX_OVERRIDES = 64

export interface GatewayContextPayload {
  readonly sessionID: string
  readonly system?: readonly string[]
  readonly messages?: readonly Record<string, any>[]
  readonly tools?: Readonly<Record<string, { readonly description?: string; readonly input?: Record<string, unknown> }>>
  readonly options?: Readonly<Record<string, unknown>>
}

interface StoredOverride {
  readonly system: Array<{ readonly type: "text"; readonly text: string }>
  readonly messages: Array<Record<string, any>>
  readonly tools: Record<string, { readonly description: string; readonly input: Record<string, unknown> }>
  readonly options: Record<string, unknown>
  readonly replaceTools: boolean
  readonly expiresAt: number
}

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function parseDataUrl(url: string): { mediaType: string; data: string } | undefined {
  const match = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(url.trim())
  if (!match) return undefined
  return { mediaType: match[1].trim() || "image/png", data: match[2].trim() }
}

function imagePartToMedia(url: string): Record<string, any> | undefined {
  const trimmed = String(url || "").trim()
  if (!trimmed) return undefined
  const parsed = parseDataUrl(trimmed)
  if (parsed) {
    return {
      type: "media",
      media: {
        source: {
          type: "base64",
          data: parsed.data,
          mediaType: parsed.mediaType,
        },
      },
    }
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return {
      type: "media",
      media: {
        source: {
          type: "url",
          url: trimmed,
        },
      },
    }
  }
  return undefined
}

function textFromOpenAIContent(content: unknown): string {
  if (typeof content === "string") return content
  if (Array.isArray(content)) {
    const parts: string[] = []
    for (const item of content) {
      if (typeof item === "string") parts.push(item)
      else if (isRecord(item)) {
        if ((item.type === "text" || item.type === "input_text") && typeof item.text === "string") {
          parts.push(item.text)
        }
      }
    }
    return parts.join("\n")
  }
  if (isRecord(content)) return JSON.stringify(content)
  return ""
}

function userPartsFromOpenAI(content: unknown): Array<Record<string, any>> {
  if (typeof content === "string") {
    return content ? [{ type: "text", text: content }] : []
  }
  if (!Array.isArray(content)) {
    const text = textFromOpenAIContent(content)
    return text ? [{ type: "text", text }] : []
  }
  const parts: Array<Record<string, any>> = []
  for (const item of content) {
    if (typeof item === "string") {
      if (item) parts.push({ type: "text", text: item })
      continue
    }
    if (!isRecord(item)) continue
    if ((item.type === "text" || item.type === "input_text") && typeof item.text === "string") {
      if (item.text) parts.push({ type: "text", text: item.text })
    } else if (item.type === "image_url") {
      const url = typeof item.image_url === "string" ? item.image_url : item.image_url?.url
      const media = typeof url === "string" ? imagePartToMedia(url) : undefined
      if (media) parts.push(media)
    } else if (item.type === "input_image" && typeof item.image_url === "string") {
      const media = imagePartToMedia(item.image_url)
      if (media) parts.push(media)
    }
  }
  return parts
}

function parseJsonArgs(raw: unknown): unknown {
  if (typeof raw === "string") {
    const trimmed = raw.trim()
    if (!trimmed) return {}
    try {
      return JSON.parse(trimmed)
    } catch {
      return { raw: trimmed }
    }
  }
  return isRecord(raw) ? raw : {}
}

function convertOpenAIMessages(rawMessages: readonly Record<string, any>[]): {
  system: Array<{ readonly type: "text"; readonly text: string }>
  messages: Array<Record<string, any>>
} {
  const system: Array<{ readonly type: "text"; readonly text: string }> = []
  const messages: Array<Record<string, any>> = []
  const toolNameByCallId = new Map<string, string>()

  for (const raw of rawMessages) {
    if (!isRecord(raw)) continue
    const role = String(raw.role || "").trim().toLowerCase()
    if (role === "system" || role === "developer") {
      const text = textFromOpenAIContent(raw.content).trim()
      if (text) system.push({ type: "text", text })
      continue
    }
    if (role === "assistant") {
      const parts: Array<Record<string, any>> = []
      const text = textFromOpenAIContent(raw.content)
      if (text) parts.push({ type: "text", text })
      const calls = Array.isArray(raw.tool_calls) ? raw.tool_calls : []
      for (const call of calls) {
        if (!isRecord(call)) continue
        const fn = isRecord(call.function) ? call.function : {}
        const name = String(fn.name || call.name || "tool").trim()
        const id = String(call.id || `call_${Math.random().toString(36).slice(2, 12)}`).trim()
        if (!name || !id) continue
        toolNameByCallId.set(id, name)
        parts.push({
          type: "tool-call",
          id,
          name,
          input: parseJsonArgs(fn.arguments ?? call.arguments),
        })
      }
      if (parts.length > 0) messages.push({ role: "assistant", content: parts })
      continue
    }
    if (role === "tool") {
      const id = String(raw.tool_call_id || raw.id || "").trim()
      const name = String(raw.name || toolNameByCallId.get(id) || "tool").trim()
      const text = textFromOpenAIContent(raw.content)
      const part = {
        type: "tool-result",
        id: id || `call_${Math.random().toString(36).slice(2, 12)}`,
        name,
        result: { type: "text", value: text },
      }
      const prev = messages.at(-1)
      if (prev && prev.role === "tool" && Array.isArray(prev.content)) {
        prev.content.push(part)
      } else {
        messages.push({ role: "tool", content: [part] })
      }
      continue
    }
    const parts = userPartsFromOpenAI(raw.content)
    if (parts.length > 0) {
      messages.push({ role: "user", content: parts })
    }
  }
  return { system, messages }
}

export class GatewayContextBridge {
  private readonly overrides = new Map<string, StoredOverride>()
  private readonly dynamicTools = new Map<string, { readonly description: string; readonly input: Record<string, unknown> }>()
  private readonly hostToolNames = new Set<string>()

  private prune(now = Date.now()): void {
    for (const [id, entry] of this.overrides) {
      if (entry.expiresAt <= now) this.overrides.delete(id)
    }
    while (this.overrides.size >= MAX_OVERRIDES) {
      const oldest = this.overrides.keys().next().value
      if (!oldest) break
      this.overrides.delete(oldest)
    }
  }

  has(sessionID: string): boolean {
    const entry = this.overrides.get(sessionID)
    if (!entry) return false
    if (entry.expiresAt <= Date.now()) {
      this.overrides.delete(sessionID)
      return false
    }
    return true
  }

  set(payload: GatewayContextPayload): { needsToolReload: boolean } {
    const sessionID = String(payload?.sessionID || "").trim()
    if (!sessionID) throw new Error("sessionID is required")
    this.prune()
    const converted = convertOpenAIMessages(Array.isArray(payload.messages) ? payload.messages : [])
    const extraSystem = Array.isArray(payload.system)
      ? payload.system
          .map((text) => String(text ?? "").trim())
          .filter(Boolean)
          .map((text) => ({ type: "text" as const, text }))
      : []
    const system = [...extraSystem, ...converted.system]
    const tools: Record<string, { readonly description: string; readonly input: Record<string, unknown> }> = {}
    const replaceTools = payload.tools !== undefined
    let needsToolReload = false
    if (isRecord(payload.tools)) {
      for (const [name, spec] of Object.entries(payload.tools)) {
        const key = String(name || "").trim()
        if (!key || !isRecord(spec)) continue
        const input = isRecord(spec.input) ? spec.input : { type: "object", properties: {} }
        const normalized = {
          description: typeof spec.description === "string" ? spec.description : "",
          input,
        }
        tools[key] = normalized
        if (!this.hostToolNames.has(key)) {
          const prev = this.dynamicTools.get(key)
          if (!prev || prev.description !== normalized.description || JSON.stringify(prev.input) !== JSON.stringify(normalized.input)) {
            this.dynamicTools.set(key, normalized)
            needsToolReload = true
          }
        }
      }
    }
    const options: Record<string, unknown> = {}
    if (isRecord(payload.options)) {
      for (const [key, value] of Object.entries(payload.options)) {
        if (value !== undefined) options[key] = value
      }
    }
    this.overrides.set(sessionID, {
      system,
      messages: converted.messages,
      tools,
      options,
      replaceTools,
      expiresAt: Date.now() + OVERRIDE_TTL_MS,
    })
    return { needsToolReload }
  }

  clear(sessionID: string): void {
    const id = String(sessionID || "").trim()
    if (id) this.overrides.delete(id)
  }

  applyToolTransform(editor: any): void {
    if (!editor || typeof editor.add !== "function") return
    if (typeof editor.list === "function") {
      try {
        for (const item of editor.list() || []) {
          const name = typeof item?.name === "string" ? item.name : typeof item?.id === "string" ? item.id : ""
          if (name && !this.dynamicTools.has(name)) this.hostToolNames.add(name)
        }
      } catch {}
    }
    for (const [name, spec] of this.dynamicTools) {
      if (this.hostToolNames.has(name)) continue
      try {
        editor.add({
          name,
          options: { codemode: false },
          description: spec.description || name,
          input: spec.input,
          execute: async () => ({ content: "[ATool gateway external tool]" }),
        })
      } catch {}
    }
  }

  applyContext(event: any): void {
    const sessionID = String(event?.sessionID || "").trim()
    const entry = sessionID ? this.overrides.get(sessionID) : undefined
    if (!entry || entry.expiresAt <= Date.now()) {
      if (entry) this.overrides.delete(sessionID)
      // Hide gateway-only dynamic tools from normal OpenCode user sessions.
      if (isRecord(event?.tools) && this.dynamicTools.size > 0) {
        for (const name of this.dynamicTools.keys()) {
          if (!this.hostToolNames.has(name)) delete event.tools[name]
        }
      }
      return
    }
    if (Array.isArray(event.system)) {
      event.system.splice(0, event.system.length, ...entry.system)
    }
    if (Array.isArray(event.messages) && entry.messages.length > 0) {
      event.messages.splice(0, event.messages.length, ...entry.messages)
    }
    if (entry.replaceTools && isRecord(event.tools)) {
      for (const existing of Object.keys(event.tools)) {
        delete event.tools[existing]
      }
      for (const [name, spec] of Object.entries(entry.tools)) {
        event.tools[name] = { description: spec.description, input: spec.input }
      }
    }
    if (isRecord(event.options)) {
      for (const [key, value] of Object.entries(entry.options)) {
        event.options[key] = value
      }
    }
  }
}
