import { openCodeServiceRequest, resolveOpenCodeServiceFile } from "./opencode-service.ts"
import type { UsageBucket, UsageGroup } from "./usage.ts"

export const OPENCODE_GO_GROUP_NAME = "OpenCode Go"

const DEFAULT_USAGE_TIMEOUT_MS = 8_000
const DEFAULT_CACHE_TTL_MS = 60_000
const DEFAULT_STALE_TTL_MS = 10 * 60_000
const DEFAULT_BASE_URL = "https://opencode.ai/inference/go/openai/v1"

function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase()
  return host === "localhost" || host === "127.0.0.1" || host === "::1"
}

export interface OpenCodeGoMeter {
  readonly percent?: number
  readonly status?: string
  readonly limited?: boolean
  readonly resetsAt?: string | number
}

export interface OpenCodeGoMeters {
  readonly rolling?: OpenCodeGoMeter
  readonly weekly?: OpenCodeGoMeter
  readonly monthly?: OpenCodeGoMeter
}

export interface OpenCodeGoUsageResponse {
  readonly usage?: OpenCodeGoMeters
}

type ServiceRequest = (method: string, pathname: string, body?: unknown) => Promise<any>

export interface ReadOpenCodeGoUsageOptions {
  readonly serviceFile?: string
  readonly env?: NodeJS.ProcessEnv
  readonly timeoutMs?: number
  readonly cacheTtlMs?: number
  readonly forceRefresh?: boolean
  readonly now?: () => number
  readonly request?: ServiceRequest
  readonly fetch?: typeof fetch
}

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function clampFraction(value: number): number {
  return Math.max(0, Math.min(1, value))
}

function normalizeResetAt(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? "" : date.toISOString()
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value.trim())
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : ""
  }
  return ""
}

function unwrapResponseData(value: any): any {
  return isRecord(value) && "data" in value ? value.data : value
}

function normalizeMeter(
  meter: unknown,
  meta: { readonly id: string; readonly name: string; readonly window: string },
): UsageBucket | undefined {
  if (!isRecord(meter)) return undefined
  const rawPercent = Number(meter.percent)
  const hasPercent = Number.isFinite(rawPercent)
  const resetAt = normalizeResetAt(meter.resetsAt)
  if (!hasPercent && !resetAt) return undefined
  const percent = hasPercent ? Math.max(0, Math.min(100, rawPercent)) : 0
  const limited = meter.limited === true || meter.status === "rate-limited" || percent >= 100
  const remaining = limited ? 0 : clampFraction(1 - percent / 100)
  const usedLabel = `${Math.round(percent * 10) / 10}% used`
  return {
    id: meta.id,
    name: meta.name,
    description: limited ? `${usedLabel} - limit reached` : usedLabel,
    window: meta.window,
    remaining,
    resetAt,
  }
}

/**
 * Converts the OpenCode Go usage payload (`/zen/go/v1/usage` or the `go`
 * object returned by `/api/experimental/usage/limits`) into ATool's quota
 * group shape. The upstream `percent` is the percentage already used.
 */
export function parseOpenCodeGoUsageMeters(meters: unknown): UsageGroup | undefined {
  if (!isRecord(meters)) return undefined
  const source = isRecord(meters.usage) ? meters.usage : meters
  const buckets: UsageBucket[] = []
  const definitions = [
    { key: "rolling", id: "opencode-go-5h", name: "5-hour Limit Remaining", window: "5h" },
    { key: "weekly", id: "opencode-go-weekly", name: "Weekly Limit Remaining", window: "weekly" },
    { key: "monthly", id: "opencode-go-monthly", name: "Monthly Limit Remaining", window: "monthly" },
  ] as const
  for (const definition of definitions) {
    const bucket = normalizeMeter(source[definition.key], definition)
    if (bucket) buckets.push(bucket)
  }
  if (buckets.length === 0) return undefined
  return {
    name: OPENCODE_GO_GROUP_NAME,
    description: "OpenCode Go allowance (rolling 5-hour, weekly and monthly windows).",
    buckets,
  }
}

export function parseOpenCodeGoUsageJson(raw: unknown): UsageGroup | undefined {
  if (typeof raw === "string") {
    try {
      return parseOpenCodeGoUsageMeters(JSON.parse(raw))
    } catch {
      return undefined
    }
  }
  return parseOpenCodeGoUsageMeters(raw)
}

function headerValue(headers: unknown, name: string): string | undefined {
  if (!isRecord(headers)) return undefined
  const wanted = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted && typeof value === "string" && value.trim()) return value.trim()
  }
  return undefined
}

function activeCredentialFrom(value: unknown): any {
  const data = unwrapResponseData(value)
  if (!Array.isArray(data)) return undefined
  return data.find((entry) => isRecord(entry) && entry.integrationID === "opencode" && entry.active === true)
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

async function fetchOpenCodeGoUsage(options: ReadOpenCodeGoUsageOptions): Promise<UsageGroup | undefined> {
  const request: ServiceRequest =
    options.request ??
    ((method, pathname) =>
      openCodeServiceRequest(method, pathname, undefined, {
        serviceFile: options.serviceFile,
        env: options.env,
      }))
  const timeoutMs = options.timeoutMs ?? DEFAULT_USAGE_TIMEOUT_MS

  // Prefer OpenCode's own experimental limits route when it has OpenCode Go
  // data (for example a Console OAuth workspace connection).
  try {
    const limits = unwrapResponseData(await request("GET", "/api/experimental/usage/limits"))
    if (isRecord(limits) && isRecord(limits.go)) {
      const fromLimits = parseOpenCodeGoUsageMeters(limits.go)
      if (fromLimits) return fromLimits
    }
  } catch {
    // Fall through to the direct OpenCode Go endpoint below.
  }

  let provider: any
  let credentialResponse: any
  try {
    const [providerResponse, credentials] = await Promise.all([
      request("GET", "/api/provider/opencode-go"),
      request("GET", "/api/credential"),
    ])
    provider = unwrapResponseData(providerResponse)
    credentialResponse = credentials
  } catch {
    return undefined
  }

  const credential = activeCredentialFrom(credentialResponse)
  const value = isRecord(credential?.value) ? credential.value : undefined
  if (!value) return undefined
  const token =
    value.type === "oauth"
      ? typeof value.access === "string"
        ? value.access
        : ""
      : typeof value.key === "string"
        ? value.key
        : ""
  if (!token) return undefined

  const workspaceHeader =
    headerValue(provider?.headers, "x-opencode-org-id") ??
    headerValue(provider?.settings?.headers, "x-opencode-org-id")
  const metadataOrgID =
    isRecord(value.metadata) && typeof value.metadata.orgID === "string" ? value.metadata.orgID.trim() : ""
  const orgHeader = (value.type === "oauth" ? metadataOrgID || workspaceHeader : workspaceHeader || metadataOrgID) ?? ""
  if (!orgHeader) return undefined

  const baseURL =
    typeof provider?.settings?.baseURL === "string" && provider.settings.baseURL.trim()
      ? provider.settings.baseURL.trim()
      : DEFAULT_BASE_URL
  let origin: string
  try {
    const parsed = new URL(baseURL)
    // Never send the OpenCode bearer token in clear text to a non-loopback host.
    if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopbackHostname(parsed.hostname))) {
      return undefined
    }
    origin = parsed.origin
  } catch {
    origin = new URL(DEFAULT_BASE_URL).origin
  }

  const fetchImpl = options.fetch ?? globalThis.fetch
  if (typeof fetchImpl !== "function") return undefined
  try {
    const response = await fetchWithTimeout(
      fetchImpl,
      `${origin}/zen/go/v1/usage`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          "x-opencode-org-id": orgHeader,
          Accept: "application/json",
        },
      },
      timeoutMs,
    )
    if (!response.ok) return undefined
    const payload = await response.json().catch(() => undefined)
    return parseOpenCodeGoUsageJson(payload)
  } catch {
    return undefined
  }
}

interface OpenCodeGoCacheEntry {
  readonly at: number
  readonly group: UsageGroup
}

const usageCache = new Map<string, OpenCodeGoCacheEntry>()
const inflight = new Map<string, Promise<UsageGroup | undefined>>()

function cacheKey(options: ReadOpenCodeGoUsageOptions): string {
  try {
    return resolveOpenCodeServiceFile({ serviceFile: options.serviceFile, env: options.env })
  } catch {
    return options.serviceFile ?? "opencode-go"
  }
}

function hasExpiredReset(group: UsageGroup, nowMs: number): boolean {
  for (const bucket of group.buckets) {
    if (!bucket.resetAt || bucket.disabled) continue
    const target = Date.parse(bucket.resetAt)
    if (Number.isFinite(target) && target <= nowMs) return true
  }
  return false
}

/**
 * Reads the current OpenCode Go usage using the local OpenCode service
 * credentials (the token is used only for the upstream request and is never
 * returned or logged). Results are cached briefly and stale data is used only
 * as a fallback when the upstream request fails.
 */
export async function readOpenCodeGoUsage(
  options: ReadOpenCodeGoUsageOptions = {},
): Promise<UsageGroup | undefined> {
  const env = options.env ?? process.env
  if (env.ATOOL_DISABLE_OPENCODE_GO_USAGE === "1") return undefined
  const now = options.now ?? Date.now
  const nowMs = now()
  const key = cacheKey(options)
  const ttl = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
  const cached = usageCache.get(key)
  if (!options.forceRefresh && cached) {
    const age = nowMs - cached.at
    if (age < ttl && !hasExpiredReset(cached.group, nowMs)) return cached.group
  }
  const pending = inflight.get(key)
  if (pending) return pending
  const task = fetchOpenCodeGoUsage(options)
    .then((group) => {
      if (group) {
        usageCache.set(key, { at: now(), group })
        return group
      }
      if (cached && now() - cached.at < DEFAULT_STALE_TTL_MS) return cached.group
      return undefined
    })
    .catch(() => (cached && now() - cached.at < DEFAULT_STALE_TTL_MS ? cached.group : undefined))
    .finally(() => {
      if (inflight.get(key) === task) inflight.delete(key)
    })
  inflight.set(key, task)
  return task
}

/** Test helper: clears the in-memory OpenCode Go usage cache. */
export function clearOpenCodeGoUsageCache(): void {
  usageCache.clear()
  inflight.clear()
}
