import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export type ModelFamily = "gemini" | "claude" | "gpt" | "unknown"

/** Metadatos por variante que anuncia el agente (ACP + fetchAvailableModels). */
export interface VariantModelMeta {
  readonly id: string
  /** ID exacto de API que anunció el agente para esta variante. */
  readonly apiModelId: string
  readonly context?: number
  readonly output?: number
  readonly inputModalities?: readonly string[]
  readonly outputModalities?: readonly string[]
  /** Nivel de razonamiento que reporta fetchAvailableModels (1/2/3/100 o string). */
  readonly thinkingLevel?: string | number
  readonly supportsThinking?: boolean
  readonly apiProvider?: string
  readonly modelProvider?: string
}

/**
 * Ficha de un modelo en el catálogo del agente. Todo lo que puede variar entre
 * modelos (límites, modalidades, IDs de API por variante, familia de protocolo)
 * viaja aquí; no se deduce de listas fijas por familia.
 */
export interface CatalogModelInfo {
  readonly id: string
  readonly name: string
  /** Familia visible para OpenCode (normalmente el ID base del modelo). */
  readonly family?: string
  readonly protocolFamily?: ModelFamily
  readonly variants: readonly string[]
  readonly defaultVariant?: string
  /** ID de API exacto cuando el modelo no tiene variantes o usa un ID fijo. */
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
}

export interface AntigravityModelMeta {
  readonly family: ModelFamily
  readonly context: number
  readonly output: number
  readonly inputModalities: readonly string[]
  readonly outputModalities: readonly string[]
  /** true cuando los límites/modalidades provienen del catálogo del agente. */
  readonly fromAgent: boolean
  readonly apiModelId?: string
  readonly thinkingLevel?: string | number
  readonly supportsThinking?: boolean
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
 * Respaldo mínimo solo si el plugin aún no sincronizó el catálogo del agente.
 * Los límites reales (p. ej. Helium/Hydrogen 262 144 de salida, Claude 128 000,
 * GPT-OSS 32 768) llegan de fetchAvailableModels y viven en variantMeta.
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
    // La caché de metadatos es best-effort; el proveedor tiene respaldo.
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

/** Alias de compatibilidad entre el nivel `xhigh` histórico y `max` del agente. */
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
  // Si el llamador pasa la clave `modelInfo` (aunque sea undefined), no se lee
  // el archivo de catálogo: permita pruebas deterministas y respaldo explícito.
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
    ...(variantMeta?.apiProvider ?? info?.apiProvider
      ? { apiProvider: variantMeta?.apiProvider ?? info?.apiProvider }
      : {}),
    ...(variantMeta?.modelProvider ?? info?.modelProvider
      ? { modelProvider: variantMeta?.modelProvider ?? info?.modelProvider }
      : {}),
  }
}
