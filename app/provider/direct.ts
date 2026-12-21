import crypto from "node:crypto"
import { AIError, Media, StreamEvent } from "@opencode/ai"
import { recordProviderTurn, type ProviderTurnStats } from "../src/usage.ts"
import {
  classifyModelFamily,
  findVariantKey,
  resolveModelMeta,
  resolveVariantModelMeta,
  type CatalogModelInfo,
} from "../src/model-meta.ts"
import {
  DirectTokenProvider,
  decodeJwtExpiry,
  parseAntigravityCredential,
  readAntigravityCredential,
  type DirectTokenProviderOptions,
  type StoredAntigravityCredential,
} from "../src/agy-auth.ts"

const SE = StreamEvent as any

export const DIRECT_ENDPOINT =
  "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse"
export const DIRECT_PROJECT = "aicode-consumers"
export const DIRECT_METADATA_KEY = "antigravity"
export const SKIP_THOUGHT_SIGNATURE = "skip_thought_signature_validator"
/** Generic fallback if the agent catalog has not yet provided model limits. */
export const DIRECT_CONTEXT_WINDOW = 1_048_576
export const DIRECT_DEFAULT_OUTPUT_TOKENS = 65_536

export {
  DirectTokenProvider,
  decodeJwtExpiry,
  parseAntigravityCredential,
  readAntigravityCredential,
  type DirectTokenProviderOptions,
  type StoredAntigravityCredential,
}

export const DIRECT_VARIANTS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const
export type DirectVariant = (typeof DIRECT_VARIANTS)[number] | (string & {})

export interface DirectUsage {
  inputTokens?: number
  outputTokens?: number
  nonCachedInputTokens?: number
  cacheReadInputTokens?: number
  cacheWriteInputTokens?: number
  reasoningTokens?: number
  totalTokens?: number
}

type StreamEventValue = ReturnType<typeof StreamEvent.finish> | ReturnType<typeof StreamEvent.textDelta> | any

// ---------------------------------------------------------------------------
// Variants and real Cloud Code model
// ---------------------------------------------------------------------------

export function normalizeDirectVariant(value: unknown): DirectVariant {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : ""
  return normalized || "medium"
}

export function resolveDirectVariant(
  modelID: string,
  requested?: string,
  defaultVariant?: string,
): DirectVariant {
  // Any level announced by the agent is valid, even if it is not in the
  // historical list (low/medium/high/xhigh/max).
  const requestedVariant = typeof requested === "string" ? requested.trim().toLowerCase() : ""
  if (requestedVariant) return requestedVariant
  const defaultNormalized = typeof defaultVariant === "string" ? defaultVariant.trim().toLowerCase() : ""
  if (defaultNormalized) return defaultNormalized
  const suffix = /-([a-z][a-z0-9_]*)$/i.exec(modelID)
  if (suffix && (DIRECT_VARIANTS as readonly string[]).includes(suffix[1].toLowerCase())) {
    return suffix[1].toLowerCase()
  }
  return "medium"
}

export function resolveDirectModelId(modelID: string, variant: DirectVariant): string {
  // Fallback convention when the agent has no exact ID: Gemini uses xhigh instead of max.
  const geminiVariant = variant === "max" ? "xhigh" : variant
  const suffix = /-([a-z][a-z0-9_]*)$/i.exec(modelID)
  if (suffix && (DIRECT_VARIANTS as readonly string[]).includes(suffix[1].toLowerCase())) {
    return modelID
  }
  return `${modelID}-${geminiVariant}`
}

/**
 * Fallback convention for Claude when the agent catalog does not provide an
 * exact per-variant ID. It does not know or enumerate concrete models.
 */
export function resolveClaudeDirectModelId(modelID: string, variant: DirectVariant): string {
  const trimmed = String(modelID ?? "").trim().replace(/@(?:default|latest)$/i, "")
  const suffix = /-(minimal|low|medium|high|xhigh|max)$/i.exec(trimmed)
  if (suffix) {
    const base = trimmed.slice(0, suffix.index)
    const level = suffix[1].toLowerCase() === "xhigh" ? "max" : suffix[1].toLowerCase()
    return `${base}-${level}`
  }
  const level = variant === "xhigh" ? "max" : variant
  return `${trimmed}-${level}`
}

/**
 * Fallback convention for GPT when the agent catalog does not provide an
 * exact per-variant ID: it keeps IDs that already end in a level and, if not,
 * appends the requested level. It does not know or enumerate concrete models.
 */
export function resolveGptDirectModelId(modelID: string, variant: DirectVariant): string {
  const trimmed = String(modelID ?? "").trim()
  if (!trimmed) return trimmed
  const suffix = /-([a-z][a-z0-9_]*)$/i.exec(trimmed)
  if (suffix && (DIRECT_VARIANTS as readonly string[]).includes(suffix[1].toLowerCase())) {
    return trimmed
  }
  return `${trimmed}-${variant}`
}

export function thinkingLevelForVariant(variant: DirectVariant): string {
  const normalized = String(variant ?? "").trim().toLowerCase()
  // Google GenerateContent accepts native uppercase thinking-level enums,
  // including XHIGH; never emit an arbitrary 0-100 numeric scale for a variant.
  if (normalized === "minimal" || normalized === "min") return "MINIMAL"
  if (normalized === "low") return "LOW"
  if (normalized === "medium") return "MEDIUM"
  if (normalized === "high") return "HIGH"
  if (normalized === "xhigh" || normalized === "max") return "XHIGH"
  return normalized ? normalized.toUpperCase() : "MEDIUM"
}

/**
 * Converts the numeric/string `thinkingLevel` published by fetchAvailableModels
 * into Google's native enum spelling. The catalog encodes xhigh as 100; it is
 * normalized to XHIGH instead of being forwarded as a numeric 0-100 value.
 */
export function thinkingLevelFromAgentMetadata(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    if (value === 1) return "LOW"
    if (value === 2) return "MEDIUM"
    if (value === 3 || value === 4) return "HIGH"
    if (value === 100) return "XHIGH"
    return undefined
  }
  if (typeof value === "string" && value.trim()) {
    const trimmed = value.trim()
    const numeric = Number(trimmed)
    if (Number.isFinite(numeric)) return thinkingLevelFromAgentMetadata(numeric)
    const normalized = trimmed.toLowerCase().replace(/_/g, "-")
    if (normalized === "min" || normalized === "minimal") return "MINIMAL"
    if (normalized === "low" || normalized === "medium" || normalized === "high") return normalized.toUpperCase()
    if (normalized === "xhigh" || normalized === "max" || normalized === "x-high") return "XHIGH"
    return trimmed.toUpperCase()
  }
  return undefined
}

// ---------------------------------------------------------------------------
// Input / metadata utilities
// ---------------------------------------------------------------------------

function readHeader(request: any, name: string): string | undefined {
  const headers = request?.http?.headers
  if (!headers) return undefined
  if (typeof headers.get === "function") {
    const value = headers.get(name)
    return typeof value === "string" ? value : undefined
  }
  const target = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== target) continue
    if (typeof value === "string") return value
    if (Array.isArray(value) && typeof value[0] === "string") return value[0]
  }
  return undefined
}

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function safeJson(value: unknown): string | undefined {
  try {
    return JSON.stringify(value)
  } catch {
    return undefined
  }
}

export function signatureMetadata(signature: string | undefined): Record<string, any> | undefined {
  return signature ? { [DIRECT_METADATA_KEY]: { thoughtSignature: signature } } : undefined
}

export function getThoughtSignature(native: unknown): string | undefined {
  if (!isRecord(native)) return undefined
  const preferred = native[DIRECT_METADATA_KEY]
  if (isRecord(preferred) && typeof preferred.thoughtSignature === "string" && preferred.thoughtSignature) {
    return preferred.thoughtSignature
  }
  for (const value of Object.values(native)) {
    if (isRecord(value) && typeof value.thoughtSignature === "string" && value.thoughtSignature) {
      return value.thoughtSignature
    }
  }
  return undefined
}

function dataUrlToInline(dataUrl: string): { mimeType: string; data: string } | undefined {
  const match = /^data:([^;,]+)?(?:;[^,]*)?;base64,(.*)$/is.exec(dataUrl)
  if (!match) return undefined
  return { mimeType: match[1] || "application/octet-stream", data: match[2] }
}

function dataToBase64(data: unknown): string | undefined {
  if (typeof data === "string") {
    const inline = dataUrlToInline(data)
    if (inline) return inline.data
    if (/^https?:\/\//i.test(data)) return undefined
    return data
  }
  if (data instanceof Uint8Array) return Buffer.from(data).toString("base64")
  if (data instanceof ArrayBuffer) return Buffer.from(new Uint8Array(data)).toString("base64")
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64")
  }
  return undefined
}

export const DIRECT_MAX_INLINE_MEDIA_BYTES = 15 * 1024 * 1024

function mediaLimitError(message: string): AIError {
  return new AIError({ reason: new AIError.MediaLimit({ message }) })
}

function inlineMediaPart(mimeType: string, data: string, context = "media"): Record<string, any> {
  const bytes = Buffer.byteLength(data, "base64")
  if (bytes > DIRECT_MAX_INLINE_MEDIA_BYTES) {
    throw mediaLimitError(
      `The inline ${context} exceeds the limit of ${DIRECT_MAX_INLINE_MEDIA_BYTES} bytes (${bytes} bytes).`,
    )
  }
  return { inlineData: { mimeType: mimeType || "application/octet-stream", data } }
}

function mediaToGeminiPart(part: any): Record<string, any> | undefined {
  const media = part?.media ?? {}
  const source = media.source ?? part?.source ?? {}
  const mediaType = String(source.mediaType ?? media.mediaType ?? part.mediaType ?? "application/octet-stream")
  if (source.type === "bytes") {
    const data = dataToBase64(source.data)
    if (!data) throw mediaLimitError("The binary attachment contains no data to send to Antigravity.")
    return inlineMediaPart(mediaType, data)
  }
  if (source.type === "base64") {
    const value = typeof source.data === "string" ? source.data : ""
    if (!value) throw mediaLimitError("The base64 attachment is empty.")
    const inline = dataUrlToInline(value)
    if (inline) return inlineMediaPart(String(source.mediaType ?? inline.mimeType), inline.data)
    const data = dataToBase64(value)
    if (!data) throw mediaLimitError("Could not decode the base64 attachment.")
    return inlineMediaPart(mediaType, data)
  }
  if (source.type === "url" && typeof source.url === "string") {
    const inline = dataUrlToInline(source.url)
    if (inline) return inlineMediaPart(String(source.mediaType ?? inline.mimeType), inline.data)
    throw mediaLimitError(
      "Direct mode requires inline media (bytes/base64/data URL). Materialize the file before sending it.",
    )
  }
  if (source.type === "ref") {
    throw mediaLimitError("Direct mode cannot resolve provider media references; send the file inline.")
  }
  return undefined
}

// ---------------------------------------------------------------------------
// Tool schemas: JSON Schema -> Gemini/Cloud Code Schema
// ---------------------------------------------------------------------------

const UNSUPPORTED_SCHEMA_FIELDS = new Set([
  "additionalProperties",
  "$schema",
  "$id",
  "$comment",
  "$ref",
  "$defs",
  "definitions",
  "const",
  "contentMediaType",
  "contentEncoding",
  "if",
  "then",
  "else",
  "not",
  "patternProperties",
  "unevaluatedProperties",
  "unevaluatedItems",
  "dependentRequired",
  "dependentSchemas",
  "propertyNames",
  "minContains",
  "maxContains",
  // Cloud Code's proto Schema does not have these fields (the first caused
  // INVALID_ARGUMENT: Unknown name "exclusiveMinimum" on real tools).
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "uniqueItems",
  "minProperties",
  "maxProperties",
  "examples",
])

function mergeAllOfSchemas(schema: Record<string, any>, allOf: unknown[]): Record<string, any> {
  const merged: Record<string, any> = { ...schema }
  delete merged.allOf
  const properties: Record<string, any> = { ...(isRecord(merged.properties) ? merged.properties : {}) }
  const required = new Set<string>(Array.isArray(merged.required) ? merged.required.map(String) : [])
  for (const rawItem of allOf) {
    if (!isRecord(rawItem)) continue
    const item = Array.isArray(rawItem.allOf) ? mergeAllOfSchemas(rawItem, rawItem.allOf) : rawItem
    if (isRecord(item.properties)) Object.assign(properties, item.properties)
    if (Array.isArray(item.required)) for (const name of item.required) required.add(String(name))
    for (const [key, value] of Object.entries(item)) {
      if (key === "properties" || key === "required" || key === "allOf") continue
      if (merged[key] === undefined) merged[key] = value
    }
  }
  if (Object.keys(properties).length > 0) merged.properties = properties
  if (required.size > 0) merged.required = [...required]
  return merged
}

function inferSchemaType(schema: Record<string, any>): string | undefined {
  if (Array.isArray(schema.type)) {
    return schema.type.find((item) => typeof item === "string" && item.toLowerCase() !== "null")
  }
  if (typeof schema.type === "string") return schema.type
  if (schema.properties || schema.additionalProperties) return "object"
  if (schema.items || schema.prefixItems) return "array"
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    const value = schema.enum.find((item: unknown) => item !== null)
    if (typeof value === "string") return "string"
    if (typeof value === "boolean") return "boolean"
    if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number"
  }
  return undefined
}

function isNullSchemaNode(value: unknown): boolean {
  if (!isRecord(value)) return false
  if (String(value.type ?? "").toLowerCase() === "null") return true
  if (Array.isArray(value.enum) && value.enum.length === 1 && value.enum[0] === null) return true
  return value.const === null
}

/**
 * Rewrites nullable unions (`anyOf: [X, {type:"null"}]`, `type: [X, "null"]`,
 * enums containing null and `const` values) into a nullable marker plus a
 * clean single schema where possible. Agents/MCP servers frequently emit
 * these JSON Schema draft forms, which both Gemini proto Schema and the
 * unified gateway's tool schema subset otherwise reject or misread.
 */
function normalizeNullUnionSource(
  input: Record<string, any>,
  depth = 0,
): { source: Record<string, any>; nullable: boolean } {
  let next: Record<string, any> = { ...input }
  let nullable =
    Array.isArray(next.type) && next.type.some((item: unknown) => String(item).toLowerCase() === "null")
  if (depth < 16 && Array.isArray(next.anyOf)) {
    const branches = next.anyOf.filter((item: unknown) => !isNullSchemaNode(item))
    if (branches.length !== next.anyOf.length) nullable = true
    if (branches.length === 1 && isRecord(branches[0])) {
      const { anyOf: _anyOf, ...rest } = next
      const merged = { ...(branches[0] as Record<string, any>), ...rest }
      const nested = normalizeNullUnionSource(merged, depth + 1)
      return { source: nested.source, nullable: nullable || nested.nullable }
    }
    if (branches.length > 0) next.anyOf = branches
    else delete next.anyOf
  }
  if (next.const !== undefined && next.enum === undefined) {
    next.enum = [next.const]
    delete next.const
  }
  if (Array.isArray(next.enum)) {
    const nonNull = next.enum.filter((item: unknown) => item !== null)
    if (nonNull.length !== next.enum.length) nullable = true
    if (nonNull.length > 0) next.enum = nonNull
    else {
      delete next.enum
      if (Array.isArray(next.type)) next.type = next.type.filter((item: unknown) => String(item).toLowerCase() !== "null")
    }
  }
  return { source: next, nullable }
}

function schemaCacheKey(input: unknown): string | undefined {
  try {
    const key = JSON.stringify(input)
    return typeof key === "string" && key.length <= 200_000 ? key : undefined
  } catch {
    return undefined
  }
}

const geminiSchemaCache = new Map<string, Record<string, any>>()
const directJsonSchemaCache = new Map<string, Record<string, any>>()
const MAX_SCHEMA_CACHE_ENTRIES = 512

function cachedSchema(
  cache: Map<string, Record<string, any>>,
  input: unknown,
  clean: (value: unknown) => Record<string, any>,
): Record<string, any> {
  const key = schemaCacheKey(input)
  if (key === undefined) return clean(input)
  const hit = cache.get(key)
  if (hit) return hit
  const cleaned = clean(input)
  if (cache.size >= MAX_SCHEMA_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, cleaned)
  return cleaned
}

function resolveJsonPointer(root: unknown, ref: string): unknown {
  if (ref === "#") return root
  if (!ref.startsWith("#/")) return undefined
  let current: any = root
  for (const raw of ref.slice(2).split("/")) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~")
    if (Array.isArray(current) && /^\d+$/.test(key)) current = current[Number(key)]
    else if (isRecord(current) && Object.hasOwn(current, key)) current = current[key]
    else return undefined
  }
  return current
}

function dereferenceSchema(
  node: unknown,
  root: unknown,
  stack: ReadonlySet<string>,
  depth: number,
): unknown {
  if (depth > 40) return {}
  if (Array.isArray(node)) return node.map((item) => dereferenceSchema(item, root, stack, depth + 1))
  if (!isRecord(node)) return node
  if (typeof node.$ref === "string" && node.$ref) {
    const ref = node.$ref
    const { $ref: _ref, ...siblings } = node
    const target = resolveJsonPointer(root, ref)
    const name = ref === "#" ? "root" : ref.split("/").filter(Boolean).pop() || ref
    const siblingsResolved = dereferenceSchema(siblings, root, stack, depth + 1)
    const hintBase = isRecord(siblingsResolved) ? siblingsResolved : {}
    if (target === undefined || stack.has(ref) || depth > 20) {
      const existingDesc = typeof hintBase.description === "string" ? hintBase.description : ""
      const hint = `Recursive or unresolved reference: ${name}`
      return {
        ...hintBase,
        type: hintBase.type ?? (isRecord(target) ? inferSchemaType(target) : undefined) ?? "object",
        description: existingDesc ? `${existingDesc} (${hint})` : hint,
      }
    }
    const nextStack = new Set(stack)
    nextStack.add(ref)
    const resolvedTarget = dereferenceSchema(target, root, nextStack, depth + 1)
    if (isRecord(resolvedTarget) && isRecord(hintBase) && Object.keys(hintBase).length > 0) {
      return { ...resolvedTarget, ...hintBase }
    }
    if (isRecord(resolvedTarget)) return resolvedTarget
    return hintBase
  }
  const out: Record<string, any> = {}
  for (const [key, value] of Object.entries(node)) {
    // Definition dictionaries are removed later; no need to resolve them here.
    if (key === "$defs" || key === "definitions") {
      out[key] = value
      continue
    }
    out[key] = dereferenceSchema(value, root, stack, depth + 1)
  }
  return out
}

function normalizeGeminiEnum(values: readonly unknown[]): { values: string[]; hints: string[] } {
  const out: string[] = []
  const hints: string[] = []
  let droppedEmpty = false
  for (const item of values) {
    if (item === null || item === undefined) continue
    let text = ""
    if (typeof item === "string") {
      if (!item.trim()) {
        droppedEmpty = true
        continue
      }
      text = item
    } else if (typeof item === "number" || typeof item === "boolean" || typeof item === "bigint") {
      text = String(item)
    } else {
      const encoded = safeJson(item)
      if (!encoded) continue
      text = encoded
    }
    if (!out.includes(text)) out.push(text)
  }
  // Gemini's proto Schema only accepts enum values as strings; the declared
  // type still controls the JSON type of generated arguments. Empty string is
  // rejected by the backend, so keep it as a description hint when present.
  if (droppedEmpty) hints.push("empty string allowed")
  return { values: out, hints }
}

export function cleanGeminiSchema(input: unknown): Record<string, any> {
  if (!isRecord(input)) return { type: "OBJECT", properties: {} }
  const dereferenced = dereferenceSchema(input, input, new Set(), 0)
  if (!isRecord(dereferenced)) return { type: "OBJECT", properties: {} }
  let source = dereferenced
  if (Array.isArray(source.allOf)) source = mergeAllOfSchemas(source, source.allOf)
  if (Array.isArray(source.oneOf) && !source.anyOf) {
    source = { ...source, anyOf: source.oneOf }
    delete (source as any).oneOf
  }
  const normalized = normalizeNullUnionSource(source)
  source = normalized.source
  const nullableByTypeArray = normalized.nullable
  const properties = isRecord(source.properties) ? source.properties : undefined
  const result: Record<string, any> = {}
  const hints: string[] = []

  for (const [key, value] of Object.entries(source)) {
    if (UNSUPPORTED_SCHEMA_FIELDS.has(key)) continue
    if (key === "type") {
      const inferred = inferSchemaType(source)
      if (inferred) result.type = inferred.toUpperCase()
      continue
    }
    if (key === "properties" && isRecord(value)) {
      const cleaned: Record<string, any> = {}
      for (const [propName, propSchema] of Object.entries(value)) {
        // Boolean sub-schemas (JSON Schema `true`/`false`) are not valid
        // Gemini Schema objects; skip them rather than turning them into
        // spurious object properties.
        if (!isRecord(propSchema)) continue
        cleaned[propName] = cleanGeminiSchema(propSchema)
      }
      result.properties = cleaned
      continue
    }
    if (key === "items") {
      if (Array.isArray(value)) {
        const first = value.find(isRecord)
        if (first) result.items = cleanGeminiSchema(first)
      } else if (isRecord(value)) {
        result.items = cleanGeminiSchema(value)
      }
      continue
    }
    if (key === "prefixItems" && Array.isArray(value)) {
      const first = value.find(isRecord)
      if (!result.items && first) result.items = cleanGeminiSchema(first)
      continue
    }
    if (key === "required" && Array.isArray(value)) {
      if (properties) {
        const valid = value.filter(
          (name) => typeof name === "string" && Object.hasOwn(properties, name) && isRecord(properties[name]),
        )
        if (valid.length > 0) result.required = [...new Set(valid)]
      } else {
        result.required = value.filter((name) => typeof name === "string")
      }
      continue
    }
    if (key === "anyOf" && Array.isArray(value)) {
      const branches = value.filter(isRecord).map((item) => cleanGeminiSchema(item))
      if (branches.length > 0) result.anyOf = branches
      continue
    }
    if (key === "enum") {
      if (Array.isArray(value)) {
        const normalizedEnum = normalizeGeminiEnum(value)
        if (normalizedEnum.values.length > 0) result.enum = normalizedEnum.values
        hints.push(...normalizedEnum.hints)
      } else if (typeof value === "string" && value.trim()) {
        result.enum = [value]
      }
      continue
    }
    if (key === "default") {
      result.default = value
      continue
    }
    if (key === "propertyOrdering" && Array.isArray(value)) {
      const ordering = value.filter((name): name is string => typeof name === "string")
      if (ordering.length > 0) result.propertyOrdering = ordering
      continue
    }
    result[key] = value
  }

  if (!result.type) {
    const inferred = inferSchemaType(source)
    if (inferred) result.type = inferred.toUpperCase()
  }
  if (nullableByTypeArray && result.nullable === undefined) result.nullable = true
  if (result.type === "ARRAY" && !result.items) result.items = { type: "STRING" }
  if (result.type === "OBJECT" && !result.properties) result.properties = {}
  if (result.required && result.properties) {
    const valid = result.required.filter((name: string) => Object.hasOwn(result.properties, name))
    if (valid.length > 0) result.required = valid
    else delete result.required
  }
  if (result.properties && Object.keys(result.properties).length > 0) {
    const baseOrder = Object.keys(result.properties)
    if (!Array.isArray(result.propertyOrdering)) {
      result.propertyOrdering = baseOrder
    } else {
      const filtered = result.propertyOrdering.filter((name: string) => Object.hasOwn(result.properties, name))
      result.propertyOrdering = filtered.length > 0 ? filtered : baseOrder
    }
  }
  if (hints.length > 0) {
    const existing = typeof result.description === "string" ? result.description.trim() : ""
    const additions = hints.filter((hint) => !existing.includes(hint)).map((hint) => `(${hint})`)
    if (additions.length > 0) result.description = existing ? `${existing} ${additions.join(" ")}` : additions.join(" ")
  }
  return result
}

const UNSUPPORTED_JSON_SCHEMA_FIELDS = new Set([
  ...UNSUPPORTED_SCHEMA_FIELDS,
  // The unified gateway rejects or normalizes these fields in tool parameters.
  "default",
  "title",
  "additionalProperties",
  "const",
])

/**
 * Cleans a JSON Schema for `parametersJsonSchema` (Claude/GPT tools on the
 * Antigravity unified gateway). Unlike `cleanGeminiSchema`, types are
 * lowercase and the schema keeps the standard JSON Schema shape.
 */
export function cleanDirectJsonSchema(input: unknown): Record<string, any> {
  if (!isRecord(input)) return { type: "object", properties: {} }
  const dereferenced = dereferenceSchema(input, input, new Set(), 0)
  if (!isRecord(dereferenced)) return { type: "object", properties: {} }
  let source = dereferenced
  if (Array.isArray(source.allOf)) source = mergeAllOfSchemas(source, source.allOf)
  if (Array.isArray(source.oneOf) && !source.anyOf) {
    source = { ...source, anyOf: source.oneOf }
    delete (source as any).oneOf
  }
  const normalized = normalizeNullUnionSource(source)
  source = normalized.source
  const nullableByTypeArray = normalized.nullable
  let explicitNullable = false
  const properties = isRecord(source.properties) ? source.properties : undefined
  const result: Record<string, any> = {}

  for (const [key, value] of Object.entries(source)) {
    if (UNSUPPORTED_JSON_SCHEMA_FIELDS.has(key)) continue
    if (key === "type") {
      const inferred = inferSchemaType(source)
      if (inferred) result.type = inferred.toLowerCase()
      continue
    }
    if (key === "properties" && isRecord(value)) {
      const cleaned: Record<string, any> = {}
      for (const [propName, propSchema] of Object.entries(value)) {
        if (!isRecord(propSchema)) continue
        cleaned[propName] = cleanDirectJsonSchema(propSchema)
      }
      result.properties = cleaned
      continue
    }
    if (key === "items") {
      if (Array.isArray(value)) {
        const first = value.find(isRecord)
        if (first) result.items = cleanDirectJsonSchema(first)
      } else if (isRecord(value)) {
        result.items = cleanDirectJsonSchema(value)
      }
      continue
    }
    if (key === "prefixItems" && Array.isArray(value)) {
      const first = value.find(isRecord)
      if (!result.items && first) result.items = cleanDirectJsonSchema(first)
      continue
    }
    if (key === "required" && Array.isArray(value)) {
      if (properties) {
        const valid = value.filter(
          (name) => typeof name === "string" && Object.hasOwn(properties, name) && isRecord(properties[name]),
        )
        if (valid.length > 0) result.required = [...new Set(valid)]
      } else {
        result.required = value.filter((name) => typeof name === "string")
      }
      continue
    }
    if (key === "anyOf" && Array.isArray(value)) {
      const branches = value.filter(isRecord).map((item) => cleanDirectJsonSchema(item))
      if (branches.length > 0) result.anyOf = branches
      continue
    }
    if (key === "nullable") {
      if (value === true) explicitNullable = true
      continue
    }
    result[key] = value
  }

  if (!result.type) {
    const inferred = inferSchemaType(source)
    if (inferred) result.type = inferred.toLowerCase()
  }
  if (nullableByTypeArray || explicitNullable) {
    const description = typeof result.description === "string" ? result.description : ""
    if (!description.includes("nullable")) {
      result.description = description ? `${description} (nullable)` : "nullable"
    }
  }
  if (result.type === "array" && !result.items) result.items = { type: "string" }
  if (result.type === "object" && !result.properties) result.properties = {}
  if (result.required && result.properties) {
    const valid = result.required.filter((name: string) => Object.hasOwn(result.properties, name))
    if (valid.length > 0) result.required = valid
    else delete result.required
  }
  return result
}

// ---------------------------------------------------------------------------
// Tools: flat names and declarations
// ---------------------------------------------------------------------------

export function sanitizeToolName(raw: string): string {
  return String(raw || "tool").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64) || "tool"
}

export interface FlatToolDefinition {
  readonly rawName: string
  readonly apiName: string
  readonly name: string
  readonly namespace?: string
  readonly description: string
  readonly inputSchema: Record<string, any>
}

export interface ToolNameMap {
  readonly toApi: ReadonlyMap<string, string>
  readonly toRaw: ReadonlyMap<string, string>
}

export interface ToolRegistry {
  /** Tools active at the end of the conversation (the ones that get declared). */
  readonly definitions: readonly FlatToolDefinition[]
  /** All tools seen (including retired ones) for resolving history. */
  readonly allDefinitions: readonly FlatToolDefinition[]
  readonly names: ToolNameMap
  readonly updates: readonly { readonly added: readonly string[]; readonly removed: readonly string[] }[]
}

interface RawToolDefinition {
  readonly rawName: string
  readonly name: string
  readonly namespace?: string
  readonly description: string
  readonly inputSchema: Record<string, any>
}

function collectRawToolDefinitions(tools: unknown, namespacePath: readonly string[] = []): RawToolDefinition[] {
  if (!Array.isArray(tools)) return []
  const collected: RawToolDefinition[] = []
  const walk = (entries: unknown[], prefix: readonly string[]) => {
    for (const entry of entries) {
      if (!isRecord(entry)) continue
      if (entry.type === "namespace" && Array.isArray(entry.tools)) {
        walk(entry.tools, [...prefix, String(entry.name ?? "namespace")])
        continue
      }
      const name = String(entry.name ?? "").trim()
      if (!name) continue
      const rawName = [...prefix, name].join("_")
      const namespace = prefix.length > 0 ? prefix.join(".") : undefined
      const schema = entry.inputSchema ?? entry.parameters ?? entry.input_schema ?? { type: "object", properties: {} }
      collected.push({
        rawName,
        name,
        ...(namespace ? { namespace } : {}),
        description: String(entry.description ?? ""),
        inputSchema: (isRecord(schema) ? schema : { type: "object", properties: {} }) as Record<string, any>,
      })
    }
  }
  walk(tools, namespacePath)
  const seen = new Set<string>()
  return collected.filter((item) => {
    if (seen.has(item.rawName)) return false
    seen.add(item.rawName)
    return true
  })
}

function assignApiNames(items: readonly RawToolDefinition[]): FlatToolDefinition[] {
  const used = new Map<string, number>()
  return items.map((item) => {
    let apiName = sanitizeToolName(item.rawName)
    const count = used.get(apiName) ?? 0
    used.set(apiName, count + 1)
    if (count > 0) apiName = `${apiName.slice(0, 61)}_${count + 1}`
    return { ...item, apiName }
  })
}

export function buildToolNameMap(definitions: readonly FlatToolDefinition[]): ToolNameMap {
  const toApi = new Map<string, string>()
  const toRaw = new Map<string, string>()
  for (const def of definitions) {
    toApi.set(def.rawName, def.apiName)
    if (def.namespace) {
      toApi.set(`${def.namespace}.${def.name}`, def.apiName)
      toApi.set(`${def.namespace}_${def.name}`, def.apiName)
    } else if (!toApi.has(def.name)) {
      toApi.set(def.name, def.apiName)
    }
    toRaw.set(def.apiName, def.rawName)
  }
  return { toApi, toRaw }
}

export function buildToolRegistry(requestTools: unknown, messages: readonly any[] = []): ToolRegistry {
  const allRaw = new Map<string, RawToolDefinition>()
  const activeRaw = new Map<string, RawToolDefinition>()
  const updates: Array<{ added: string[]; removed: string[] }> = []
  const initial = collectRawToolDefinitions(requestTools)
  for (const item of initial) {
    allRaw.set(item.rawName, item)
    activeRaw.set(item.rawName, item)
  }
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!isRecord(message) || message.role !== "system" || !isRecord(message.tools)) continue
    const changes = message.tools
    const removeList = Array.isArray(changes.remove)
      ? changes.remove.filter((item: unknown): item is string => typeof item === "string" && item.length > 0)
      : []
    const removed: string[] = []
    for (const name of removeList) {
      for (const [rawName, def] of [...activeRaw.entries()]) {
        if (rawName === name || def.name === name || sanitizeToolName(rawName) === sanitizeToolName(name)) {
          activeRaw.delete(rawName)
          removed.push(rawName)
        }
      }
    }
    const addedDefs = collectRawToolDefinitions(changes.add)
    const added: string[] = []
    for (const def of addedDefs) {
      activeRaw.set(def.rawName, def)
      allRaw.set(def.rawName, def)
      added.push(def.rawName)
    }
    if (added.length > 0 || removed.length > 0) updates.push({ added, removed })
  }
  const flatAll = assignApiNames([...allRaw.values()])
  const byRaw = new Map<string, FlatToolDefinition>(flatAll.map((def) => [def.rawName, def]))
  const activeFlat = [...activeRaw.values()]
    .map((raw) => byRaw.get(raw.rawName))
    .filter((def): def is FlatToolDefinition => Boolean(def))
  return {
    definitions: activeFlat,
    allDefinitions: flatAll,
    names: buildToolNameMap(flatAll),
    updates,
  }
}

export function collectToolDefinitions(tools: unknown, namespacePath: readonly string[] = []): FlatToolDefinition[] {
  return assignApiNames(collectRawToolDefinitions(tools, namespacePath))
}

export function apiToolNameForPart(part: any, names: ToolNameMap): string {
  const plain = typeof part?.name === "string" ? part.name : "tool"
  const namespace = typeof part?.namespace === "string" && part.namespace ? part.namespace : undefined
  const candidates: string[] = []
  if (namespace) {
    candidates.push(`${namespace}_${plain}`, `${namespace}.${plain}`)
  }
  candidates.push(plain)
  for (const candidate of candidates) {
    const found = names.toApi.get(candidate)
    if (found) return found
  }
  return sanitizeToolName(namespace ? `${namespace}_${plain}` : plain)
}

function stableToolDefinitions(definitions: readonly FlatToolDefinition[]): FlatToolDefinition[] {
  return [...definitions].sort((a, b) => {
    if (a.apiName < b.apiName) return -1
    if (a.apiName > b.apiName) return 1
    if (a.rawName < b.rawName) return -1
    if (a.rawName > b.rawName) return 1
    return 0
  })
}

function toolDeclarations(definitions: readonly FlatToolDefinition[]): any[] {
  return definitions.map((def) => ({
    name: def.apiName,
    description: def.description,
    parameters: cachedSchema(geminiSchemaCache, def.inputSchema, cleanGeminiSchema),
  }))
}

/**
 * Claude/GPT on the unified gateway use raw JSON Schema in
 * `parametersJsonSchema` (not Gemini's proto Schema in `parameters`).
 */
function jsonSchemaToolDeclarations(definitions: readonly FlatToolDefinition[]): any[] {
  return definitions.map((def) => ({
    name: def.apiName,
    description: def.description,
    parametersJsonSchema: cachedSchema(directJsonSchemaCache, def.inputSchema, cleanDirectJsonSchema),
  }))
}

function lowerToolConfig(
  toolChoice: any,
  names: ToolNameMap,
  definitions: readonly FlatToolDefinition[],
  defaultMode: "VALIDATED" | "AUTO" = "AUTO",
): any | undefined {
  if (definitions.length === 0) return undefined
  if (!isRecord(toolChoice)) return { functionCallingConfig: { mode: defaultMode } }
  const type = toolChoice.type
  if (type === "none") return { functionCallingConfig: { mode: "NONE" } }
  if (type === "required") return { functionCallingConfig: { mode: "ANY" } }
  if (type === "tool") {
    const requested = String(toolChoice.name ?? "")
    const apiName =
      names.toApi.get(requested) ??
      names.toApi.get(requested.replace(/\./g, "_")) ??
      (requested ? sanitizeToolName(requested) : undefined)
    return {
      functionCallingConfig: {
        mode: "ANY",
        ...(apiName ? { allowedFunctionNames: [apiName] } : {}),
      },
    }
  }
  return { functionCallingConfig: { mode: defaultMode } }
}

// ---------------------------------------------------------------------------
// OpenCode messages -> Gemini contents
// ---------------------------------------------------------------------------

function getNative(part: any): unknown {
  return part?.native ?? part?.providerMetadata
}

function extractSystemText(system: unknown): string | undefined {
  if (typeof system === "string") return system.trim() || undefined
  if (!Array.isArray(system)) return undefined
  const texts: string[] = []
  for (const part of system) {
    const text = typeof part?.text === "string" ? part.text.trim() : ""
    if (text) texts.push(text)
  }
  return texts.length > 0 ? texts.join("\n\n") : undefined
}

function escapeSystemUpdateText(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

function toolResultPayload(part: any): { response: Record<string, any>; text: string } {
  const result = part?.result
  if (result === undefined || result === null) return { response: { output: "" }, text: "" }
  if (typeof result === "string") return { response: { output: result }, text: result }
  if (!isRecord(result)) {
    const text = String(result)
    return { response: { output: text }, text }
  }
  if (result.type === "content") return { response: { output: "" }, text: "" }
  if (result.type === "text") {
    const text = typeof result.value === "string" ? result.value : safeJson(result.value) ?? String(result.value ?? "")
    return { response: { output: text }, text }
  }
  if (result.type === "error") {
    const value = result.value
    const text = typeof value === "string" ? value : safeJson(value) ?? String(value ?? "")
    return { response: { error: text || "Tool execution failed" }, text }
  }
  if (result.type === "json") {
    const value = result.value
    return {
      response: { output: value === undefined ? null : value },
      text: safeJson(value) ?? String(value ?? ""),
    }
  }
  const value = result.value
  const text = safeJson(value) ?? String(value ?? "")
  return { response: { output: value === undefined ? null : value }, text }
}

function toolResultPart(part: any, names: ToolNameMap): any {
  const name = apiToolNameForPart(part, names)
  const id = typeof part?.id === "string" && part.id ? part.id : undefined
  const result = part?.result
  if (isRecord(result) && result.type === "content" && Array.isArray(result.value)) {
    const texts: string[] = []
    const media: any[] = []
    for (const item of result.value) {
      if (isRecord(item) && item.type === "text" && typeof item.text === "string") {
        texts.push(item.text)
        continue
      }
      if (isRecord(item) && item.type === "file") {
        const uri = typeof item.uri === "string" ? item.uri : ""
        const mime = typeof item.mime === "string" ? item.mime : "application/octet-stream"
        const inlineDataUrl = dataUrlToInline(uri)
        if (inlineDataUrl) {
          media.push(inlineMediaPart(item.mime || inlineDataUrl.mimeType, inlineDataUrl.data, "tool file"))
        } else if (item.mime && uri && !/^(https?|file|gs):/i.test(uri)) {
          try {
            media.push(inlineMediaPart(mime, uri, "tool file"))
          } catch {
            texts.push(`[file ${item.name ?? uri} (${mime})]`)
          }
        } else if (uri) {
          texts.push(`[file ${item.name ?? uri}${item.mime ? ` (${item.mime})` : ""}]`)
        }
      }
    }
    return {
      functionResponse: {
        ...(id ? { id } : {}),
        name,
        response: { output: texts.join("\n") },
        ...(media.length > 0 ? { parts: media } : {}),
      },
    }
  }
  const payload = toolResultPayload(part)
  return {
    functionResponse: {
      ...(id ? { id } : {}),
      name,
      response: payload.response,
    },
  }
}

export function buildGeminiContents(
  messages: readonly any[],
  tools: unknown,
  registry?: ToolRegistry,
): any[] {
  const resolvedRegistry = registry ?? buildToolRegistry(tools, messages)
  const names = resolvedRegistry.names
  const contents: any[] = []

  for (const rawMessage of Array.isArray(messages) ? messages : []) {
    if (!isRecord(rawMessage)) continue
    const role = String(rawMessage.role ?? "")

    if (role === "system") {
      const parts = Array.isArray(rawMessage.content) ? rawMessage.content : []
      const texts = parts
        .filter((part: any) => part?.type === "text" && typeof part.text === "string")
        .map((part: any) => part.text)
      if (texts.length === 0) continue
      const update = `<system-update>\n${escapeSystemUpdateText(texts.join("\n"))}\n</system-update>`
      const previous = contents.at(-1)
      const carriesFunctionResponse = Boolean(
        previous?.role === "user" && (previous.parts ?? []).some((item: any) => "functionResponse" in item),
      )
      if (previous?.role === "user" && !carriesFunctionResponse) {
        contents[contents.length - 1] = { role: "user", parts: [...(previous.parts ?? []), { text: update }] }
      } else {
        contents.push({ role: "user", parts: [{ text: update }] })
      }
      continue
    }

    if (role === "user") {
      const parts: any[] = []
      const content = Array.isArray(rawMessage.content)
        ? rawMessage.content
        : typeof rawMessage.content === "string"
          ? [{ type: "text", text: rawMessage.content }]
          : []
      for (const part of content) {
        if (!isRecord(part)) continue
        if (part.type === "text" && typeof part.text === "string") {
          if (part.text.length > 0) parts.push({ text: part.text })
          continue
        }
        if (part.type === "media") {
          const media = mediaToGeminiPart(part)
          if (media) parts.push(media)
          continue
        }
      }
      if (parts.length > 0) contents.push({ role: "user", parts })
      continue
    }

    if (role === "assistant") {
      const parts: any[] = []
      let firstToolCallInContent = true
      const content = Array.isArray(rawMessage.content)
        ? rawMessage.content
        : typeof rawMessage.content === "string"
          ? [{ type: "text", text: rawMessage.content }]
          : []
      for (const part of content) {
        if (!isRecord(part)) continue
        const native = getNative(part)
        const signature = getThoughtSignature(native)
        if (part.type === "text" && typeof part.text === "string") {
          if (part.text.length === 0 && !signature) continue
          parts.push({ text: part.text, ...(signature ? { thoughtSignature: signature } : {}) })
          continue
        }
        if (part.type === "reasoning" && typeof part.text === "string") {
          if (part.text.length === 0 && !signature) continue
          parts.push({ text: part.text, thought: true, ...(signature ? { thoughtSignature: signature } : {}) })
          continue
        }
        if (part.type === "media") {
          const media = mediaToGeminiPart(part)
          if (media) parts.push({ ...media, ...(signature ? { thoughtSignature: signature } : {}) })
          continue
        }
        if (part.type === "tool-call") {
          if (part.providerExecuted === true) continue
          const name = apiToolNameForPart(part, names)
          const input = isRecord(part.input) ? part.input : part.input === undefined ? {} : { value: part.input }
          const fnCall: Record<string, any> = {
            ...(typeof part.id === "string" && part.id ? { id: part.id } : {}),
            name,
            args: input,
          }
          let thoughtSignature: string | undefined
          if (firstToolCallInContent) {
            thoughtSignature = signature ?? SKIP_THOUGHT_SIGNATURE
          }
          firstToolCallInContent = false
          parts.push({
            functionCall: fnCall,
            ...(thoughtSignature ? { thoughtSignature } : {}),
          })
          continue
        }
      }
      if (parts.length > 0) contents.push({ role: "model", parts })
      continue
    }

    if (role === "tool") {
      const content = Array.isArray(rawMessage.content)
        ? rawMessage.content
        : rawMessage.content && typeof rawMessage.content === "object"
          ? [rawMessage.content]
          : []
      const parts: any[] = []
      for (const part of content) {
        if (!isRecord(part) || part.type !== "tool-result") continue
        if (part.providerExecuted === true) continue
        parts.push(toolResultPart(part, names))
      }
      if (parts.length === 0) continue
      const previous = contents.at(-1)
      if (previous?.role === "user" && (previous.parts ?? []).some((item: any) => "functionResponse" in item)) {
        contents[contents.length - 1] = { role: "user", parts: [...(previous.parts ?? []), ...parts] }
      } else {
        contents.push({ role: "user", parts })
      }
      continue
    }
  }
  return contents
}

// ---------------------------------------------------------------------------
// Building the Cloud Code body
// ---------------------------------------------------------------------------

export function directSessionId(sessionID: string): string {
  const digest = crypto.createHash("sha256").update(sessionID || "opencode").digest()
  const value = digest.readBigUInt64BE(0) & 0x7fffffffffffffffn
  return `-${value.toString()}`
}

export interface DirectRequestArgs {
  readonly modelID: string
  readonly variant?: string
  readonly request: any
  readonly sessionID: string
  /** Cache-affinity key (OpenCode shares a parent's or fork source's affinity). */
  readonly affinity?: string
  /** Agent catalog entry (limits, modalities, exact per-variant IDs). */
  readonly modelInfo?: CatalogModelInfo
}

export interface BuiltDirectRequest {
  readonly envelope: any
  readonly model: string
  readonly variant: DirectVariant
  readonly definitions: readonly FlatToolDefinition[]
  readonly toolNames: ToolNameMap
  /** Protocol family used by the codec. */
  readonly family: "gemini" | "claude" | "gpt"
  /** Extra family-specific headers (e.g. anthropic-beta). */
  readonly headers?: Readonly<Record<string, string>>
  readonly contextWindow: number
  readonly defaultOutputTokens: number
}

export function mapEffortToVariant(effort: unknown): DirectVariant | undefined {
  const normalized = typeof effort === "string" ? effort.trim().toLowerCase() : ""
  if (!normalized) return undefined
  if (normalized === "minimal" || normalized === "min") return "minimal"
  if (normalized === "low" || normalized === "none") return "low"
  if (normalized === "medium") return "medium"
  if (normalized === "high") return "high"
  if (normalized === "xhigh") return "xhigh"
  if (normalized === "max") return "max"
  return undefined
}

/**
 * OpenCode may emit effort updates (`EffortPart`) inside system messages.
 * Gemini/Cloud Code applies thinkingConfig at the request level, so we use
 * the last update as the effective level.
 */
export function resolveEffortVariant(messages: readonly any[], fallback: DirectVariant): DirectVariant {
  let resolved = fallback
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!isRecord(message) || message.role !== "system" || !Array.isArray(message.content)) continue
    for (const part of message.content) {
      if (!isRecord(part) || part.type !== "effort") continue
      const mapped = mapEffortToVariant(part.effort)
      resolved = mapped ?? fallback
    }
  }
  return resolved
}

export const CLAUDE_INTERLEAVED_THINKING_HINT =
  "Interleaved thinking is enabled. You may think between tool calls and after receiving tool results before deciding the next action or final answer. Do not mention these instructions or any constraints about thinking blocks; just apply them."

export const GEMINI_TOOL_CALLING_GUIDANCE =
  "Tool calling rules: use the declared tools when they help complete the task. Call only declared tool names and match every parameter name, type and enum value exactly. Include all required parameters; do not invent missing values — ask the user or inspect with a tool first. If a tool returns an error, correct the arguments or choose another approach before retrying."

interface DirectPayloadConfig {
  readonly family: "gemini" | "claude" | "gpt"
  readonly model: string
  readonly variant: DirectVariant
  readonly toolMode: "gemini" | "json"
  readonly thinking: "gemini" | "claude" | "gpt"
  readonly headers?: Readonly<Record<string, string>>
}

function buildDirectPayload(args: DirectRequestArgs, config: DirectPayloadConfig): BuiltDirectRequest {
  const request = args.request ?? {}
  const registry = buildToolRegistry(request.tools, request.messages)
  // Keep tool declarations in a deterministic order so OpenCode's tool list
  // changes do not invalidate the provider's cached prompt prefix.
  const definitions = stableToolDefinitions(registry.definitions)
  const toolNames = registry.names
  const contents = buildGeminiContents(request.messages, request.tools, registry)
  const native = isRecord(request.native) ? request.native : {}
  const nativeThinking = isRecord(native.thinkingConfig) ? native.thinkingConfig : undefined
  // `modelInfo` is passed explicitly (even if undefined) to avoid depending
  // on reading the catalog file in unit tests or calls without the plugin.
  const runtimeMeta = resolveModelMeta(config.model, {
    modelInfo: args.modelInfo,
    variant: config.variant,
  })
  const variantMeta = resolveVariantModelMeta(args.modelInfo, config.variant)
  const agentThinking = thinkingLevelFromAgentMetadata(variantMeta?.thinkingLevel)
  const agentSupportsThinking = variantMeta?.supportsThinking !== false
  const generationConfig: Record<string, any> = {
    maxOutputTokens:
      typeof request.maxTokens === "number" && Number.isFinite(request.maxTokens) && request.maxTokens > 0
        ? Math.floor(request.maxTokens)
        : runtimeMeta.output,
  }

  let includeThoughts = true
  if ((config.thinking === "gemini" || config.thinking === "claude") && agentSupportsThinking) {
    const thinkingConfig: Record<string, any> = {
      includeThoughts:
        typeof nativeThinking?.includeThoughts === "boolean" ? nativeThinking.includeThoughts : true,
    }
    includeThoughts = thinkingConfig.includeThoughts
    const nativeBudget =
      typeof nativeThinking?.thinkingBudget === "number" && Number.isFinite(nativeThinking.thinkingBudget)
        ? nativeThinking.thinkingBudget
        : typeof nativeThinking?.thinking_budget === "number" && Number.isFinite(nativeThinking.thinking_budget)
          ? nativeThinking.thinking_budget
          : undefined
    if (typeof nativeThinking?.thinkingLevel === "string" && nativeThinking.thinkingLevel) {
      thinkingConfig.thinkingLevel =
        thinkingLevelFromAgentMetadata(nativeThinking.thinkingLevel) ?? nativeThinking.thinkingLevel
    } else if (nativeBudget !== undefined) {
      thinkingConfig.thinkingBudget = nativeBudget
    } else if (agentThinking !== undefined) {
      // Level reported by the agent (1/2/3/100 or string) normalized to a native enum.
      thinkingConfig.thinkingLevel = agentThinking
    } else {
      thinkingConfig.thinkingLevel = thinkingLevelForVariant(config.variant)
    }
    generationConfig.thinkingConfig = thinkingConfig
  } else if (config.thinking === "gpt" && nativeThinking && agentSupportsThinking) {
    // GPT/OSS models usually fix the effort in their ID; thinkingConfig is
    // only sent if the user explicitly forces it in request.native.
    const thinkingConfig: Record<string, any> = {}
    if (typeof nativeThinking.includeThoughts === "boolean") thinkingConfig.includeThoughts = nativeThinking.includeThoughts
    if (typeof nativeThinking.thinkingLevel === "string" && nativeThinking.thinkingLevel) {
      thinkingConfig.thinkingLevel = nativeThinking.thinkingLevel
    } else if (typeof nativeThinking.thinkingBudget === "number" && Number.isFinite(nativeThinking.thinkingBudget)) {
      thinkingConfig.thinkingBudget = nativeThinking.thinkingBudget
    }
    if (Object.keys(thinkingConfig).length > 0) generationConfig.thinkingConfig = thinkingConfig
  }

  for (const key of ["temperature", "topP", "topK", "frequencyPenalty", "presencePenalty", "seed"] as const) {
    const value = request[key]
    if (typeof value === "number" && Number.isFinite(value)) generationConfig[key] = value
  }
  if (Array.isArray(request.stop) && request.stop.length > 0) {
    generationConfig.stopSequences = request.stop.filter((item: unknown) => typeof item === "string")
  }

  let systemText = extractSystemText(request.system)
  if (config.thinking === "claude" && definitions.length > 0 && includeThoughts && agentSupportsThinking) {
    systemText = systemText ? `${systemText}\n\n${CLAUDE_INTERLEAVED_THINKING_HINT}` : CLAUDE_INTERLEAVED_THINKING_HINT
  }
  if (config.family === "gemini" && definitions.length > 0) {
    systemText = systemText
      ? `${systemText}\n\n${GEMINI_TOOL_CALLING_GUIDANCE}`
      : GEMINI_TOOL_CALLING_GUIDANCE
  }
  const declarations =
    config.toolMode === "json" ? jsonSchemaToolDeclarations(definitions) : toolDeclarations(definitions)

  const inner: Record<string, any> = {
    contents:
      contents.length > 0
        ? contents
        : [{ role: "user", parts: [{ text: "Continue." }] }],
    ...(systemText ? { systemInstruction: { role: "user", parts: [{ text: systemText }] } } : {}),
    ...(definitions.length > 0
      ? {
          tools: [{ functionDeclarations: declarations }],
        }
      : {}),
    generationConfig,
    sessionId: directSessionId(args.affinity ?? args.sessionID),
  }
  if (typeof native.cachedContent === "string" && native.cachedContent) inner.cachedContent = native.cachedContent
  if (Array.isArray(native.safetySettings) && native.safetySettings.length > 0) {
    inner.safetySettings = native.safetySettings
  }
  if (typeof native.serviceTier === "string" && native.serviceTier) inner.serviceTier = native.serviceTier
  // Gemini defaults to VALIDATED function-calling mode when tools are present:
  // the model still chooses between text and tool calls, but arguments are
  // constrained to the declared schema (required fields, enums, types).
  const toolConfig =
    isRecord(native.toolConfig) && isRecord(native.toolConfig.functionCallingConfig)
      ? native.toolConfig
      : lowerToolConfig(
          request.toolChoice,
          toolNames,
          definitions,
          config.family === "gemini" ? "VALIDATED" : "AUTO",
        )
  if (toolConfig && definitions.length > 0) inner.toolConfig = toolConfig

  const envelope = {
    project: DIRECT_PROJECT,
    requestId: `agent-${crypto.randomUUID()}`,
    request: inner,
    model: config.model,
    userAgent: "antigravity",
    requestType: "agent",
  }
  return {
    envelope,
    model: config.model,
    variant: config.variant,
    definitions,
    toolNames,
    family: config.family,
    ...(config.headers ? { headers: config.headers } : {}),
    contextWindow: runtimeMeta.context,
    defaultOutputTokens: runtimeMeta.output,
  }
}

/**
 * If the agent catalog provides the exact ID for the chosen variant, it is
 * used as-is. This lets new models or fixed IDs work without name-based rules.
 */
function resolveMappedApiModelId(args: DirectRequestArgs, variant: DirectVariant): string | undefined {
  const info = args.modelInfo
  if (!info) return undefined
  const key = findVariantKey(info, variant)
  if (key) {
    const apiModelId = info.variantModelIds?.[key] ?? info.variantMeta?.[key]?.apiModelId
    if (apiModelId) return apiModelId
  }
  if (info.apiModelId) return info.apiModelId
  if (!info.variants || info.variants.length === 0) return String(args.modelID ?? "").trim()
  return undefined
}

/** Gemini codec: GenerateContent envelope with Gemini proto Schema in `parameters`. */
export function buildDirectRequestBody(args: DirectRequestArgs): BuiltDirectRequest {
  const request = args.request ?? {}
  const baseVariant = resolveDirectVariant(args.modelID, args.variant, args.modelInfo?.defaultVariant)
  const variant = resolveEffortVariant(request.messages, baseVariant)
  const model = resolveMappedApiModelId(args, variant) ?? resolveDirectModelId(args.modelID, variant)
  return buildDirectPayload(args, {
    family: "gemini",
    model,
    variant,
    toolMode: "gemini",
    thinking: "gemini",
  })
}

/**
 * Claude codec: the unified gateway accepts the same GenerateContent envelope
 * with the ID announced by the agent, JSON Schema in `parametersJsonSchema`,
 * native thinking (thinkingLevel), and `anthropic-beta` for interleaved thinking.
 */
export function buildClaudeDirectRequestBody(args: DirectRequestArgs): BuiltDirectRequest {
  const request = args.request ?? {}
  const baseVariant = resolveDirectVariant(args.modelID, args.variant, args.modelInfo?.defaultVariant)
  const variant = resolveEffortVariant(request.messages, baseVariant)
  const model = resolveMappedApiModelId(args, variant) ?? resolveClaudeDirectModelId(args.modelID, variant)
  return buildDirectPayload(args, {
    family: "claude",
    model,
    variant,
    toolMode: "json",
    thinking: "claude",
    headers: { "anthropic-beta": "interleaved-thinking-2025-05-14" },
  })
}

/**
 * GPT/OpenAI codec: same GenerateContent envelope, JSON Schema in
 * `parametersJsonSchema`, no thinkingConfig by default (the level and exact
 * ID are announced by the agent for each variant).
 */
export function buildGptDirectRequestBody(args: DirectRequestArgs): BuiltDirectRequest {
  const request = args.request ?? {}
  const baseVariant = resolveDirectVariant(args.modelID, args.variant, args.modelInfo?.defaultVariant)
  const variant = resolveEffortVariant(request.messages, baseVariant)
  const model = resolveMappedApiModelId(args, variant) ?? resolveGptDirectModelId(args.modelID, variant)
  return buildDirectPayload(args, {
    family: "gpt",
    model,
    variant,
    toolMode: "json",
    thinking: "gpt",
  })
}

// ---------------------------------------------------------------------------
// Codec selector by model family
// ---------------------------------------------------------------------------

export type DirectModelFamilyInfo = Pick<
  CatalogModelInfo,
  "protocolFamily" | "apiProvider" | "modelProvider"
>

export interface DirectCodec {
  readonly id: "gemini" | "claude" | "gpt"
  readonly matches: (modelID: string, info?: DirectModelFamilyInfo) => boolean
  readonly build: (args: DirectRequestArgs) => BuiltDirectRequest
}

/**
 * Direct mode speaks the unified Cloud Code protocol (GenerateContent wrapped
 * in `request`). The family is decided by what the agent announces
 * (apiProvider/modelProvider) and, as a fallback, by the ID pattern; there are
 * no lists of concrete models. Each codec adapts model, tool schema, thinking,
 * and headers; unrecognized families are rejected with a clear error.
 */
export function isGeminiDirectModel(modelID: string, info?: DirectModelFamilyInfo): boolean {
  return classifyModelFamily(modelID, info) === "gemini"
}

export function isClaudeDirectModel(modelID: string, info?: DirectModelFamilyInfo): boolean {
  return classifyModelFamily(modelID, info) === "claude"
}

export function isGptDirectModel(modelID: string, info?: DirectModelFamilyInfo): boolean {
  return classifyModelFamily(modelID, info) === "gpt"
}

export const DIRECT_CODECS: readonly DirectCodec[] = [
  {
    id: "gemini",
    matches: isGeminiDirectModel,
    build: buildDirectRequestBody,
  },
  {
    id: "claude",
    matches: isClaudeDirectModel,
    build: buildClaudeDirectRequestBody,
  },
  {
    id: "gpt",
    matches: isGptDirectModel,
    build: buildGptDirectRequestBody,
  },
]

export function selectDirectCodec(
  modelID: string,
  info?: DirectModelFamilyInfo,
): DirectCodec | undefined {
  return DIRECT_CODECS.find((codec) => codec.matches(modelID, info))
}

export function unsupportedDirectModelError(modelID: string): AIError {
  return new AIError({
    reason: new AIError.Unsupported({
      message: `Direct mode does not support model "${modelID}" (available families: Gemini, Claude, and GPT/OpenAI from Antigravity). Switch to ACP mode (/agy-mode) or use a supported model.`,
      operation: "streamGenerateContent",
    }),
  })
}

// ---------------------------------------------------------------------------
// Translating Cloud Code SSE responses -> OpenCode StreamEvents
// ---------------------------------------------------------------------------

const CONTENT_FILTER_REASONS = new Set([
  "IMAGE_SAFETY",
  "RECITATION",
  "SAFETY",
  "BLOCKLIST",
  "PROHIBITED_CONTENT",
  "SPII",
  "MODEL_ARMOR",
  "IMAGE_PROHIBITED_CONTENT",
  "IMAGE_RECITATION",
  "LANGUAGE",
])

const ERROR_FINISH_REASONS = new Set([
  "MALFORMED_FUNCTION_CALL",
  "UNEXPECTED_TOOL_CALL",
  "NO_IMAGE",
  "TOO_MANY_TOOL_CALLS",
  "MISSING_THOUGHT_SIGNATURE",
  "MALFORMED_RESPONSE",
])

export function mapDirectFinishReason(finishReason: string | undefined, hasToolCalls: boolean): string {
  if (!finishReason) return hasToolCalls ? "tool-calls" : "unknown"
  if (finishReason === "STOP") return hasToolCalls ? "tool-calls" : "stop"
  if (finishReason === "OTHER") return hasToolCalls ? "tool-calls" : "unknown"
  if (finishReason === "MAX_TOKENS") return "length"
  if (CONTENT_FILTER_REASONS.has(finishReason)) return "content-filter"
  if (ERROR_FINISH_REASONS.has(finishReason)) return "error"
  return "unknown"
}

function terminalFinishReason(value: unknown): string | undefined {
  return typeof value === "string" && value && value !== "FINISH_REASON_UNSPECIFIED" ? value : undefined
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function firstFiniteNumber(...values: unknown[]): number | undefined {
  for (const value of values) {
    const n = asFiniteNumber(value)
    if (n !== undefined) return n
  }
  return undefined
}

export function mapDirectUsage(metadata: any): DirectUsage | undefined {
  if (!isRecord(metadata)) return undefined
  const promptTokenCount = asFiniteNumber(metadata.promptTokenCount)
  const toolUsePromptTokenCount = asFiniteNumber(metadata.toolUsePromptTokenCount)
  const inputTokens =
    promptTokenCount === undefined && toolUsePromptTokenCount === undefined
      ? undefined
      : (promptTokenCount ?? 0) + (toolUsePromptTokenCount ?? 0)
  const cached = firstFiniteNumber(metadata.cachedContentTokenCount, metadata.cached_content_token_count) ?? 0
  // The unified gateway usually reports only cache reads; if cache writes
  // appear in the future (or in Anthropic responses), they are split without duplication.
  const cacheWrite =
    firstFiniteNumber(
      metadata.cacheWriteInputTokens,
      metadata.cache_write_input_tokens,
      metadata.cacheCreationInputTokens,
      metadata.cache_creation_input_tokens,
      metadata.cacheWriteTokens,
      metadata.cache_write_tokens,
      metadata.cachedWriteTokens,
      metadata.cached_write_tokens,
    ) ?? 0
  const visible = asFiniteNumber(metadata.candidatesTokenCount)
  const thoughts = asFiniteNumber(metadata.thoughtsTokenCount) ?? 0
  const outputTokens = visible !== undefined ? visible + thoughts : undefined
  const totalFromProvider = asFiniteNumber(metadata.totalTokenCount)
  const totalTokens =
    totalFromProvider ??
    (inputTokens !== undefined || outputTokens !== undefined ? (inputTokens ?? 0) + (outputTokens ?? 0) : undefined)
  const usage: DirectUsage = {}
  if (inputTokens !== undefined) usage.inputTokens = inputTokens
  if (inputTokens !== undefined) usage.nonCachedInputTokens = Math.max(0, inputTokens - cached - cacheWrite)
  if (inputTokens !== undefined) usage.cacheReadInputTokens = cached
  if (inputTokens !== undefined) usage.cacheWriteInputTokens = cacheWrite
  if (outputTokens !== undefined) usage.outputTokens = outputTokens
  if (visible !== undefined || thoughts > 0) usage.reasoningTokens = thoughts
  if (totalTokens !== undefined) usage.totalTokens = totalTokens
  return Object.keys(usage).length > 0 ? usage : undefined
}

/**
 * Merges the usageMetadata of several requests chained by
 * `continuationToken`: prompt/cache is kept from the first request and
 * output/reasoning is summed, just like the native Gemini protocol.
 */
export function mergeDirectUsageMetadata(metadatas: readonly any[]): any {
  const valid = metadatas.filter(isRecord)
  if (valid.length === 0) return undefined
  if (valid.length === 1) return valid[0]
  const first = valid[0]
  const sum = (key: string): number | undefined => {
    let any = false
    let total = 0
    for (const item of valid) {
      const value = asFiniteNumber(item[key])
      if (value !== undefined) {
        any = true
        total += value
      }
    }
    return any ? total : undefined
  }
  const promptTokenCount = asFiniteNumber(first.promptTokenCount)
  const toolUsePromptTokenCount = asFiniteNumber(first.toolUsePromptTokenCount)
  const inputTokens =
    promptTokenCount === undefined && toolUsePromptTokenCount === undefined
      ? undefined
      : (promptTokenCount ?? 0) + (toolUsePromptTokenCount ?? 0)
  const candidatesTokenCount = sum("candidatesTokenCount")
  const thoughtsTokenCount = sum("thoughtsTokenCount")
  const outputTokens =
    candidatesTokenCount === undefined ? undefined : candidatesTokenCount + (thoughtsTokenCount ?? 0)
  const cached = asFiniteNumber(first.cachedContentTokenCount)
  const totalTokenCount =
    inputTokens === undefined && outputTokens === undefined
      ? undefined
      : (inputTokens ?? 0) + (outputTokens ?? 0)
  return {
    ...first,
    ...(candidatesTokenCount !== undefined ? { candidatesTokenCount } : {}),
    ...(thoughtsTokenCount !== undefined ? { thoughtsTokenCount } : {}),
    ...(totalTokenCount !== undefined ? { totalTokenCount } : {}),
    ...(cached !== undefined ? { cachedContentTokenCount: cached } : {}),
    requests: valid.length,
  }
}

function formatDirectError(error: any): string {
  if (!error) return "Unknown Antigravity error"
  if (typeof error === "string") return error
  const message = String(error.message ?? error.status ?? safeJson(error) ?? "Antigravity error")
  const extras: string[] = []
  if (error.status && !message.includes(String(error.status))) extras.push(String(error.status))
  if (error.code !== undefined && error.code !== null && !message.includes(String(error.code))) {
    extras.push(`code ${error.code}`)
  }
  return extras.length > 0 ? `${message} (${extras.join(", ")})` : message
}

export interface DirectStreamCapture {
  usageMetadata?: any
  usage?: DirectUsage
  modelVersion?: string
  responseId?: string
  finishEvent?: any
}

export interface DirectSseMeta {
  readonly modelID?: string
  readonly variant?: DirectVariant
  readonly includeRaw?: boolean
  readonly toolNames?: ToolNameMap
}

export const MAX_DIRECT_CONTINUATIONS = 20

export class DirectSseSession {
  private readonly meta: DirectSseMeta
  private readonly capture: DirectStreamCapture
  private partSeq = 0
  private textId?: string
  private reasoningId?: string
  private textSignature?: string
  private reasoningSignature?: string
  private finishReason?: string
  private promptFeedback: any
  private hasToolCalls = false
  private candidateContinuationToken?: string
  private readonly seenCallIds = new Set<string>()

  constructor(meta: DirectSseMeta, capture: DirectStreamCapture = {}) {
    this.meta = meta
    this.capture = capture
  }

  private *closeReasoning(): Generator<StreamEventValue> {
    if (!this.reasoningId) return
    const id = this.reasoningId
    this.reasoningId = undefined
    const native = signatureMetadata(this.reasoningSignature)
    this.reasoningSignature = undefined
    yield SE.reasoningEnd({ id, ...(native ? { native } : {}) })
  }

  private *closeText(): Generator<StreamEventValue> {
    if (!this.textId) return
    const id = this.textId
    this.textId = undefined
    const native = signatureMetadata(this.textSignature)
    this.textSignature = undefined
    yield SE.textEnd({ id, ...(native ? { native } : {}) })
  }

  /**
   * Processes the SSE payloads of one HTTP request without closing blocks or
   * emitting `finish`: if the response asks for continuation, another request
   * is chained and the same session keeps being fed.
   */
  async *push(payloads: AsyncIterable<any>): AsyncGenerator<StreamEventValue> {
    for await (const rawPayload of payloads) {
      if (this.meta.includeRaw) yield SE.raw({ data: rawPayload })
      if (!isRecord(rawPayload)) continue
      const response = isRecord(rawPayload.response) ? rawPayload.response : rawPayload
      const apiError = rawPayload.error ?? response.error
      if (apiError) throw createDirectStreamAIError(apiError)
      if (this.capture && typeof response === "object") {
        if (response.modelVersion) this.capture.modelVersion = String(response.modelVersion)
        if (response.responseId) this.capture.responseId = String(response.responseId)
        if (response.usageMetadata) this.capture.usageMetadata = response.usageMetadata
      }
      if (response.promptFeedback) this.promptFeedback = response.promptFeedback
      const candidate = Array.isArray(response.candidates) ? response.candidates[0] : undefined
      if (typeof candidate?.continuationToken === "string" && candidate.continuationToken) {
        this.candidateContinuationToken = candidate.continuationToken
      }
      const terminal = terminalFinishReason(candidate?.finishReason)
      if (terminal) this.finishReason = terminal
      const parts = candidate?.content?.parts
      if (!Array.isArray(parts)) continue

      for (const rawInput of parts) {
        if (!isRecord(rawInput)) continue
        const input = rawInput
        const partType = typeof input.type === "string" ? input.type.toLowerCase() : ""
        // Some backends (Claude/OpenAI behind the gateway) may return
        // Anthropic/Responses blocks inside candidates[].content.parts.
        let thought = input.thought === true
        let text = typeof input.text === "string" ? input.text : undefined
        let signature =
          typeof input.thoughtSignature === "string" && input.thoughtSignature
            ? input.thoughtSignature
            : typeof input.thought_signature === "string" && input.thought_signature
              ? input.thought_signature
              : undefined
        if (partType === "thinking" || partType === "reasoning") {
          thought = true
          if (text === undefined) {
            if (typeof input.thinking === "string") text = input.thinking
            else if (typeof input.summary === "string") text = input.summary
            else text = ""
          }
          if (!signature && typeof input.signature === "string" && input.signature) signature = input.signature
        } else if (partType === "text" || partType === "output_text") {
          if (text === undefined && typeof input.value === "string") text = input.value
          if (!signature && typeof input.signature === "string" && input.signature) signature = input.signature
        }

        const inlineData = isRecord(input.inlineData)
          ? input.inlineData
          : isRecord(input.inline_data)
            ? input.inline_data
            : undefined
        let functionCall: Record<string, any> | undefined = isRecord(input.functionCall)
          ? input.functionCall
          : isRecord(input.function_call)
            ? input.function_call
            : undefined
        if (!functionCall && (partType === "tool_use" || partType === "function_call")) {
          functionCall = {
            ...((input.call_id ?? input.id) ? { id: input.call_id ?? input.id } : {}),
            name: typeof input.name === "string" ? input.name : "",
            args: input.input ?? input.arguments ?? input.args ?? {},
          }
          if (!signature && typeof input.signature === "string" && input.signature) signature = input.signature
        }
        if (partType === "redacted_thinking") continue
        if (text === undefined && !inlineData && !functionCall) continue

        if (signature && thought) this.reasoningSignature = signature
        else if (signature && text !== undefined) this.textSignature = signature

        // Empty but signed thought block (e.g. Claude 5.5 with display
        // omitted): keeps the signature in a reasoning block.
        if (thought && signature && (text === undefined || text.length === 0) && !inlineData && !functionCall) {
          for (const event of this.closeText()) yield event
          if (!this.reasoningId) {
            this.reasoningId = `r_${++this.partSeq}`
            yield SE.reasoningStart({ id: this.reasoningId })
          }
          continue
        }

        if (inlineData && typeof inlineData.data === "string") {
          const mimeType = String(inlineData.mimeType ?? inlineData.mime_type ?? "application/octet-stream")
          const native = signatureMetadata(signature)
          yield SE.media({
            media: Media.base64(inlineData.data, mimeType),
            ...(native ? { native } : {}),
          })
          continue
        }

        if (text !== undefined && text.length > 0) {
          if (thought) {
            for (const event of this.closeText()) yield event
            if (!this.reasoningId) {
              this.reasoningId = `r_${++this.partSeq}`
              yield SE.reasoningStart({ id: this.reasoningId })
            }
            const native = signatureMetadata(signature)
            yield SE.reasoningDelta({ id: this.reasoningId, text, ...(native ? { native } : {}) })
            continue
          }
          for (const event of this.closeReasoning()) yield event
          if (!this.textId) {
            this.textId = `t_${++this.partSeq}`
            yield SE.textStart({ id: this.textId })
          }
          const native = signatureMetadata(signature ?? this.textSignature)
          yield SE.textDelta({ id: this.textId, text, ...(native ? { native } : {}) })
          // The signature attached to a text delta is stored in its native;
          // a later signature-only part will be applied at text-end.
          this.textSignature = undefined
          continue
        }

        if (functionCall) {
          for (const event of this.closeReasoning()) yield event
          for (const event of this.closeText()) yield event
          let args = functionCall.args ?? functionCall.arguments ?? {}
          if (typeof args === "string") {
            try {
              const parsed = JSON.parse(args)
              args = parsed && typeof parsed === "object" ? parsed : { value: args }
            } catch {
              args = { value: args }
            }
          }
          if (args === undefined || args === null) args = {}
          const supplied = typeof functionCall.id === "string" && functionCall.id ? functionCall.id : undefined
          let id: string
          if (supplied && !this.seenCallIds.has(supplied)) {
            id = supplied
            this.seenCallIds.add(id)
          } else {
            do {
              id = `tool_${crypto.randomUUID().replaceAll("-", "")}`
            } while (this.seenCallIds.has(id))
            this.seenCallIds.add(id)
          }
          this.hasToolCalls = true
          const native = signatureMetadata(signature)
          const apiName = String(functionCall.name ?? "")
          yield SE.toolCall({
            id,
            name: this.meta.toolNames?.toRaw.get(apiName) ?? apiName,
            input: args,
            ...(native ? { native } : {}),
          })
        }
      }
    }
  }

  /** Continuation token only if the segment ended by requesting CONTINUATION. */
  get continuationToken(): string | undefined {
    if (this.finishReason !== undefined && this.finishReason !== "CONTINUATION") return undefined
    return this.candidateContinuationToken
  }

  beginContinuation(): void {
    this.finishReason = undefined
    this.promptFeedback = undefined
    this.candidateContinuationToken = undefined
  }

  *finish(): Generator<StreamEventValue> {
    if (this.finishReason === "CONTINUATION") {
      throw new AIError({
        reason: new AIError.Provider({
          message: "Gemini requested to continue the response but did not send a continuationToken.",
          problem: "incomplete-stream",
        }),
      })
    }
    if (this.finishReason && mapDirectFinishReason(this.finishReason, this.hasToolCalls) === "error") {
      throw new AIError({
        reason: new AIError.Provider({
          message: `Gemini stopped the response with ${this.finishReason}`,
          problem: "incomplete-stream",
        }),
      })
    }

    for (const event of this.closeReasoning()) yield event
    for (const event of this.closeText()) yield event

    const blockReason = this.finishReason === undefined ? this.promptFeedback?.blockReason : undefined
    const raw = this.finishReason ?? blockReason
    const reason = blockReason ? "content-filter" : mapDirectFinishReason(this.finishReason, this.hasToolCalls)
    const usage = mapDirectUsage(this.capture.usageMetadata)
    this.capture.usage = usage
    const detail =
      this.promptFeedback?.blockReasonMessage ??
      (this.promptFeedback?.blockReason ? String(this.promptFeedback.blockReason) : undefined)
    const finishEvent = SE.finish({
      reason,
      ...(raw ? { raw } : {}),
      ...(detail ? { detail } : {}),
      ...(usage ? { usage } : {}),
      ...(this.promptFeedback
        ? { native: { [DIRECT_METADATA_KEY]: { promptFeedback: this.promptFeedback } } }
        : {}),
    })
    this.capture.finishEvent = finishEvent
    yield finishEvent
  }
}

export async function* translateDirectSse(
  payloads: AsyncIterable<any>,
  meta: DirectSseMeta,
  capture: DirectStreamCapture = {},
): AsyncGenerator<StreamEventValue> {
  const session = new DirectSseSession(meta, capture)
  yield* session.push(payloads)
  if (session.continuationToken) {
    throw new AIError({
      reason: new AIError.Provider({
        message: "The Gemini response requires continuation and there is no continuation handler.",
        problem: "incomplete-stream",
      }),
    })
  }
  yield* session.finish()
}

function isQuotaOrAuthText(message: string, status?: number): boolean {
  if (status === 401 || status === 403 || status === 429) return true
  return /RESOURCE_EXHAUSTED|quota|rate.?limit|\(code 429\)|\(code 403\)|PERMISSION_DENIED|exceeded your current quota|\b429\b/i.test(
    message ?? "",
  )
}

export function isContextOverflowMessage(message: string): boolean {
  return /context[ _-]?(length|window)|too many tokens|maximum (?:number of )?tokens|max(?:imum)? token|token limit|prompt is too long|input is too long|request too large|context_length_exceeded|exceeds? (?:the )?(?:maximum|limit).*tokens?|INVALID_ARGUMENT.*(?:token|too long)/i.test(
    message ?? "",
  )
}

export function isPayloadTooLargeMessage(message: string, status?: number): boolean {
  return (
    status === 413 ||
    /payload too large|request entity too large|body.*too large|request too large|request_too_large|\brequest body(?: is)? too large\b/i.test(
      message ?? "",
    )
  )
}

export function isMediaLimitMessage(message: string): boolean {
  return (
    /media.*(?:limit|size|too large|exceed)|image.*too large|file.*too large|inline.*too large/i.test(message ?? "") ||
    /\btoo many (?:images?|pdfs?|videos?|audios?|media files?)\b/i.test(message ?? "") ||
    /too_many_(?:images|pdfs|videos|audios)/i.test(message ?? "") ||
    /\b(?:image|pdf|video|audio) count exceeds (?:the )?(?:max(?:imum)?|limit)\b/i.test(message ?? "")
  )
}

function invalidRequestClassification(message: string, status?: number): "context-overflow" | "payload-too-large" | "media-limit" | undefined {
  // Match the core classifier order: media count/size and request-byte limits
  // are trimmable payload failures; context overflow drives compaction.
  if (isMediaLimitMessage(message)) return "media-limit"
  if (isPayloadTooLargeMessage(message, status)) return "payload-too-large"
  if (isContextOverflowMessage(message)) return "context-overflow"
  return undefined
}

function classifiedDirectError(
  classification: ReturnType<typeof invalidRequestClassification>,
  message: string,
  rawBody?: string,
): AIError | undefined {
  if (classification === "context-overflow") {
    return new AIError({
      reason: new AIError.ContextOverflow({ message, ...(rawBody ? { body: rawBody } : {}) }),
    })
  }
  if (classification === "payload-too-large") {
    return new AIError({
      reason: new AIError.PayloadTooLarge({ message, ...(rawBody ? { body: rawBody } : {}) }),
    })
  }
  if (classification === "media-limit") {
    return new AIError({
      reason: new AIError.MediaLimit({ message, ...(rawBody ? { body: rawBody } : {}) }),
    })
  }
  return undefined
}

export function createDirectHttpAIError(status: number, rawBody: string, detail: string): AIError {
  const message = `Antigravity direct HTTP ${status}: ${detail}`
  const classification = invalidRequestClassification(`${detail} ${rawBody}`, status)
  const classified = classifiedDirectError(classification, message, rawBody)
  if (classified) return classified
  if (status === 408 || status === 409) {
    return new AIError({ reason: new AIError.Provider({ message, body: rawBody, problem: "internal" }) })
  }
  if (status === 400 || status === 404 || status === 422) {
    return new AIError({ reason: new AIError.InvalidRequest({ message, body: rawBody }) })
  }
  if (status >= 500) {
    return new AIError({ reason: new AIError.Provider({ message, body: rawBody, problem: "internal" }) })
  }
  return new AIError({ reason: new AIError.Provider({ message, body: rawBody, problem: "unknown" }) })
}

export function createDirectStreamAIError(apiError: unknown): AIError {
  const message = formatDirectError(apiError)
  const status =
    isRecord(apiError) && typeof apiError.code === "number"
      ? apiError.code
      : isRecord(apiError) && typeof apiError.status === "number"
        ? apiError.status
        : undefined
  const body = safeJson(apiError)
  const classification = invalidRequestClassification(message, status)
  const classified = classifiedDirectError(classification, message, body)
  if (classified) return classified
  if (status !== undefined && (status === 408 || status === 409 || status >= 500)) {
    return new AIError({
      reason: new AIError.Provider({ message, ...(body ? { body } : {}), problem: "internal" }),
    })
  }
  if (status !== undefined && status >= 400 && status < 500) {
    return new AIError({
      reason: new AIError.InvalidRequest({ message, ...(body ? { body } : {}) }),
    })
  }
  return new AIError({
    reason: new AIError.Provider({
      message,
      ...(body ? { body } : {}),
      problem: "incomplete-stream",
    }),
  })
}

export function createDirectTransportAIError(error: unknown, endpoint: string): AIError {
  const message = `Network failure contacting Antigravity: ${error instanceof Error ? error.message : String(error)}`
  const cause = error instanceof Error ? (error as any).cause : undefined
  const rawCode =
    (isRecord(error) && typeof error.code === "string" && error.code) ||
    (isRecord(cause) && typeof cause.code === "string" && cause.code) ||
    undefined
  const code = rawCode ?? (isRecord(cause) && typeof cause.name === "string" && cause.name ? "ECONNRESET" : undefined)
  return new AIError({
    reason: new AIError.Network({
      message,
      transport: "http",
      operation: "request",
      url: endpoint,
      ...(code ? { code: String(code) } : {}),
    }),
  })
}

function* friendlyErrorEvents(message: string): Generator<StreamEventValue> {
  const id = "t_direct_error"
  yield SE.textStart({ id })
  yield SE.textDelta({
    id,
    text: `Antigravity could not complete the turn (quota, rate limit, or authentication):\n${message}`,
  })
  yield SE.textEnd({ id })
  yield SE.finish({ reason: "stop", raw: "antigravity_quota_or_auth" })
}

function extractHttpError(bodyText: string, status: number): string {
  const text = bodyText.trim()
  if (!text) return `HTTP ${status}`
  try {
    const parsed = JSON.parse(text)
    const error = parsed?.error ?? parsed
    if (isRecord(error)) {
      const message = error.message ?? error.status ?? text.slice(0, 600)
      return formatDirectError({ ...error, message })
    }
  } catch {}
  return text.slice(0, 800)
}

// ---------------------------------------------------------------------------
// SSE parsing
// ---------------------------------------------------------------------------

export async function* parseSseJson(body: ReadableStream<Uint8Array>): AsyncGenerator<any> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let dataLines: string[] = []

  const decodeBlock = (): any | undefined => {
    if (dataLines.length === 0) return undefined
    const raw = dataLines.join("\n").trim()
    dataLines = []
    if (!raw || raw === "[DONE]") return undefined
    try {
      return JSON.parse(raw)
    } catch (error) {
      throw new AIError({
        reason: new AIError.Provider({
          message: `Antigravity returned invalid SSE: ${error instanceof Error ? error.message : String(error)}`,
          body: raw.slice(0, 1000),
          problem: "incomplete-stream",
        }),
      })
    }
  }

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let newline: number
      while ((newline = buffer.indexOf("\n")) !== -1) {
        let line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (line.endsWith("\r")) line = line.slice(0, -1)
        if (line === "") {
          const event = decodeBlock()
          if (event !== undefined) yield event
          continue
        }
        if (line.startsWith(":")) continue
        if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart())
      }
    }
    buffer += decoder.decode()
    if (buffer.length > 0) {
      const line = buffer.endsWith("\r") ? buffer.slice(0, -1) : buffer
      if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart())
    }
    const tail = decodeBlock()
    if (tail !== undefined) yield tail
  } finally {
    try {
      reader.releaseLock()
    } catch {}
  }
}

// ---------------------------------------------------------------------------
// Direct manager: a single HTTP call without an ACP session or native tools
// ---------------------------------------------------------------------------

export interface DirectManagerOptions {
  readonly endpoint?: string
  readonly fetch?: typeof globalThis.fetch
  readonly tokenProvider?: DirectTokenProvider
  readonly getAccessToken?: (forceRefresh?: boolean) => Promise<string>
  /** Fixed token for local/integration testing; production uses the agy keychain. */
  readonly accessToken?: string
  readonly recordTurn?: (turn: ProviderTurnStats) => unknown
  readonly now?: () => number
}

function directUserAgent(): string {
  const osType =
    process.platform === "win32" ? "windows" : process.platform === "darwin" ? "darwin" : "linux"
  const arch = process.arch === "arm64" ? "arm64" : "amd64"
  return `antigravity/cli/1.6.1 (aidev_client; os_type=${osType}; arch=${arch}; cl=1048171266; auth_method=consumer; datacollection_opt_in=false; host_path=capture/1.0)`
}

export class DirectManager {
  private readonly endpoint: string
  private readonly fetchFn: typeof globalThis.fetch
  private readonly tokenProvider: DirectTokenProvider
  private readonly getAccessTokenFn?: (forceRefresh?: boolean) => Promise<string>
  private readonly accessTokenOverride?: string
  private readonly recordTurn: (turn: ProviderTurnStats) => unknown
  private readonly now: () => number

  constructor(options: DirectManagerOptions = {}) {
    const envEndpoint = process.env.ANTIGRAVITY_DIRECT_ENDPOINT?.trim()
    this.endpoint = options.endpoint ?? (envEndpoint || DIRECT_ENDPOINT)
    this.fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis)
    this.tokenProvider =
      options.tokenProvider ??
      new DirectTokenProvider({ fetch: this.fetchFn, now: options.now })
    this.getAccessTokenFn = options.getAccessToken
    const envToken = process.env.ANTIGRAVITY_ACCESS_TOKEN?.trim()
    this.accessTokenOverride = options.accessToken ?? (envToken || undefined)
    this.recordTurn = options.recordTurn ?? recordProviderTurn
    this.now = options.now ?? (() => Date.now())
  }

  private async getAccessToken(forceRefresh = false): Promise<string> {
    if (this.accessTokenOverride) return this.accessTokenOverride
    if (this.getAccessTokenFn) return this.getAccessTokenFn(forceRefresh)
    return this.tokenProvider.getAccessToken(forceRefresh)
  }

  private async requestHop(
    bodyText: string,
    signal?: AbortSignal,
    extraHeaders?: Readonly<Record<string, string>>,
  ): Promise<{ response?: Response; friendly?: string; cancelled?: boolean }> {
    let response: Response | undefined
    for (let attempt = 0; attempt < 2; attempt++) {
      let token: string
      try {
        token = await this.getAccessToken(attempt > 0)
      } catch (error) {
        return { friendly: error instanceof Error ? error.message : String(error) }
      }
      try {
        response = await this.fetchFn(this.endpoint, {
          method: "POST",
          headers: {
            ...(extraHeaders ?? {}),
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            Accept: "text/event-stream",
            "User-Agent": directUserAgent(),
            "x-aicode-account-track": "consumer",
          },
          body: bodyText,
          signal,
        })
      } catch (error) {
        if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
          return { cancelled: true }
        }
        throw error instanceof AIError ? error : createDirectTransportAIError(error, this.endpoint)
      }
      if (response.status === 401 && attempt === 0) {
        await response.text().catch(() => "")
        continue
      }
      return { response }
    }
    return { friendly: "No response was received from the Antigravity direct endpoint." }
  }

  async *stream(args: {
    readonly modelID: string
    readonly variant?: string
    readonly defaultVariant?: string
    readonly request: any
    readonly options?: any
    /** Agent catalog entry for this model (limits/per-variant IDs). */
    readonly modelInfo?: CatalogModelInfo
  }): AsyncGenerator<StreamEventValue> {
    const { modelID, request, options } = args
    const signal: AbortSignal | undefined = options?.signal
    if (signal?.aborted) {
      yield SE.finish({ reason: "unknown", raw: "cancelled" })
      return
    }

    const sessionID =
      readHeader(request, "x-antigravity-session-id") ??
      readHeader(request, "x-opencode-session-id") ??
      String(request?.affinity ?? "__default__")
    const affinity =
      (typeof request?.affinity === "string" && request.affinity) ||
      readHeader(request, "x-session-affinity") ||
      sessionID
    const agent =
      readHeader(request, "x-opencode-agent") ?? readHeader(request, "x-antigravity-agent") ?? "build"
    const kind =
      readHeader(request, "x-opencode-kind") ?? readHeader(request, "x-antigravity-kind") ?? "primary"
    const headerVariant =
      readHeader(request, "x-antigravity-variant") ?? readHeader(request, "x-opencode-variant")
    const variant = resolveDirectVariant(
      modelID,
      args.variant ?? (headerVariant ? headerVariant : undefined),
      args.defaultVariant ?? args.modelInfo?.defaultVariant,
    )
    const codec = selectDirectCodec(modelID, args.modelInfo)
    if (!codec) throw unsupportedDirectModelError(modelID)
    const built = codec.build({
      modelID,
      variant,
      request,
      sessionID,
      affinity,
      ...(args.modelInfo ? { modelInfo: args.modelInfo } : {}),
    })
    const bodyText = JSON.stringify(built.envelope)

    const capture: DirectStreamCapture = {}
    const usageHops: any[] = []
    const session = new DirectSseSession(
      {
        modelID: built.model,
        variant: built.variant,
        includeRaw: request?.includeRaw === true,
        toolNames: built.toolNames,
      },
      capture,
    )
    let finishEvent: any
    let nextBody = bodyText
    let continuations = 0

    try {
      while (true) {
        if (signal?.aborted) {
          if (!finishEvent) yield SE.finish({ reason: "unknown", raw: "cancelled" })
          return
        }
        const hopResult = await this.requestHop(nextBody, signal, built.headers)
        if (hopResult.cancelled) {
          yield SE.finish({ reason: "unknown", raw: "cancelled" })
          return
        }
        if (hopResult.friendly) {
          yield* friendlyErrorEvents(hopResult.friendly)
          return
        }
        const response = hopResult.response
        if (!response) {
          yield* friendlyErrorEvents("No response was received from the Antigravity direct endpoint.")
          return
        }

        if (!response.ok) {
          const raw = await response.text().catch(() => "")
          const detail = extractHttpError(raw, response.status)
          if (isQuotaOrAuthText(`${detail} ${raw}`, response.status)) {
            yield* friendlyErrorEvents(detail)
            return
          }
          throw createDirectHttpAIError(response.status, raw, detail)
        }

        const contentType = response.headers.get("content-type") ?? ""
        let payloads: AsyncIterable<any>
        if (contentType.includes("text/event-stream")) {
          if (!response.body) {
            throw new AIError({
              reason: new AIError.Provider({
                message: "Antigravity direct did not return an SSE body.",
                problem: "incomplete-stream",
              }),
            })
          }
          payloads = parseSseJson(response.body)
        } else {
          const text = await response.text()
          let parsed: any
          try {
            parsed = JSON.parse(text)
          } catch {
            throw new AIError({
              reason: new AIError.Provider({
                message: `Antigravity direct returned an unexpected response: ${text.slice(0, 500)}`,
                body: text.slice(0, 2000),
                problem: "incomplete-stream",
              }),
            })
          }
          const list = Array.isArray(parsed) ? parsed : [parsed]
          payloads = (async function* () {
            for (const item of list) yield item
          })()
        }

        for await (const event of session.push(payloads)) {
          yield event
        }

        if (capture.usageMetadata) usageHops.push(capture.usageMetadata)
        const continuationToken = session.continuationToken
        if (!continuationToken) {
          capture.usageMetadata = mergeDirectUsageMetadata(usageHops)
          for (const event of session.finish()) {
            if (event?.type === "finish") finishEvent = event
            yield event
          }
          break
        }

        continuations += 1
        if (continuations > MAX_DIRECT_CONTINUATIONS) {
          throw new AIError({
            reason: new AIError.Provider({
              message: `Gemini chained more than ${MAX_DIRECT_CONTINUATIONS} continuations for a single response.`,
              problem: "incomplete-stream",
            }),
          })
        }
        session.beginContinuation()
        capture.usageMetadata = undefined
        nextBody = JSON.stringify({
          ...built.envelope,
          request: {
            ...built.envelope.request,
            continuationToken,
          },
        })
      }
    } catch (error) {
      if (signal?.aborted) {
        if (!finishEvent) yield SE.finish({ reason: "unknown", raw: "cancelled" })
        return
      }
      const message = error instanceof Error ? error.message : String(error)
      if (isQuotaOrAuthText(message)) {
        yield* friendlyErrorEvents(message)
        return
      }
      if (error instanceof AIError) throw error
      throw new AIError({
        reason: new AIError.Provider({
          message: message || "Unexpected error reading the Antigravity response",
          problem: "incomplete-stream",
        }),
      })
    }

    if (finishEvent) {
      const usage = capture.usage ?? {}
      const contextUsed =
        usage.inputTokens !== undefined && usage.outputTokens !== undefined
          ? usage.inputTokens + usage.outputTokens
          : (usage.inputTokens ?? usage.totalTokens)
      const rawUsageJson = capture.usageMetadata ? safeJson(capture.usageMetadata) : undefined
      try {
        this.recordTurn({
          sessionID,
          updatedAt: this.now(),
          kind,
          agent,
          mode: agent,
          transport: "direct",
          modelID,
          variant: built.variant,
          ...(contextUsed !== undefined ? { contextUsed } : {}),
          contextSize: built.contextWindow,
          ...(usage.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
          ...(usage.nonCachedInputTokens !== undefined
            ? { nonCachedInputTokens: usage.nonCachedInputTokens }
            : {}),
          ...(usage.cacheReadInputTokens !== undefined
            ? { cacheReadInputTokens: usage.cacheReadInputTokens }
            : {}),
          ...(usage.cacheWriteInputTokens !== undefined
            ? { cacheWriteInputTokens: usage.cacheWriteInputTokens }
            : {}),
          ...(usage.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}),
          ...(usage.reasoningTokens !== undefined ? { reasoningTokens: usage.reasoningTokens } : {}),
          ...(usage.totalTokens !== undefined ? { totalTokens: usage.totalTokens } : {}),
          ...(rawUsageJson !== undefined ? { rawUsageJson } : {}),
        })
      } catch {}
    }
  }
}

let directManager: DirectManager | undefined
export function getDirectManager(): DirectManager {
  if (!directManager) directManager = new DirectManager()
  return directManager
}
