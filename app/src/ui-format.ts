export function formatReleaseNotes(markdown: string): string {
  const lines = String(markdown ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
  const out: string[] = []
  let inCode = false
  for (const raw of lines) {
    const fence = /^\s*```/.test(raw)
    if (fence) {
      inCode = !inCode
      continue
    }
    if (inCode) {
      out.push(`    ${raw}`)
      continue
    }
    let line = raw
    const heading = /^\s*#{1,6}\s+(.*?)\s*#*\s*$/.exec(line)
    if (heading) {
      const title = inlineMarkdown(heading[1] ?? "")
      out.push(title)
      out.push("─".repeat(Math.min(48, Math.max(3, title.length))))
      continue
    }
    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) {
      out.push("─".repeat(24))
      continue
    }
    if (/^\s*>/.test(line)) {
      line = line.replace(/^\s*>\s?/, "│ ")
    }
    line = line.replace(/^(\s*)[-*+]\s+/, "$1• ")
    line = inlineMarkdown(line)
    out.push(line)
  }
  const collapsed: string[] = []
  for (const line of out) {
    if (line.trim() === "" && collapsed.length > 0 && collapsed.at(-1) === "") continue
    collapsed.push(line)
  }
  return collapsed.join("\n").trim()
}

function inlineMarkdown(text: string): string {
  return String(text ?? "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_match, label, url) => {
      const textLabel = String(label ?? "").trim()
      const target = String(url ?? "").trim()
      if (!target || textLabel === target) return textLabel
      return `${textLabel} (${target})`
    })
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
}

export interface UsageViewOptions {
  readonly includeQuota?: boolean
  readonly includeSessions?: boolean
}

function usageCount(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value).toLocaleString("en-US") : "?"
}

function usagePercent(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) ? `${value.toFixed(2)}%` : "?"
}

/** Compact sidebar label for a quota window (`5-hour`, `Weekly`, `Monthly`, ...). */
export function shortQuotaLabel(bucket: any): string {
  const raw = `${String(bucket?.name ?? "")} ${String(bucket?.id ?? "")} ${String(bucket?.window ?? "")}`.toLowerCase()
  if (/month|30.?day/.test(raw)) return "Monthly"
  if (/week|7.?day/.test(raw)) return "Weekly"
  if (/5.?hour|five.?hour|5h|rolling/.test(raw)) return "5-hour"
  if (/day|daily/.test(raw)) return "Daily"
  const cleaned = String(bucket?.name ?? bucket?.id ?? "Quota")
    .replace(/limit remaining|limit|remaining|quota/gi, "")
    .replace(/\s+/g, " ")
    .trim()
  return cleaned ? cleaned.slice(0, 14) : "Quota"
}

export function shortQuotaGroupLabel(groupName: unknown): string {
  const name = String(groupName ?? "").trim()
  if (/opencode\s*go/i.test(name)) return "OpenCode Go"
  if (/claude/i.test(name) && /gpt/i.test(name)) return "Claude/GPT"
  if (/claude/i.test(name)) return "Claude"
  if (/gpt|openai/i.test(name)) return "GPT"
  if (/gemini/i.test(name)) return "Gemini"
  const cleaned = name.replace(/\s+models?$/i, "").trim()
  return cleaned ? cleaned.slice(0, 14) : "Quota"
}

export function sidebarBucketLabel(groupName: unknown, bucket: any): string {
  return `${shortQuotaGroupLabel(groupName)} ${shortQuotaLabel(bucket)}`.trim()
}

export function quotaGroupSource(groupName: unknown): "opencode-go" | "antigravity" {
  return /opencode\s*go/i.test(String(groupName ?? "")) ? "opencode-go" : "antigravity"
}

export function quotaGroupKey(groupName: unknown): string {
  const name = String(groupName ?? "").toLowerCase()
  if (/opencode\s*go/.test(name)) return "opencode-go"
  if (/claude|gpt|openai/.test(name)) return "claude-gpt"
  if (/gemini/.test(name)) return "gemini"
  return name.trim()
}

/**
 * Formats a 0..1 quota fraction. `mode: "normal"` keeps up to one decimal
 * (with tiny values as "<0.1%" when `minVisible`), `"rounded"` rounds to a
 * whole percentage, and `"exact"` preserves up to four decimals.
 */
export function formatPercentFraction(
  value: unknown,
  options: { readonly minVisible?: boolean; readonly mode?: "normal" | "rounded" | "exact" } = {},
): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "?"
  const pct = Math.max(0, Math.min(1, value)) * 100
  const mode = options.mode ?? "normal"
  if (pct <= 0) return "0%"
  if (mode === "rounded") {
    const rounded = Math.round(pct)
    return `${Math.max(0, Math.min(100, rounded))}%`
  }
  if (mode === "exact") {
    if (pct >= 99.99995) return "100%"
    if (options.minVisible && pct < 0.0001) return "<0.0001%"
    const exact = Math.round(pct * 10000) / 10000
    return `${Number.isInteger(exact) ? exact.toFixed(0) : String(exact)}%`
  }
  if (options.minVisible && pct < 0.1) return "<0.1%"
  if (pct >= 99.95) return "100%"
  const rounded = Math.round(pct * 10) / 10
  return Number.isInteger(rounded) ? `${rounded.toFixed(0)}%` : `${rounded.toFixed(1)}%`
}

function usageUsd(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "?"
  const abs = Math.abs(value)
  const decimals = abs > 0 && abs < 0.0001 ? 8 : 6
  return `$${value.toFixed(decimals)}`
}

function usageRate(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "?"
  return `$${Number(value.toFixed(5))}`
}

function usageReset(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : ""
  if (!text) return ""
  const date = new Date(text)
  if (Number.isNaN(date.getTime())) return text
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

function usageClock(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "?"
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return "?"
  try {
    return date.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit" })
  } catch {
    return date.toISOString().slice(11, 19)
  }
}

function usageBar(remainingFraction: number, cells = 12): string {
  const fraction = Math.max(0, Math.min(1, remainingFraction))
  const filled = Math.round(fraction * cells)
  return `${"█".repeat(filled)}${"░".repeat(cells - filled)}`
}

/**
 * Structured, indented usage view for the TUI summary/page. Unlike the compact
 * text message, it groups quota and sessions with headings, segmented bars,
 * indented detail rows and compact per-session/turn lines.
 */
export function formatUsageView(usage: any, options: UsageViewOptions = {}): string {
  const includeQuota = options.includeQuota !== false
  const includeSessions = options.includeSessions !== false
  const groups: any[] = includeQuota && Array.isArray(usage?.groups) ? usage.groups : []
  const sessions: any[] = includeSessions && Array.isArray(usage?.sessions) ? usage.sessions : []
  const out: string[] = []

  if (groups.length > 0) {
    out.push("QUOTA")
    for (const group of groups) {
      out.push(String(group.name ?? "Antigravity"))
      for (const bucket of Array.isArray(group?.buckets) ? group.buckets : []) {
        const name = String(bucket?.name ?? bucket?.id ?? "Quota")
        if (bucket?.disabled) {
          out.push(`  ${name}: not applicable`)
          continue
        }
        const remaining = Number.isFinite(bucket?.remaining) ? Math.max(0, Math.min(1, bucket.remaining)) : 0
        const pct = Math.round(remaining * 100)
        const reset = usageReset(bucket?.resetAt)
        out.push(`  ${name}: ${pct}% left`)
        out.push(`  ${usageBar(remaining)} ${100 - pct}% used${reset ? ` · resets ${reset}` : ""}`)
      }
    }
  }

  if (sessions.length > 0) {
    if (out.length > 0) out.push("")
    out.push("SESSIONS · Antigravity provider")
    for (const session of sessions) {
      const agent = session.agent
        ? ` · ${session.agent}${session.mode && session.mode !== session.agent ? `/${session.mode}` : ""}`
        : ""
      const transport =
        session.transport === "direct"
          ? "Direct"
          : session.transport === "acp"
            ? "ACP"
            : String(session.transport ?? "?")
      const model = session.modelID
        ? ` · ${session.modelID}${session.variant ? `#${session.variant}` : ""}`
        : ""
      out.push(`${String(session.sessionID)}${agent} · ${transport}${model}`)
      if (
        typeof session.contextUsed === "number" &&
        typeof session.contextSize === "number" &&
        session.contextSize > 0
      ) {
        const ctxPct = Number.isFinite(session.contextPercent) ? session.contextPercent : 0
        const ctxBar = usageBar(Math.max(0, 1 - ctxPct / 100), 10)
        out.push(
          `  Context  ${ctxBar} ${usagePercent(ctxPct)} · ${usageCount(session.contextUsed)} / ${usageCount(session.contextSize)}`,
        )
      } else {
        out.push("  Context  not measured yet")
      }
      out.push(
        `  Tokens   in ${usageCount(session.inputTokens)} (uncached ${usageCount(session.nonCachedInputTokens)} · cache read ${usageCount(
          session.cacheReadInputTokens,
        )} · write ${usageCount(session.cacheWriteInputTokens)}) → out ${usageCount(session.outputTokens)} (reasoning ${usageCount(
          session.reasoningTokens,
        )})`,
      )
      out.push(
        `  Totals   ${usageCount(session.totalTokens)} tokens · cache hit ${usagePercent(session.cacheHitPercent)}`,
      )
      if (typeof session.costUsd === "number" && Number.isFinite(session.costUsd)) {
        out.push(
          `  Cost     ${usageUsd(session.costUsd)} = input ${usageUsd(session.costInputUsd)} + cache read ${usageUsd(
            session.costCacheReadUsd,
          )} + cache write ${usageUsd(session.costCacheWriteUsd)} + output ${usageUsd(session.costOutputUsd)}`,
        )
      } else if (session.modelID) {
        out.push(`  Cost     unavailable (no official rate for ${session.modelID})`)
      }
      const hasRates = [
        session.rateInputPerMillion,
        session.rateCacheReadPerMillion,
        session.rateCacheWritePerMillion,
        session.rateOutputPerMillion,
      ].some((value) => typeof value === "number" && Number.isFinite(value))
      if (hasRates) {
        out.push(
          `  Rate     in ${usageRate(session.rateInputPerMillion)}/1M · cache read ${usageRate(
            session.rateCacheReadPerMillion,
          )}/1M · cache write ${usageRate(session.rateCacheWritePerMillion)}/1M · out ${usageRate(
            session.rateOutputPerMillion,
          )}/1M${session.pricingProvider ? ` · ${session.pricingProvider}` : ""}`,
        )
      }
      if (session.cumulative) {
        const cumulative = session.cumulative
        const cumulativeCost =
          typeof cumulative.costUsd === "number" && Number.isFinite(cumulative.costUsd)
            ? ` · ${usageUsd(cumulative.costUsd)}`
            : ""
        out.push(
          `  Cumulative  ${usageCount(cumulative.turns)} turns · ${usageCount(cumulative.totalTokens)} tokens${cumulativeCost}`,
        )
      }
      const recent = Array.isArray(session.recentTurns) ? session.recentTurns : []
      if (recent.length > 0) {
        const visible = recent.slice(-5)
        out.push(`  Recent turns (last ${visible.length} of ${recent.length})`)
        for (const turn of visible) {
          const transportLabel = turn.transport === "direct" ? "Direct" : turn.transport === "acp" ? "ACP" : String(turn.transport ?? "?")
          const modelLabel = turn.modelID ? `${turn.modelID}${turn.variant ? `#${turn.variant}` : ""}` : "model?"
          const turnCost =
            typeof turn.costUsd === "number" && Number.isFinite(turn.costUsd) ? usageUsd(turn.costUsd) : "no rate"
          out.push(
            `    ${usageClock(turn.updatedAt)}  ${transportLabel}  ${modelLabel}  ·  in ${usageCount(
              turn.inputTokens,
            )} (cache ${usagePercent(turn.cacheHitPercent)}) · out ${usageCount(turn.outputTokens)} (reasoning ${usageCount(
              turn.reasoningTokens,
            )}) · total ${usageCount(turn.totalTokens)} · ${turnCost}`,
          )
        }
      }
    }
  }
  return out.join("\n")
}
