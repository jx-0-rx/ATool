import fs from "node:fs"
import { DirectTokenProvider } from "./agy-auth.ts"
import type { AntigravityModel } from "./acp.ts"
import {
  classifyModelFamily,
  type ModelFamily,
  type VariantModelMeta,
} from "./model-meta.ts"

export const AGENT_MODELS_ENDPOINT =
  "https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels"

export interface RawAgentModelDetail {
  readonly displayName?: string
  readonly disabled?: boolean
  readonly maxTokens?: number
  readonly maxOutputTokens?: number
  readonly supportsImages?: boolean
  readonly supportsVideo?: boolean
  readonly supportsPdf?: boolean
  readonly supportsThinking?: boolean
  readonly supportsTemperature?: boolean
  readonly thinkingLevel?: string | number
  readonly thinkingBudget?: number
  readonly apiProvider?: string
  readonly modelProvider?: string
  readonly supportedMimeTypes?: Readonly<Record<string, boolean>>
  readonly [key: string]: unknown
}

export type RawAgentModelDetails = Readonly<Record<string, RawAgentModelDetail>>

export interface AgentModelDetailsFetchOptions {
  readonly endpoint?: string
  readonly fetch?: typeof globalThis.fetch
  readonly tokenProvider?: DirectTokenProvider
  readonly getAccessToken?: () => Promise<string>
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
}

function metadataUserAgent(): string {
  const osType =
    process.platform === "win32" ? "windows" : process.platform === "darwin" ? "darwin" : "linux"
  const arch = process.arch === "arm64" ? "arm64" : "amd64"
  return `antigravity/cli/1.6.1 (aidev_client; os_type=${osType}; arch=${arch}; cl=1048171266; auth_method=consumer; datacollection_opt_in=false; host_path=capture/1.0)`
}

/**
 * Queries the agent's real catalog (`fetchAvailableModels`): limits,
 * modalities, provider, and thinking level per exact ID. It is not an inference
 * call and does not consume model quota.
 */
export async function fetchAgentModelDetails(
  options: AgentModelDetailsFetchOptions = {},
): Promise<RawAgentModelDetails | undefined> {
  const endpoint =
    options.endpoint?.trim() ||
    process.env.ANTIGRAVITY_MODELS_ENDPOINT?.trim() ||
    AGENT_MODELS_ENDPOINT
  const fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis)
  let token: string
  if (options.getAccessToken) {
    token = await options.getAccessToken()
  } else if (!options.tokenProvider && process.env.ANTIGRAVITY_ACCESS_TOKEN?.trim()) {
    token = process.env.ANTIGRAVITY_ACCESS_TOKEN.trim()
  } else {
    const provider =
      options.tokenProvider ?? new DirectTokenProvider({ fetch: fetchFn })
    token = await provider.getAccessToken()
  }
  const controller = new AbortController()
  const timeoutMs = options.timeoutMs ?? 8_000
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()
  const signal = options.signal
    ? typeof AbortSignal.any === "function"
      ? AbortSignal.any([controller.signal, options.signal])
      : controller.signal
    : controller.signal
  try {
    const response = await fetchFn(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": metadataUserAgent(),
        "x-aicode-account-track": "consumer",
      },
      body: JSON.stringify({ project: "aicode-consumers" }),
      signal,
    })
    const text = await response.text()
    let parsed: any
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = undefined
    }
    if (!response.ok) {
      const detail =
        parsed?.error?.message ??
        parsed?.error?.status ??
        text.slice(0, 200)
      throw new Error(`fetchAvailableModels HTTP ${response.status}: ${detail}`)
    }
    const models = parsed?.models
    if (!models || typeof models !== "object" || Array.isArray(models)) {
      throw new Error("fetchAvailableModels returned an invalid catalog")
    }
    return models as RawAgentModelDetails
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Loads the agent metadata from a test/override file or from
 * `fetchAvailableModels`. Any failure returns `undefined` so the ACP catalog
 * and the provider can keep working with the fallback.
 */
export async function loadAgentModelDetails(): Promise<RawAgentModelDetails | undefined> {
  const file = process.env.ANTIGRAVITY_MODEL_DETAILS_FILE?.trim()
  if (file) {
    try {
      const parsed: any = JSON.parse(fs.readFileSync(file, "utf8"))
      const models = parsed?.models ?? parsed
      if (models && typeof models === "object" && !Array.isArray(models)) {
        return models as RawAgentModelDetails
      }
    } catch {}
    return undefined
  }
  if (process.env.ANTIGRAVITY_DISABLE_MODEL_METADATA === "1") return undefined
  try {
    return await fetchAgentModelDetails()
  } catch {
    return undefined
  }
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined
}

/**
 * Derives input modalities from the MIME types announced by the agent,
 * without assuming capabilities by model family.
 */
export function inputModalitiesFromAgentDetail(
  detail: RawAgentModelDetail | undefined,
): readonly string[] | undefined {
  if (!detail) return undefined
  const mimes = detail.supportedMimeTypes
    ? Object.entries(detail.supportedMimeTypes)
        .filter(([, supported]) => supported === true)
        .map(([mime]) => mime.toLowerCase())
    : []
  const modalities = new Set<string>(["text"])
  if (detail.supportsImages === true || mimes.some((mime) => mime.startsWith("image/"))) {
    modalities.add("image")
  }
  if (mimes.some((mime) => mime.startsWith("audio/"))) modalities.add("audio")
  if (detail.supportsVideo === true || mimes.some((mime) => mime.startsWith("video/"))) {
    modalities.add("video")
  }
  if (detail.supportsPdf === true || mimes.includes("application/pdf")) modalities.add("pdf")
  const ordered = ["text", "image", "audio", "video", "pdf"].filter((item) => modalities.has(item))
  return ordered
}

export function fieldsFromAgentDetail(
  detail: RawAgentModelDetail | undefined,
): Omit<VariantModelMeta, "id" | "apiModelId"> {
  if (!detail) return {}
  const context = positiveNumber(detail.maxTokens)
  const output = positiveNumber(detail.maxOutputTokens)
  const inputModalities = inputModalitiesFromAgentDetail(detail)
  return {
    ...(context !== undefined ? { context } : {}),
    ...(output !== undefined ? { output } : {}),
    ...(inputModalities ? { inputModalities } : {}),
    ...(inputModalities ? { outputModalities: ["text"] } : {}),
    ...(typeof detail.thinkingLevel === "string" || typeof detail.thinkingLevel === "number"
      ? { thinkingLevel: detail.thinkingLevel }
      : {}),
    ...(typeof detail.supportsThinking === "boolean" ? { supportsThinking: detail.supportsThinking } : {}),
    ...(typeof detail.supportsTemperature === "boolean"
      ? { supportsTemperature: detail.supportsTemperature }
      : {}),
    ...(typeof detail.apiProvider === "string" && detail.apiProvider
      ? { apiProvider: detail.apiProvider }
      : {}),
    ...(typeof detail.modelProvider === "string" && detail.modelProvider
      ? { modelProvider: detail.modelProvider }
      : {}),
  }
}

export function lookupAgentModelDetail(
  details: RawAgentModelDetails | undefined,
  apiModelId: string | undefined,
  baseId?: string,
  variant?: string,
): RawAgentModelDetail | undefined {
  if (!details) return undefined
  const lower = new Map<string, RawAgentModelDetail>()
  for (const [key, detail] of Object.entries(details)) {
    if (detail && typeof detail === "object") lower.set(key.toLowerCase(), detail)
  }
  const keys: string[] = []
  const push = (key: string | undefined) => {
    if (!key) return
    const normalized = key.toLowerCase()
    if (!keys.includes(normalized)) keys.push(normalized)
  }
  const cleanApiId = apiModelId?.trim().replace(/@(?:default|latest)$/i, "")
  push(apiModelId)
  push(cleanApiId)
  if (apiModelId) push(`${apiModelId}-disabled`)
  if (baseId && variant) {
    push(`${baseId}-${variant}`)
    push(`${baseId}-tiered-${variant}`)
    push(`${baseId}-${variant}-disabled`)
  }
  if (baseId) {
    push(baseId)
    push(`${baseId}-tiered`)
    push(`${baseId}-disabled`)
  }
  for (const key of keys) {
    const detail = lower.get(key)
    if (detail && detail.disabled !== true) return detail
  }
  // Flexible matching for new IDs with agent suffixes (tiered, dates, etc.).
  const needles = [apiModelId, cleanApiId, baseId]
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .map((value) => value.toLowerCase())
  const wantedVariant = variant?.toLowerCase()
  for (const [key, detail] of lower) {
    if (!detail || detail.disabled === true) continue
    const matchesBase = needles.some(
      (needle) => key === needle || key.startsWith(`${needle}-`) || key.startsWith(`${needle}@`),
    )
    if (!matchesBase) continue
    if (!wantedVariant || key.includes(`-${wantedVariant}`) || key === baseId?.toLowerCase()) {
      return detail
    }
  }
  // Last resort: a disabled entry with the same ID is useful for limits/modalities,
  // never for deciding availability (ACP decides that).
  for (const key of keys) {
    const detail = lower.get(key)
    if (detail) return detail
  }
  return undefined
}

function protocolFamilyFor(
  modelID: string,
  detail?: Pick<RawAgentModelDetail, "apiProvider" | "modelProvider">,
): ModelFamily | undefined {
  const family = classifyModelFamily(modelID, {
    apiProvider: detail?.apiProvider,
    modelProvider: detail?.modelProvider,
  })
  return family === "unknown" ? undefined : family
}

/**
 * Enriches the ACP catalog with the real record for each variant announced by
 * the agent. API IDs, limits, and modalities are associated with the exact
 * variant; new models do not need to appear in any fixed list.
 */
export function enrichCatalogWithAgentMetadata(
  models: readonly AntigravityModel[],
  details: RawAgentModelDetails | undefined,
): AntigravityModel[] {
  return models.map((model) => {
    if (!details) {
      const protocolFamily = protocolFamilyFor(model.id)
      return protocolFamily ? { ...model, protocolFamily } : { ...model }
    }
    const variants = Array.isArray(model.variants) ? [...model.variants] : []
    if (variants.length === 0) {
      const apiModelId =
        model.apiModelId ??
        model.variantModelIds?.[model.defaultVariant ?? ""] ??
        model.id
      const detail = lookupAgentModelDetail(details, apiModelId, model.id)
      const fields = fieldsFromAgentDetail(detail)
      const protocolFamily = protocolFamilyFor(model.id, detail)
      return {
        ...model,
        apiModelId,
        ...(protocolFamily ? { protocolFamily } : {}),
        ...fields,
      }
    }
    const variantModelIds: Record<string, string> = { ...(model.variantModelIds ?? {}) }
    const variantMeta: Record<string, VariantModelMeta> = {}
    for (const variant of variants) {
      const apiModelId = variantModelIds[variant] ?? `${model.id}-${variant}`
      variantModelIds[variant] = apiModelId
      const detail = lookupAgentModelDetail(details, apiModelId, model.id, variant)
      variantMeta[variant] = {
        id: variant,
        apiModelId,
        ...fieldsFromAgentDetail(detail),
      }
    }
    const representativeKey =
      model.defaultVariant && variantMeta[model.defaultVariant]
        ? model.defaultVariant
        : variants[0]
    const representative = representativeKey ? variantMeta[representativeKey] : undefined
    const representativeDetail = lookupAgentModelDetail(
      details,
      representative?.apiModelId,
      model.id,
      representative?.id,
    )
    const protocolFamily = protocolFamilyFor(model.id, representativeDetail)
    return {
      ...model,
      variantModelIds,
      variantMeta,
      ...(protocolFamily ? { protocolFamily } : {}),
      ...(representative?.context !== undefined ? { context: representative.context } : {}),
      ...(representative?.output !== undefined ? { output: representative.output } : {}),
      ...(representative?.inputModalities ? { inputModalities: representative.inputModalities } : {}),
      ...(representative?.outputModalities ? { outputModalities: representative.outputModalities } : {}),
      ...(representative?.thinkingLevel !== undefined ? { thinkingLevel: representative.thinkingLevel } : {}),
      ...(typeof representative?.supportsThinking === "boolean"
        ? { supportsThinking: representative.supportsThinking }
        : {}),
      ...(typeof representative?.supportsTemperature === "boolean"
        ? { supportsTemperature: representative.supportsTemperature }
        : {}),
      ...(representative?.apiProvider ? { apiProvider: representative.apiProvider } : {}),
      ...(representative?.modelProvider ? { modelProvider: representative.modelProvider } : {}),
    }
  })
}

const METADATA_FIELDS = [
  "protocolFamily",
  "apiModelId",
  "context",
  "output",
  "inputModalities",
  "outputModalities",
  "thinkingLevel",
  "supportsThinking",
  "supportsTemperature",
  "apiProvider",
  "modelProvider",
] as const

/**
 * If `fetchAvailableModels` transiently fails, keeps the last known metadata
 * for the models/variants that the agent still announces via ACP.
 */
export function mergeCatalogMetadata(
  models: readonly AntigravityModel[],
  previous: readonly AntigravityModel[] | undefined,
): AntigravityModel[] {
  if (!previous || previous.length === 0) return models.map((model) => ({ ...model }))
  const previousById = new Map(previous.map((model) => [model.id.toLowerCase(), model]))
  return models.map((model) => {
    const prior = previousById.get(model.id.toLowerCase())
    if (!prior) return { ...model }
    const variants = Array.isArray(model.variants) ? [...model.variants] : []
    const merged: any = { ...model }
    for (const field of METADATA_FIELDS) {
      if ((merged as any)[field] === undefined && (prior as any)[field] !== undefined) {
        merged[field] = (prior as any)[field]
      }
    }
    if (variants.length === 0) return merged
    const variantModelIds: Record<string, string> = {}
    const variantMeta: Record<string, VariantModelMeta> = {}
    for (const variant of variants) {
      const apiModelId =
        model.variantModelIds?.[variant] ??
        prior.variantModelIds?.[variant] ??
        model.variantMeta?.[variant]?.apiModelId ??
        prior.variantMeta?.[variant]?.apiModelId
      if (apiModelId) variantModelIds[variant] = apiModelId
      const meta = model.variantMeta?.[variant] ?? prior.variantMeta?.[variant]
      if (meta) {
        variantMeta[variant] =
          meta.apiModelId === (apiModelId ?? meta.apiModelId) ? meta : { ...meta, apiModelId: apiModelId! }
      }
    }
    if (Object.keys(variantModelIds).length > 0) merged.variantModelIds = variantModelIds
    if (Object.keys(variantMeta).length > 0) merged.variantMeta = variantMeta
    return merged as AntigravityModel
  })
}
