import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { antigravityModelSource } from "../scripts/agy-google-dir.mjs"

export type ModelFamily = "gemini" | "claude" | "gpt" | "unknown"

/** Per-variant metadata announced by the agent (ACP + fetchAvailableModels). */
export interface VariantModelMeta {
  readonly id: string
  /** Exact API ID that the agent announced for this variant. */
  readonly apiModelId: string
  readonly context?: number
  readonly output?: number
  readonly inputModalities?: readonly string[]
  readonly outputModalities?: readonly string[]
  /** Reasoning level reported by fetchAvailableModels (1/2/3/100 or string). */
  readonly thinkingLevel?: string | number
  readonly supportsThinking?: boolean
  /** Whether the model accepts a sampling temperature, when metadata or config declares it. */
  readonly supportsTemperature?: boolean
  readonly apiProvider?: string
  readonly modelProvider?: string
}

/**
 * Record of a model in the agent catalog. Everything that can vary between
 * models (limits, modalities, per-variant API IDs, protocol family) lives
 * here; it is not inferred from fixed lists per family.
 */
export interface CatalogModelInfo {
  readonly id: string
  readonly name: string
  /** Family visible to OpenCode (usually the model's base ID). */
  readonly family?: string
  readonly protocolFamily?: ModelFamily
  readonly variants: readonly string[]
  readonly defaultVariant?: string
  /** Exact API ID when the model has no variants or uses a fixed ID. */
  readonly apiModelId?: string
  readonly variantModelIds?: Readonly<Record<string, string>>
  readonly variantMeta?: Readonly<Record<string, VariantModelMeta>>
  readonly context?: number
  readonly output?: number
  readonly inputModalities?: readonly string[]
  readonly outputModalities?: readonly string[]
  readonly apiProvider?: string
  readonly modelProvider?: string
  readonly thinkingLevel?: string | number
  readonly supportsThinking?: boolean
  readonly supportsTemperature?: boolean
}

export interface AntigravityModelMeta {
  readonly family: ModelFamily
  readonly context: number
  readonly output: number
  readonly inputModalities: readonly string[]
  readonly outputModalities: readonly string[]
  /** true when limits/modalities come from the agent catalog. */
  readonly fromAgent: boolean
  readonly apiModelId?: string
  readonly thinkingLevel?: string | number
  readonly supportsThinking?: boolean
  readonly supportsTemperature?: boolean
  readonly apiProvider?: string
  readonly modelProvider?: string
}

export function modelCatalogFile(): string {
  return (
    process.env.ANTIGRAVITY_MODEL_CATALOG_FILE?.trim() ||
    path.join(os.homedir(), ".config", "opencode", "antigravity-model-catalog.json")
  )
}

/**
 * Minimal fallback only if the plugin has not yet synced the agent catalog.
 * Real limits (e.g. Helium/Hydrogen 262,144 output, Claude 128,000,
 * GPT-OSS 32,768) come from fetchAvailableModels and live in variantMeta.
 */
const FALLBACK_META: AntigravityModelMeta = {
  family: "unknown",
  context: 1_048_576,
  output: 65_536,
  inputModalities: ["text", "image", "audio", "video", "pdf"],
  outputModalities: ["text"],
  fromAgent: false,
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined
}

function nonEmptyStrings(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const list = value.filter((item): item is string => typeof item === "string" && item.length > 0)
  return list.length > 0 ? [...new Set(list)] : undefined
}

function normalizeId(value: unknown): string {
  return String(value ?? "").trim().toLowerCase()
}

export function familyFromProviders(
  apiProvider?: unknown,
  modelProvider?: unknown,
  protocolFamily?: unknown,
): ModelFamily | undefined {
  if (protocolFamily === "claude" || protocolFamily === "gpt" || protocolFamily === "gemini") {
    return protocolFamily
  }
  const providers = `${String(apiProvider ?? "")} ${String(modelProvider ?? "")}`.toUpperCase()
  if (providers.trim() && providers.includes("ANTHROPIC")) return "claude"
  if (providers.trim() && providers.includes("OPENAI")) return "gpt"
  if (providers.trim() && (providers.includes("GOOGLE") || providers.includes("GEMINI"))) return "gemini"
  return undefined
}

export function classifyModelFamily(
  modelID: string,
  info?: Pick<CatalogModelInfo, "protocolFamily" | "apiProvider" | "modelProvider">,
): ModelFamily {
  const fromAgent = familyFromProviders(info?.apiProvider, info?.modelProvider, info?.protocolFamily)
  if (fromAgent) return fromAgent
  const id = normalizeId(modelID)
  if (!id) return "unknown"
  if (/claude/.test(id)) return "claude"
  if (/gpt[-_.]?oss|(?:^|[/:_-])gpt(?:[-_.]|$)|^openai\//.test(id)) return "gpt"
  if (/gemini/.test(id)) return "gemini"
  return "unknown"
}

/**
 * OpenCode provider ID whose bundled SVG artwork represents this model's
 * maker. OpenCode exposes it as `Model.Info.canonical`; clients such as
 * OpenCode Remote/mobile use it to render the provider logo for custom
 * providers instead of a generic placeholder. It does not affect routing.
 */
export function canonicalProviderForFamily(
  family: ModelFamily,
): "google" | "anthropic" | "openai" | undefined {
  switch (family) {
    case "gemini":
      return "google"
    case "claude":
      return "anthropic"
    case "gpt":
      return "openai"
    default:
      return undefined
  }
}

export function readCatalogMetadata(): Record<string, CatalogModelInfo> {
  try {
    const parsed: any = JSON.parse(fs.readFileSync(modelCatalogFile(), "utf8"))
    const models = parsed?.models
    if (!models || typeof models !== "object" || Array.isArray(models)) return {}
    return models as Record<string, CatalogModelInfo>
  } catch {
    return {}
  }
}

export function writeCatalogMetadata(models: readonly CatalogModelInfo[]): void {
  try {
    // With a gateway ATool did not configure, `agy acp` lists that gateway's
    // models. Direct mode needs the Google entries, so keep the last ones.
    if (antigravityModelSource() !== "google") return
    const file = modelCatalogFile()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const map: Record<string, CatalogModelInfo> = {}
    for (const model of models) {
      if (!model || typeof model.id !== "string" || !model.id) continue
      map[model.id] = model
    }
    const payload = JSON.stringify({ version: 2, updatedAt: Date.now(), models: map }, null, 2)
    const tmp = `${file}.${process.pid}.tmp`
    try {
      fs.writeFileSync(tmp, payload, "utf8")
      fs.renameSync(tmp, file)
    } catch {
      try {
        fs.rmSync(tmp, { force: true })
      } catch {}
      fs.writeFileSync(file, payload, "utf8")
    }
  } catch {
    // Metadata cache is best-effort; the provider has a fallback.
  }
}

export function resolveCatalogModelInfo(modelID: string): CatalogModelInfo | undefined {
  const wanted = normalizeId(modelID)
  if (!wanted) return undefined
  const models = readCatalogMetadata()
  for (const [key, info] of Object.entries(models)) {
    if (!info || typeof info !== "object") continue
    if (normalizeId(key) === wanted || normalizeId(info.id) === wanted) return info
  }
  for (const info of Object.values(models)) {
    if (!info || typeof info !== "object") continue
    if (normalizeId(info.apiModelId) === wanted) return info
    for (const apiId of Object.values(info.variantModelIds ?? {})) {
      if (normalizeId(apiId) === wanted) return info
    }
    for (const meta of Object.values(info.variantMeta ?? {})) {
      if (normalizeId(meta?.apiModelId) === wanted) return info
    }
  }
  return undefined
}

/** OpenCode sends the variant `default` when no reasoning level is chosen; it is not a level Google accepts. */
export function chosenVariant(value: unknown): string {
  const variant = typeof value === "string" ? value.trim() : ""
  return variant.toLowerCase() === "default" ? "" : variant
}

/** Compatibility alias between the historical `xhigh` level and the agent's `max`. */
function variantAliases(variant: string): readonly string[] {
  if (variant === "xhigh") return ["max"]
  if (variant === "max") return ["xhigh"]
  return []
}

export function findVariantKey(info: CatalogModelInfo | undefined, variant: unknown): string | undefined {
  if (!info || typeof variant !== "string") return undefined
  const wanted = normalizeId(variant)
  if (!wanted) return undefined
  const candidates = [wanted, ...variantAliases(wanted)]
  for (const candidate of candidates) {
    for (const key of Object.keys(info.variantMeta ?? {})) {
      if (normalizeId(key) === candidate) return key
    }
    for (const key of Object.keys(info.variantModelIds ?? {})) {
      if (normalizeId(key) === candidate) return key
    }
    for (const key of info.variants ?? []) {
      if (normalizeId(key) === candidate) return key
    }
  }
  return undefined
}

export function resolveVariantModelMeta(
  info: CatalogModelInfo | undefined,
  variant?: string,
): VariantModelMeta | undefined {
  if (!info) return undefined
  const key =
    findVariantKey(info, variant) ??
    (variant ? undefined : info.defaultVariant ? findVariantKey(info, info.defaultVariant) : undefined)
  const metaByKey = key ? info.variantMeta?.[key] : undefined
  if (metaByKey) return metaByKey
  if (key) {
    const apiModelId = info.variantModelIds?.[key] ?? `${info.id}-${key}`
    return { id: key, apiModelId }
  }
  if (!info.variants || info.variants.length === 0) {
    const apiModelId = info.apiModelId ?? info.id
    return {
      id: "",
      apiModelId,
      ...(positiveNumber(info.context) !== undefined ? { context: positiveNumber(info.context) } : {}),
      ...(positiveNumber(info.output) !== undefined ? { output: positiveNumber(info.output) } : {}),
      ...(nonEmptyStrings(info.inputModalities) ? { inputModalities: nonEmptyStrings(info.inputModalities) } : {}),
      ...(nonEmptyStrings(info.outputModalities) ? { outputModalities: nonEmptyStrings(info.outputModalities) } : {}),
      ...(info.apiProvider ? { apiProvider: info.apiProvider } : {}),
      ...(info.modelProvider ? { modelProvider: info.modelProvider } : {}),
      ...(info.thinkingLevel !== undefined ? { thinkingLevel: info.thinkingLevel } : {}),
      ...(typeof info.supportsThinking === "boolean" ? { supportsThinking: info.supportsThinking } : {}),
      ...(typeof info.supportsTemperature === "boolean" ? { supportsTemperature: info.supportsTemperature } : {}),
    }
  }
  return undefined
}

export function resolveModelMeta(
  modelID: string,
  options?: {
    readonly modelInfo?: CatalogModelInfo
    readonly variant?: string
  },
): AntigravityModelMeta {
  // If the caller passes the `modelInfo` key (even if undefined), the catalog
  // file is not read: allows deterministic tests and explicit fallback.
  const explicitModelInfo = Boolean(
    options && Object.prototype.hasOwnProperty.call(options, "modelInfo"),
  )
  const info = explicitModelInfo ? options?.modelInfo : resolveCatalogModelInfo(modelID)
  const variantMeta = resolveVariantModelMeta(info, options?.variant)
  const family = classifyModelFamily(modelID, info)
  const context =
    positiveNumber(variantMeta?.context) ??
    positiveNumber(info?.context) ??
    FALLBACK_META.context
  const output =
    positiveNumber(variantMeta?.output) ??
    positiveNumber(info?.output) ??
    FALLBACK_META.output
  const inputModalities =
    nonEmptyStrings(variantMeta?.inputModalities) ??
    nonEmptyStrings(info?.inputModalities) ??
    FALLBACK_META.inputModalities
  const outputModalities =
    nonEmptyStrings(variantMeta?.outputModalities) ??
    nonEmptyStrings(info?.outputModalities) ??
    FALLBACK_META.outputModalities
  const fromAgent = Boolean(
    info &&
      (positiveNumber(variantMeta?.context) !== undefined ||
        positiveNumber(variantMeta?.output) !== undefined ||
        positiveNumber(info.context) !== undefined ||
        positiveNumber(info.output) !== undefined ||
        nonEmptyStrings(info.inputModalities) !== undefined),
  )
  return {
    family,
    context,
    output,
    inputModalities,
    outputModalities,
    fromAgent,
    ...(variantMeta?.apiModelId ?? info?.apiModelId ? { apiModelId: variantMeta?.apiModelId ?? info?.apiModelId } : {}),
    ...(variantMeta?.thinkingLevel !== undefined ? { thinkingLevel: variantMeta.thinkingLevel } : {}),
    ...(typeof variantMeta?.supportsThinking === "boolean" ? { supportsThinking: variantMeta.supportsThinking } : {}),
    ...(typeof variantMeta?.supportsTemperature === "boolean"
      ? { supportsTemperature: variantMeta.supportsTemperature }
      : typeof info?.supportsTemperature === "boolean"
        ? { supportsTemperature: info.supportsTemperature }
        : {}),
    ...(variantMeta?.apiProvider ?? info?.apiProvider
      ? { apiProvider: variantMeta?.apiProvider ?? info?.apiProvider }
      : {}),
    ...(variantMeta?.modelProvider ?? info?.modelProvider
      ? { modelProvider: variantMeta?.modelProvider ?? info?.modelProvider }
      : {}),
  }
}

/**
 * OpenCode capabilities derived from catalog metadata. Existing fields, such
 * as a user's per-model `capabilities.temperature` override from opencode.json,
 * are preserved and take precedence over catalog metadata.
 */
export function modelCapabilitiesFor(
  meta: Pick<AntigravityModelMeta, "inputModalities" | "outputModalities" | "supportsTemperature">,
  existing?: Readonly<Record<string, any>>,
): Record<string, any> {
  const current = existing ?? {}
  const temperature =
    current.temperature !== undefined
      ? current.temperature
      : typeof meta.supportsTemperature === "boolean"
        ? meta.supportsTemperature
        : undefined
  return {
    ...current,
    tools: true,
    input: [...meta.inputModalities],
    output: [...meta.outputModalities],
    ...(temperature === undefined ? {} : { temperature }),
  }
}

/** Only advertise a default variant that the model actually offers. */
export function defaultVariantFor(
  entry: Pick<CatalogModelInfo, "variants" | "defaultVariant">,
): string | undefined {
  const variants = Array.isArray(entry.variants) ? entry.variants : []
  const preferred = typeof entry.defaultVariant === "string" ? entry.defaultVariant : undefined
  return preferred && variants.includes(preferred) ? preferred : undefined
}
