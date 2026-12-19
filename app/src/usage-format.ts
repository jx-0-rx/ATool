function formatReset(iso: string): string {
  if (!iso) return "?"
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  try {
    return date.toLocaleString("en-US", {
      weekday: "short",
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    })
  } catch {
    return date.toISOString()
  }
}

function formatCount(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value).toLocaleString("en-US") : "?"
}

function formatPercent(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) ? `${value.toFixed(2)}%` : "?"
}

function formatClock(timestamp: unknown): string {
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return "?"
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return "?"
  try {
    return date.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit" })
  } catch {
    return date.toISOString().slice(11, 19)
  }
}

function formatUsd(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "?"
  const abs = Math.abs(value)
  const decimals = abs > 0 && abs < 0.0001 ? 8 : 6
  return `$${value.toFixed(decimals)}`
}

function formatRate(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "?"
  return `$${Number(value.toFixed(5))}`
}

function pricingLabel(entry: any): string | undefined {
  if (!entry?.pricingModel && !entry?.pricingProvider) return undefined
  const model = entry.pricingModel ?? entry.modelID ?? "model"
  const provider = entry.pricingProvider ? ` (${entry.pricingProvider})` : ""
  const long = entry.longContext ? " · long-context rate" : ""
  return `${model}${provider}${long}`
}

function costSummaryLine(entry: any): string | undefined {
  if (typeof entry?.costUsd !== "number" || !Number.isFinite(entry.costUsd)) return undefined
  const label = pricingLabel(entry)
  const parts = [
    `input ${formatUsd(entry.costInputUsd)}`,
    `cache read ${formatUsd(entry.costCacheReadUsd)}`,
    `cache write ${formatUsd(entry.costCacheWriteUsd)}`,
    `output ${formatUsd(entry.costOutputUsd)} (reasoning included, no double counting)`,
  ]
  return `Equivalent API cost: ${formatUsd(entry.costUsd)} = ${parts.join(" + ")}${label ? ` · ${label}` : ""}`
}

function tariffLine(entry: any): string | undefined {
  const hasRates = [
    entry?.rateInputPerMillion,
    entry?.rateCacheReadPerMillion,
    entry?.rateCacheWritePerMillion,
    entry?.rateOutputPerMillion,
  ].some((value) => typeof value === "number" && Number.isFinite(value))
  if (!hasRates) return undefined
  const label = pricingLabel(entry) ?? "official rate"
  const source = entry.pricingSource ? ` · ${entry.pricingSource}` : ""
  return `Rate ${label}: ${formatRate(entry.rateInputPerMillion)}/1M input, ${formatRate(entry.rateCacheReadPerMillion)}/1M cache read, ${formatRate(entry.rateCacheWritePerMillion)}/1M cache write, ${formatRate(entry.rateOutputPerMillion)}/1M output${source}`
}

export interface UsageMessageOptions {
  /** Include weekly quota groups (default true). */
  readonly includeQuota?: boolean
  /** Include per-session usage and cost details (default true). */
  readonly includeSessions?: boolean
}

export function buildUsageMessage(usage: any, options: UsageMessageOptions = {}): string {
  const includeQuota = options.includeQuota !== false
  const includeSessions = options.includeSessions !== false
  const groups: any[] = includeQuota && Array.isArray(usage?.groups) ? usage.groups : []
  const sessions: any[] = includeSessions && Array.isArray(usage?.sessions) ? usage.sessions : []
  const lines: string[] = []

  if (groups.length > 0) {
    lines.push("Antigravity quota:")
    for (const group of groups) {
      lines.push(String(group.name ?? "Antigravity"))
      for (const bucket of group.buckets ?? []) {
        const pct = Math.round(Number(bucket.remaining ?? 0) * 100)
        const state = bucket.disabled ? "not applicable" : `${pct}%`
        const reset = bucket.resetAt ? ` - resets ${formatReset(String(bucket.resetAt))}` : ""
        lines.push(`  ${String(bucket.name ?? bucket.id)}: ${state}${reset}`)
      }
    }
  }

  if (sessions.length > 0) {
    if (lines.length > 0) lines.push("")
    lines.push("Usage and cache per session (Antigravity provider):")
    for (const session of sessions.slice(0, 4)) {
      const agent = session.agent
        ? ` [${session.agent}${session.mode && session.mode !== session.agent ? `/${session.mode}` : ""}]`
        : ""
      const transport =
        session.transport === "direct"
          ? " - direct (OpenCode harness)"
          : session.transport === "acp"
            ? " - ACP (agy acp)"
            : ""
      const model = session.modelID
        ? ` - ${session.modelID}${session.variant ? `#${session.variant}` : ""}`
        : ""
      lines.push(`  ${String(session.sessionID)}${agent}${transport}${model}`)
      if (
        typeof session.contextUsed === "number" &&
        typeof session.contextSize === "number" &&
        session.contextSize > 0
      ) {
        lines.push(
          `    Context: ${formatCount(session.contextUsed)} / ${formatCount(session.contextSize)} (${formatPercent(session.contextPercent)})`,
        )
      } else {
        lines.push("    Context: not measured yet")
      }
      lines.push(
        `    Turn: input ${formatCount(session.inputTokens)} (uncached ${formatCount(session.nonCachedInputTokens)}, cache read ${formatCount(session.cacheReadInputTokens)}, cache write ${formatCount(session.cacheWriteInputTokens)})`,
      )
      lines.push(
        `    Output ${formatCount(session.outputTokens)} (reasoning ${formatCount(session.reasoningTokens)}) - total ${formatCount(session.totalTokens)} - cache hit ${formatPercent(session.cacheHitPercent)}`,
      )
      const costLine = costSummaryLine(session)
      if (costLine) {
        lines.push(`    ${costLine}`)
      } else if (session.modelID) {
        lines.push(`    Equivalent API cost: unavailable (no official rate for ${session.modelID}).`)
      }
      const tariff = tariffLine(session)
      if (tariff) lines.push(`    ${tariff}`)
      if (session.cumulative) {
        const cumulativeCost =
          typeof session.cumulative.costUsd === "number" && Number.isFinite(session.cumulative.costUsd)
            ? `, cost ${formatUsd(session.cumulative.costUsd)}`
            : ""
        lines.push(
          `    Cumulative (${formatCount(session.cumulative.turns)} turns): input ${formatCount(session.cumulative.inputTokens)}, cache read ${formatCount(session.cumulative.cacheReadInputTokens)}, cache write ${formatCount(session.cumulative.cacheWriteInputTokens)}, output ${formatCount(session.cumulative.outputTokens)}, total ${formatCount(session.cumulative.totalTokens)}${cumulativeCost}`,
        )
      }
      const recent = Array.isArray(session.recentTurns) ? session.recentTurns : []
      if (recent.length > 0) {
        const visible = recent.slice(-5)
        lines.push(`    Cost per turn (last ${visible.length} of ${recent.length}):`)
        for (const turn of visible) {
          const transportLabel =
            turn.transport === "direct" ? "direct" : turn.transport === "acp" ? "ACP" : String(turn.transport ?? "?")
          const modelLabel = turn.modelID
            ? `${turn.modelID}${turn.variant ? `#${turn.variant}` : ""}`
            : "model?"
          const turnCost =
            typeof turn.costUsd === "number" && Number.isFinite(turn.costUsd)
              ? formatUsd(turn.costUsd)
              : "no rate"
          lines.push(
            `      ${formatClock(turn.updatedAt)} ${transportLabel} ${modelLabel}: input ${formatCount(turn.inputTokens)} (uncached ${formatCount(turn.nonCachedInputTokens)}, cache ${formatCount(turn.cacheReadInputTokens)}, ${formatPercent(turn.cacheHitPercent)}), output ${formatCount(turn.outputTokens)} (reasoning ${formatCount(turn.reasoningTokens)}), total ${formatCount(turn.totalTokens)}, cost ${turnCost}`,
          )
        }
      }
    }
  }

  return lines.join("\n")
}
