import fs from "node:fs"
import path from "node:path"
import { defaultConfigPath, type AntigravityTransport } from "./mode.ts"

export const TASK_TRANSPORT_PLANS = [
  "direct",
  "acp",
  "direct->acp",
  "acp->direct",
  "direct<->acp",
  "acp<->direct",
] as const

export type TaskTransportPlan = (typeof TASK_TRANSPORT_PLANS)[number]
export type TaskTransportSetting = TaskTransportPlan | "off"

export const TASK_TRANSPORT_HEADER = "x-antigravity-transport"
export const TASK_TRANSPORT_STATE_FILE = "antigravity-task-transport.json"

export interface TaskTransportSnapshot {
  readonly transport: AntigravityTransport
  readonly effective: AntigravityTransport
  readonly plan: string
  readonly pending: string
  readonly sessionID: string
  readonly active: boolean
}

export interface TaskTransportState {
  readonly version: 1
  readonly pending?: TaskTransportPlan
  readonly sessions: Record<string, TaskTransportPlan>
  readonly updatedAt: number
}

export interface TaskTransportStoreOptions {
  readonly stateFile?: string
  readonly initial?: TaskTransportState
}

export function defaultTaskTransportStatePath(): string {
  const override = process.env.ATOOL_TASK_TRANSPORT_FILE?.trim()
  if (override) return path.resolve(override)
  return path.join(path.dirname(defaultConfigPath()), TASK_TRANSPORT_STATE_FILE)
}

export function isTaskTransportPlan(value: unknown): value is TaskTransportPlan {
  return typeof value === "string" && (TASK_TRANSPORT_PLANS as readonly string[]).includes(value)
}

function normalizeArrowText(value: string): string {
  return value
    .replace(/[→➜➔⇒↦]/g, "->")
    .replace(/[↔⇄⇆⇋⇌]/g, "<->")
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, "")
    .toLowerCase()
}

export function normalizeTaskPlan(value: unknown): TaskTransportSetting | undefined {
  if (typeof value !== "string") return undefined
  const text = normalizeArrowText(value.trim())
  if (!text) return undefined
  switch (text) {
    case "off":
    case "global":
    case "clear":
    case "auto":
    case "none":
    case "reset":
    case "-":
      return "off"
    case "direct":
    case "native":
    case "d":
      return "direct"
    case "acp":
    case "a":
      return "acp"
    case "direct->acp":
    case "direct>acp":
    case "direct-to-acp":
    case "directtoacp":
    case "d->a":
      return "direct->acp"
    case "acp->direct":
    case "acp>direct":
    case "acp-to-direct":
    case "acptodirect":
    case "a->d":
      return "acp->direct"
    case "direct<->acp":
    case "direct<>acp":
    case "direct-acp":
    case "alternate":
    case "alt":
    case "toggle":
    case "swap":
      return "direct<->acp"
    case "acp<->direct":
    case "acp<>direct":
    case "alternate-acp":
      return "acp<->direct"
    default:
      return undefined
  }
}

export function taskPlanCurrent(plan: TaskTransportPlan): AntigravityTransport {
  return plan.startsWith("acp") ? "acp" : "direct"
}

export function taskPlanNext(plan: TaskTransportPlan): AntigravityTransport | undefined {
  switch (plan) {
    case "direct->acp":
    case "direct<->acp":
      return "acp"
    case "acp->direct":
    case "acp<->direct":
      return "direct"
    default:
      return undefined
  }
}

export function taskPlanHasHandoff(plan: TaskTransportPlan): boolean {
  return taskPlanNext(plan) !== undefined
}

export function advanceTaskPlan(plan: TaskTransportPlan): TaskTransportPlan {
  switch (plan) {
    case "direct->acp":
      return "acp"
    case "acp->direct":
      return "direct"
    case "direct<->acp":
      return "acp<->direct"
    case "acp<->direct":
      return "direct<->acp"
    default:
      return plan
  }
}

export function flipTaskPlan(plan: TaskTransportPlan): TaskTransportPlan {
  switch (plan) {
    case "direct":
      return "acp"
    case "acp":
      return "direct"
    case "direct->acp":
      return "acp->direct"
    case "acp->direct":
      return "direct->acp"
    case "direct<->acp":
      return "acp<->direct"
    case "acp<->direct":
      return "direct<->acp"
  }
}

export function taskPlanShortLabel(plan: TaskTransportPlan): string {
  switch (plan) {
    case "direct":
      return "Direct"
    case "acp":
      return "ACP"
    case "direct->acp":
      return "Direct→ACP"
    case "acp->direct":
      return "ACP→Direct"
    case "direct<->acp":
      return "Direct↔ACP"
    case "acp<->direct":
      return "ACP↔Direct"
  }
}

export function taskPlanIndicatorLabel(plan: TaskTransportPlan, pending = false): string {
  if (pending) return `Next: ${taskPlanShortLabel(plan)}`
  if (plan === "direct") return "Direct (task)"
  if (plan === "acp") return "ACP (task)"
  return taskPlanShortLabel(plan)
}

export function describeTaskPlan(plan: TaskTransportPlan): string {
  switch (plan) {
    case "direct":
      return "Direct for this task only (does not change the global mode)."
    case "acp":
      return "ACP for this task only (does not change the global mode)."
    case "direct->acp":
      return "Run this task with Direct; after it completes successfully, the session switches to ACP."
    case "acp->direct":
      return "Run this task with ACP; after it completes successfully, the session switches to Direct."
    case "direct<->acp":
      return "Start with Direct and alternate Direct ↔ ACP after every successfully completed task."
    case "acp<->direct":
      return "Start with ACP and alternate ACP ↔ Direct after every successfully completed task."
  }
}

export function emptyTaskTransportState(now = Date.now()): TaskTransportState {
  return { version: 1, sessions: {}, updatedAt: now }
}

function normalizeState(raw: unknown): TaskTransportState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return emptyTaskTransportState()
  const record = raw as Record<string, unknown>
  const sessions: Record<string, TaskTransportPlan> = {}
  if (record.sessions && typeof record.sessions === "object" && !Array.isArray(record.sessions)) {
    for (const [sessionID, plan] of Object.entries(record.sessions as Record<string, unknown>)) {
      if (!sessionID) continue
      const normalized = normalizeTaskPlan(plan)
      if (normalized && normalized !== "off") sessions[sessionID] = normalized
    }
  }
  const pendingRaw = normalizeTaskPlan(record.pending)
  const pending = pendingRaw && pendingRaw !== "off" ? pendingRaw : undefined
  const updatedAt =
    typeof record.updatedAt === "number" && Number.isFinite(record.updatedAt) ? record.updatedAt : Date.now()
  return {
    version: 1,
    ...(pending ? { pending } : {}),
    sessions,
    updatedAt,
  }
}

export function readTaskTransportState(options: { readonly stateFile?: string } = {}): TaskTransportState {
  const file = options.stateFile ?? defaultTaskTransportStatePath()
  try {
    return normalizeState(JSON.parse(fs.readFileSync(file, "utf8")))
  } catch {
    return emptyTaskTransportState()
  }
}

export function writeTaskTransportState(
  state: TaskTransportState,
  options: { readonly stateFile?: string } = {},
): void {
  const file = options.stateFile ?? defaultTaskTransportStatePath()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const content = `${JSON.stringify(state, null, 2)}\n`
  const tempPath = `${file}.tmp-${process.pid}-${Date.now()}`
  try {
    fs.writeFileSync(tempPath, content, "utf8")
    try {
      fs.renameSync(tempPath, file)
    } catch {
      fs.copyFileSync(tempPath, file)
      try {
        fs.unlinkSync(tempPath)
      } catch {}
    }
  } catch {
    try {
      fs.unlinkSync(tempPath)
    } catch {}
  }
}

export class TaskTransportStore {
  private state: TaskTransportState
  private readonly filePath: string

  constructor(options: TaskTransportStoreOptions = {}) {
    this.filePath = options.stateFile ?? defaultTaskTransportStatePath()
    this.state = options.initial ? normalizeState(options.initial) : readTaskTransportState({ stateFile: this.filePath })
  }

  get pending(): TaskTransportPlan | undefined {
    return this.state.pending
  }

  getSession(sessionID: string): TaskTransportPlan | undefined {
    return this.state.sessions[sessionID]
  }

  get stateFile(): string {
    return this.filePath
  }

  private save(): void {
    this.state = { ...this.state, updatedAt: Date.now() }
    writeTaskTransportState(this.state, { stateFile: this.filePath })
  }

  setPending(setting: TaskTransportSetting): void {
    const sessions = { ...this.state.sessions }
    const pending = setting === "off" ? undefined : setting
    this.state = {
      version: 1,
      ...(pending ? { pending } : {}),
      sessions,
      updatedAt: Date.now(),
    }
    this.save()
  }

  setSession(sessionID: string, setting: TaskTransportSetting): void {
    const sessions = { ...this.state.sessions }
    if (setting === "off") delete sessions[sessionID]
    else sessions[sessionID] = setting
    this.state = {
      version: 1,
      ...(this.state.pending ? { pending: this.state.pending } : {}),
      sessions,
      updatedAt: Date.now(),
    }
    this.save()
  }

  clearSession(sessionID: string): boolean {
    if (!(sessionID in this.state.sessions)) return false
    const sessions = { ...this.state.sessions }
    delete sessions[sessionID]
    this.state = {
      version: 1,
      ...(this.state.pending ? { pending: this.state.pending } : {}),
      sessions,
      updatedAt: Date.now(),
    }
    this.save()
    return true
  }

  resolveForRequest(sessionID: string, kind: string): TaskTransportPlan | undefined {
    const existing = this.state.sessions[sessionID]
    if (existing) return existing
    if (kind !== "primary") return undefined
    const pending = this.state.pending
    if (!pending) return undefined
    const sessions = { ...this.state.sessions, [sessionID]: pending }
    this.state = { version: 1, sessions, updatedAt: Date.now() }
    this.save()
    return pending
  }

  advanceSession(sessionID: string): { changed: boolean; previous?: TaskTransportPlan; next?: TaskTransportPlan } {
    const previous = this.state.sessions[sessionID]
    if (!previous) return { changed: false }
    const next = advanceTaskPlan(previous)
    if (next === previous) return { changed: false, previous, next }
    const sessions = { ...this.state.sessions, [sessionID]: next }
    this.state = {
      version: 1,
      ...(this.state.pending ? { pending: this.state.pending } : {}),
      sessions,
      updatedAt: Date.now(),
    }
    this.save()
    return { changed: true, previous, next }
  }

  snapshot(globalTransport: AntigravityTransport, sessionID?: string): TaskTransportSnapshot {
    const sessionPlan = sessionID ? this.state.sessions[sessionID] : undefined
    const pending = this.state.pending
    const selected = sessionPlan ?? (!sessionID ? pending : undefined)
    return {
      transport: globalTransport,
      effective: selected ? taskPlanCurrent(selected) : globalTransport,
      plan: sessionPlan ?? "",
      pending: pending ?? "",
      sessionID: sessionID ?? "",
      active: Boolean(selected),
    }
  }
}
