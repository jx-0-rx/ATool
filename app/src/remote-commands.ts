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

export interface RemoteCommandDeps {
  readonly getTransport: () => AntigravityTransport
  readonly setTransport: (transport: AntigravityTransport) => void
  readonly taskTransports: RemoteCommandTaskStore
  readonly log?: (action: string, ok: boolean, message: string) => void
  /** Optional chat-visible report (posted with resume:false, never wakes a model turn). */
  readonly report?: (report: RemoteCommandReport) => Promise<void> | void
}

/**
 * Server-side commands available to remote clients (OpenCode Mobile/Web/etc.)
 * that do not run TUI plugins. TUI local slash handlers keep precedence for
 * their own `/agy-*` names; these use distinct names to avoid duplicate menu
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
      name: "agy-direct",
      description: "Antigravity: switch transport to Direct (global mode)",
      execute: async (input) => setMode("direct", "/agy-direct", input),
    },
    {
      name: "agy-acp",
      description: "Antigravity: switch transport to ACP (global mode)",
      execute: async (input) => setMode("acp", "/agy-acp", input),
    },
    {
      name: "agy-toggle",
      description: "Antigravity: toggle transport between Direct and ACP (global mode)",
      execute: async (input) => {
        const next: AntigravityTransport = deps.getTransport() === "acp" ? "direct" : "acp"
        await setMode(next, "/agy-toggle", input)
      },
    },
    {
      name: "agy-task-plan",
      description:
        "Antigravity: set task transport [next|session] <off|direct|acp|direct->acp|acp->direct|direct<->acp|acp<->direct>",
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
            "Usage: /agy-task-plan [next|session] <off|direct|acp|direct->acp|acp->direct|direct<->acp|acp<->direct>",
          )
        }
        if (scope === "pending") {
          deps.taskTransports.setPending(plan)
          deps.log?.("task", true, `remote command /agy-task-plan next task: plan=${plan}`)
          if (input?.sessionID) {
            await notify({
              sessionID: input.sessionID,
              command: "/agy-task-plan",
              text:
                plan === "off"
                  ? "Antigravity: pending task transport plan cleared."
                  : `Antigravity: next new task transport plan set to ${taskPlanShortLabel(plan)}.`,
              description: "Antigravity: task transport",
              metadata: { source: "antigravity", command: "agy-task-plan", scope: "next", plan },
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
          `remote command /agy-task-plan session ${sessionID}: plan=${plan === "off" ? "off" : taskPlanShortLabel(plan)}`,
        )
        await notify({
          sessionID,
          command: "/agy-task-plan",
          text:
            plan === "off"
              ? "Antigravity: task transport plan cleared for this session."
              : `Antigravity: task transport plan set to ${taskPlanShortLabel(plan)} for this session.`,
          description: "Antigravity: task transport",
          metadata: { source: "antigravity", command: "agy-task-plan", scope: "session", sessionID, plan },
        })
      },
    },
  ]
}
