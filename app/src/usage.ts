import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { LanguageModelV3Usage } from "@ai-sdk/provider"
import type { AcpPromptUsage } from "./acp.ts"
import { calculateApiCost, roundUsd, type ApiCostResult } from "./pricing.ts"

export const PROVIDER_STATS_FILE =
  process.env.ANTIGRAVITY_PROVIDER_STATS_FILE?.trim() ||
  path.join(os.homedir(), ".config", "opencode", "antigravity-provider-stats.json")

export interface UsageBucket {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly window: string
  readonly remaining: number
  readonly resetAt: string
  readonly disabled?: boolean
}

export interface UsageGroup {
  readonly name: string
  readonly description?: string
  readonly buckets: readonly UsageBucket[]
}

function clampFraction(value: unknown): number {
  const n = typeof value === "number" && Number.isFinite(value) ? value : 0
  return Math.min(1, Math.max(0, n))
}

/**
 * Parses `agy usage --json` into a small, stable shape that the RPC schema and
 * the TUI can consume.
 */
export function parseUsageJson(raw: string): UsageGroup[] {
  const text = raw.trim()
  if (!text) return []
  let parsed: any
  try {
    parsed = JSON.parse(text)
  } catch {
    const start = text.indexOf("{")
    const end = text.lastIndexOf("}")
    if (start < 0 || end <= start) return []
    try {
      parsed = JSON.parse(text.slice(start, end + 1))
    } catch {
      return []
    }
  }

  const groups = parsed?.command?.data?.groups
  if (!Array.isArray(groups)) return []

  const result: UsageGroup[] = []
  for (const group of groups) {
    if (!group || typeof group !== "object") continue
    const name = String(group.name ?? "Antigravity")
    const buckets: UsageBucket[] = []
    for (const bucket of Array.isArray(group.buckets) ? group.buckets : []) {
      if (!bucket || typeof bucket !== "object") continue
      const id = String(bucket.id ?? bucket.window ?? bucket.name ?? "bucket")
      const bucketName = String(bucket.name ?? id)
      const window = String(bucket.window ?? "")
      const remaining = clampFraction(bucket.remaining_fraction)
      const resetAt = String(bucket.reset_time ?? "")
      const entry: UsageBucket = {
        id,
        name: bucketName,
        window,
        remaining,
        resetAt,
        ...(typeof bucket.description === "string" ? { description: bucket.description } : {}),
        ...(bucket.disabled === true ? { disabled: true } : {}),
      }
      buckets.push(entry)
    }
    result.push({
      name,
      ...(typeof group.description === "string" ? { description: group.description } : {}),
      buckets,
    })
  }
  return result
}

export function runAgyUsage(
  binary: string,
  options?: { readonly env?: NodeJS.ProcessEnv; readonly timeoutMs?: number },
): Promise<UsageGroup[]> {
  return new Promise((resolve) => {
    execFile(
      binary,
      ["usage", "--json"],
      {
        windowsHide: true,
        timeout: options?.timeoutMs ?? 20_000,
        maxBuffer: 4 * 1024 * 1024,
        env: options?.env ?? process.env,
      },
      (error, stdout) => {
        if (error) {
          resolve([])
          return
        }
        resolve(parseUsageJson(String(stdout ?? "")))
      },
    )
  })
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function emptyUsage(): LanguageModelV3Usage {
  return {
    inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: undefined, text: undefined, reasoning: undefined },
  }
}

/**
 * Builds AI SDK v3 usage from ACP's real turn usage. ACP reports `inputTokens`
 * as uncached input, with `cachedReadTokens`/`cachedWriteTokens` billed apart;
 * `usage_update.used` is context occupancy, used only as a fallback when raw
 * usage is unavailable. Preferring `contextUsed` made the UI show context size
 * instead of real consumption and hid cache reads.
 */
export function buildLanguageUsage(
  raw?: AcpPromptUsage,
  contextUsed?: number,
): LanguageModelV3Usage {
  if (!raw && !(typeof contextUsed === "number" && contextUsed > 0)) return emptyUsage()
  const r = raw as (AcpPromptUsage & Record<string, unknown>) | undefined

  const rawInput = asNumber(r?.inputTokens) ?? asNumber(r?.input_tokens)
  const rawOutput = asNumber(r?.outputTokens) ?? asNumber(r?.output_tokens)
  const rawTotal = asNumber(r?.totalTokens) ?? asNumber(r?.total_tokens)
  const rawCacheRead = asNumber(r?.cachedReadTokens) ?? asNumber(r?.cached_read_tokens)
  const rawCacheWrite = asNumber(r?.cachedWriteTokens) ?? asNumber(r?.cached_write_tokens)
  const reasoning = asNumber(r?.thoughtTokens) ?? asNumber(r?.thought_tokens)

  const derivedInputFromTotal =
    rawTotal !== undefined && rawOutput !== undefined ? Math.max(0, rawTotal - rawOutput) : undefined
  const rawUncachedInput = rawInput ?? derivedInputFromTotal
  const context = typeof contextUsed === "number" && contextUsed > 0 ? contextUsed : undefined

  let total: number | undefined
  let cacheRead = rawCacheRead
  let cacheWrite = rawCacheWrite
  let noCache: number | undefined

  if (rawUncachedInput !== undefined) {
    noCache = rawUncachedInput
    total = rawUncachedInput + (rawCacheRead ?? 0) + (rawCacheWrite ?? 0)
  } else if (context !== undefined) {
    total = context
    cacheRead = rawCacheRead !== undefined ? Math.min(rawCacheRead, total) : rawCacheRead
    cacheWrite =
      rawCacheWrite !== undefined
        ? Math.min(rawCacheWrite, Math.max(0, total - (cacheRead ?? 0)))
        : rawCacheWrite
    noCache = Math.max(0, total - (cacheRead ?? 0) - (cacheWrite ?? 0))
  }

  const outputTotal = rawOutput
  const text = outputTotal !== undefined ? Math.max(0, outputTotal - (reasoning ?? 0)) : undefined

  return {
    inputTokens: { total, noCache, cacheRead, cacheWrite },
    outputTokens: { total: outputTotal, text, reasoning },
    ...(r ? { raw: r as Record<string, any> } : {}),
  }
}

export interface NativeUsage {
  contextTokens?: number
  inputTokens?: number
  outputTokens?: number
  nonCachedInputTokens?: number
  cacheReadInputTokens?: number
  cacheWriteInputTokens?: number
  reasoningTokens?: number
  totalTokens?: number
}

export interface CumulativeProviderUsage {
  turns: number
  inputTokens: number
  nonCachedInputTokens: number
  cacheReadInputTokens: number
  cacheWriteInputTokens: number
  outputTokens: number
  reasoningTokens: number
  totalTokens: number
  /** Coste API equivalente acumulado en USD con tarifas oficiales. */
  costUsd?: number
}

/** Desglose del coste API equivalente de un turno (USD). */
export interface ProviderCostFields {
  costUsd?: number
  costInputUsd?: number
  costCacheReadUsd?: number
  costCacheWriteUsd?: number
  costOutputUsd?: number
  pricingModel?: string
  pricingProvider?: string
  pricingSource?: string
  rateInputPerMillion?: number
  rateCacheReadPerMillion?: number
  rateCacheWritePerMillion?: number
  rateOutputPerMillion?: number
  longContext?: boolean
}

const COST_NUMBER_FIELDS = [
  "costUsd",
  "costInputUsd",
  "costCacheReadUsd",
  "costCacheWriteUsd",
  "costOutputUsd",
  "rateInputPerMillion",
  "rateCacheReadPerMillion",
  "rateCacheWritePerMillion",
  "rateOutputPerMillion",
] as const

const COST_STRING_FIELDS = ["pricingModel", "pricingProvider", "pricingSource"] as const

function stripCostFields<T extends object>(value: T): T {
  const clone: any = { ...value }
  for (const key of COST_NUMBER_FIELDS) delete clone[key]
  for (const key of COST_STRING_FIELDS) delete clone[key]
  delete clone.longContext
  return clone as T
}

function costFieldsFromResult(cost: ApiCostResult | undefined): ProviderCostFields {
  if (!cost) return {}
  return {
    costUsd: cost.costUsd,
    costInputUsd: cost.inputCostUsd,
    costCacheReadUsd: cost.cacheReadCostUsd,
    costCacheWriteUsd: cost.cacheWriteCostUsd,
    costOutputUsd: cost.outputCostUsd,
    pricingModel: cost.pricingModel,
    pricingProvider: cost.providerLabel,
    pricingSource: cost.sourceUrl,
    rateInputPerMillion: cost.rates.inputPerMillion,
    rateCacheReadPerMillion: cost.rates.cacheReadPerMillion,
    rateCacheWritePerMillion: cost.rates.cacheWritePerMillion,
    rateOutputPerMillion: cost.rates.outputPerMillion,
    ...(cost.longContext ? { longContext: true } : {}),
  }
}

/**
 * Recalcula el coste oficial de un turno a partir de sus tokens y `updatedAt`.
 * Es la única fuente de verdad: si el modelo no tiene tarifa oficial, no se
 * inventan importes y se eliminan posibles campos de coste obsoletos.
 */
export function applyTurnCost<T extends ProviderTurnStats>(turn: T): T & ProviderCostFields {
  const cost = calculateApiCost(turn.modelID, turn, { at: turn.updatedAt })
  return { ...stripCostFields(turn), ...costFieldsFromResult(cost) }
}

export interface ProviderTurnStats extends ProviderCostFields {
  sessionID: string
  acpSessionId?: string
  updatedAt: number
  kind?: string
  agent?: string
  mode?: string
  /** Transporte usado para el turno: "acp" (agy acp) o "direct" (harness de OpenCode). */
  transport?: string
  modelID?: string
  /** Variante de razonamiento usada (low/medium/high/xhigh/max), si se conoce. */
  variant?: string
  contextUsed?: number
  contextSize?: number
  contextPercent?: number
  inputTokens?: number
  nonCachedInputTokens?: number
  cacheReadInputTokens?: number
  cacheWriteInputTokens?: number
  outputTokens?: number
  reasoningTokens?: number
  totalTokens?: number
  cacheHitPercent?: number
  rawUsageJson?: string
  turnUsageJson?: string
}

/** Resumen compacto de un turno para medir el coste por llamada. */
export interface ProviderTurnSnapshot extends ProviderCostFields {
  updatedAt: number
  kind?: string
  agent?: string
  mode?: string
  transport?: string
  modelID?: string
  variant?: string
  contextUsed?: number
  contextSize?: number
  contextPercent?: number
  inputTokens?: number
  nonCachedInputTokens?: number
  cacheReadInputTokens?: number
  cacheWriteInputTokens?: number
  outputTokens?: number
  reasoningTokens?: number
  totalTokens?: number
  cacheHitPercent?: number
}

export interface ProviderSessionStats extends ProviderTurnStats {
  turns: number
  cumulative: CumulativeProviderUsage
  recentTurns?: ProviderTurnSnapshot[]
}

export const MAX_RECENT_TURNS = 20

export function createTurnSnapshot(
  turn: ProviderTurnStats,
  cacheHitPercent?: number,
  contextPercent?: number,
): ProviderTurnSnapshot {
  const snapshot: ProviderTurnSnapshot = { updatedAt: turn.updatedAt }
  const copyNumber = (key: keyof ProviderTurnSnapshot, value: unknown) => {
    if (typeof value === "number" && Number.isFinite(value)) (snapshot as any)[key] = value
  }
  const copyString = (key: keyof ProviderTurnSnapshot, value: unknown) => {
    if (typeof value === "string" && value) (snapshot as any)[key] = value
  }
  copyString("kind", turn.kind)
  copyString("agent", turn.agent)
  copyString("mode", turn.mode)
  copyString("transport", turn.transport)
  copyString("modelID", turn.modelID)
  copyString("variant", turn.variant)
  copyNumber("contextUsed", turn.contextUsed)
  copyNumber("contextSize", turn.contextSize)
  copyNumber("contextPercent", contextPercent ?? turn.contextPercent)
  copyNumber("inputTokens", turn.inputTokens)
  copyNumber("nonCachedInputTokens", turn.nonCachedInputTokens)
  copyNumber("cacheReadInputTokens", turn.cacheReadInputTokens)
  copyNumber("cacheWriteInputTokens", turn.cacheWriteInputTokens)
  copyNumber("outputTokens", turn.outputTokens)
  copyNumber("reasoningTokens", turn.reasoningTokens)
  copyNumber("totalTokens", turn.totalTokens)
  copyNumber("cacheHitPercent", cacheHitPercent ?? turn.cacheHitPercent)
  for (const key of COST_NUMBER_FIELDS) copyNumber(key, turn[key])
  for (const key of COST_STRING_FIELDS) copyString(key, turn[key])
  if (turn.longContext === true) snapshot.longContext = true
  return snapshot
}

export function appendRecentTurns(
  previous: readonly ProviderTurnSnapshot[] | undefined,
  snapshot: ProviderTurnSnapshot,
  maxTurns: number = MAX_RECENT_TURNS,
): ProviderTurnSnapshot[] {
  const list = Array.isArray(previous) ? previous.filter((item) => item && typeof item === "object") : []
  const limit = Math.max(1, Math.floor(maxTurns))
  return [...list, snapshot].slice(-limit)
}

function finiteOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

export function usagePercent(part: number | undefined, total: number | undefined): number | undefined {
  if (part === undefined || total === undefined || total <= 0) return undefined
  return Math.round((part / total) * 10000) / 100
}

const emptyCumulative = (): CumulativeProviderUsage => ({
  turns: 0,
  inputTokens: 0,
  nonCachedInputTokens: 0,
  cacheReadInputTokens: 0,
  cacheWriteInputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  totalTokens: 0,
  costUsd: 0,
})

function normalizeCumulative(raw: any): CumulativeProviderUsage {
  const base = emptyCumulative()
  if (!raw || typeof raw !== "object") return base
  const costUsd = finiteOrUndefined(raw.costUsd)
  return {
    turns: finiteOrUndefined(raw.turns) ?? 0,
    inputTokens: finiteOrUndefined(raw.inputTokens) ?? 0,
    nonCachedInputTokens: finiteOrUndefined(raw.nonCachedInputTokens) ?? 0,
    cacheReadInputTokens: finiteOrUndefined(raw.cacheReadInputTokens) ?? 0,
    cacheWriteInputTokens: finiteOrUndefined(raw.cacheWriteInputTokens) ?? 0,
    outputTokens: finiteOrUndefined(raw.outputTokens) ?? 0,
    reasoningTokens: finiteOrUndefined(raw.reasoningTokens) ?? 0,
    totalTokens: finiteOrUndefined(raw.totalTokens) ?? 0,
    ...(costUsd !== undefined ? { costUsd } : {}),
  }
}

function ensureSnapshotCost(
  snapshot: ProviderTurnSnapshot,
  fallbackModelID?: string,
  fallbackAt?: number,
): ProviderTurnSnapshot {
  if (finiteOrUndefined(snapshot.costUsd) !== undefined || snapshot.pricingModel) return snapshot
  const fields = costFieldsFromResult(
    calculateApiCost(snapshot.modelID ?? fallbackModelID, snapshot, {
      at: snapshot.updatedAt ?? fallbackAt ?? 0,
    }),
  )
  return Object.keys(fields).length > 0 ? { ...snapshot, ...fields } : snapshot
}

/**
 * Completa costes de sesiones guardadas antes de existir la tabla de precios.
 * Los turnos que ya traen coste se conservan tal cual para no reescribir el
 * histórico cuando cambien las tarifas.
 */
function ensureSessionCost(session: ProviderSessionStats): ProviderSessionStats {
  const withTurnCost =
    finiteOrUndefined(session.costUsd) !== undefined || session.pricingModel ? session : applyTurnCost(session)
  const cumulative = normalizeCumulative(withTurnCost.cumulative)
  if (finiteOrUndefined(cumulative.costUsd) === undefined) {
    const cost = calculateApiCost(withTurnCost.modelID, cumulative, { at: withTurnCost.updatedAt })
    cumulative.costUsd = cost?.costUsd ?? 0
  }
  const recentTurns = Array.isArray(withTurnCost.recentTurns)
    ? withTurnCost.recentTurns
        .filter((item) => item && typeof item === "object")
        .map((item) => ensureSnapshotCost(item, withTurnCost.modelID, withTurnCost.updatedAt))
    : undefined
  return {
    ...withTurnCost,
    cumulative,
    ...(recentTurns ? { recentTurns } : {}),
  }
}

function readStatsList(): ProviderSessionStats[] {
  try {
    const parsed: any = JSON.parse(fs.readFileSync(PROVIDER_STATS_FILE, "utf8"))
    const list: any[] = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.sessions) ? parsed.sessions : []
    return list
      .filter((item) => item && typeof item === "object" && typeof item.sessionID === "string")
      .map((item) =>
        ensureSessionCost({
          ...item,
          updatedAt: finiteOrUndefined(item.updatedAt) ?? 0,
          turns: finiteOrUndefined(item.turns) ?? 1,
          cumulative: normalizeCumulative(item.cumulative),
        } as ProviderSessionStats),
      )
  } catch {
    return []
  }
}

/** Lee las estadísticas precisas por sesión escritas por el proveedor nativo. */
export function readProviderStats(): ProviderSessionStats[] {
  return readStatsList().sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
}

/**
 * Registra el uso de un turno primario del proveedor nativo. Acumula los totales
 * de la sesión (incluido el coste API equivalente con tarifas oficiales) y
 * conserva el último turno con contexto ocupado/tamaño, caché y uso crudo de
 * ACP. Escritura best-effort: nunca debe romper una respuesta.
 */
export function recordProviderTurn(turn: ProviderTurnStats): ProviderSessionStats | undefined {
  try {
    const existing = readStatsList()
    const previous = existing.find((item) => item.sessionID === turn.sessionID)
    const prev = normalizeCumulative(previous?.cumulative)
    const recordedTurn = applyTurnCost(turn)
    const cumulative: CumulativeProviderUsage = {
      turns: prev.turns + 1,
      inputTokens: prev.inputTokens + (recordedTurn.inputTokens ?? 0),
      nonCachedInputTokens: prev.nonCachedInputTokens + (recordedTurn.nonCachedInputTokens ?? 0),
      cacheReadInputTokens: prev.cacheReadInputTokens + (recordedTurn.cacheReadInputTokens ?? 0),
      cacheWriteInputTokens: prev.cacheWriteInputTokens + (recordedTurn.cacheWriteInputTokens ?? 0),
      outputTokens: prev.outputTokens + (recordedTurn.outputTokens ?? 0),
      reasoningTokens: prev.reasoningTokens + (recordedTurn.reasoningTokens ?? 0),
      totalTokens: prev.totalTokens + (recordedTurn.totalTokens ?? 0),
      costUsd: roundUsd((prev.costUsd ?? 0) + (recordedTurn.costUsd ?? 0)),
    }
    const promptTotal =
      (recordedTurn.nonCachedInputTokens ?? 0) +
      (recordedTurn.cacheReadInputTokens ?? 0) +
      (recordedTurn.cacheWriteInputTokens ?? 0)
    const cacheHitPercent =
      recordedTurn.cacheHitPercent ??
      usagePercent(recordedTurn.cacheReadInputTokens, promptTotal > 0 ? promptTotal : undefined)
    const contextPercent =
      recordedTurn.contextPercent ??
      usagePercent(
        finiteOrUndefined(recordedTurn.contextUsed),
        finiteOrUndefined(recordedTurn.contextSize),
      )
    const recentTurns = appendRecentTurns(
      previous?.recentTurns,
      createTurnSnapshot(recordedTurn, cacheHitPercent, contextPercent),
    )
    const merged: ProviderSessionStats = {
      ...recordedTurn,
      ...(cacheHitPercent !== undefined ? { cacheHitPercent } : {}),
      ...(contextPercent !== undefined ? { contextPercent } : {}),
      turns: cumulative.turns,
      cumulative,
      recentTurns,
    }
    const rest = existing.filter((item) => item.sessionID !== turn.sessionID)
    const sessions = [merged, ...rest]
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      .slice(0, 50)
    fs.mkdirSync(path.dirname(PROVIDER_STATS_FILE), { recursive: true })
    fs.writeFileSync(PROVIDER_STATS_FILE, JSON.stringify({ sessions }, null, 2), "utf8")
    return merged
  } catch {
    return undefined
  }
}

/**
 * Builds the native `@opencode/ai` Usage shape for `StreamEvent.finish`.
 * Prefers ACP's real raw usage (uncached input, cache reads/writes and output)
 * and keeps `usage_update.used` only as `contextTokens`/fallback. Previously
 * `contextUsed` overrode inputTokens, so OpenCode displayed context occupancy
 * instead of real consumption and hid cache reads.
 */
export function buildNativeUsage(raw?: AcpPromptUsage, contextUsed?: number): NativeUsage {
  const r = raw as (AcpPromptUsage & Record<string, unknown>) | undefined
  const num = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isFinite(value) ? value : undefined

  const rawInput = num(r?.inputTokens) ?? num(r?.input_tokens)
  const rawOutput = num(r?.outputTokens) ?? num(r?.output_tokens)
  const rawTotal = num(r?.totalTokens) ?? num(r?.total_tokens)
  const rawCacheRead = num(r?.cachedReadTokens) ?? num(r?.cached_read_tokens)
  const rawCacheWrite = num(r?.cachedWriteTokens) ?? num(r?.cached_write_tokens)
  const reasoning = num(r?.thoughtTokens) ?? num(r?.thought_tokens)

  const derivedInput =
    rawInput ?? (rawTotal !== undefined && rawOutput !== undefined ? Math.max(0, rawTotal - rawOutput) : undefined)
  const context = typeof contextUsed === "number" && contextUsed > 0 ? contextUsed : undefined

  let inputTotal: number | undefined
  let nonCached: number | undefined
  let cacheRead = rawCacheRead
  let cacheWrite = rawCacheWrite

  if (derivedInput !== undefined) {
    nonCached = derivedInput
    cacheRead = rawCacheRead
    cacheWrite = rawCacheWrite
    inputTotal = derivedInput + (rawCacheRead ?? 0) + (rawCacheWrite ?? 0)
  } else if (context !== undefined) {
    inputTotal = context
    cacheRead = rawCacheRead !== undefined ? Math.min(rawCacheRead, inputTotal) : rawCacheRead
    cacheWrite =
      rawCacheWrite !== undefined
        ? Math.min(rawCacheWrite, Math.max(0, inputTotal - (cacheRead ?? 0)))
        : rawCacheWrite
    nonCached = Math.max(0, inputTotal - (cacheRead ?? 0) - (cacheWrite ?? 0))
  }

  const total =
    rawTotal ?? (inputTotal !== undefined && rawOutput !== undefined ? inputTotal + rawOutput : undefined)

  const usage: NativeUsage = {}
  // OpenCode rescales billed tokens to `contextTokens` when both are present.
  // Keep it equal to the real prompt size (uncached + cache read + cache write)
  // so the displayed tokens stay the billed usage instead of being resized to
  // ACP's context-occupancy estimate.
  if (inputTotal !== undefined) usage.contextTokens = inputTotal
  if (inputTotal !== undefined) usage.inputTokens = inputTotal
  if (rawOutput !== undefined) usage.outputTokens = rawOutput
  if (nonCached !== undefined) usage.nonCachedInputTokens = nonCached
  if (cacheRead !== undefined) usage.cacheReadInputTokens = cacheRead
  if (cacheWrite !== undefined) usage.cacheWriteInputTokens = cacheWrite
  if (reasoning !== undefined) usage.reasoningTokens = reasoning
  if (total !== undefined) usage.totalTokens = total
  return usage
}

function cleanTitleText(value: string): string {
  return value
    .replace(/<\/?message[^>]*>/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
}

/**
 * Derives a short title locally so OpenCode does not spend an Antigravity turn
 * generating one.
 */
export function deriveTitleFromMessages(messages: readonly any[]): string | undefined {
  for (const msg of messages) {
    if (msg?.role !== "user" || !Array.isArray(msg.content)) continue
    for (const part of msg.content) {
      if (part?.type !== "text" || typeof part.text !== "string") continue
      const text = cleanTitleText(part.text)
      if (!text) continue
      return text.length > 60 ? `${text.slice(0, 57).trimEnd()}...` : text
    }
  }
  return undefined
}
