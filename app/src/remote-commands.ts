import type { AntigravityTransport } from "./mode.ts"
import { normalizeTaskPlan, taskPlanShortLabel, type TaskTransportSetting } from "./task-transport.ts"

export interface RemoteCommandPrompt {
  readonly text?: string
}

export interface RemoteCommandInvocation {
  readonly sessionID: string
  readonly prompt?: RemoteCommandPrompt
  readonly delivery?: "steer" | "queue"
}

export interface RemoteCommandDefinition {
  readonly name: string
  readonly description: string
  readonly execute: (input: RemoteCommandInvocation) => Promise<void>
}

export interface RemoteCommandReport {
  readonly sessionID: string
  readonly command: string
  readonly text: string
  readonly description?: string
  readonly metadata?: Record<string, unknown>
}

export interface RemoteCommandTaskStore {
  setPending(setting: TaskTransportSetting): void
  setSession(sessionID: string, setting: TaskTransportSetting): void
}

export interface RemoteUsageBucket {
  readonly name?: string
  readonly id?: string
  readonly window?: string
  readonly remaining?: number
  readonly resetAt?: string
  readonly disabled?: boolean
}

export interface RemoteUsageGroup {
  readonly name?: string
  readonly buckets?: readonly RemoteUsageBucket[]
}

export interface QuotaNotice {
  readonly description: string
  readonly text: string
  readonly group?: string
  readonly bucket?: string
  readonly remaining?: number
  readonly resetAt?: string
  readonly disabled?: boolean
}

export interface RemoteCommandDeps {
  readonly getTransport: () => AntigravityTransport
  readonly setTransport: (transport: AntigravityTransport) => void
  readonly taskTransports: RemoteCommandTaskStore
  readonly log?: (action: string, ok: boolean, message: string) => void
  /** Optional plan quota provider (the parsed `agy usage --json` groups). */
  readonly getUsage?: () => Promise<readonly RemoteUsageGroup[]>
  /** Optional chat-visible report (posted with resume:false, never wakes a model turn). */
  readonly report?: (report: RemoteCommandReport) => Promise<void> | void
}

function clampFraction(value: unknown): number {
  const number = typeof value === "number" && Number.isFinite(value) ? value : 0
  return Math.min(1, Math.max(0, number))
}

function shortGroupName(name: unknown): string {
  const raw = String(name ?? "").trim()
  if (!raw) return "Antigravity"
  const lower = raw.toLowerCase()
  if (lower.includes("gemini")) return "Gemini"
  if (lower.includes("claude") && (lower.includes("gpt") || lower.includes("openai"))) return "Claude/GPT"
  if (lower.includes("claude")) return "Claude"
  if (lower.includes("gpt") || lower.includes("openai")) return "GPT"
  return raw.replace(/\s+models?$/i, "").slice(0, 16) || "Antigravity"
}

function shortBucketLabel(bucket: RemoteUsageBucket): string {
  const raw = [bucket.name, bucket.id, bucket.window].filter(Boolean).join(" ").toLowerCase()
  if (/week|7.?day/.test(raw)) return "Weekly"
  if (/5.?hour|five.?hour|5h|rolling/.test(raw)) return "5-hour"
  if (/month|30.?day/.test(raw)) return "Monthly"
  if (/day|daily/.test(raw)) return "Daily"
  const cleaned = String(bucket.name ?? bucket.id ?? "Quota")
    .replace(/limit remaining|limit|remaining|quota/gi, "")
    .replace(/\s+/g, " ")
    .trim()
  return cleaned ? cleaned.slice(0, 14) : "Quota"
}

function compactPercentText(fraction: unknown): string {
  const pct = clampFraction(fraction) * 100
  if (pct <= 0) return "0%"
  if (pct < 1) return "<1%"
  return `${Math.round(pct)}%`
}

function compactResetText(remaining: number, resetAt: unknown, nowMs: number): string {
  if (remaining >= 0.99995) return ""
  if (typeof resetAt !== "string" || !resetAt.trim()) return ""
  const target = Date.parse(resetAt)
  if (!Number.isFinite(target)) return ""
  let seconds = Math.max(0, Math.round((target - nowMs) / 1000))
  if (seconds < 60) return "now"
  const days = Math.floor(seconds / 86400)
  seconds -= days * 86400
  const hours = Math.floor(seconds / 3600)
  seconds -= hours * 3600
  const minutes = Math.floor(seconds / 60)
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${minutes}m`
  return `${minutes}m`
}

/**
 * One compact chat line per quota bucket. Descriptions stay short enough for
 * the single-line synthetic notices shown by OpenCode Mobile, while `text`
 * carries the full sentence for TUI/Desktop notices.
 */
export function buildQuotaNotices(groups: readonly RemoteUsageGroup[] | undefined, nowMs = Date.now()): QuotaNotice[] {
  const notices: QuotaNotice[] = []
  for (const group of groups ?? []) {
    if (!group) continue
    const groupName = typeof group.name === "string" && group.name.trim() ? group.name.trim() : "Antigravity"
    const shortGroup = shortGroupName(groupName)
    for (const bucket of Array.isArray(group.buckets) ? group.buckets : []) {
      if (!bucket) continue
      const label = shortBucketLabel(bucket)
      if (bucket.disabled === true) {
        const description = `${shortGroup} ${label}: disabled`
        notices.push({
          description,
          text: `Antigravity quota — ${groupName} · ${label}: disabled on this plan.`,
          group: groupName,
          bucket: label,
          disabled: true,
        })
        continue
      }
      const remaining = clampFraction(bucket.remaining)
      const percent = compactPercentText(remaining)
      const used = compactPercentText(1 - remaining)
      const reset = compactResetText(remaining, bucket.resetAt, nowMs)
      const description = `${shortGroup} ${label}: ${percent} left${reset ? ` · ${reset}` : ""}`
      notices.push({
        description,
        text: `Antigravity quota — ${groupName} · ${label}: ${percent} left, ${used} used${reset ? `, resets in ${reset}` : ""}.`,
        group: groupName,
        bucket: label,
        remaining,
        ...(typeof bucket.resetAt === "string" && bucket.resetAt.trim() ? { resetAt: bucket.resetAt } : {}),
      })
    }
  }
  return notices
}

/**
 * Server-side commands available to remote clients (OpenCode Mobile/Web/etc.)
 * that do not run TUI plugins. TUI local slash handlers keep precedence for
 * their own `/atool-*` names; these use distinct names to avoid duplicate menu
 * entries while driving the same transport sidecars.
 */
export function buildRemoteCommands(deps: RemoteCommandDeps): RemoteCommandDefinition[] {
  const notify = async (report: RemoteCommandReport) => {
    try {
      await deps.report?.(report)
    } catch {
      // A display-only report must never fail the state change.
    }
  }
  const setMode = async (
    transport: AntigravityTransport,
    command: string,
    input?: RemoteCommandInvocation,
  ) => {
    deps.setTransport(transport)
    deps.log?.("mode", true, `remote command ${command}: transport=${transport}`)
    const label = transport === "acp" ? "ACP" : "Direct"
    if (input?.sessionID) {
      await notify({
        sessionID: input.sessionID,
        command,
        text: `Antigravity transport: ${label} (global). Subsequent requests use ${label} until changed.`,
        description: `Antigravity: ${label}`,
        metadata: { source: "antigravity", command, transport },
      })
    }
  }
  return [
    {
      name: "atool-direct",
      description: "ATool: switch transport to Direct (global mode)",
      execute: async (input) => setMode("direct", "/atool-direct", input),
    },
    {
      name: "atool-acp",
      description: "ATool: switch transport to ACP (global mode)",
      execute: async (input) => setMode("acp", "/atool-acp", input),
    },
    {
      name: "atool-toggle",
      description: "ATool: toggle transport between Direct and ACP (global mode)",
      execute: async (input) => {
        const next: AntigravityTransport = deps.getTransport() === "acp" ? "direct" : "acp"
        await setMode(next, "/atool-toggle", input)
      },
    },
    {
      name: "atool-task-plan",
      description:
        "ATool: set task transport [next|session] <off|direct|acp|direct->acp|acp->direct|direct<->acp|acp<->direct>",
      execute: async (input) => {
        const raw = typeof input?.prompt?.text === "string" ? input.prompt.text.trim() : ""
        const tokens = raw ? raw.split(/\s+/) : []
        let scope: "session" | "pending" = "session"
        const first = tokens[0]?.toLowerCase()
        if (first === "next" || first === "pending" || first === "siguiente") {
          scope = "pending"
          tokens.shift()
        } else if (first === "session" || first === "this" || first === "here") {
          tokens.shift()
        }
        const plan = normalizeTaskPlan(tokens.join(" "))
        if (!plan) {
          throw new Error(
            "Usage: /atool-task-plan [next|session] <off|direct|acp|direct->acp|acp->direct|direct<->acp|acp<->direct>",
          )
        }
        if (scope === "pending") {
          deps.taskTransports.setPending(plan)
          deps.log?.("task", true, `remote command /atool-task-plan next task: plan=${plan}`)
          if (input?.sessionID) {
            await notify({
              sessionID: input.sessionID,
              command: "/atool-task-plan",
              text:
                plan === "off"
                  ? "Antigravity: pending task transport plan cleared."
                  : `Antigravity: next new task transport plan set to ${taskPlanShortLabel(plan)}.`,
              description: "Antigravity: task transport",
              metadata: { source: "antigravity", command: "atool-task-plan", scope: "next", plan },
            })
          }
          return
        }
        const sessionID = typeof input?.sessionID === "string" ? input.sessionID.trim() : ""
        if (!sessionID) throw new Error("A session is required to set a task transport plan")
        deps.taskTransports.setSession(sessionID, plan)
        deps.log?.(
          "task",
          true,
          `remote command /atool-task-plan session ${sessionID}: plan=${plan === "off" ? "off" : taskPlanShortLabel(plan)}`,
        )
        await notify({
          sessionID,
          command: "/atool-task-plan",
          text:
            plan === "off"
              ? "Antigravity: task transport plan cleared for this session."
              : `Antigravity: task transport plan set to ${taskPlanShortLabel(plan)} for this session.`,
          description: "Antigravity: task transport",
          metadata: { source: "antigravity", command: "atool-task-plan", scope: "session", sessionID, plan },
        })
      },
    },
    {
      name: "atool-quota",
      description: "ATool: show remaining usage limits and reset times",
      execute: async (input) => {
        let groups: readonly RemoteUsageGroup[] = []
        let failure: string | undefined
        try {
          if (!deps.getUsage) throw new Error("Quota usage is unavailable in this build")
          groups = await deps.getUsage()
        } catch (error) {
          failure =
            (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim().slice(0, 160) ||
            "unknown error"
        }
        const notices: QuotaNotice[] = failure
          ? [{ description: `Quota unavailable: ${failure}`, text: `Antigravity quota unavailable: ${failure}` }]
          : buildQuotaNotices(groups)
        const reportable: QuotaNotice[] =
          notices.length > 0
            ? notices
            : [{ description: "Antigravity did not report quota data.", text: "Antigravity did not report quota data." }]
        deps.log?.(
          "usage",
          !failure,
          `remote command /atool-quota: ${failure ? `failed: ${failure}` : `${reportable.length} notice(s)`}`,
        )
        if (!input?.sessionID) return
        for (const notice of reportable) {
          await notify({
            sessionID: input.sessionID,
            command: "/atool-quota",
            text: notice.text,
            description: notice.description,
            metadata: {
              source: "antigravity",
              command: "atool-quota",
              ...(notice.group ? { group: notice.group } : {}),
              ...(notice.bucket ? { bucket: notice.bucket } : {}),
              ...(typeof notice.remaining === "number" ? { remaining: notice.remaining } : {}),
              ...(notice.resetAt ? { resetAt: notice.resetAt } : {}),
              ...(notice.disabled ? { disabled: true } : {}),
              ...(failure ? { error: failure } : {}),
            },
          })
        }
      },
    },
  ]
}
