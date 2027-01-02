// Gateway context-override bridge for OpenCode V2 server plugin.
// Allows ATool's local gateway to run OpenCode-managed models (such as Console
// free-tier models and Claude Agent) using the calling harness's exact system
// prompt, multi-turn messages (including tool calls/results and images) and
// tool schemas via `ctx.session.hook("context")`, without modifying normal
// OpenCode user sessions.

import { attachmentAsText, readParts, textOf } from "../scripts/content-parts.mjs"

const OVERRIDE_TTL_MS = 5 * 60_000
const MAX_OVERRIDES = 64
const MAX_DYNAMIC_TOOLS = 512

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

/** OpenCode media keeps any file type and lowers it to what each provider takes. */
function toMedia(part: any): Record<string, any> {
  const address = part.data ? `data:${part.mime};base64,${part.data}` : /^https?:/i.test(part.url || "") ? part.url : undefined
  const media = ["image", "pdf", "audio", "video"].includes(part.kind)
  if (!address || !media) return { type: "text", text: attachmentAsText(part) }
  return { type: "media", media: address, mediaType: part.mime, ...(part.name ? { filename: part.name } : {}) }
}

function partsFromOpenAI(content: unknown): Array<Record<string, any>> {
  return readParts(content).map((part: any) => (part.kind === "text" ? { type: "text", text: part.text } : toMedia(part)))
}

function toolResultFromOpenAI(raw: Record<string, any>): { type: string; value: unknown } {
  const parts = partsFromOpenAI(raw.content)
  const text = parts.filter((part) => part.type === "text").map((part) => part.text).join("\n")
  if (raw.is_error === true) return { type: "error", value: text }
  if (parts.every((part) => part.type === "text")) return { type: "text", value: text }
  return {
    type: "content",
    value: parts.map((part) => {
      if (part.type === "text") return part
      return { type: "file", uri: part.media, mime: part.mediaType, ...(part.filename ? { name: part.filename } : {}) }
    }),
  }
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
      const text = textOf(raw.content).trim()
      if (text) system.push({ type: "text", text })
      continue
    }
    if (role === "assistant") {
      const parts = partsFromOpenAI(raw.content)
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
      const part = {
        type: "tool-result",
        id: id || `call_${Math.random().toString(36).slice(2, 12)}`,
        name,
        result: toolResultFromOpenAI(raw),
      }
      const prev = messages.at(-1)
      if (prev && prev.role === "tool" && Array.isArray(prev.content)) {
        prev.content.push(part)
      } else {
        messages.push({ role: "tool", content: [part] })
      }
      continue
    }
    const parts = partsFromOpenAI(raw.content)
    if (parts.length > 0) {
      messages.push({ role: "user", content: parts })
    }
  }
  return { system, messages }
}

export class GatewayContextBridge {
  private readonly overrides = new Map<string, StoredOverride>()
  private readonly gatewaySessions = new Set<string>()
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

  /** Whether this session was ever registered by the ATool gateway (even after its context expired). */
  isGatewaySession(sessionID: string): boolean {
    const id = String(sessionID || "").trim()
    return Boolean(id) && this.gatewaySessions.has(id)
  }

  set(payload: GatewayContextPayload): { needsToolReload: boolean } {
    const sessionID = String(payload?.sessionID || "").trim()
    if (!sessionID) throw new Error("sessionID is required")
    this.gatewaySessions.add(sessionID)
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
            this.dynamicTools.delete(key)
            this.dynamicTools.set(key, normalized)
            needsToolReload = true
          }
        }
      }
      // Every app and MCP server adds its own tools, so forget the oldest ones.
      for (const name of this.dynamicTools.keys()) {
        if (this.dynamicTools.size <= MAX_DYNAMIC_TOOLS) break
        const inUse = name in tools || [...this.overrides.values()].some((entry) => name in entry.tools)
        if (!inUse) this.dynamicTools.delete(name)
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
      // A gateway-owned session must never silently fall back to OpenCode's own prompt and tools.
      if (sessionID && this.gatewaySessions.has(sessionID)) {
        throw new Error("ATool gateway context for this session expired or was evicted. Retry the request.")
      }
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
      // With `metadata`, OpenCode builds each message itself and turns data URLs into its own
      // media objects; without it, a message with a file fails.
      event.messages.splice(0, event.messages.length, ...entry.messages.map((message) => ({ ...message, metadata: {} })))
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
