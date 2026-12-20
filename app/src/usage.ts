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

const DEFAULT_USAGE_TIMEOUT_MS = 12_000
const USAGE_CACHE_TTL_MS = 60_000
const USAGE_STALE_TTL_MS = 30 * 60_000

interface UsageCacheEntry {
  readonly at: number
  readonly groups: UsageGroup[]
}

const usageCache = new Map<string, UsageCacheEntry>()
const usageRequests = new Map<string, Promise<UsageGroup[]>>()

export interface RunAgyUsageOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly timeoutMs?: number
  /** How long a fresh result is reused before a background refresh starts. Set to 0 to refresh every call. */
  readonly cacheTtlMs?: number
  readonly forceRefresh?: boolean
}

/** Clears the in-memory quota cache (used by tests and diagnostics). */
export function clearUsageCache(): void {
  usageCache.clear()
  usageRequests.clear()
}

function startUsageRequest(binary: string, options?: RunAgyUsageOptions): Promise<UsageGroup[]> {
  const inflight = usageRequests.get(binary)
  if (inflight) return inflight

  let request: Promise<UsageGroup[]>
  request = new Promise<UsageGroup[]>((resolve) => {
    execFile(
      binary,
      ["usage", "--json"],
      {
        windowsHide: true,
        timeout: options?.timeoutMs ?? DEFAULT_USAGE_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
        env: options?.env ?? process.env,
      },
      (error, stdout) => {
        const stale = usageCache.get(binary)
        if (error) {
          resolve(stale && Date.now() - stale.at < USAGE_STALE_TTL_MS ? stale.groups : [])
          return
        }
        const groups = parseUsageJson(String(stdout ?? ""))
        if (groups.length > 0) {
          usageCache.set(binary, { at: Date.now(), groups })
          resolve(groups)
          return
        }
        resolve(stale && Date.now() - stale.at < USAGE_STALE_TTL_MS ? stale.groups : groups)
      },
    )
  }).finally(() => {
    if (usageRequests.get(binary) === request) usageRequests.delete(binary)
  })
  usageRequests.set(binary, request)
  return request
}

export function runAgyUsage(
  binary: string,
  options?: RunAgyUsageOptions,
): Promise<UsageGroup[]> {
  const now = Date.now()
  const cached = usageCache.get(binary)
  const ttl = options?.cacheTtlMs ?? USAGE_CACHE_TTL_MS
  if (!options?.forceRefresh && cached) {
    const age = now - cached.at
    if (ttl > 0 && age < ttl) return Promise.resolve(cached.groups)
    if (age < USAGE_STALE_TTL_MS) {
      // Stale-while-revalidate: return the cached quota immediately and refresh
      // in the background so the next open has fresh data without blocking.
      void startUsageRequest(binary, options)
      return Promise.resolve(cached.groups)
    }
  }
  return startUsageRequest(binary, options)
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
  /** Accumulated equivalent API cost in USD using official rates. */
  costUsd?: number
}

/** Breakdown of a turn's equivalent API cost (USD). */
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
 * Recalculates a turn's official cost from its tokens and `updatedAt`.
 * It is the single source of truth: if the model has no official rate, no
 * amounts are invented and any stale cost fields are removed.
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
  /** Transport used for the turn: "acp" (agy acp) or "direct" (OpenCode harness). */
  transport?: string
  modelID?: string
  /** Reasoning variant used (low/medium/high/xhigh/max), if known. */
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

/** Compact summary of a turn to measure per-call cost. */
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
 * Fills in costs for sessions saved before the pricing table existed.
 * Turns that already carry a cost are kept as-is so the history is not
 * rewritten when rates change.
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

/** Reads the accurate per-session stats written by the native provider. */
export function readProviderStats(): ProviderSessionStats[] {
  return readStatsList().sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
}

/**
 * Records usage for a primary turn of the native provider. Accumulates session
 * totals (including equivalent API cost at official rates) and keeps the last
 * turn with context used/size, cache, and raw ACP usage. Best-effort write: it
 * must never break a response.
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

const TITLE_MAX_LENGTH = 60

function collapseTitleText(value: string): string {
  return value.replace(/\s+/g, " ").trim()
}

function unwrapTitleTag(value: string, tag: "message" | "conversation"): string | undefined {
  const open = new RegExp(`<${tag}(?:\\s[^>]*)?>`, "i").exec(value)
  if (!open) return undefined
  const start = open.index + open[0].length
  const close = value.toLowerCase().lastIndexOf(`</${tag}>`)
  if (close < start) return undefined
  return value.slice(start, close)
}

function stripTitlePromptSuffix(value: string): string {
  return value
    .replace(/\n\s*Current title:[\s\S]*$/i, "")
    .replace(/\n\s*Reply with only (?:a different title|the title)\.?\s*$/i, "")
    .trim()
}

function originalRequestFromConversation(inner: string): string {
  let text = inner.replace(/\r\n?/g, "\n").trim()
  const originalHeader = /^Original request:[ \t]*\n?/i
  if (originalHeader.test(text)) {
    text = text.replace(originalHeader, "")
    const recent = /\n\s*Recent conversation:[ \t]*\n/i.exec(text)
    if (recent) text = text.slice(0, recent.index)
    return text.trim()
  }
  const recent = /\n\s*Recent conversation:[ \t]*\n/i.exec(text)
  if (recent) text = text.slice(0, recent.index)
  const userLine = /^User:[ \t]*(.+)$/im.exec(text)
  return (userLine ? userLine[1] : text).trim()
}

/**
 * OpenCode wraps title input in a meta-prompt (`Here is the first message...`
 * or `Here is the conversation so far...`). Extract the user's actual topic so
 * the local title hook does not title sessions after the wrapper text.
 */
function extractTitleTopic(raw: string): string {
  const text = raw.trim()
  if (/^Here is the first message of the conversation:/i.test(text)) {
    const inner = unwrapTitleTag(text, "message")
    if (inner !== undefined) return inner
    return stripTitlePromptSuffix(text.replace(/^Here is the first message of the conversation:\s*/i, ""))
  }
  if (/^Here is the conversation so far:/i.test(text)) {
    const inner = unwrapTitleTag(text, "conversation")
    const body =
      inner ?? stripTitlePromptSuffix(text.replace(/^Here is the conversation so far:\s*/i, ""))
    return originalRequestFromConversation(body)
  }
  const message = unwrapTitleTag(text, "message")
  if (message !== undefined) return message
  const conversation = unwrapTitleTag(text, "conversation")
  if (conversation !== undefined) return originalRequestFromConversation(conversation)
  return text
}

function titleFromTopic(topic: string, fallback: string): string {
  const lines = topic
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => collapseTitleText(line))
    .filter(Boolean)
    .filter((line) => !/^Used tool:/i.test(line))
    .filter((line) => !/^You are a subagent spawned by another session\.?$/i.test(line))
  const text = collapseTitleText(lines.join(" ") || fallback)
  if (!text) return ""
  return text.length > TITLE_MAX_LENGTH
    ? `${text.slice(0, TITLE_MAX_LENGTH - 3).trimEnd()}...`
    : text
}

/**
 * Derives a short title locally so OpenCode does not spend an Antigravity turn
 * generating one.
 */
export function deriveTitleFromMessages(messages: readonly any[]): string | undefined {
  for (const msg of messages) {
    if (msg?.role !== "user") continue
    const rawParts: string[] = Array.isArray(msg.content)
      ? msg.content.flatMap((part: any) =>
          part?.type === "text" && typeof part.text === "string" ? [part.text] : [],
        )
      : typeof msg.content === "string"
        ? [msg.content]
        : []
    const raw = rawParts.join(" ").trim()
    if (!raw) continue
    const topic = extractTitleTopic(raw)
    const title = titleFromTopic(topic, raw)
    if (title) return title
  }
  return undefined
}
