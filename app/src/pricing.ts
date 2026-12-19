/**
 * Coste API equivalente de Antigravity con tarifas oficiales por millón de tokens.
 *
 * Fuentes oficiales consultadas (18/12/2026):
 * - Gemini Developer API: https://ai.google.dev/gemini-api/docs/pricing
 * - Google Cloud Vertex / Model Garden: https://cloud.google.com/vertex-ai/generative-ai/pricing
 * - Modelos partner de Google Cloud: https://cloud.google.com/model-garden/partner-models/pricing
 * - Anthropic: https://platform.claude.com/docs/en/about-claude/pricing
 * - OpenAI: https://developers.openai.com/api/docs/pricing
 *
 * Reglas de facturación aplicadas:
 * - La entrada se separa en tres cubos mutuamente excluyentes: sin caché, lectura de
 *   caché y escritura de caché. `inputTokens` (si existe) es el total inclusivo.
 * - La salida incluye los tokens de razonamiento (`thoughtsTokenCount`): el
 *   razonamiento es un subconjunto de la salida y nunca se suma dos veces.
 * - Los umbrales de contexto largo (p. ej. 272K en OpenAI o 200K en Gemini 3.1 Pro)
 *   se evalúan con el total de entrada, incluyendo aciertos de caché.
 * - Los cambios de precio con fecha efectiva (Gemini 3.8/3.7/3.6 Flash, caché de
 *   Gemini 4 desde el 12/01/2027, etc.) se aplican según `updatedAt` del turno.
 */

export type PricingProvider = "google" | "anthropic" | "openai"

export interface PriceRates {
  /** USD por 1M de tokens de entrada sin caché. */
  readonly inputPerMillion: number
  /** USD por 1M de tokens de salida (incluye razonamiento). */
  readonly outputPerMillion: number
  /** USD por 1M de tokens de entrada leídos de caché. */
  readonly cacheReadPerMillion: number
  /** USD por 1M de tokens de entrada escritos en caché. */
  readonly cacheWritePerMillion: number
}

export interface PriceSchedule {
  /** Fecha UTC inclusive YYYY-MM-DD en la que empieza a aplicar. */
  readonly from?: string
  /** Fecha UTC exclusiva YYYY-MM-DD en la que deja de aplicar. */
  readonly to?: string
  readonly rates: PriceRates
  readonly longContextThreshold?: number
  readonly longContext?: PriceRates
}

export interface OfficialModelPrice {
  readonly id: string
  readonly name: string
  readonly provider: PricingProvider
  readonly providerLabel: string
  readonly sourceUrl: string
  readonly aliases: readonly string[]
  readonly schedules: readonly PriceSchedule[]
}

const GEMINI_AI_PRICING = "https://ai.google.dev/gemini-api/docs/pricing"
const VERTEX_PRICING = "https://cloud.google.com/vertex-ai/generative-ai/pricing"
const PARTNER_PRICING = "https://cloud.google.com/model-garden/partner-models/pricing"
const ANTHROPIC_PRICING = "https://platform.claude.com/docs/en/about-claude/pricing"
const OPENAI_PRICING = "https://developers.openai.com/api/docs/pricing"

const GEMINI_4_CACHE_WRITE_EFFECTIVE = "2027-01-12"

function rates(
  inputPerMillion: number,
  outputPerMillion: number,
  cacheReadPerMillion: number,
  cacheWritePerMillion = 0,
): PriceRates {
  return { inputPerMillion, outputPerMillion, cacheReadPerMillion, cacheWritePerMillion }
}

/**
 * Gemini 4 (Helium/Hydrogen/Neon) solo cobra escritura de caché a partir del
 * 12/01/2027 (1.25x la entrada base). Antes de esa fecha la escritura implícita
 * no tiene recargo.
 */
function gemini4Schedules(
  inputPerMillion: number,
  outputPerMillion: number,
  cacheReadPerMillion: number,
  cacheWriteFrom2027 = true,
): readonly PriceSchedule[] {
  if (!cacheWriteFrom2027) {
    return [{ rates: rates(inputPerMillion, outputPerMillion, cacheReadPerMillion, 0) }]
  }
  return [
    { to: GEMINI_4_CACHE_WRITE_EFFECTIVE, rates: rates(inputPerMillion, outputPerMillion, cacheReadPerMillion, 0) },
    {
      from: GEMINI_4_CACHE_WRITE_EFFECTIVE,
      rates: rates(inputPerMillion, outputPerMillion, cacheReadPerMillion, inputPerMillion * 1.25),
    },
  ]
}

function flashSchedules(input: number, output: number, cacheRead: number): readonly PriceSchedule[] {
  return [
    { to: "2027-01-01", rates: rates(input, output, cacheRead, 0) },
    { from: "2027-01-01", rates: rates(input * 2, output * 2, cacheRead * 2, 0) },
  ]
}

export const OFFICIAL_MODEL_PRICES: readonly OfficialModelPrice[] = [
  // -------------------------------------------------------------------------
  // Google Gemini
  // -------------------------------------------------------------------------
  {
    id: "gemini-helium",
    name: "Gemini Helium",
    provider: "google",
    providerLabel: "Google Gemini (Developer API)",
    sourceUrl: GEMINI_AI_PRICING,
    aliases: ["gemini-helium"],
    schedules: gemini4Schedules(1.5, 7.5, 0.075),
  },
  {
    id: "gemini-4-hydrogen",
    name: "Gemini Hydrogen",
    provider: "google",
    providerLabel: "Google Gemini (Developer API)",
    sourceUrl: GEMINI_AI_PRICING,
    aliases: ["gemini-4-hydrogen", "gemini-4-hydrogen-sonar"],
    schedules: gemini4Schedules(1.5, 7.5, 0.075),
  },
  {
    id: "gemini-4-neon",
    name: "Gemini Neon",
    provider: "google",
    providerLabel: "Google Gemini (Developer API)",
    sourceUrl: GEMINI_AI_PRICING,
    aliases: ["gemini-4-neon"],
    schedules: gemini4Schedules(3, 15, 0.15),
  },
  {
    id: "gemini-4-carbon",
    name: "Gemini Carbon",
    provider: "google",
    providerLabel: "Google Gemini (Developer API / Vertex)",
    sourceUrl: VERTEX_PRICING,
    aliases: ["gemini-4-carbon"],
    schedules: [
      // Precio introductorio hasta el 30/11/2026; estándar desde el 01/12/2026.
      { to: "2026-12-01", rates: rates(2, 10, 0.1, 0) },
      { from: "2026-12-01", rates: rates(4, 20, 0.2, 0) },
    ],
  },
  {
    id: "gemini-4-argon",
    name: "Gemini 4 Argon",
    provider: "google",
    providerLabel: "Google Cloud Vertex AI",
    sourceUrl: VERTEX_PRICING,
    aliases: ["gemini-4-argon"],
    schedules: [
      { to: "2026-12-01", rates: rates(2, 10, 0.1, 0) },
      { from: "2026-12-01", rates: rates(4, 20, 0.2, 0) },
    ],
  },
  {
    id: "gemini-3.8-flash",
    name: "Gemini 3.8 Flash",
    provider: "google",
    providerLabel: "Google Gemini (Developer API / Vertex)",
    sourceUrl: GEMINI_AI_PRICING,
    aliases: ["gemini-3.8-flash", "gemini-3.8-flash-tiered"],
    schedules: flashSchedules(0.75, 3.75, 0.075),
  },
  {
    id: "gemini-3.7-flash",
    name: "Gemini 3.7 Flash",
    provider: "google",
    providerLabel: "Google Cloud Vertex AI",
    sourceUrl: VERTEX_PRICING,
    aliases: ["gemini-3.7-flash"],
    schedules: flashSchedules(0.75, 3.75, 0.075),
  },
  {
    id: "gemini-3.6-flash",
    name: "Gemini 3.6 Flash",
    provider: "google",
    providerLabel: "Google Cloud Vertex AI",
    sourceUrl: VERTEX_PRICING,
    aliases: ["gemini-3.6-flash"],
    schedules: flashSchedules(0.75, 3.75, 0.075),
  },
  {
    id: "gemini-3.5-flash",
    name: "Gemini 3.5 Flash",
    provider: "google",
    providerLabel: "Google Cloud Vertex AI",
    sourceUrl: VERTEX_PRICING,
    aliases: ["gemini-3.5-flash"],
    schedules: [{ rates: rates(1.5, 9, 0.15, 0) }],
  },
  {
    id: "gemini-3.5-flash-lite",
    name: "Gemini 3.5 Flash-Lite",
    provider: "google",
    providerLabel: "Google Gemini (Developer API / Vertex)",
    sourceUrl: GEMINI_AI_PRICING,
    // En el catálogo de Antigravity los IDs antiguos `gemini-2.5-flash*`
    // se muestran como "Gemini 3.5 Flash Lite"; se tarifan como el modelo real.
    aliases: [
      "gemini-3.5-flash-lite",
      "gemini-2.5-flash",
      "gemini-2.5-flash-thinking",
      "gemini-2.5-flash-lite",
    ],
    schedules: [{ rates: rates(0.3, 2.5, 0.03, 0) }],
  },
  {
    id: "gemini-3.1-flash-lite",
    name: "Gemini 3.1 Flash-Lite",
    provider: "google",
    providerLabel: "Google Gemini (Developer API / Vertex)",
    sourceUrl: GEMINI_AI_PRICING,
    aliases: ["gemini-3.1-flash-lite"],
    schedules: [{ rates: rates(0.25, 1.5, 0.025, 0) }],
  },
  {
    id: "gemini-3.1-pro-preview",
    name: "Gemini 3.1 Pro Preview",
    provider: "google",
    providerLabel: "Google Gemini (Developer API / Vertex)",
    sourceUrl: GEMINI_AI_PRICING,
    aliases: ["gemini-3.1-pro-preview", "gemini-3.1-pro", "gemini-3-1-pro-preview", "gemini-3-1-pro"],
    schedules: [
      {
        rates: rates(2, 12, 0.2, 0),
        longContextThreshold: 200_000,
        longContext: rates(4, 18, 0.4, 0),
      },
    ],
  },
  {
    id: "gemini-3-flash",
    name: "Gemini 3 Flash Preview",
    provider: "google",
    providerLabel: "Google Cloud Vertex AI",
    sourceUrl: VERTEX_PRICING,
    aliases: ["gemini-3-flash", "gemini-3-flash-preview"],
    schedules: [{ rates: rates(0.5, 3, 0.05, 0) }],
  },

  // -------------------------------------------------------------------------
  // Anthropic Claude (tarifas oficiales de Anthropic; mismas tarifas globales
  // en Vertex para estos modelos). La escritura de caché usa la tarifa de 5 min.
  // -------------------------------------------------------------------------
  {
    id: "claude-opus-5-5",
    name: "Claude Opus 5.5",
    provider: "anthropic",
    providerLabel: "Anthropic",
    sourceUrl: ANTHROPIC_PRICING,
    aliases: ["claude-opus-5-5", "claude-opus-5-5-disabled"],
    schedules: [{ rates: rates(4, 20, 0.2, 5) }],
  },
  {
    id: "claude-sonnet-5-5",
    name: "Claude Sonnet 5.5",
    provider: "anthropic",
    providerLabel: "Anthropic",
    sourceUrl: ANTHROPIC_PRICING,
    aliases: ["claude-sonnet-5-5", "claude-sonnet-5-5-disabled"],
    schedules: [{ rates: rates(2, 10, 0.1, 2.5) }],
  },
  {
    id: "claude-opus-4-6",
    name: "Claude Opus 4.6",
    provider: "anthropic",
    providerLabel: "Anthropic",
    sourceUrl: ANTHROPIC_PRICING,
    aliases: ["claude-opus-4-6", "claude-opus-4-6-thinking"],
    schedules: [{ rates: rates(5, 25, 0.5, 6.25) }],
  },
  {
    id: "claude-sonnet-4-6",
    name: "Claude Sonnet 4.6",
    provider: "anthropic",
    providerLabel: "Anthropic",
    sourceUrl: ANTHROPIC_PRICING,
    aliases: ["claude-sonnet-4-6"],
    schedules: [{ rates: rates(3, 15, 0.3, 3.75) }],
  },
  {
    id: "claude-opus-4-5",
    name: "Claude Opus 4.5",
    provider: "anthropic",
    providerLabel: "Anthropic",
    sourceUrl: ANTHROPIC_PRICING,
    aliases: ["claude-opus-4-5", "claude-opus-4-5-thinking"],
    schedules: [{ rates: rates(5, 25, 0.5, 6.25) }],
  },
  {
    id: "claude-sonnet-4-5",
    name: "Claude Sonnet 4.5",
    provider: "anthropic",
    providerLabel: "Anthropic",
    sourceUrl: ANTHROPIC_PRICING,
    aliases: ["claude-sonnet-4-5"],
    schedules: [{ rates: rates(3, 15, 0.3, 3.75) }],
  },

  // -------------------------------------------------------------------------
  // OpenAI GPT-OSS (Vertex Model Garden) y modelos GPT de la API de OpenAI
  // -------------------------------------------------------------------------
  {
    id: "gpt-oss-120b",
    name: "GPT-OSS 120B",
    provider: "openai",
    providerLabel: "OpenAI (Vertex Model Garden)",
    sourceUrl: PARTNER_PRICING,
    aliases: ["gpt-oss-120b", "gpt-oss-120b-medium", "openai/gpt-oss-120b-maas"],
    schedules: [{ rates: rates(0.09, 0.36, 0, 0) }],
  },
  {
    id: "gpt-oss-20b",
    name: "GPT-OSS 20B",
    provider: "openai",
    providerLabel: "OpenAI (Vertex Model Garden)",
    sourceUrl: PARTNER_PRICING,
    aliases: ["gpt-oss-20b", "gpt-oss-20b-medium", "openai/gpt-oss-20b-maas"],
    schedules: [{ rates: rates(0.07, 0.25, 0.007, 0) }],
  },
  {
    id: "gpt-5.5",
    name: "GPT-5.5",
    provider: "openai",
    providerLabel: "OpenAI",
    sourceUrl: OPENAI_PRICING,
    aliases: ["gpt-5.5"],
    schedules: [
      {
        rates: rates(5, 30, 0.5, 0),
        longContextThreshold: 272_000,
        longContext: rates(10, 45, 1, 0),
      },
    ],
  },
  {
    id: "gpt-5.6-sol",
    name: "GPT-5.6 Sol",
    provider: "openai",
    providerLabel: "OpenAI",
    sourceUrl: OPENAI_PRICING,
    aliases: ["gpt-5.6-sol"],
    schedules: [
      {
        rates: rates(5, 30, 0.5, 6.25),
        longContextThreshold: 272_000,
        longContext: rates(10, 45, 1, 12.5),
      },
    ],
  },
  {
    id: "gpt-5.6-terra",
    name: "GPT-5.6 Terra",
    provider: "openai",
    providerLabel: "OpenAI",
    sourceUrl: OPENAI_PRICING,
    aliases: ["gpt-5.6-terra"],
    schedules: [
      {
        rates: rates(2, 12, 0.2, 2.5),
        longContextThreshold: 272_000,
        longContext: rates(4, 18, 0.4, 5),
      },
    ],
  },
  {
    id: "gpt-5.6-luna",
    name: "GPT-5.6 Luna",
    provider: "openai",
    providerLabel: "OpenAI",
    sourceUrl: OPENAI_PRICING,
    aliases: ["gpt-5.6-luna"],
    schedules: [
      {
        rates: rates(0.2, 1.2, 0.02, 0.25),
        longContextThreshold: 272_000,
        longContext: rates(0.4, 1.8, 0.04, 0.5),
      },
    ],
  },
  {
    id: "gpt-5.4",
    name: "GPT-5.4",
    provider: "openai",
    providerLabel: "OpenAI",
    sourceUrl: OPENAI_PRICING,
    aliases: ["gpt-5.4"],
    schedules: [
      {
        rates: rates(2.5, 15, 0.25, 0),
        longContextThreshold: 272_000,
        longContext: rates(5, 22.5, 0.5, 0),
      },
    ],
  },
  {
    id: "gpt-5.2",
    name: "GPT-5.2",
    provider: "openai",
    providerLabel: "OpenAI",
    sourceUrl: OPENAI_PRICING,
    aliases: ["gpt-5.2"],
    schedules: [{ rates: rates(1.75, 14, 0.175, 0) }],
  },
]

const PRICE_BY_ID = new Map(OFFICIAL_MODEL_PRICES.map((model) => [model.id, model]))

const PRICE_ALIAS = new Map<string, OfficialModelPrice>()
for (const model of OFFICIAL_MODEL_PRICES) {
  PRICE_ALIAS.set(model.id, model)
  for (const alias of model.aliases) PRICE_ALIAS.set(alias, model)
}

const VARIANT_SUFFIX = /-(?:low|medium|high|xhigh|max|minimal|reasoning|thinking|disabled|sonar)$/i
const TIERED_SUFFIX = /-tiered(?:-(?:low|medium|high|xhigh))?$/i
const DATE_SUFFIX = /-\d{8}$/i

function normalizeRawKey(raw: string): string {
  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/^antigravity\//, "")
    .replace(/^google\//, "")
    .replace(/^anthropic\//, "")
    .replace(/^openai\//, "")
    .replace(/@(?:default|latest)$/i, "")
    .replace(/\[[^\]]*\]$/, "")
    .replace(/_/g, "-")
}

function lookupExact(key: string): OfficialModelPrice | undefined {
  return PRICE_ALIAS.get(key)
}

function regexResolve(key: string): OfficialModelPrice | undefined {
  const byId = (id: string) => PRICE_BY_ID.get(id)
  if (/claude[-_.]?(?:opus|sonnet)[-_.]?5[-_.]?5/.test(key)) {
    if (key.includes("sonnet")) return byId("claude-sonnet-5-5")
    if (key.includes("opus")) return byId("claude-opus-5-5")
  }
  if (/claude[-_.]?(?:opus|sonnet)[-_.]?4[-_.]?(?:6|5)/.test(key)) {
    if (key.includes("sonnet")) return byId(key.includes("4-6") || key.includes("4.6") ? "claude-sonnet-4-6" : "claude-sonnet-4-5")
    if (key.includes("opus")) return byId(key.includes("4-6") || key.includes("4.6") ? "claude-opus-4-6" : "claude-opus-4-5")
  }
  if (/gpt[-_.]?oss[-_.]?120b/.test(key)) return byId("gpt-oss-120b")
  if (/gpt[-_.]?oss[-_.]?20b/.test(key)) return byId("gpt-oss-20b")
  if (/gpt[-_.]?5[-_.]?5/.test(key)) return byId("gpt-5.5")
  if (/gpt[-_.]?5[-_.]?6[-_.]?sol/.test(key)) return byId("gpt-5.6-sol")
  if (/gpt[-_.]?5[-_.]?6[-_.]?terra/.test(key)) return byId("gpt-5.6-terra")
  if (/gpt[-_.]?5[-_.]?6[-_.]?luna/.test(key)) return byId("gpt-5.6-luna")
  if (/gpt[-_.]?5[-_.]?4/.test(key) && !/gpt[-_.]?5[-_.]?4[-_.]?(?:mini|nano|pro)/.test(key)) return byId("gpt-5.4")
  if (/gpt[-_.]?5[-_.]?2/.test(key) && !/pro/.test(key)) return byId("gpt-5.2")
  if (/gemini[-_.]?helium/.test(key)) return byId("gemini-helium")
  if (/gemini[-_.]?4[-_.]?hydrogen/.test(key)) return byId("gemini-4-hydrogen")
  if (/gemini[-_.]?4[-_.]?neon/.test(key)) return byId("gemini-4-neon")
  if (/gemini[-_.]?4[-_.]?carbon/.test(key)) return byId("gemini-4-carbon")
  if (/gemini[-_.]?4[-_.]?argon/.test(key)) return byId("gemini-4-argon")
  if (/gemini[-_.]?3[-_.]?8[-_.]?flash/.test(key)) return byId("gemini-3.8-flash")
  if (/gemini[-_.]?3[-_.]?7[-_.]?flash/.test(key)) return byId("gemini-3.7-flash")
  if (/gemini[-_.]?3[-_.]?6[-_.]?flash/.test(key)) return byId("gemini-3.6-flash")
  if (/gemini[-_.]?3[-_.]?5[-_.]?flash[-_.]?lite/.test(key) || /gemini[-_.]?2[-_.]?5[-_.]?flash/.test(key)) {
    return byId("gemini-3.5-flash-lite")
  }
  if (/gemini[-_.]?3[-_.]?5[-_.]?flash/.test(key)) return byId("gemini-3.5-flash")
  if (/gemini[-_.]?3[-_.]?1[-_.]?pro/.test(key)) return byId("gemini-3.1-pro-preview")
  if (/gemini[-_.]?3[-_.]?1[-_.]?flash[-_.]?lite/.test(key)) return byId("gemini-3.1-flash-lite")
  if (/gemini[-_.]?3[-_.]?flash/.test(key)) return byId("gemini-3-flash")
  return undefined
}

/** Resuelve la ficha oficial de tarifa para cualquier ID/variante de Antigravity. */
export function resolveOfficialModelPrice(modelID: string | undefined): OfficialModelPrice | undefined {
  const raw = String(modelID ?? "").trim()
  if (!raw) return undefined
  const normalized = normalizeRawKey(raw)
  if (!normalized) return undefined
  const direct = lookupExact(normalized) ?? lookupExact(raw.toLowerCase())
  if (direct) return direct

  // Prueba quitando sufijos de variante/nivel, `tiered` y fechas de versión.
  let candidate = normalized
  for (let i = 0; i < 4; i++) {
    const before = candidate
    candidate = candidate.replace(DATE_SUFFIX, "").replace(TIERED_SUFFIX, "").replace(VARIANT_SUFFIX, "")
    // `gemini-3.1-pro-preview` no debe perder `preview`; solo se quitan variantes.
    if (candidate === before) break
    const found = lookupExact(candidate)
    if (found) return found
  }

  // Prueba prefijos de proveedor/ruta que puedan quedar en IDs compuestos.
  const slashIndex = normalized.lastIndexOf("/")
  if (slashIndex >= 0) {
    const tail = normalized.slice(slashIndex + 1)
    const found = lookupExact(tail) ?? regexResolve(tail)
    if (found) return found
  }
  return regexResolve(normalized)
}

function toTimestamp(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.getTime()
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return fallback
}

function utcDateMs(isoDay: string): number {
  return Date.parse(`${isoDay}T00:00:00.000Z`)
}

function selectSchedule(
  model: OfficialModelPrice,
  atMs: number,
): PriceSchedule {
  let matched: PriceSchedule | undefined
  for (const schedule of model.schedules) {
    if (schedule.from && atMs < utcDateMs(schedule.from)) continue
    if (schedule.to && atMs >= utcDateMs(schedule.to)) continue
    matched = schedule
  }
  // Si la fecha es anterior a la primera ventana conocida, usa la primera tarifa
  // histórica disponible en lugar de dejar el turno sin coste.
  return matched ?? model.schedules[0]
}

export interface NormalizedBillableTokens {
  readonly inputTokens: number
  readonly nonCachedInputTokens: number
  readonly cacheReadInputTokens: number
  readonly cacheWriteInputTokens: number
  readonly outputTokens: number
  /** Subconjunto de outputTokens; solo informativo, no se suma al coste. */
  readonly reasoningTokens: number
}

export function normalizeBillableTokens(input: {
  readonly inputTokens?: number
  readonly nonCachedInputTokens?: number
  readonly cacheReadInputTokens?: number
  readonly cacheWriteInputTokens?: number
  readonly outputTokens?: number
  readonly reasoningTokens?: number
}): NormalizedBillableTokens {
  const num = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : undefined
  const inputTotal = num(input.inputTokens)
  let cacheRead = num(input.cacheReadInputTokens) ?? 0
  let cacheWrite = num(input.cacheWriteInputTokens) ?? 0
  const explicitNonCached = num(input.nonCachedInputTokens)

  let nonCached: number
  if (inputTotal !== undefined) {
    // `inputTokens` es el total inclusivo y manda: los cubos de caché no pueden
    // excederlo y el resto (incluido lo no clasificado) es entrada sin caché.
    if (cacheRead + cacheWrite > inputTotal) {
      cacheRead = Math.min(cacheRead, inputTotal)
      cacheWrite = Math.min(cacheWrite, Math.max(0, inputTotal - cacheRead))
    }
    nonCached = Math.max(0, inputTotal - cacheRead - cacheWrite)
  } else {
    nonCached = explicitNonCached ?? 0
  }

  const normalizedInput = nonCached + cacheRead + cacheWrite
  const outputTokens = num(input.outputTokens) ?? 0
  const reasoningTokens = Math.min(num(input.reasoningTokens) ?? 0, outputTokens)
  return {
    inputTokens: normalizedInput,
    nonCachedInputTokens: nonCached,
    cacheReadInputTokens: cacheRead,
    cacheWriteInputTokens: cacheWrite,
    outputTokens,
    reasoningTokens,
  }
}

export interface ApiCostResult {
  readonly pricingModel: string
  readonly pricingName: string
  readonly provider: PricingProvider
  readonly providerLabel: string
  readonly sourceUrl: string
  readonly rates: PriceRates
  readonly longContext: boolean
  readonly tokens: NormalizedBillableTokens
  readonly inputCostUsd: number
  readonly cacheReadCostUsd: number
  readonly cacheWriteCostUsd: number
  readonly outputCostUsd: number
  readonly costUsd: number
}

/**
 * Tarifa que OpenCode 2.6 usa en `model.cost`: un array de tramos por contexto.
 * `output` se aplica a salida visible y razonamiento; `input` a entrada sin caché.
 */
export interface OpenCodeCostTier {
  readonly input: number
  readonly output: number
  readonly cache: { readonly read: number; readonly write: number }
  readonly tier?: { readonly type: "context"; readonly size: number }
}

/**
 * Construye `cost` nativo de OpenCode para un modelo de Antigravity usando la
 * tarifa vigente en `at` (por defecto ahora) y el tramo de contexto largo si
 * existe. Los cambios por fecha se reflejan al recargar el modelo; el coste
 * detallado de `src/usage.ts` sí aplica la fecha exacta de cada turno.
 */
export function toOpenCodeCost(
  modelID: string | undefined,
  options?: { readonly at?: number | string | Date },
): readonly OpenCodeCostTier[] | undefined {
  const model = resolveOfficialModelPrice(modelID)
  if (!model) return undefined
  const atMs = toTimestamp(options?.at, Date.now())
  const current = selectSchedule(model, atMs)
  const base: OpenCodeCostTier = {
    input: current.rates.inputPerMillion,
    output: current.rates.outputPerMillion,
    cache: {
      read: current.rates.cacheReadPerMillion,
      write: current.rates.cacheWritePerMillion,
    },
  }
  if (!current.longContext || current.longContextThreshold === undefined) return [base]
  return [
    base,
    {
      tier: { type: "context", size: current.longContextThreshold },
      input: current.longContext.inputPerMillion,
      output: current.longContext.outputPerMillion,
      cache: {
        read: current.longContext.cacheReadPerMillion,
        write: current.longContext.cacheWritePerMillion,
      },
    },
  ]
}

export function roundUsd(value: number): number {
  const rounded = Math.round((value + Number.EPSILON) * 1e8) / 1e8
  return Object.is(rounded, -0) ? 0 : rounded
}

/**
 * Calcula el coste API equivalente en USD. `reasoningTokens` ya está incluido en
 * `outputTokens` y no se vuelve a multiplicar por la tarifa de salida.
 */
export function calculateApiCost(
  modelID: string | undefined,
  usage: {
    readonly inputTokens?: number
    readonly nonCachedInputTokens?: number
    readonly cacheReadInputTokens?: number
    readonly cacheWriteInputTokens?: number
    readonly outputTokens?: number
    readonly reasoningTokens?: number
  },
  options?: { readonly at?: number | string | Date },
): ApiCostResult | undefined {
  const model = resolveOfficialModelPrice(modelID)
  if (!model) return undefined
  const tokens = normalizeBillableTokens(usage)
  const atMs = toTimestamp(options?.at, Date.now())
  const schedule = selectSchedule(model, atMs)
  const longContext = Boolean(
    schedule.longContext &&
      schedule.longContextThreshold !== undefined &&
      tokens.inputTokens > schedule.longContextThreshold,
  )
  const activeRates = longContext && schedule.longContext ? schedule.longContext : schedule.rates

  const inputCostUsd = roundUsd((tokens.nonCachedInputTokens * activeRates.inputPerMillion) / 1_000_000)
  const cacheReadCostUsd = roundUsd((tokens.cacheReadInputTokens * activeRates.cacheReadPerMillion) / 1_000_000)
  const cacheWriteCostUsd = roundUsd((tokens.cacheWriteInputTokens * activeRates.cacheWritePerMillion) / 1_000_000)
  const outputCostUsd = roundUsd((tokens.outputTokens * activeRates.outputPerMillion) / 1_000_000)
  const costUsd = roundUsd(inputCostUsd + cacheReadCostUsd + cacheWriteCostUsd + outputCostUsd)

  return {
    pricingModel: model.id,
    pricingName: model.name,
    provider: model.provider,
    providerLabel: model.providerLabel,
    sourceUrl: model.sourceUrl,
    rates: activeRates,
    longContext,
    tokens,
    inputCostUsd,
    cacheReadCostUsd,
    cacheWriteCostUsd,
    outputCostUsd,
    costUsd,
  }
}
