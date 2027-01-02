// `agy` keeps its own copy of each conversation, so ACP normally sends only the
// new message. This finds the turns `agy` does not have (answered in Direct mode
// or by another provider, or from before a session it cannot resume) and writes
// them as text, so changing mode never loses the conversation.
import { createHash } from "node:crypto"

/** What the ACP session already has: its latest user message and how many there were. */
export interface AcpSync {
  readonly users: number
  readonly last: string
}

/** About 400,000 tokens: leaves room in a 1M context for the new turn. */
const MAX_HISTORY_CHARS = 1_600_000
const MAX_TOOL_CHARS = 4_000

type PromptMessage = { readonly role: string; readonly content: any }

function textOf(content: any): string {
  if (typeof content === "string") return content
  return (Array.isArray(content) ? content : [])
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n")
}

function userIndexes(messages: readonly PromptMessage[]): number[] {
  return messages.flatMap((message, index) => (message.role === "user" ? [index] : []))
}

const digest = (message: PromptMessage) => createHash("sha256").update(textOf(message.content)).digest("hex").slice(0, 24)

/** The state to remember once this prompt has been answered. */
export function syncAfter(prompt: readonly PromptMessage[]): AcpSync | undefined {
  const users = userIndexes(prompt)
  return users.length > 0 ? { users: users.length, last: digest(prompt[users.at(-1)!]) } : undefined
}

/**
 * Messages before the current one that the ACP session has not seen.
 * `sync` is undefined for a new session, which has seen nothing.
 */
export function missedMessages(prompt: readonly PromptMessage[], sync: AcpSync | undefined): readonly PromptMessage[] {
  const messages = prompt.filter((message) => message.role !== "system")
  const users = userIndexes(messages)
  const current = users.at(-1)
  if (current === undefined) return []
  if (!sync) return messages.slice(0, current)
  const earlier = users.slice(0, -1)
  const seen = earlier.findLastIndex((index) => digest(messages[index]) === sync.last)
  // The next user message after the last one seen starts the missed turns.
  if (seen >= 0) return messages.slice(users[seen + 1], current)
  // Same turn count: OpenCode only rewrote the text. Otherwise it compacted or edited the conversation.
  return earlier.length === sync.users ? [] : messages.slice(0, current)
}

function shorten(value: unknown): string {
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? "")
  return text.length > MAX_TOOL_CHARS ? `${text.slice(0, MAX_TOOL_CHARS)}\n[... ${text.length - MAX_TOOL_CHARS} more characters]` : text
}

function toolOutput(output: any): string {
  if (!Array.isArray(output?.value)) return shorten(output?.value ?? output?.reason ?? "")
  return shorten(
    output.value.map((item: any) => (typeof item?.text === "string" ? item.text : `[${item?.filename ?? item?.mediaType ?? "file"}]`)).join("\n"),
  )
}

function messageText(message: PromptMessage): string {
  const lines = (Array.isArray(message.content) ? message.content : [{ type: "text", text: String(message.content ?? "") }]).flatMap(
    (part: any) => {
      if (part?.type === "text" && part.text) return [String(part.text)]
      if (part?.type === "file") return [`[Attached file: ${part.filename ?? part.mediaType ?? "file"}]`]
      if (part?.type === "tool-call") return [`[Tool call ${part.toolName}: ${shorten(part.input)}]`]
      if (part?.type === "tool-result") return [`[Result of ${part.toolName}: ${toolOutput(part.output)}]`]
      return []
    },
  )
  if (lines.length === 0) return ""
  return `${message.role === "user" ? "User" : message.role === "tool" ? "Tool" : "Assistant"}:\n${lines.join("\n")}`
}

/** The missed turns as one text, without the oldest ones when they do not fit. */
export function historyText(messages: readonly PromptMessage[]): string {
  const kept: string[] = []
  let size = 0
  for (const message of messages.toReversed()) {
    const text = messageText(message)
    if (!text) continue
    if (size + text.length > MAX_HISTORY_CHARS) {
      kept.push("[Earlier messages omitted]")
      break
    }
    size += text.length
    kept.push(text)
  }
  if (kept.length === 0) return ""
  return `<conversation-history>\nEarlier messages of this same conversation. Use them as context; the user's new message comes after them.\n\n${kept.reverse().join("\n\n")}\n</conversation-history>`
}
