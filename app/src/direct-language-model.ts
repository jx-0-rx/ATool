import type {
  LanguageModelV3,
  LanguageModelV3CallOptions,
  LanguageModelV3FinishReason,
  LanguageModelV3GenerateResult,
  LanguageModelV3StreamPart,
  LanguageModelV3Usage,
  SharedV3ProviderMetadata,
} from "@ai-sdk/provider"
import {
  canonicalProviderForFamily,
  resolveCatalogModelInfo,
  resolveModelMeta,
  type CatalogModelInfo,
} from "./model-meta.ts"
import { readableDirectRequest } from "./attachments.ts"
import { fetchRemoteMedia, type RemoteLookup } from "./remote-media.ts"
import { TASK_TRANSPORT_HEADER } from "./task-transport.ts"

const DIRECT_METADATA_KEY = "antigravity"

export interface DirectManagerLike {
  stream(args: {
    readonly modelID: string
    readonly variant?: string
    readonly defaultVariant?: string
    readonly request: any
    readonly options?: any
    readonly modelInfo?: CatalogModelInfo
  }): AsyncGenerator<any>
}

export interface DirectLanguageModelOptions {
  readonly modelID: string
  readonly manager: DirectManagerLike
  /** Canonical provider ID used by OpenCode as the metadata key (google/anthropic/openai). */
  readonly canonical?: string
  readonly variant?: string
  /** Injectable for tests; defaults to the catalog file. */
  readonly resolveMissingInfo?: () => CatalogModelInfo | undefined
  /** Injectable for tests; defaults to global fetch/lookup for remote media. */
  readonly fetch?: typeof globalThis.fetch
  readonly remoteMediaLookup?: RemoteLookup
  readonly allowPrivateRemoteMedia?: boolean
  readonly remoteMediaMaxBytes?: number
  readonly remoteMediaTimeoutMs?: number
}

export interface AntigravityLanguageModelOptions extends DirectLanguageModelOptions {
  readonly createAcpModel: () => LanguageModelV3
  readonly transport: (callOptions?: LanguageModelV3CallOptions) => string
}

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

/** Converts a V3 media/file prompt part into the shape Direct's media lowering expects. */
function filePartToMedia(part: any): any | undefined {
  const data = part?.data
  const mediaType = typeof part?.mediaType === "string" && part.mediaType ? part.mediaType : "application/octet-stream"
  const filename = stringValue(part?.filename)
  let source: Record<string, any> | undefined
  if (typeof data === "string") {
    if (/^https?:\/\//i.test(data)) {
      source = { type: "url", url: data, mediaType }
    } else if (/^data:/i.test(data)) {
      source = { type: "base64", data, mediaType }
    } else {
      source = { type: "base64", data, mediaType }
    }
  } else if (data instanceof URL) {
    source = { type: "url", url: data.toString(), mediaType }
  } else if (data instanceof Uint8Array) {
    source = { type: "bytes", data, mediaType }
  } else if (data instanceof ArrayBuffer) {
    source = { type: "bytes", data: new Uint8Array(data), mediaType }
  } else if (ArrayBuffer.isView(data)) {
    source = { type: "bytes", data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), mediaType }
  }
  if (!source) return undefined
  return {
    type: "media",
    media: { source, mediaType },
    ...(filename ? { filename } : {}),
  }
}

function mapToolOutput(output: any): any {
  const type = String(output?.type ?? "text")
  if (type === "text") return { type: "text", value: String(output?.value ?? "") }
  if (type === "json") return { type: "json", value: output?.value }
  if (type === "error-text") return { type: "error", value: String(output?.value ?? "") }
  if (type === "error-json") return { type: "error", value: output?.value }
  if (type === "execution-denied") {
    return { type: "error", value: String(output?.reason ?? "Tool execution denied") }
  }
  if (type === "content" && Array.isArray(output?.value)) {
    const value = output.value.flatMap((item: any) => {
      if (!isRecord(item)) return []
      if (item.type === "text") return [{ type: "text", text: String(item.text ?? "") }]
      if (item.type === "file-data" || item.type === "image-data") {
        const mime = String(item.mediaType ?? "application/octet-stream")
        return [
          {
            type: "file",
            uri: `data:${mime};base64,${String(item.data ?? "")}`,
            mime,
            ...(item.filename ? { name: String(item.filename) } : {}),
          },
        ]
      }
      if (item.type === "file-url" || item.type === "image-url") {
        return [
          {
            type: "file",
            uri: String(item.url ?? ""),
            ...(item.mediaType ? { mime: String(item.mediaType) } : {}),
          },
        ]
      }
      if (item.type === "file-id" || item.type === "image-file-id") {
        return [{ type: "text", text: `[file ${typeof item.fileId === "string" ? item.fileId : JSON.stringify(item.fileId)}]` }]
      }
      return [{ type: "text", text: JSON.stringify(item) }]
    })
    return { type: "content", value }
  }
  if (output?.value === undefined) return { type: "text", value: "" }
  return typeof output.value === "string" ? { type: "text", value: output.value } : { type: "json", value: output.value }
}

/**
 * Converts the standardized V3 call options OpenCode produces into the native-shaped request Direct's
 * payload builder understands. Keeping this mapping explicit makes the Direct core reusable behind the
 * AI SDK hook route and lets OpenCode classify its errors as native AIErrors.
 */
export function buildDirectRequestFromOptions(options: LanguageModelV3CallOptions): any {
  const systemParts: Array<{ type: "text"; text: string }> = []
  const messages: any[] = []
  const tools: any[] = []

  for (const tool of Array.isArray(options.tools) ? options.tools : []) {
    if (!isRecord(tool) || tool.type !== "function") continue
    const name = stringValue(tool.name)
    if (!name) continue
    tools.push({
      name,
      description: typeof tool.description === "string" ? tool.description : "",
      inputSchema: isRecord(tool.inputSchema) ? tool.inputSchema : { type: "object", properties: {} },
    })
  }

  for (const message of Array.isArray(options.prompt) ? options.prompt : []) {
    if (!isRecord(message)) continue
    if (message.role === "system") {
      const text = typeof message.content === "string" ? message.content : ""
      if (text) systemParts.push({ type: "text", text })
      continue
    }
    if (message.role === "user") {
      const content = (Array.isArray(message.content) ? message.content : []).flatMap((part: any) => {
        if (!isRecord(part)) return []
        if (part.type === "text" && typeof part.text === "string") {
          return part.text.length > 0 ? [{ type: "text", text: part.text }] : []
        }
        if (part.type === "file") {
          const media = filePartToMedia(part)
          return media ? [media] : []
        }
        return []
      })
      if (content.length > 0) messages.push({ role: "user", content })
      continue
    }
    if (message.role === "assistant") {
      const content = (Array.isArray(message.content) ? message.content : []).flatMap((part: any) => {
        if (!isRecord(part)) return []
        const native = isRecord(part.providerOptions) ? part.providerOptions : undefined
        if (part.type === "text" && typeof part.text === "string") {
          return [{ type: "text", text: part.text, ...(native ? { native } : {}) }]
        }
        if (part.type === "reasoning" && typeof part.text === "string") {
          return [{ type: "reasoning", text: part.text, ...(native ? { native } : {}) }]
        }
        if (part.type === "file") {
          const media = filePartToMedia(part)
          return media ? [{ ...media, ...(native ? { native } : {}) }] : []
        }
        if (part.type === "tool-call") {
          let input: unknown = part.input
          if (typeof input === "string") {
            try {
              const parsed = JSON.parse(input)
              input = isRecord(parsed) || Array.isArray(parsed) ? parsed : { value: input }
            } catch {
              input = { value: input }
            }
          }
          return [
            {
              type: "tool-call",
              id: String(part.toolCallId ?? ""),
              name: String(part.toolName ?? ""),
              input: input ?? {},
              ...(part.providerExecuted === true ? { providerExecuted: true } : {}),
              ...(native ? { native } : {}),
            },
          ]
        }
        if (part.type === "tool-result") {
          return [
            {
              type: "tool-result",
              id: String(part.toolCallId ?? ""),
              name: String(part.toolName ?? ""),
              result: mapToolOutput(part.output),
              providerExecuted: true,
              ...(native ? { native } : {}),
            },
          ]
        }
        // tool-approval-response is not a Direct protocol concept; its content is already settled.
        return []
      })
      if (content.length > 0) messages.push({ role: "assistant", content })
      continue
    }
    if (message.role === "tool") {
      const content = (Array.isArray(message.content) ? message.content : []).flatMap((part: any) => {
        if (!isRecord(part) || part.type !== "tool-result") return []
        return [
          {
            type: "tool-result",
            id: String(part.toolCallId ?? ""),
            name: String(part.toolName ?? ""),
            result: mapToolOutput(part.output),
          },
        ]
      })
      if (content.length > 0) messages.push({ role: "tool", content })
    }
  }

  const headers: Record<string, string> = {}
  for (const [key, value] of Object.entries(options.headers ?? {})) {
    if (typeof value === "string") headers[key.toLowerCase()] = value
  }
  const nativeOptions: Record<string, any> = {}
  for (const value of Object.values(options.providerOptions ?? {})) {
    if (isRecord(value)) Object.assign(nativeOptions, value)
  }

  const toolChoice = (() => {
    const choice: any = options.toolChoice
    if (!isRecord(choice)) return undefined
    if (choice.type === "tool" && typeof choice.toolName === "string") {
      return { type: "tool", name: choice.toolName }
    }
    if (choice.type === "auto" || choice.type === "none" || choice.type === "required") {
      return { type: choice.type }
    }
    return undefined
  })()

  return {
    system: systemParts.length > 0 ? systemParts : undefined,
    messages,
    tools,
    ...(options.maxOutputTokens !== undefined ? { maxTokens: options.maxOutputTokens } : {}),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.topP !== undefined ? { topP: options.topP } : {}),
    ...(options.topK !== undefined ? { topK: options.topK } : {}),
    ...(options.frequencyPenalty !== undefined ? { frequencyPenalty: options.frequencyPenalty } : {}),
    ...(options.presencePenalty !== undefined ? { presencePenalty: options.presencePenalty } : {}),
    ...(options.seed !== undefined ? { seed: options.seed } : {}),
    ...(Array.isArray(options.stopSequences) && options.stopSequences.length > 0
      ? { stop: options.stopSequences }
      : {}),
    ...(toolChoice ? { toolChoice } : {}),
    ...(Object.keys(nativeOptions).length > 0 ? { native: nativeOptions } : {}),
    ...(headers["x-session-affinity"] ? { affinity: headers["x-session-affinity"] } : {}),
    http: { headers },
  }
}

function toProviderMetadata(native: any, metadataKey: string): SharedV3ProviderMetadata | undefined {
  if (!isRecord(native)) return undefined
  const out: SharedV3ProviderMetadata = {}
  for (const [key, value] of Object.entries(native)) {
    if (!isRecord(value)) continue
    const targetKey = key === DIRECT_METADATA_KEY ? metadataKey : key
    out[targetKey] = value as any
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function emptyUsage(): LanguageModelV3Usage {
  return {
    inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: undefined, text: undefined, reasoning: undefined },
  }
}

function directUsageToV3(usage: any): LanguageModelV3Usage {
  if (!isRecord(usage)) return emptyUsage()
  const total = typeof usage.inputTokens === "number" ? usage.inputTokens : undefined
  const noCache = typeof usage.nonCachedInputTokens === "number" ? usage.nonCachedInputTokens : undefined
  const cacheRead = typeof usage.cacheReadInputTokens === "number" ? usage.cacheReadInputTokens : undefined
  const cacheWrite = typeof usage.cacheWriteInputTokens === "number" ? usage.cacheWriteInputTokens : undefined
  const outputTotal = typeof usage.outputTokens === "number" ? usage.outputTokens : undefined
  const reasoning = typeof usage.reasoningTokens === "number" ? usage.reasoningTokens : undefined
  const text = outputTotal !== undefined ? Math.max(0, outputTotal - (reasoning ?? 0)) : undefined
  return {
    inputTokens: { total, noCache, cacheRead, cacheWrite },
    outputTokens: { total: outputTotal, text, reasoning },
  }
}

function finishReasonToV3(reason: unknown, raw: unknown): LanguageModelV3FinishReason {
  const normalized = String(reason ?? "unknown")
  const unified: LanguageModelV3FinishReason["unified"] =
    normalized === "stop" ||
    normalized === "length" ||
    normalized === "content-filter" ||
    normalized === "tool-calls" ||
    normalized === "error"
      ? normalized
      : "other"
  return { unified, raw: typeof raw === "string" && raw ? raw : undefined }
}

function errorReason(error: any): any {
  return isRecord(error?.reason) ? error.reason : undefined
}

export interface MaterializeRemoteMediaOptions {
  readonly fetch?: typeof globalThis.fetch
  readonly lookup?: RemoteLookup
  readonly signal?: AbortSignal
  readonly allowPrivate?: boolean
  readonly maxBytes?: number
  readonly timeoutMs?: number
}

function isHttpUrl(value: unknown): value is string {
  return typeof value === "string" && /^https?:\/\//i.test(value)
}

function responseMediaType(declared: unknown, fetched: string | undefined): string {
  if (typeof declared === "string" && declared && declared !== "application/octet-stream") return declared
  return fetched || "application/octet-stream"
}

/**
 * Downloads remote media referenced by the AI SDK prompt (URL file parts and
 * remote tool-result files) and replaces it with inline bytes/data URLs, which
 * is what Cloud Code accepts. Prompt media failures surface as APICallError;
 * tool-result failures keep the original URL so Direct lowers it to a text
 * placeholder instead of failing the whole turn.
 */
export async function materializeRemoteMedia(
  request: any,
  options: MaterializeRemoteMediaOptions = {},
): Promise<any> {
  const fetchOptions = {
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.lookup ? { lookup: options.lookup } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.allowPrivate !== undefined ? { allowPrivate: options.allowPrivate } : {}),
    ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  }
  for (const message of Array.isArray(request?.messages) ? request.messages : []) {
    if (!isRecord(message) || !Array.isArray(message.content)) continue
    for (const part of message.content) {
      if (!isRecord(part)) continue
      if (part.type === "media") {
        const media = part.media
        const source = media?.source
        if (!isRecord(media) || !isRecord(source) || source.type !== "url" || !isHttpUrl(source.url)) continue
        try {
          const fetched = await fetchRemoteMedia(source.url, fetchOptions)
          const mediaType = responseMediaType(source.mediaType ?? media.mediaType, fetched.mediaType)
          media.source = { type: "bytes", data: fetched.data, mediaType }
          media.mediaType = mediaType
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          const message = `Could not fetch remote media (${source.url}): ${reason}`
          throw apiCallError(message, 400, JSON.stringify({ error: { code: "invalid_request", message } }), error)
        }
        continue
      }
      if (part.type !== "tool-result" || part.result?.type !== "content" || !Array.isArray(part.result.value)) {
        continue
      }
      for (const item of part.result.value) {
        if (!isRecord(item) || item.type !== "file" || !isHttpUrl(item.uri)) continue
        try {
          const fetched = await fetchRemoteMedia(item.uri, fetchOptions)
          const mediaType = responseMediaType(item.mime, fetched.mediaType)
          item.mime = mediaType
          item.uri = `data:${mediaType};base64,${Buffer.from(fetched.data).toString("base64")}`
        } catch {
          // Direct lowers unresolved file URLs to a text placeholder.
        }
      }
    }
  }
  return request
}

function apiCallError(message: string, statusCode: number, bodyText: string, cause: unknown): Error {
  const result: any = new Error(message)
  result.name = "AI_APICallError"
  result.url = "https://antigravity.local"
  result.statusCode = statusCode
  result.responseBody = bodyText
  result.responseHeaders = {}
  result.requestBodyValues = {}
  result.isRetryable =
    statusCode === 408 || statusCode === 409 || statusCode === 429 || statusCode >= 500
  result.cause = cause
  // APICallError.isInstance is marker-based, so this works even when the class copy
  // bundled with the Direct runtime differs from the one OpenCode bundles.
  result[Symbol.for("vercel.ai.error.AI_APICallError")] = true
  return result
}

/**
 * Converts errors from the bundled Direct runtime into the error shape OpenCode's AI SDK adapter classifies as
 * native AIError kinds (ContextOverflow, PayloadTooLarge, MediaLimit, Retryable Provider, Network...).
 */
export function directErrorToApiCallError(error: unknown): unknown {
  const reason = errorReason(error)
  const message =
    (typeof reason?.message === "string" && reason.message) ||
    (error instanceof Error ? error.message : typeof error === "string" ? error : "Antigravity direct request failed")
  const tag = typeof reason?._tag === "string" ? reason._tag : undefined
  const reasonCode = typeof reason?.code === "string" && reason.code ? reason.code : undefined
  const classification =
    typeof reason?.classification === "string" && reason.classification ? reason.classification : undefined
  const body = (rawMessage: string, bodyCode?: string) =>
    JSON.stringify({ error: { message: rawMessage, ...(bodyCode ? { code: bodyCode } : {}) } })
  const networkError = () => {
    const result: any = new Error(message)
    result.code = reasonCode ?? (tag === "Timeout" ? "ETIMEDOUT" : "ECONNRESET")
    return result
  }

  if (tag === "ContextOverflow" || classification === "context-overflow") {
    return apiCallError(message, 400, body(message, "context_length_exceeded"), error)
  }
  if (tag === "PayloadTooLarge" || classification === "payload-too-large") {
    return apiCallError(message, 413, body(message, "request_too_large"), error)
  }
  if (tag === "MediaLimit" || classification === "media-limit") {
    return apiCallError(message, 400, body(message, "too_many_images"), error)
  }
  if (tag === "Network" || tag === "Timeout" || tag === "Transport") return networkError()
  if (tag === "RateLimit") return apiCallError(message, 429, body(message, reasonCode), error)
  if (tag === "QuotaExceeded") {
    return apiCallError(message, 429, body(message, reasonCode ?? "insufficient_quota"), error)
  }
  if (tag === "Authentication") return apiCallError(message, 401, body(message, reasonCode), error)
  if (tag === "ContentFilter") {
    return apiCallError(message, 400, body(message, reasonCode ?? "content_filter"), error)
  }
  if (tag === "InvalidReasoning") return apiCallError(message, 400, body(message, reasonCode), error)
  if (tag === "Unsupported" || tag === "UnsupportedOperation") {
    return apiCallError(message, 400, body(message, reasonCode), error)
  }
  if (tag === "InvalidRequest") return apiCallError(message, 400, body(message, reasonCode), error)
  if (tag === "InvalidOutput" || tag === "InvalidProviderOutput") {
    return apiCallError(message, 502, body(message, reasonCode), error)
  }
  if (tag === "Provider") {
    const problem = String(reason?.problem ?? "unknown")
    if (problem === "internal") return apiCallError(message, 503, body(message, reasonCode), error)
    if (problem === "incomplete-stream") return apiCallError(message, 502, body(message, reasonCode), error)
    return new Error(message)
  }
  if (tag === "ProviderInternal") return apiCallError(message, 503, body(message, reasonCode), error)
  if (tag === "UnknownProvider") return apiCallError(message, 503, body(message, reasonCode), error)
  if (error instanceof Error) return error
  return new Error(message)
}

function filePartData(media: any): { data: any; mediaType: string; filename?: string } | undefined {
  const source = media?.source
  if (!isRecord(source)) return undefined
  const mediaType = String(source.mediaType ?? media?.mediaType ?? "application/octet-stream")
  const filename = typeof media?.filename === "string" && media.filename ? media.filename : undefined
  if (source.type === "bytes" || source.type === "base64") {
    if (source.data === undefined || source.data === null) return undefined
    return { data: source.data, mediaType, ...(filename ? { filename } : {}) }
  }
  if (source.type === "url" && typeof source.url === "string") {
    return { data: source.url, mediaType, ...(filename ? { filename } : {}) }
  }
  return undefined
}

function makeDirectLanguageModel(options: DirectLanguageModelOptions): LanguageModelV3 {
  const { modelID } = options
  const resolveInfo = (): CatalogModelInfo | undefined =>
    options.resolveMissingInfo ? options.resolveMissingInfo() : resolveCatalogModelInfo(modelID)
  const metadataKeyFor = (info: CatalogModelInfo | undefined): string => {
    if (options.canonical) return options.canonical
    const meta = resolveModelMeta(modelID, { modelInfo: info })
    return canonicalProviderForFamily(meta.family) ?? DIRECT_METADATA_KEY
  }

  async function doStream(callOptions: LanguageModelV3CallOptions) {
    const modelInfo = resolveInfo()
    const metadataKey = metadataKeyFor(modelInfo)
    const upstreamSignal = callOptions.abortSignal
    const request = await materializeRemoteMedia(buildDirectRequestFromOptions(callOptions), {
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(options.remoteMediaLookup ? { lookup: options.remoteMediaLookup } : {}),
      ...(options.allowPrivateRemoteMedia !== undefined
        ? { allowPrivate: options.allowPrivateRemoteMedia }
        : {}),
      ...(options.remoteMediaMaxBytes !== undefined ? { maxBytes: options.remoteMediaMaxBytes } : {}),
      ...(options.remoteMediaTimeoutMs !== undefined ? { timeoutMs: options.remoteMediaTimeoutMs } : {}),
      ...(upstreamSignal ? { signal: upstreamSignal } : {}),
    })
    readableDirectRequest(request, resolveModelMeta(modelID, { modelInfo, variant: options.variant }))
    const abortController = new AbortController()
    const abort = () => {
      if (!abortController.signal.aborted) abortController.abort()
    }
    if (upstreamSignal?.aborted) abort()
    else upstreamSignal?.addEventListener("abort", abort, { once: true })

    return {
      stream: new ReadableStream<LanguageModelV3StreamPart>({
        start: (controller) => {
          void (async () => {
            let started = false
            try {
              controller.enqueue({ type: "stream-start", warnings: [] })
              started = true
              for await (const event of options.manager.stream({
                modelID,
                ...(options.variant ? { variant: options.variant } : {}),
                request,
                options: { signal: abortController.signal },
                ...(modelInfo ? { modelInfo } : {}),
              })) {
                if (!isRecord(event)) continue
                const metadata = toProviderMetadata(event.native, metadataKey)
                const withMetadata = metadata ? { providerMetadata: metadata } : {}
                switch (event.type) {
                  case "text-start":
                    controller.enqueue({ type: "text-start", id: String(event.id), ...withMetadata })
                    break
                  case "text-delta":
                    controller.enqueue({
                      type: "text-delta",
                      id: String(event.id),
                      delta: String(event.text ?? ""),
                      ...withMetadata,
                    })
                    break
                  case "text-end":
                    controller.enqueue({ type: "text-end", id: String(event.id), ...withMetadata })
                    break
                  case "reasoning-start":
                    controller.enqueue({ type: "reasoning-start", id: String(event.id), ...withMetadata })
                    break
                  case "reasoning-delta":
                    controller.enqueue({
                      type: "reasoning-delta",
                      id: String(event.id),
                      delta: String(event.text ?? ""),
                      ...withMetadata,
                    })
                    break
                  case "reasoning-end":
                    controller.enqueue({ type: "reasoning-end", id: String(event.id), ...withMetadata })
                    break
                  case "tool-call": {
                    let input = "{}"
                    if (typeof event.input === "string") {
                      input = event.input
                    } else {
                      try {
                        input = JSON.stringify(event.input ?? {})
                      } catch {
                        input = "{}"
                      }
                    }
                    controller.enqueue({
                      type: "tool-call",
                      toolCallId: String(event.id),
                      toolName: String(event.name),
                      input,
                      ...(event.providerExecuted === true ? { providerExecuted: true } : {}),
                      ...withMetadata,
                    })
                    break
                  }
                  case "media": {
                    const file = filePartData(event.media)
                    if (file) {
                      controller.enqueue({
                        type: "file",
                        data: file.data,
                        mediaType: file.mediaType,
                        ...withMetadata,
                      })
                    }
                    break
                  }
                  case "raw":
                    controller.enqueue({ type: "raw", rawValue: event.data })
                    break
                  case "finish":
                    controller.enqueue({
                      type: "finish",
                      finishReason: finishReasonToV3(event.reason, event.raw),
                      usage: directUsageToV3(event.usage),
                      ...withMetadata,
                    })
                    break
                }
              }
              try {
                controller.close()
              } catch {}
            } catch (error) {
              if (!started) {
                try {
                  controller.enqueue({ type: "stream-start", warnings: [] })
                } catch {}
              }
              try {
                controller.enqueue({ type: "error", error: directErrorToApiCallError(error) })
              } catch {}
              try {
                controller.close()
              } catch {}
            } finally {
              upstreamSignal?.removeEventListener("abort", abort)
            }
          })()
        },
        cancel: () => {
          abort()
          upstreamSignal?.removeEventListener("abort", abort)
        },
      }),
    }
  }

  async function doGenerate(callOptions: LanguageModelV3CallOptions): Promise<LanguageModelV3GenerateResult> {
    const result = await doStream(callOptions)
    const reader = result.stream.getReader()
    const content: any[] = []
    let finishReason: LanguageModelV3FinishReason = { unified: "stop", raw: undefined }
    let usage: LanguageModelV3Usage = emptyUsage()
    let currentText: { id: string; parts: string[]; providerMetadata?: any } | undefined
    let currentReasoning: { id: string; parts: string[]; providerMetadata?: any } | undefined
    const flushText = () => {
      if (!currentText) return
      content.push({
        type: "text",
        text: currentText.parts.join(""),
        ...(currentText.providerMetadata ? { providerMetadata: currentText.providerMetadata } : {}),
      })
      currentText = undefined
    }
    const flushReasoning = () => {
      if (!currentReasoning) return
      content.push({
        type: "reasoning",
        text: currentReasoning.parts.join(""),
        ...(currentReasoning.providerMetadata ? { providerMetadata: currentReasoning.providerMetadata } : {}),
      })
      currentReasoning = undefined
    }
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value.type === "text-start") {
          flushText()
          currentText = {
            id: value.id,
            parts: [],
            ...(value.providerMetadata ? { providerMetadata: value.providerMetadata } : {}),
          }
        } else if (value.type === "text-delta") {
          if (!currentText) currentText = { id: value.id, parts: [] }
          currentText.parts.push(value.delta)
          if (value.providerMetadata) currentText.providerMetadata = value.providerMetadata
        } else if (value.type === "text-end") {
          flushText()
        } else if (value.type === "reasoning-start") {
          flushReasoning()
          currentReasoning = {
            id: value.id,
            parts: [],
            ...(value.providerMetadata ? { providerMetadata: value.providerMetadata } : {}),
          }
        } else if (value.type === "reasoning-delta") {
          if (!currentReasoning) currentReasoning = { id: value.id, parts: [] }
          currentReasoning.parts.push(value.delta)
          if (value.providerMetadata) currentReasoning.providerMetadata = value.providerMetadata
        } else if (value.type === "reasoning-end") {
          flushReasoning()
        } else if (value.type === "tool-call") {
          flushText()
          flushReasoning()
          content.push({
            type: "tool-call",
            toolCallId: value.toolCallId,
            toolName: value.toolName,
            input: value.input,
            ...(value.providerExecuted ? { providerExecuted: true } : {}),
            ...(value.providerMetadata ? { providerMetadata: value.providerMetadata } : {}),
          })
        } else if (value.type === "file") {
          flushText()
          flushReasoning()
          content.push({
            type: "file",
            data: value.data,
            mediaType: value.mediaType,
          })
        } else if (value.type === "finish") {
          flushText()
          flushReasoning()
          finishReason = value.finishReason
          usage = value.usage
        } else if (value.type === "error") {
          throw value.error
        }
      }
      return { content, finishReason, usage, warnings: [] }
    } finally {
      try {
        reader.releaseLock()
      } catch {}
    }
  }

  return {
    specificationVersion: "v3",
    provider: "antigravity",
    modelId: modelID,
    supportedUrls: {},
    doGenerate,
    doStream,
  }
}

export function createDirectLanguageModel(options: DirectLanguageModelOptions): LanguageModelV3 {
  return makeDirectLanguageModel(options)
}

function transportFromHeader(callOptions?: LanguageModelV3CallOptions): "direct" | "acp" | undefined {
  const headers = callOptions?.headers
  if (!headers) return undefined
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== TASK_TRANSPORT_HEADER || typeof value !== "string") continue
    const normalized = value.trim().toLowerCase()
    if (normalized === "acp") return "acp"
    if (normalized === "direct" || normalized === "native") return "direct"
  }
  return undefined
}

/**
 * Model wrapper that selects the active transport per call, so switching /atool-mode does not require a reload.
 * Request-scoped task assignments arrive via the x-antigravity-transport header set by the session hook.
 */
export function createAntigravityLanguageModel(options: AntigravityLanguageModelOptions): LanguageModelV3 {
  const direct = createDirectLanguageModel(options)
  let acp: LanguageModelV3 | undefined
  const active = (callOptions?: LanguageModelV3CallOptions) => {
    const transport = transportFromHeader(callOptions) ?? options.transport(callOptions)
    if (transport === "acp") {
      if (!acp) acp = options.createAcpModel()
      return acp
    }
    return direct
  }
  return {
    specificationVersion: "v3",
    provider: "antigravity",
    modelId: options.modelID,
    supportedUrls: {},
    doGenerate: (callOptions) => Promise.resolve(active(callOptions).doGenerate(callOptions)),
    doStream: (callOptions) => Promise.resolve(active(callOptions).doStream(callOptions)),
  }
}
