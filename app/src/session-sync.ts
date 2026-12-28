import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  listAntigravitySessions,
  loadAntigravitySessionImport,
  resolveAntigravityStoreRoots,
  type AntigravitySessionSummary,
  type AntigravityStoreId,
  type AntigravityStoreRoots,
  type OpenCodeModelRef,
  type OpenCodeSessionImportPayload,
} from "./antigravity-sessions.ts"
import { showDesktopNotification } from "./desktop-notify.ts"
import { defaultConfigPath } from "./mode.ts"

export const SESSION_SYNC_VERSION = 1

export interface SessionSyncLink {
  readonly conversationID: string
  readonly store: AntigravityStoreId
  readonly openCodeSessionID: string
  readonly source: "manual" | "auto"
  readonly importedStepCount: number
  readonly importedMessageCount: number
  readonly importedUpdatedAt: number
  readonly lastMessageID?: string
  readonly lastSyncedAt: number
  readonly paused?: boolean
  readonly pauseReason?: string
}

export interface SessionSyncState {
  readonly version: 1
  readonly enabled: boolean
  readonly stores: readonly AntigravityStoreId[]
  readonly baselineAt: number
  /** When true, Antigravity updates overwrite linked OpenCode mirrors instead of pausing on local edits. */
  readonly overwrite?: boolean
  readonly links: Readonly<Record<string, SessionSyncLink>>
  readonly updatedAt: number
}

export interface SessionSyncToast {
  readonly title?: string
  readonly message: string
  readonly variant?: "info" | "success" | "warning" | "error"
  readonly duration?: number
  readonly sessionID?: string
}

export interface SessionSyncWatcherOptions {
  readonly stateFile?: string
  readonly providerSessionsFile?: string
  readonly roots?: AntigravityStoreRoots
  readonly homeDir?: string
  readonly intervalMs?: number
  readonly quietMs?: number
  readonly activityWindowMs?: number
  readonly conflictCooldownMs?: number
  readonly now?: () => number
  readonly getSessionStatus?: (sessionID: string) => "idle" | "running" | undefined
  readonly getCurrentModel?: () => OpenCodeModelRef | undefined
  readonly getLocationDirectory?: () => string | undefined
  readonly isSessionOpen?: (sessionID: string) => boolean
  readonly importSession: (payload: OpenCodeSessionImportPayload) => Promise<{ readonly id?: string } | undefined>
  readonly exportSession?: (sessionID: string) => Promise<{ readonly messages?: readonly unknown[] } | undefined>
  readonly deleteSession?: (sessionID: string) => Promise<void>
  readonly toast?: (toast: SessionSyncToast) => void
  readonly notifyDesktop?: (title: string, message: string) => void
  readonly log?: (message: string, error?: unknown) => void
}

export interface RegisterSessionLinkInput {
  readonly conversationID: string
  readonly store: AntigravityStoreId
  readonly openCodeSessionID: string
  readonly source: "manual" | "auto"
  readonly importedStepCount: number
  readonly importedMessageCount: number
  readonly importedUpdatedAt: number
  readonly lastMessageID?: string
  readonly lastSyncedAt?: number
  readonly paused?: boolean
  readonly pauseReason?: string
}

const VALID_STORES: readonly AntigravityStoreId[] = ["antigravity-cli", "antigravity"]
const DEFAULT_INTERVAL_MS = 2_500
const DEFAULT_QUIET_MS = 5_000
const DEFAULT_ACTIVITY_WINDOW_MS = 20_000
const DEFAULT_CONFLICT_COOLDOWN_MS = 15_000
const DEFAULT_AUTO_IMPORT_RETRY_MS = 30_000

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function asStore(value: unknown): AntigravityStoreId | undefined {
  return typeof value === "string" && (VALID_STORES as readonly string[]).includes(value)
    ? (value as AntigravityStoreId)
    : undefined
}

function finiteNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback
}

export function normalizeSessionSyncStores(value: unknown): AntigravityStoreId[] {
  if (!Array.isArray(value)) return []
  const stores: AntigravityStoreId[] = []
  for (const item of value) {
    const store = asStore(item)
    if (store && !stores.includes(store)) stores.push(store)
  }
  return stores
}

export function sessionSyncLinkKey(store: AntigravityStoreId, conversationID: string): string {
  return `${store}:${conversationID}`
}

export function defaultSessionSyncStatePath(): string {
  const override = process.env.ATOOL_SESSION_SYNC_FILE?.trim()
  if (override) return path.resolve(override)
  return path.join(path.dirname(defaultConfigPath()), "antigravity-session-sync.json")
}

function normalizeLink(raw: unknown): SessionSyncLink | undefined {
  if (!isRecord(raw)) return undefined
  const conversationID = typeof raw.conversationID === "string" ? raw.conversationID.trim() : ""
  const store = asStore(raw.store)
  const openCodeSessionID = typeof raw.openCodeSessionID === "string" ? raw.openCodeSessionID.trim() : ""
  if (!conversationID || !store || !openCodeSessionID) return undefined
  const source = raw.source === "auto" ? "auto" : "manual"
  return {
    conversationID,
    store,
    openCodeSessionID,
    source,
    importedStepCount: Math.max(0, Math.floor(finiteNumber(raw.importedStepCount))),
    importedMessageCount: Math.max(0, Math.floor(finiteNumber(raw.importedMessageCount))),
    importedUpdatedAt: finiteNumber(raw.importedUpdatedAt),
    ...(typeof raw.lastMessageID === "string" && raw.lastMessageID ? { lastMessageID: raw.lastMessageID } : {}),
    lastSyncedAt: finiteNumber(raw.lastSyncedAt),
    ...(raw.paused === true ? { paused: true } : {}),
    ...(typeof raw.pauseReason === "string" && raw.pauseReason ? { pauseReason: raw.pauseReason } : {}),
  }
}

export function emptySessionSyncState(now = Date.now()): SessionSyncState {
  return { version: SESSION_SYNC_VERSION, enabled: false, stores: [], baselineAt: 0, links: {}, updatedAt: now }
}

export function readSessionSyncState(options?: { readonly stateFile?: string }): SessionSyncState {
  const file = options?.stateFile ?? defaultSessionSyncStatePath()
  try {
    const parsed: any = JSON.parse(fs.readFileSync(file, "utf8"))
    if (!isRecord(parsed)) return emptySessionSyncState()
    const stores = normalizeSessionSyncStores(parsed.stores)
    const enabled = parsed.enabled === true && stores.length > 0
    const links: Record<string, SessionSyncLink> = {}
    if (isRecord(parsed.links)) {
      for (const raw of Object.values(parsed.links)) {
        const link = normalizeLink(raw)
        if (!link) continue
        links[sessionSyncLinkKey(link.store, link.conversationID)] = link
      }
    }
    return {
      version: SESSION_SYNC_VERSION,
      enabled,
      stores,
      baselineAt: finiteNumber(parsed.baselineAt),
      ...(parsed.overwrite === true ? { overwrite: true } : {}),
      links,
      updatedAt: finiteNumber(parsed.updatedAt),
    }
  } catch {
    return emptySessionSyncState()
  }
}

export function writeSessionSyncState(
  state: SessionSyncState,
  options?: { readonly stateFile?: string },
): SessionSyncState {
  const file = options?.stateFile ?? defaultSessionSyncStatePath()
  const normalized: SessionSyncState = {
    version: SESSION_SYNC_VERSION,
    enabled: state.enabled === true && state.stores.length > 0,
    stores: normalizeSessionSyncStores(state.stores),
    baselineAt: finiteNumber(state.baselineAt),
    ...(state.overwrite === true ? { overwrite: true } : {}),
    links: state.links,
    updatedAt: finiteNumber(state.updatedAt, Date.now()),
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`
  const content = `${JSON.stringify(normalized, null, 2)}\n`
  try {
    fs.writeFileSync(temp, content, { encoding: "utf8", mode: 0o600 })
    try {
      fs.renameSync(temp, file)
    } catch {
      fs.copyFileSync(temp, file)
    }
  } finally {
    try {
      fs.unlinkSync(temp)
    } catch {}
  }
  return normalized
}

export function configureSessionSync(
  input: { readonly enabled: boolean; readonly stores?: readonly AntigravityStoreId[] },
  options?: { readonly stateFile?: string; readonly now?: () => number },
): SessionSyncState {
  const now = (options?.now ?? Date.now)()
  const current = readSessionSyncState(options)
  const stores = normalizeSessionSyncStores(input.stores ?? current.stores)
  const enabled = input.enabled === true && stores.length > 0
  const changedScope =
    enabled && (!current.enabled || stores.length !== current.stores.length || stores.some((s) => !current.stores.includes(s)))
  return writeSessionSyncState(
    {
      ...current,
      enabled,
      stores,
      baselineAt: changedScope ? now : current.baselineAt,
      updatedAt: now,
    },
    options,
  )
}

/**
 * Enables or disables overwrite mode for linked OpenCode mirrors. When on,
 * Antigravity changes replace the mirror even if OpenCode has local changes,
 * and previously paused links are refreshed automatically. Antigravity's own
 * conversation stores are never modified.
 */
export function setSessionSyncOverwrite(
  enabled: boolean,
  options?: { readonly stateFile?: string; readonly now?: () => number },
): SessionSyncState {
  const current = readSessionSyncState(options)
  const now = (options?.now ?? Date.now)()
  return writeSessionSyncState(
    {
      ...current,
      ...(enabled === true ? { overwrite: true } : { overwrite: false }),
      updatedAt: now,
    },
    options,
  )
}

export function registerSessionLink(
  input: RegisterSessionLinkInput,
  options?: { readonly stateFile?: string; readonly now?: () => number },
): SessionSyncState {
  const now = (options?.now ?? Date.now)()
  const current = readSessionSyncState(options)
  const link: SessionSyncLink = {
    conversationID: input.conversationID,
    store: input.store,
    openCodeSessionID: input.openCodeSessionID,
    source: input.source === "auto" ? "auto" : "manual",
    importedStepCount: Math.max(0, Math.floor(finiteNumber(input.importedStepCount))),
    importedMessageCount: Math.max(0, Math.floor(finiteNumber(input.importedMessageCount))),
    importedUpdatedAt: finiteNumber(input.importedUpdatedAt),
    ...(input.lastMessageID ? { lastMessageID: input.lastMessageID } : {}),
    lastSyncedAt: finiteNumber(input.lastSyncedAt, now),
    ...(input.paused === true ? { paused: true } : {}),
    ...(input.paused === true && input.pauseReason ? { pauseReason: input.pauseReason } : {}),
  }
  const links = { ...current.links, [sessionSyncLinkKey(link.store, link.conversationID)]: link }
  return writeSessionSyncState({ ...current, links, updatedAt: now }, options)
}

function fileFingerprint(file: string): string {
  try {
    const stat = fs.statSync(file)
    return `${Math.round(stat.mtimeMs)}:${stat.size}`
  } catch {
    return "missing"
  }
}

function conversationFingerprint(summary: AntigravitySessionSummary): string {
  return [
    summary.updatedAt,
    summary.stepCount,
    fileFingerprint(summary.dbPath),
    fileFingerprint(`${summary.dbPath}-wal`),
  ].join("|")
}

function summaryStoreFingerprint(roots: Record<AntigravityStoreId, string>, stores: readonly AntigravityStoreId[]): string {
  return stores
    .map((store) => {
      const file = path.join(roots[store], "conversation_summaries.db")
      return `${store}:${fileFingerprint(file)}:${fileFingerprint(`${file}-wal`)}`
    })
    .join("|")
}

function defaultProviderSessionsFile(): string {
  return path.join(os.homedir(), ".config", "opencode", "antigravity-provider-sessions.json")
}

function readAcpMappedConversationIds(file: string): Set<string> {
  try {
    const parsed: any = JSON.parse(fs.readFileSync(file, "utf8"))
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return new Set()
    return new Set(
      Object.values(parsed)
        .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
        .map((value) => value.trim()),
    )
  } catch {
    return new Set()
  }
}

function isDirectory(directory: string): boolean {
  try {
    return fs.statSync(directory).isDirectory()
  } catch {
    return false
  }
}

interface PendingUpdate {
  readonly lastChangedAt: number
}

interface NewCandidate {
  readonly fp: string
  readonly since: number
  failedAt?: number
}

type RefreshResult = "done" | "paused" | "retry"

export class SessionSyncWatcher {
  private readonly options: SessionSyncWatcherOptions
  private readonly roots: Record<AntigravityStoreId, string>
  private readonly now: () => number
  private readonly intervalMs: number
  private readonly quietMs: number
  private readonly activityWindowMs: number
  private readonly conflictCooldownMs: number
  private timer: NodeJS.Timeout | undefined
  private ticking = false
  private summaryFp = ""
  private cachedStoresKey = ""
  private cachedSessions: AntigravitySessionSummary[] | undefined
  private readonly lastFingerprints = new Map<string, string>()
  private readonly lastAgyActivityAt = new Map<string, number>()
  private readonly lastOpenCodeBusyAt = new Map<string, number>()
  private readonly openCodeBusy = new Map<string, boolean>()
  private readonly lastConflictToastAt = new Map<string, number>()
  private readonly lastDeferredToastAt = new Map<string, number>()
  private readonly pendingUpdates = new Map<string, PendingUpdate>()
  private readonly newCandidates = new Map<string, NewCandidate>()

  constructor(options: SessionSyncWatcherOptions) {
    this.options = options
    this.roots = resolveAntigravityStoreRoots({ roots: options.roots, homeDir: options.homeDir })
    this.now = options.now ?? Date.now
    this.intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS
    this.quietMs = options.quietMs ?? DEFAULT_QUIET_MS
    this.activityWindowMs = options.activityWindowMs ?? DEFAULT_ACTIVITY_WINDOW_MS
    this.conflictCooldownMs = options.conflictCooldownMs ?? DEFAULT_CONFLICT_COOLDOWN_MS
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => {
      void this.tick()
    }, this.intervalMs)
    this.timer.unref?.()
    void this.tick()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }

  async tick(): Promise<void> {
    if (this.ticking) return
    this.ticking = true
    try {
      await this.runTick()
    } catch (error) {
      this.options.log?.("Antigravity session sync tick failed", error)
    } finally {
      this.ticking = false
    }
  }

  private status(sessionID: string): "idle" | "running" {
    try {
      return this.options.getSessionStatus?.(sessionID) === "running" ? "running" : "idle"
    } catch {
      return "idle"
    }
  }

  private toast(toast: SessionSyncToast): void {
    try {
      this.options.toast?.(toast)
    } catch {}
  }

  private desktop(title: string, message: string): void {
    try {
      ;(this.options.notifyDesktop ?? showDesktopNotification)(title, message)
    } catch {}
  }

  private resolveTargetDirectory(summary: AntigravitySessionSummary): string | undefined {
    for (const candidate of summary.workspacePaths) {
      if (candidate && isDirectory(candidate)) return path.resolve(candidate)
    }
    const fallback = this.options.getLocationDirectory?.()
    if (fallback && isDirectory(fallback)) return path.resolve(fallback)
    return undefined
  }

  private warnOpenCodeAntigravityActive(
    key: string,
    link: SessionSyncLink,
    summary: AntigravitySessionSummary,
    now: number,
  ): void {
    if (now - (this.lastConflictToastAt.get(key) ?? -Infinity) < this.conflictCooldownMs) return
    this.lastConflictToastAt.set(key, now)
    const title = (summary.title || summary.preview || summary.id).slice(0, 80)
    this.toast({
      title: "Antigravity",
      message: `Antigravity is currently using this session ("${title}"). Continuing in OpenCode may conflict with the Antigravity conversation.`,
      variant: "warning",
      duration: 10000,
      sessionID: link.openCodeSessionID,
    })
  }

  private notifyAntigravityOpenCodeActive(link: SessionSyncLink, summary: AntigravitySessionSummary): void {
    const title = (summary.title || summary.preview || summary.id).slice(0, 80)
    this.desktop(
      "Antigravity",
      `OpenCode is currently using Antigravity session "${title}". Avoid editing it in Antigravity until OpenCode finishes.`,
    )
  }

  private async markLinkPaused(link: SessionSyncLink, reason: string, summary: AntigravitySessionSummary, now: number): Promise<void> {
    registerSessionLink(
      {
        conversationID: link.conversationID,
        store: link.store,
        openCodeSessionID: link.openCodeSessionID,
        source: link.source,
        importedStepCount: link.importedStepCount,
        importedMessageCount: link.importedMessageCount,
        importedUpdatedAt: link.importedUpdatedAt,
        ...(link.lastMessageID ? { lastMessageID: link.lastMessageID } : {}),
        lastSyncedAt: link.lastSyncedAt,
        paused: true,
        pauseReason: reason,
      },
      { stateFile: this.options.stateFile, now: this.now },
    )
    const key = sessionSyncLinkKey(link.store, link.conversationID)
    if (now - (this.lastConflictToastAt.get(key) ?? -Infinity) >= this.conflictCooldownMs) {
      this.lastConflictToastAt.set(key, now)
      const title = (summary.title || summary.id).slice(0, 80)
      this.toast({
        title: "Antigravity",
        message: `Both Antigravity and OpenCode changed "${title}". Automatic mirror updates are paused to avoid overwriting OpenCode changes; run /atool-import to create a fresh import.`,
        variant: "warning",
        duration: 12000,
        sessionID: link.openCodeSessionID,
      })
    }
  }

  private async refreshLinkedMirror(
    link: SessionSyncLink,
    summary: AntigravitySessionSummary,
    now: number,
    overwrite = false,
  ): Promise<RefreshResult> {
    let open = false
    try {
      open = this.options.isSessionOpen?.(link.openCodeSessionID) === true
    } catch {}
    if (open) {
      const key = sessionSyncLinkKey(link.store, link.conversationID)
      if (now - (this.lastDeferredToastAt.get(key) ?? -Infinity) >= this.conflictCooldownMs) {
        this.lastDeferredToastAt.set(key, now)
        this.toast({
          title: "Antigravity",
          message: overwrite
            ? `Antigravity updated "${(summary.title || summary.id).slice(0, 80)}", but its OpenCode mirror is open. Close that session so overwrite mode can replace it.`
            : `Antigravity updated "${(summary.title || summary.id).slice(0, 80)}", but its OpenCode mirror is open. Close that session so the watcher can refresh the mirror.`,
          variant: "info",
          duration: 9000,
          sessionID: link.openCodeSessionID,
        })
      }
      return "retry"
    }

    if (!overwrite && this.options.exportSession) {
      let exported: { readonly messages?: readonly unknown[] } | undefined
      try {
        exported = await this.options.exportSession(link.openCodeSessionID)
      } catch (error) {
        this.options.log?.("Could not inspect OpenCode session before refreshing mirror", error)
        return "retry"
      }
      const messages = Array.isArray(exported?.messages) ? exported.messages : undefined
      if (!messages) return "retry"
      const lastMessageID = messages.length > 0 ? String((messages[messages.length - 1] as any)?.id ?? "") : ""
      const unchanged =
        messages.length === link.importedMessageCount &&
        (!link.lastMessageID || lastMessageID === link.lastMessageID)
      if (!unchanged) {
        await this.markLinkPaused(link, "OpenCode has local changes", summary, now)
        return "paused"
      }
    }

    const directory = this.resolveTargetDirectory(summary)
    if (!directory) return "retry"
    const currentModel = this.options.getCurrentModel?.()
    let built
    try {
      built = await loadAntigravitySessionImport(summary, {
        projectID: "global",
        directory,
        ...(currentModel ? { model: currentModel } : {}),
      })
    } catch (error) {
      this.options.log?.("Could not build Antigravity mirror refresh", error)
      return "retry"
    }
    let imported: { readonly id?: string } | undefined
    try {
      imported = await this.options.importSession(built.payload)
    } catch (error) {
      this.options.log?.("Could not refresh OpenCode mirror", error)
      const key = sessionSyncLinkKey(link.store, link.conversationID)
      if (now - (this.lastDeferredToastAt.get(key) ?? -Infinity) >= this.conflictCooldownMs) {
        this.lastDeferredToastAt.set(key, now)
        this.toast({
          title: "Antigravity",
          message: `Could not refresh the OpenCode mirror for "${(summary.title || summary.id).slice(0, 80)}". It will retry automatically.`,
          variant: "warning",
          duration: 8000,
        })
      }
      return "retry"
    }
    const newSessionID = String(imported?.id ?? built.payload.info.id)
    const oldSessionID = link.openCodeSessionID
    if (this.options.deleteSession && oldSessionID !== newSessionID) {
      try {
        await this.options.deleteSession(oldSessionID)
      } catch (error) {
        this.options.log?.("Could not remove superseded OpenCode mirror", error)
      }
    }
    const lastMessage = built.payload.messages[built.payload.messages.length - 1]
    registerSessionLink(
      {
        conversationID: link.conversationID,
        store: link.store,
        openCodeSessionID: newSessionID,
        source: link.source,
        importedStepCount: built.report.sourceSteps,
        importedMessageCount: built.payload.messages.length,
        importedUpdatedAt: summary.updatedAt,
        ...(lastMessage?.id ? { lastMessageID: String(lastMessage.id) } : {}),
        lastSyncedAt: now,
      },
      { stateFile: this.options.stateFile, now: () => now },
    )
    this.openCodeBusy.delete(oldSessionID)
    this.lastOpenCodeBusyAt.delete(oldSessionID)
    this.toast({
      title: "Antigravity",
      message: overwrite
        ? `Overwrote the OpenCode mirror for "${String(built.payload.info.title).slice(0, 80)}" (Antigravity wins).`
        : `Refreshed the OpenCode mirror for "${String(built.payload.info.title).slice(0, 80)}".`,
      variant: "success",
      duration: 8000,
      sessionID: newSessionID,
    })
    return "done"
  }

  private async runTick(): Promise<void> {
    const state = readSessionSyncState({ stateFile: this.options.stateFile })
    if (!state.enabled || state.stores.length === 0) return
    const stores = state.stores
    const storesKey = stores.join(",")
    const summaryFp = summaryStoreFingerprint(this.roots, stores)
    if (summaryFp !== this.summaryFp || storesKey !== this.cachedStoresKey || !this.cachedSessions) {
      const all = await listAntigravitySessions({ roots: this.roots, homeDir: this.options.homeDir })
      this.cachedSessions = all.filter((session) => stores.includes(session.store))
      this.summaryFp = summaryFp
      this.cachedStoresKey = storesKey
    }
    const sessions = this.cachedSessions ?? []
    const sessionsByKey = new Map(sessions.map((session) => [sessionSyncLinkKey(session.store, session.id), session]))
    // Deleted conversations would otherwise stay in memory while OpenCode runs.
    for (const map of [this.lastFingerprints, this.lastAgyActivityAt, this.lastConflictToastAt, this.lastDeferredToastAt, this.pendingUpdates, this.newCandidates]) {
      for (const key of map.keys()) if (!sessionsByKey.has(key)) map.delete(key)
    }
    const now = this.now()
    const overwrite = state.overwrite === true

    for (const [key, link] of Object.entries(state.links)) {
      if (!stores.includes(link.store)) continue
      if (link.paused && !overwrite) continue
      const summary = sessionsByKey.get(key)
      if (!summary) continue
      const status = this.status(link.openCodeSessionID)
      const wasBusy = this.openCodeBusy.get(link.openCodeSessionID) === true
      if (status === "running") {
        this.openCodeBusy.set(link.openCodeSessionID, true)
        this.lastOpenCodeBusyAt.set(link.openCodeSessionID, now)
        if (!wasBusy) this.notifyAntigravityOpenCodeActive(link, summary)
      } else if (wasBusy) {
        this.openCodeBusy.set(link.openCodeSessionID, false)
      }
      const fp = conversationFingerprint(summary)
      const previous = this.lastFingerprints.get(key)
      if (previous === undefined) {
        this.lastFingerprints.set(key, fp)
      } else if (previous !== fp) {
        this.lastFingerprints.set(key, fp)
        this.lastAgyActivityAt.set(key, now)
        const openCodeRecent =
          status === "running" || now - (this.lastOpenCodeBusyAt.get(link.openCodeSessionID) ?? -Infinity) < this.activityWindowMs
        if (openCodeRecent) this.warnOpenCodeAntigravityActive(key, link, summary, now)
        this.pendingUpdates.set(key, { lastChangedAt: now })
      }
      // In overwrite mode, paused links are retried and replaced by the
      // Antigravity version as soon as the mirror is closed and idle.
      if (overwrite && link.paused && !this.pendingUpdates.has(key)) {
        this.pendingUpdates.set(key, { lastChangedAt: now - this.quietMs })
      }
      const agyRecent = now - (this.lastAgyActivityAt.get(key) ?? -Infinity) < this.activityWindowMs
      if (status === "running" && agyRecent) this.warnOpenCodeAntigravityActive(key, link, summary, now)
      const pending = this.pendingUpdates.get(key)
      if (pending && status !== "running" && now - pending.lastChangedAt >= this.quietMs) {
        const result = await this.refreshLinkedMirror(link, summary, now, overwrite)
        if (result === "done" || result === "paused") this.pendingUpdates.delete(key)
      }
    }

    const freshState = readSessionSyncState({ stateFile: this.options.stateFile })
    if (!freshState.enabled || freshState.stores.length === 0) return
    const acpMapped = readAcpMappedConversationIds(
      this.options.providerSessionsFile ?? defaultProviderSessionsFile(),
    )
    for (const summary of sessions) {
      const key = sessionSyncLinkKey(summary.store, summary.id)
      if (freshState.links[key]) continue
      if (summary.parentConversationId || acpMapped.has(summary.id)) continue
      if (summary.updatedAt <= freshState.baselineAt) continue
      if (summary.stepCount < 2) continue
      const fp = conversationFingerprint(summary)
      const candidate = this.newCandidates.get(key)
      const tickNow = this.now()
      if (!candidate || candidate.fp !== fp) {
        this.newCandidates.set(key, { fp, since: tickNow, ...(candidate?.failedAt ? { failedAt: candidate.failedAt } : {}) })
        continue
      }
      if (tickNow - candidate.since < this.quietMs) continue
      if (candidate.failedAt && tickNow - candidate.failedAt < DEFAULT_AUTO_IMPORT_RETRY_MS) continue
      const directory = this.resolveTargetDirectory(summary)
      if (!directory) continue
      try {
        const currentModel = this.options.getCurrentModel?.()
        const built = await loadAntigravitySessionImport(summary, {
          projectID: "global",
          directory,
          ...(currentModel ? { model: currentModel } : {}),
        })
        const imported = await this.options.importSession(built.payload)
        const sessionID = String(imported?.id ?? built.payload.info.id)
        const lastMessage = built.payload.messages[built.payload.messages.length - 1]
        registerSessionLink(
          {
            conversationID: summary.id,
            store: summary.store,
            openCodeSessionID: sessionID,
            source: "auto",
            importedStepCount: built.report.sourceSteps,
            importedMessageCount: built.payload.messages.length,
            importedUpdatedAt: summary.updatedAt,
            ...(lastMessage?.id ? { lastMessageID: String(lastMessage.id) } : {}),
            lastSyncedAt: tickNow,
          },
          { stateFile: this.options.stateFile, now: () => tickNow },
        )
        this.lastFingerprints.set(key, fp)
        this.newCandidates.delete(key)
        this.toast({
          title: "Antigravity",
          message: `Synced new Antigravity session "${String(built.payload.info.title).slice(0, 80)}" into OpenCode.`,
          variant: "success",
          duration: 8000,
          sessionID,
        })
      } catch (error) {
        candidate.failedAt = tickNow
        this.newCandidates.set(key, candidate)
        this.options.log?.("Could not auto-import Antigravity session", error)
      }
    }
  }
}
