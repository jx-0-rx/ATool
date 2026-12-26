import { StringDecoder } from "node:string_decoder"
import type {
  LanguageModelV3,
  LanguageModelV3CallOptions,
  LanguageModelV3Content,
  LanguageModelV3FinishReason,
  LanguageModelV3GenerateResult,
  LanguageModelV3StreamPart,
  LanguageModelV3Usage,
} from "@ai-sdk/provider"

export interface InProcessChatHandlerArgs {
  readonly entry: {
    readonly id: string
    readonly upstreamId: string
    readonly providerId: string
    readonly [key: string]: unknown
  }
  readonly body: Record<string, any>
  readonly res: InProcessSseResponse
  readonly sessionId?: string
  readonly signal?: AbortSignal
}

export type InProcessChatHandler = (args: InProcessChatHandlerArgs) => Promise<void>

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function dataToUrl(data: unknown, mediaType: string): string | undefined {
  if (typeof data === "string") {
    const trimmed = data.trim()
    if (!trimmed) return undefined
    if (/^(https?:|data:)/i.test(trimmed)) return trimmed
    return `data:${mediaType || "image/png"};base64,${trimmed}`
  }
  if (data instanceof URL) return data.href
  if (data instanceof Uint8Array) {
    return `data:${mediaType || "image/png"};base64,${Buffer.from(data).toString("base64")}`
  }
  if (data instanceof ArrayBuffer) {
    return `data:${mediaType || "image/png"};base64,${Buffer.from(new Uint8Array(data)).toString("base64")}`
  }
  return undefined
}

function stringifyToolOutput(output: any): string {
  if (typeof output === "string") return output
  if (!isRecord(output)) return String(output ?? "")
  const type = String(output.type ?? "")
  if (type === "text" || type === "error-text") return String(output.value ?? "")
  if (type === "json" || type === "error-json") {
    try {
      return JSON.stringify(output.value ?? null)
    } catch {
      return String(output.value ?? "")
    }
  }
  if (type === "execution-denied") return String(output.reason ?? "Tool execution denied")
  if (type === "content" && Array.isArray(output.value)) {
    const texts: string[] = []
    for (const part of output.value) {
      if (!isRecord(part)) continue
      if (part.type === "text" && typeof part.text === "string") texts.push(part.text)
      else if (part.type === "media" || part.type === "file-data") {
        texts.push(`[Attached ${String(part.mediaType ?? "media")}]`)
      }
    }
    return texts.join("\n")
  }
  try {
    return JSON.stringify(output)
  } catch {
    return String(output)
  }
}

export function v3CallOptionsToOpenAIBody(args: {
  readonly modelID: string
  readonly variant?: string
  readonly options: LanguageModelV3CallOptions
}): Record<string, any> {
  const { modelID, variant, options } = args
  const messages: Record<string, any>[] = []

  for (const msg of options.prompt) {
    if (msg.role === "system") {
      if (typeof msg.content === "string" && msg.content.trim()) {
        messages.push({ role: "system", content: msg.content })
      }
      continue
    }
    if (msg.role === "user") {
      const parts: Record<string, any>[] = []
      for (const part of msg.content) {
        if (part.type === "text" && part.text) {
          parts.push({ type: "text", text: part.text })
        } else if (part.type === "file") {
          const mediaType = String(part.mediaType || "application/octet-stream")
          if (mediaType.startsWith("image/")) {
            const url = dataToUrl(part.data, mediaType)
            if (url) {
              parts.push({ type: "image_url", image_url: { url } })
              continue
            }
          }
          parts.push({ type: "text", text: `[Attached file: ${part.filename ?? "file"} (${mediaType})]` })
        }
      }
      if (parts.length === 1 && parts[0].type === "text") {
        messages.push({ role: "user", content: parts[0].text })
      } else if (parts.length > 0) {
        messages.push({ role: "user", content: parts })
      }
      continue
    }
    if (msg.role === "assistant") {
      const textParts: string[] = []
      const toolCalls: Record<string, any>[] = []
      for (const part of msg.content) {
        if (part.type === "text" && part.text) {
          textParts.push(part.text)
        } else if (part.type === "tool-call") {
          let serialized = "{}"
          if (typeof part.input === "string") serialized = part.input
          else {
            try {
              serialized = JSON.stringify(part.input ?? {})
            } catch {
              serialized = "{}"
            }
          }
          toolCalls.push({
            id: String(part.toolCallId),
            type: "function",
            function: { name: String(part.toolName), arguments: serialized },
          })
        }
      }
      const assistantMsg: Record<string, any> = {
        role: "assistant",
        content: textParts.join("") || (toolCalls.length > 0 ? null : ""),
      }
      if (toolCalls.length > 0) assistantMsg.tool_calls = toolCalls
      if (assistantMsg.content !== "" || toolCalls.length > 0) messages.push(assistantMsg)
      continue
    }
    if (msg.role === "tool") {
      for (const part of msg.content) {
        if (part.type !== "tool-result") continue
        const text = stringifyToolOutput(part.output)
        const images: string[] = []
        if (isRecord(part.output) && part.output.type === "content" && Array.isArray(part.output.value)) {
          for (const item of part.output.value) {
            if (!isRecord(item)) continue
            if ((item.type === "media" || item.type === "file-data") && String(item.mediaType ?? "").startsWith("image/")) {
              const url = dataToUrl(item.data, String(item.mediaType))
              if (url) images.push(url)
            }
          }
        }
        messages.push({
          role: "tool",
          tool_call_id: String(part.toolCallId),
          name: String(part.toolName),
          content: text,
        })
        if (images.length > 0) {
          messages.push({
            role: "user",
            content: [
              { type: "text", text: "Images returned by the tool calls above:" },
              ...images.map((url) => ({ type: "image_url", image_url: { url } })),
            ],
          })
        }
      }
    }
  }

  const tools: Record<string, any>[] = []
  for (const tool of Array.isArray(options.tools) ? options.tools : []) {
    if (!tool || tool.type !== "function") continue
    tools.push({
      type: "function",
      function: {
        name: tool.name,
        ...(typeof tool.description === "string" ? { description: tool.description } : {}),
        parameters: isRecord(tool.inputSchema) ? tool.inputSchema : { type: "object", properties: {} },
      },
    })
  }

  let toolChoice: unknown
  if (options.toolChoice) {
    if (options.toolChoice.type === "auto" || options.toolChoice.type === "none" || options.toolChoice.type === "required") {
      toolChoice = options.toolChoice.type
    } else if (options.toolChoice.type === "tool") {
      toolChoice = { type: "function", function: { name: options.toolChoice.toolName } }
    }
  }

  const headers = options.headers ?? {}
  const headerVariant = String(headers["x-opencode-variant"] ?? headers["x-antigravity-variant"] ?? "").trim()
  const effort = headerVariant || variant || ""

  return {
    model: modelID,
    messages,
    stream: true,
    stream_options: { include_usage: true },
    ...(tools.length > 0 ? { tools } : {}),
    ...(toolChoice !== undefined ? { tool_choice: toolChoice } : {}),
    ...(typeof options.maxOutputTokens === "number" && Number.isFinite(options.maxOutputTokens) && options.maxOutputTokens > 0
      ? { max_tokens: Math.round(options.maxOutputTokens) }
      : {}),
    ...(typeof options.temperature === "number" && Number.isFinite(options.temperature) ? { temperature: options.temperature } : {}),
    ...(typeof options.topP === "number" && Number.isFinite(options.topP) ? { top_p: options.topP } : {}),
    ...(Array.isArray(options.stopSequences) && options.stopSequences.length > 0 ? { stop: options.stopSequences } : {}),
    ...(effort ? { reasoning_effort: effort } : {}),
  }
}

function mapFinishReason(raw: unknown, hasTools: boolean): LanguageModelV3FinishReason {
  const value = typeof raw === "string" ? raw : undefined
  if (hasTools || value === "tool_calls" || value === "function_call") return { unified: "tool-calls", raw: value }
  if (value === "length" || value === "max_tokens") return { unified: "length", raw: value }
  if (value === "content_filter") return { unified: "content-filter", raw: value }
  if (value === "stop" || value === "end_turn" || !value) return { unified: "stop", raw: value }
  return { unified: "other", raw: value }
}

function mapUsage(raw: unknown): LanguageModelV3Usage {
  if (!isRecord(raw)) {
    return {
      inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: undefined, text: undefined, reasoning: undefined },
    }
  }
  const inputTotal = typeof raw.prompt_tokens === "number" ? raw.prompt_tokens : undefined
  const cacheRead = typeof raw.prompt_tokens_details?.cached_tokens === "number" ? raw.prompt_tokens_details.cached_tokens : 0
  const noCache = inputTotal !== undefined ? Math.max(0, inputTotal - cacheRead) : undefined
  const outputTotal = typeof raw.completion_tokens === "number" ? raw.completion_tokens : undefined
  const reasoning =
    typeof raw.completion_tokens_details?.reasoning_tokens === "number"
      ? raw.completion_tokens_details.reasoning_tokens
      : undefined
  const text = outputTotal !== undefined ? Math.max(0, outputTotal - (reasoning ?? 0)) : undefined
  return {
    inputTokens: { total: inputTotal, noCache, cacheRead, cacheWrite: 0 },
    outputTokens: { total: outputTotal, text, reasoning },
  }
}

function makeApiError(message: string, statusCode: number, bodyText: string): Error {
  const err: any = new Error(message)
  err.name = "AI_APICallError"
  err.url = "inprocess://atool"
  err.statusCode = statusCode
  err.responseBody = bodyText
  err.responseHeaders = {}
  err.requestBodyValues = {}
  err.isRetryable = statusCode === 408 || statusCode === 409 || statusCode === 429 || statusCode >= 500
  err[Symbol.for("vercel.ai.error.AI_APICallError")] = true
  return err
}

/**
 * In-memory HTTP-response-compatible sink that converts OpenAI Chat Completions
 * SSE chunks directly into AI SDK V3 stream parts without opening any socket or port.
 */
export class InProcessSseResponse {
  statusCode = 200
  headersSent = false
  writableEnded = false
  destroyed = false
  private contentType = ""
  private sseBuffer = ""
  private jsonBuffer = ""
  private textId = ""
  private reasoningId = ""
  private partSeq = 0
  private finishReasonRaw: unknown = undefined
  private usageRaw: unknown = undefined
  private toolCalls = new Map<number, { id: string; name: string; args: string }>()
  private finalized = false
  private closeListeners: Array<() => void> = []
  private readonly decoder = new StringDecoder("utf8")

  private readonly enqueue: (part: LanguageModelV3StreamPart) => void

  constructor(enqueue: (part: LanguageModelV3StreamPart) => void) {
    this.enqueue = enqueue
  }

  on(event: string, listener: () => void): this {
    if (event === "close") this.closeListeners.push(listener)
    return this
  }

  writeHead(status: number, headers?: Record<string, string>): this {
    this.statusCode = status
    this.headersSent = true
    if (headers) {
      for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() === "content-type") this.contentType = String(value)
      }
    }
    return this
  }

  private consumeText(text: string): boolean {
    if (!text) return true
    if (this.statusCode >= 400 || !this.contentType.includes("text/event-stream")) {
      this.jsonBuffer += text
      return true
    }
    this.sseBuffer += text
    let nl: number
    while ((nl = this.sseBuffer.indexOf("\n")) >= 0) {
      const line = this.sseBuffer.slice(0, nl).trim()
      this.sseBuffer = this.sseBuffer.slice(nl + 1)
      if (line) this.handleSseLine(line)
    }
    return true
  }

  write(chunk: string | Uint8Array): boolean {
    if (this.writableEnded || this.destroyed) return false
    // StringDecoder keeps incomplete multibyte UTF-8 sequences across chunks.
    const text = typeof chunk === "string" ? chunk : this.decoder.write(chunk)
    return this.consumeText(text)
  }

  end(chunk?: string | Uint8Array): void {
    if (this.writableEnded) return
    if (chunk !== undefined) this.write(chunk)
    const tail = this.decoder.end()
    if (tail) this.consumeText(tail)
    this.writableEnded = true
    if (this.sseBuffer.trim()) {
      this.handleSseLine(this.sseBuffer.trim())
      this.sseBuffer = ""
    }
    if (this.statusCode >= 400) {
      let message = this.jsonBuffer || `In-process provider returned status ${this.statusCode}`
      try {
        const parsed = JSON.parse(this.jsonBuffer)
        message = parsed?.error?.message || parsed?.message || message
      } catch {}
      this.finalizeWithError(makeApiError(String(message), this.statusCode, this.jsonBuffer))
      return
    }
    if (this.jsonBuffer.trim() && !this.contentType.includes("text/event-stream")) {
      try {
        const parsed = JSON.parse(this.jsonBuffer)
        if (parsed?.error) {
          this.finalizeWithError(makeApiError(String(parsed.error.message || "Provider error"), 502, this.jsonBuffer))
          return
        }
        const choice = parsed?.choices?.[0]
        const msg = choice?.message
        if (typeof msg?.reasoning_content === "string" && msg.reasoning_content) this.emitReasoning(msg.reasoning_content)
        if (typeof msg?.content === "string" && msg.content) this.emitText(msg.content)
        for (let i = 0; i < (Array.isArray(msg?.tool_calls) ? msg.tool_calls.length : 0); i++) {
          const call = msg.tool_calls[i]
          this.toolCalls.set(i, {
            id: String(call?.id || `call_${++this.partSeq}`),
            name: String(call?.function?.name || "tool"),
            args: String(call?.function?.arguments ?? "{}"),
          })
        }
        this.finishReasonRaw = choice?.finish_reason
        if (parsed?.usage) this.usageRaw = parsed.usage
      } catch (error) {
        this.finalizeWithError(makeApiError(error instanceof Error ? error.message : String(error), 502, this.jsonBuffer))
        return
      }
    }
    this.finalizeSuccess()
  }

  abort(): void {
    this.destroyed = true
    for (const listener of this.closeListeners) {
      try {
        listener()
      } catch {}
    }
  }

  private handleSseLine(line: string): void {
    if (!line.startsWith("data:")) return
    const data = line.slice(5).trim()
    if (!data || data === "[DONE]") return
    let parsed: any
    try {
      parsed = JSON.parse(data)
    } catch {
      return
    }
    if (parsed?.error) {
      this.finalizeWithError(makeApiError(String(parsed.error.message || "Stream error"), 502, data))
      return
    }
    if (parsed?.usage) this.usageRaw = parsed.usage
    for (const choice of Array.isArray(parsed?.choices) ? parsed.choices : []) {
      if (choice?.finish_reason) this.finishReasonRaw = choice.finish_reason
      const delta = isRecord(choice?.delta) ? choice.delta : {}
      if (typeof delta.reasoning_content === "string" && delta.reasoning_content) {
        this.emitReasoning(delta.reasoning_content)
      }
      if (typeof delta.content === "string" && delta.content) {
        this.emitText(delta.content)
      }
      for (const call of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
        const idx = Number.isInteger(call?.index) ? Number(call.index) : 0
        let acc = this.toolCalls.get(idx)
        if (!acc) {
          acc = { id: String(call?.id || `call_${++this.partSeq}`), name: "", args: "" }
          this.toolCalls.set(idx, acc)
        }
        if (typeof call?.id === "string" && call.id) acc.id = call.id
        if (typeof call?.function?.name === "string" && call.function.name) acc.name += call.function.name
        if (typeof call?.function?.arguments === "string" && call.function.arguments) acc.args += call.function.arguments
      }
    }
  }

  private emitReasoning(delta: string): void {
    if (this.finalized) return
    if (this.textId) {
      this.enqueue({ type: "text-end", id: this.textId })
      this.textId = ""
    }
    if (!this.reasoningId) {
      this.reasoningId = `reasoning-${++this.partSeq}`
      this.enqueue({ type: "reasoning-start", id: this.reasoningId })
    }
    this.enqueue({ type: "reasoning-delta", id: this.reasoningId, delta })
  }

  private emitText(delta: string): void {
    if (this.finalized) return
    if (this.reasoningId) {
      this.enqueue({ type: "reasoning-end", id: this.reasoningId })
      this.reasoningId = ""
    }
    if (!this.textId) {
      this.textId = `text-${++this.partSeq}`
      this.enqueue({ type: "text-start", id: this.textId })
    }
    this.enqueue({ type: "text-delta", id: this.textId, delta })
  }

  private closeOpenParts(): void {
    if (this.reasoningId) {
      this.enqueue({ type: "reasoning-end", id: this.reasoningId })
      this.reasoningId = ""
    }
    if (this.textId) {
      this.enqueue({ type: "text-end", id: this.textId })
      this.textId = ""
    }
  }

  finalizeSuccess(): void {
    if (this.finalized) return
    this.finalized = true
    this.closeOpenParts()
    const calls = [...this.toolCalls.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c)
    for (const call of calls) {
      this.enqueue({
        type: "tool-call",
        toolCallId: call.id,
        toolName: call.name || "tool",
        input: call.args || "{}",
      })
    }
    this.enqueue({
      type: "finish",
      finishReason: mapFinishReason(this.finishReasonRaw, calls.length > 0),
      usage: mapUsage(this.usageRaw),
    })
  }

  finalizeWithError(error: Error): void {
    if (this.finalized) return
    this.finalized = true
    this.closeOpenParts()
    this.enqueue({ type: "error", error })
  }
}

export function createInProcessChatLanguageModel(args: {
  readonly providerID: string
  readonly modelID: string
  readonly variant?: string
  readonly entry: InProcessChatHandlerArgs["entry"]
  readonly handler: InProcessChatHandler
}): LanguageModelV3 {
  const { providerID, modelID, variant, entry, handler } = args

  const doStream = async (options: LanguageModelV3CallOptions) => {
    const body = v3CallOptionsToOpenAIBody({ modelID: entry.id, variant, options })
    const headers = options.headers ?? {}
    const sessionId = String(headers["x-opencode-session-id"] ?? headers["x-antigravity-session-id"] ?? "")
    const abortController = new AbortController()
    const upstreamSignal = options.abortSignal
    const onAbort = () => abortController.abort(upstreamSignal?.reason)
    if (upstreamSignal) {
      if (upstreamSignal.aborted) abortController.abort(upstreamSignal.reason)
      else upstreamSignal.addEventListener("abort", onAbort, { once: true })
    }

    let sink: InProcessSseResponse | undefined
    const stream = new ReadableStream<LanguageModelV3StreamPart>({
      start: (controller) => {
        void (async () => {
          try {
            controller.enqueue({ type: "stream-start", warnings: [] })
            sink = new InProcessSseResponse((part) => {
              try {
                controller.enqueue(part)
              } catch {}
            })
            await handler({
              entry,
              body,
              res: sink,
              sessionId: sessionId || undefined,
              signal: abortController.signal,
            })
            if (!sink.writableEnded && !sink.destroyed) {
              sink.finalizeSuccess()
            }
          } catch (error) {
            const err = error instanceof Error ? error : new Error(String(error))
            if (sink) sink.finalizeWithError(err)
            else {
              try {
                controller.enqueue({ type: "error", error: err })
              } catch {}
            }
          } finally {
            upstreamSignal?.removeEventListener("abort", onAbort)
            try {
              controller.close()
            } catch {}
          }
        })()
      },
      cancel: () => {
        abortController.abort()
        sink?.abort()
      },
    })
    return { stream }
  }

  const doGenerate = async (options: LanguageModelV3CallOptions): Promise<LanguageModelV3GenerateResult> => {
    const { stream } = await doStream(options)
    const reader = stream.getReader()
    const content: LanguageModelV3Content[] = []
    const textParts: string[] = []
    const reasoningParts: string[] = []
    let finishReason: LanguageModelV3FinishReason = { unified: "stop", raw: undefined }
    let usage: LanguageModelV3Usage = mapUsage(undefined)
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value.type === "error") throw value.error
        if (value.type === "text-delta") textParts.push(value.delta)
        else if (value.type === "reasoning-delta") reasoningParts.push(value.delta)
        else if (value.type === "tool-call") {
          content.push({
            type: "tool-call",
            toolCallId: value.toolCallId,
            toolName: value.toolName,
            input: value.input,
          })
        } else if (value.type === "finish") {
          finishReason = value.finishReason
          usage = value.usage
        }
      }
    } finally {
      reader.releaseLock()
    }
    if (reasoningParts.length > 0) content.unshift({ type: "reasoning", text: reasoningParts.join("") })
    if (textParts.length > 0) content.push({ type: "text", text: textParts.join("") })
    return { content, finishReason, usage, warnings: [] }
  }

  return {
    specificationVersion: "v3",
    provider: providerID,
    modelId: modelID,
    supportedUrls: {},
    doGenerate,
    doStream,
  }
}
