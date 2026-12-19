function formatReset(iso: string): string {
  if (!iso) return "?"
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  try {
    return date.toLocaleString("es", {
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
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value).toLocaleString("es") : "?"
}

function formatPercent(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) ? `${value.toFixed(2)}%` : "?"
}

function formatClock(timestamp: unknown): string {
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return "?"
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return "?"
  try {
    return date.toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit", second: "2-digit" })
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
  const model = entry.pricingModel ?? entry.modelID ?? "modelo"
  const provider = entry.pricingProvider ? ` (${entry.pricingProvider})` : ""
  const long = entry.longContext ? " · tarifa de contexto largo" : ""
  return `${model}${provider}${long}`
}

function costSummaryLine(entry: any): string | undefined {
  if (typeof entry?.costUsd !== "number" || !Number.isFinite(entry.costUsd)) return undefined
  const label = pricingLabel(entry)
  const parts = [
    `entrada ${formatUsd(entry.costInputUsd)}`,
    `caché lectura ${formatUsd(entry.costCacheReadUsd)}`,
    `caché escritura ${formatUsd(entry.costCacheWriteUsd)}`,
    `salida ${formatUsd(entry.costOutputUsd)} (razonamiento incluido, sin doble conteo)`,
  ]
  return `Coste API equivalente: ${formatUsd(entry.costUsd)} = ${parts.join(" + ")}${label ? ` · ${label}` : ""}`
}

function tariffLine(entry: any): string | undefined {
  const hasRates = [
    entry?.rateInputPerMillion,
    entry?.rateCacheReadPerMillion,
    entry?.rateCacheWritePerMillion,
    entry?.rateOutputPerMillion,
  ].some((value) => typeof value === "number" && Number.isFinite(value))
  if (!hasRates) return undefined
  const label = pricingLabel(entry) ?? "tarifa oficial"
  const source = entry.pricingSource ? ` · ${entry.pricingSource}` : ""
  return `Tarifa ${label}: ${formatRate(entry.rateInputPerMillion)}/1M entrada, ${formatRate(entry.rateCacheReadPerMillion)}/1M caché lectura, ${formatRate(entry.rateCacheWritePerMillion)}/1M caché escritura, ${formatRate(entry.rateOutputPerMillion)}/1M salida${source}`
}

export function buildUsageMessage(usage: any): string {
  const groups: any[] = Array.isArray(usage?.groups) ? usage.groups : []
  const sessions: any[] = Array.isArray(usage?.sessions) ? usage.sessions : []
  const lines: string[] = []

  if (groups.length > 0) {
    lines.push("Cuota Antigravity:")
    for (const group of groups) {
      lines.push(String(group.name ?? "Antigravity"))
      for (const bucket of group.buckets ?? []) {
        const pct = Math.round(Number(bucket.remaining ?? 0) * 100)
        const state = bucket.disabled ? "no aplica" : `${pct}%`
        const reset = bucket.resetAt ? ` - reinicia ${formatReset(String(bucket.resetAt))}` : ""
        lines.push(`  ${String(bucket.name ?? bucket.id)}: ${state}${reset}`)
      }
    }
  }

  if (sessions.length > 0) {
    if (lines.length > 0) lines.push("")
    lines.push("Uso y cache por sesion (proveedor Antigravity):")
    for (const session of sessions.slice(0, 4)) {
      const agent = session.agent
        ? ` [${session.agent}${session.mode && session.mode !== session.agent ? `/${session.mode}` : ""}]`
        : ""
      const transport =
        session.transport === "direct"
          ? " - directo (harness OpenCode)"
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
          `    Contexto: ${formatCount(session.contextUsed)} / ${formatCount(session.contextSize)} (${formatPercent(session.contextPercent)})`,
        )
      } else {
        lines.push("    Contexto: sin medicion aun")
      }
      lines.push(
        `    Turno: entrada ${formatCount(session.inputTokens)} (sin cache ${formatCount(session.nonCachedInputTokens)}, cache read ${formatCount(session.cacheReadInputTokens)}, cache write ${formatCount(session.cacheWriteInputTokens)})`,
      )
      lines.push(
        `    Salida ${formatCount(session.outputTokens)} (razonamiento ${formatCount(session.reasoningTokens)}) - total ${formatCount(session.totalTokens)} - acierto cache ${formatPercent(session.cacheHitPercent)}`,
      )
      const costLine = costSummaryLine(session)
      if (costLine) {
        lines.push(`    ${costLine}`)
      } else if (session.modelID) {
        lines.push(`    Coste API equivalente: no disponible (sin tarifa oficial para ${session.modelID}).`)
      }
      const tariff = tariffLine(session)
      if (tariff) lines.push(`    ${tariff}`)
      if (session.cumulative) {
        const cumulativeCost =
          typeof session.cumulative.costUsd === "number" && Number.isFinite(session.cumulative.costUsd)
            ? `, coste ${formatUsd(session.cumulative.costUsd)}`
            : ""
        lines.push(
          `    Acumulado (${formatCount(session.cumulative.turns)} turnos): entrada ${formatCount(session.cumulative.inputTokens)}, cache read ${formatCount(session.cumulative.cacheReadInputTokens)}, cache write ${formatCount(session.cumulative.cacheWriteInputTokens)}, salida ${formatCount(session.cumulative.outputTokens)}, total ${formatCount(session.cumulative.totalTokens)}${cumulativeCost}`,
        )
      }
      const recent = Array.isArray(session.recentTurns) ? session.recentTurns : []
      if (recent.length > 0) {
        const visible = recent.slice(-5)
        lines.push(`    Coste por turno (ultimos ${visible.length} de ${recent.length}):`)
        for (const turn of visible) {
          const transportLabel =
            turn.transport === "direct" ? "directo" : turn.transport === "acp" ? "ACP" : String(turn.transport ?? "?")
          const modelLabel = turn.modelID
            ? `${turn.modelID}${turn.variant ? `#${turn.variant}` : ""}`
            : "modelo?"
          const turnCost =
            typeof turn.costUsd === "number" && Number.isFinite(turn.costUsd)
              ? formatUsd(turn.costUsd)
              : "sin tarifa"
          lines.push(
            `      ${formatClock(turn.updatedAt)} ${transportLabel} ${modelLabel}: entrada ${formatCount(turn.inputTokens)} (sin cache ${formatCount(turn.nonCachedInputTokens)}, cache ${formatCount(turn.cacheReadInputTokens)}, ${formatPercent(turn.cacheHitPercent)}), salida ${formatCount(turn.outputTokens)} (raz. ${formatCount(turn.reasoningTokens)}), total ${formatCount(turn.totalTokens)}, coste ${turnCost}`,
          )
        }
      }
    }
  }

  return lines.join("\n")
}
