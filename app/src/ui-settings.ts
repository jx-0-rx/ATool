import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { defaultConfigPath } from "./mode.ts"

export const UI_SETTINGS_FILE = "antigravity-ui.json"

export const SIDEBAR_STYLES = ["text", "bars", "ring"] as const
export type SidebarStyle = (typeof SIDEBAR_STYLES)[number]

export const SIDEBAR_COLORS = ["theme", "white", "gray", "green", "cyan", "orange", "yellow", "red", "magenta"] as const
export type SidebarColorName = (typeof SIDEBAR_COLORS)[number]

export const SIDEBAR_VISIBILITY_MODES = ["always", "antigravity", "shortcut"] as const
export type SidebarVisibility = (typeof SIDEBAR_VISIBILITY_MODES)[number]

export const SIDEBAR_PERCENT_FORMATS = ["normal", "rounded", "exact"] as const
export type SidebarPercentFormat = (typeof SIDEBAR_PERCENT_FORMATS)[number]

export const SIDEBAR_QUOTA_SCOPES = ["auto", "all"] as const
export type SidebarQuotaScope = (typeof SIDEBAR_QUOTA_SCOPES)[number]

export const SIDEBAR_RING_WIDTH = { min: 15, max: 35, default: 23 } as const
export const SIDEBAR_RING_HEIGHT = { min: 7, max: 23, default: 11 } as const
export const SIDEBAR_RING_SIZES = {
  small: { width: 15, height: 7 },
  medium: { width: 19, height: 9 },
  large: { width: 23, height: 11 },
  xlarge: { width: 29, height: 15 },
} as const
export type SidebarRingSize = keyof typeof SIDEBAR_RING_SIZES

export interface OrchestratorSelection {
  readonly planner?: string
  readonly executor?: string
}

export interface UiSettings {
  readonly version: 1
  readonly showIndicator?: boolean
  readonly sidebarContext?: boolean
  readonly sidebarVisibility?: SidebarVisibility
  readonly sidebarStyle?: SidebarStyle
  readonly sidebarColor?: SidebarColorName
  readonly sidebarSecondaryColor?: SidebarColorName
  readonly sidebarSessionPercent?: boolean
  readonly sidebarResetTime?: boolean
  readonly sidebarPercentFormat?: SidebarPercentFormat
  readonly sidebarQuotaScope?: SidebarQuotaScope
  readonly sidebarRingWidth?: number
  readonly sidebarRingHeight?: number
  readonly modelPanel?: boolean
  readonly tabToggle?: boolean
  readonly updateNotifications?: boolean
  readonly autoDownloadUpdates?: boolean
  readonly orchestrator?: OrchestratorSelection
  readonly updatedAt: number
}

function isSidebarStyle(value: unknown): value is SidebarStyle {
  return typeof value === "string" && (SIDEBAR_STYLES as readonly string[]).includes(value)
}

function isSidebarColor(value: unknown): value is SidebarColorName {
  return typeof value === "string" && (SIDEBAR_COLORS as readonly string[]).includes(value)
}

function isSidebarVisibility(value: unknown): value is SidebarVisibility {
  return typeof value === "string" && (SIDEBAR_VISIBILITY_MODES as readonly string[]).includes(value)
}

function isSidebarPercentFormat(value: unknown): value is SidebarPercentFormat {
  return typeof value === "string" && (SIDEBAR_PERCENT_FORMATS as readonly string[]).includes(value)
}

function isSidebarQuotaScope(value: unknown): value is SidebarQuotaScope {
  return typeof value === "string" && (SIDEBAR_QUOTA_SCOPES as readonly string[]).includes(value)
}

function normalizeRingDimension(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined
  return Math.max(min, Math.min(max, Math.round(value)))
}

export function sidebarRingPreset(width: number, height: number): SidebarRingSize | "custom" {
  for (const [name, size] of Object.entries(SIDEBAR_RING_SIZES) as Array<[SidebarRingSize, { width: number; height: number }]>) {
    if (size.width === width && size.height === height) return name
  }
  return "custom"
}

export interface UiSettingsOptions {
  readonly configDir?: string
  readonly env?: NodeJS.ProcessEnv
  readonly homeDir?: string
}

export function resolveUiSettingsFile(options: UiSettingsOptions = {}): string {
  const env = options.env ?? process.env
  const override = env.ATOOL_UI_SETTINGS_FILE?.trim()
  if (override) return path.resolve(override)
  const configured = options.configDir ?? env.OPENCODE_CONFIG_DIR?.trim() ?? env.ATOOL_CONFIG_DIR?.trim()
  if (configured) return path.join(path.resolve(configured), UI_SETTINGS_FILE)
  return path.join(path.dirname(defaultConfigPath()), UI_SETTINGS_FILE)
}

export function defaultUiSettings(): UiSettings {
  return { version: 1, updatedAt: Date.now() }
}

function normalizeOrchestrator(raw: unknown): OrchestratorSelection | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  const planner = typeof record.planner === "string" && record.planner.trim() ? record.planner.trim() : undefined
  const executor = typeof record.executor === "string" && record.executor.trim() ? record.executor.trim() : undefined
  if (!planner && !executor) return undefined
  return { ...(planner ? { planner } : {}), ...(executor ? { executor } : {}) }
}

export function readUiSettings(options: UiSettingsOptions = {}): UiSettings {
  const file = resolveUiSettingsFile(options)
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"))
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return defaultUiSettings()
    const orchestrator = normalizeOrchestrator(parsed.orchestrator)
    return {
      version: 1,
      ...(typeof parsed.showIndicator === "boolean" ? { showIndicator: parsed.showIndicator } : {}),
      ...(typeof parsed.sidebarContext === "boolean" ? { sidebarContext: parsed.sidebarContext } : {}),
      ...(isSidebarVisibility(parsed.sidebarVisibility) ? { sidebarVisibility: parsed.sidebarVisibility } : {}),
      ...(isSidebarStyle(parsed.sidebarStyle) ? { sidebarStyle: parsed.sidebarStyle } : {}),
      ...(isSidebarColor(parsed.sidebarColor) ? { sidebarColor: parsed.sidebarColor } : {}),
      ...(isSidebarColor(parsed.sidebarSecondaryColor)
        ? { sidebarSecondaryColor: parsed.sidebarSecondaryColor }
        : {}),
      ...(typeof parsed.sidebarSessionPercent === "boolean"
        ? { sidebarSessionPercent: parsed.sidebarSessionPercent }
        : {}),
      ...(typeof parsed.sidebarResetTime === "boolean" ? { sidebarResetTime: parsed.sidebarResetTime } : {}),
      ...(isSidebarPercentFormat(parsed.sidebarPercentFormat)
        ? { sidebarPercentFormat: parsed.sidebarPercentFormat }
        : {}),
      ...(isSidebarQuotaScope(parsed.sidebarQuotaScope)
        ? { sidebarQuotaScope: parsed.sidebarQuotaScope }
        : {}),
      ...(normalizeRingDimension(parsed.sidebarRingWidth, SIDEBAR_RING_WIDTH.min, SIDEBAR_RING_WIDTH.max) !== undefined
        ? {
            sidebarRingWidth: normalizeRingDimension(
              parsed.sidebarRingWidth,
              SIDEBAR_RING_WIDTH.min,
              SIDEBAR_RING_WIDTH.max,
            ),
          }
        : {}),
      ...(normalizeRingDimension(parsed.sidebarRingHeight, SIDEBAR_RING_HEIGHT.min, SIDEBAR_RING_HEIGHT.max) !== undefined
        ? {
            sidebarRingHeight: normalizeRingDimension(
              parsed.sidebarRingHeight,
              SIDEBAR_RING_HEIGHT.min,
              SIDEBAR_RING_HEIGHT.max,
            ),
          }
        : {}),
      ...(typeof parsed.modelPanel === "boolean" ? { modelPanel: parsed.modelPanel } : {}),
      ...(typeof parsed.tabToggle === "boolean" ? { tabToggle: parsed.tabToggle } : {}),
      ...(typeof parsed.updateNotifications === "boolean"
        ? { updateNotifications: parsed.updateNotifications }
        : {}),
      ...(typeof parsed.autoDownloadUpdates === "boolean"
        ? { autoDownloadUpdates: parsed.autoDownloadUpdates }
        : {}),
      ...(orchestrator ? { orchestrator } : {}),
      updatedAt:
        typeof parsed.updatedAt === "number" && Number.isFinite(parsed.updatedAt)
          ? parsed.updatedAt
          : Date.now(),
    }
  } catch {
    return defaultUiSettings()
  }
}

function writeFileAtomic(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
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
  } catch (error) {
    try {
      fs.unlinkSync(tempPath)
    } catch {}
    throw error
  }
}

export function writeUiSettings(settings: Omit<UiSettings, "version" | "updatedAt">, options: UiSettingsOptions = {}): UiSettings {
  const orchestrator = normalizeOrchestrator(settings.orchestrator)
  const next: UiSettings = {
    version: 1,
    ...(typeof settings.showIndicator === "boolean" ? { showIndicator: settings.showIndicator } : {}),
    ...(typeof settings.sidebarContext === "boolean" ? { sidebarContext: settings.sidebarContext } : {}),
    ...(isSidebarVisibility(settings.sidebarVisibility) ? { sidebarVisibility: settings.sidebarVisibility } : {}),
    ...(isSidebarStyle(settings.sidebarStyle) ? { sidebarStyle: settings.sidebarStyle } : {}),
    ...(isSidebarColor(settings.sidebarColor) ? { sidebarColor: settings.sidebarColor } : {}),
    ...(isSidebarColor(settings.sidebarSecondaryColor)
      ? { sidebarSecondaryColor: settings.sidebarSecondaryColor }
      : {}),
    ...(typeof settings.sidebarSessionPercent === "boolean"
      ? { sidebarSessionPercent: settings.sidebarSessionPercent }
      : {}),
    ...(typeof settings.sidebarResetTime === "boolean"
      ? { sidebarResetTime: settings.sidebarResetTime }
      : {}),
    ...(isSidebarPercentFormat(settings.sidebarPercentFormat)
      ? { sidebarPercentFormat: settings.sidebarPercentFormat }
      : {}),
    ...(isSidebarQuotaScope(settings.sidebarQuotaScope)
      ? { sidebarQuotaScope: settings.sidebarQuotaScope }
      : {}),
    ...(normalizeRingDimension(settings.sidebarRingWidth, SIDEBAR_RING_WIDTH.min, SIDEBAR_RING_WIDTH.max) !== undefined
      ? {
          sidebarRingWidth: normalizeRingDimension(
            settings.sidebarRingWidth,
            SIDEBAR_RING_WIDTH.min,
            SIDEBAR_RING_WIDTH.max,
          ),
        }
      : {}),
    ...(normalizeRingDimension(settings.sidebarRingHeight, SIDEBAR_RING_HEIGHT.min, SIDEBAR_RING_HEIGHT.max) !== undefined
      ? {
          sidebarRingHeight: normalizeRingDimension(
            settings.sidebarRingHeight,
            SIDEBAR_RING_HEIGHT.min,
            SIDEBAR_RING_HEIGHT.max,
          ),
        }
      : {}),
    ...(typeof settings.modelPanel === "boolean" ? { modelPanel: settings.modelPanel } : {}),
    ...(typeof settings.tabToggle === "boolean" ? { tabToggle: settings.tabToggle } : {}),
    ...(typeof settings.updateNotifications === "boolean"
      ? { updateNotifications: settings.updateNotifications }
      : {}),
    ...(typeof settings.autoDownloadUpdates === "boolean"
      ? { autoDownloadUpdates: settings.autoDownloadUpdates }
      : {}),
    ...(orchestrator ? { orchestrator } : {}),
    updatedAt: Date.now(),
  }
  writeFileAtomic(resolveUiSettingsFile(options), `${JSON.stringify(next, null, 2)}\n`)
  return next
}

export function resolveAgyCliSettingsFile(options: UiSettingsOptions = {}): string {
  const env = options.env ?? process.env
  const override = env.AGY_CLI_SETTINGS_FILE?.trim() || env.ATOOL_AGY_SETTINGS_FILE?.trim()
  if (override) return path.resolve(override)
  const home =
    options.homeDir?.trim() ||
    env.USERPROFILE?.trim() ||
    env.HOME?.trim() ||
    os.homedir()
  return path.join(home, ".gemini", "antigravity-cli", "settings.json")
}

export function readAgyOrchestrator(options: UiSettingsOptions = {}): OrchestratorSelection | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(resolveAgyCliSettingsFile(options), "utf8"))
    return normalizeOrchestrator(parsed?.orchestrator)
  } catch {
    return undefined
  }
}

export interface WriteAgyOrchestratorResult {
  readonly path: string
  readonly backupPath?: string
  readonly written: boolean
}

/**
 * Merges the selected planner/executor labels into the Antigravity CLI
 * `settings.json` (`orchestrator.planner` / `orchestrator.executor`), keeping
 * every other key (model, permissions, ...) intact. A `.atool.bak` copy is
 * created before the first modification.
 */
export function writeAgyOrchestrator(
  selection: OrchestratorSelection,
  options: UiSettingsOptions = {},
): WriteAgyOrchestratorResult {
  const file = resolveAgyCliSettingsFile(options)
  let config: Record<string, any> = {}
  let backupPath: string | undefined
  if (fs.existsSync(file)) {
    const raw = fs.readFileSync(file, "utf8")
    let parsed: unknown
    try {
      parsed = raw.trim() ? JSON.parse(raw) : {}
    } catch {
      throw new Error(`Could not parse ${file}; refusing to edit Antigravity settings`)
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`${file} does not contain a JSON object; refusing to edit Antigravity settings`)
    }
    config = { ...(parsed as Record<string, any>) }
    const backup = `${file}.atool.bak`
    if (!fs.existsSync(backup)) {
      fs.copyFileSync(file, backup)
      backupPath = backup
    }
  }
  const existing = config.orchestrator && typeof config.orchestrator === "object" && !Array.isArray(config.orchestrator)
    ? { ...config.orchestrator }
    : {}
  const planner = typeof selection.planner === "string" && selection.planner.trim() ? selection.planner.trim() : existing.planner
  const executor = typeof selection.executor === "string" && selection.executor.trim() ? selection.executor.trim() : existing.executor
  const orchestrator = {
    ...existing,
    ...(planner ? { planner } : {}),
    ...(executor ? { executor } : {}),
  }
  if (Object.keys(orchestrator).length === 0) return { path: file, ...(backupPath ? { backupPath } : {}), written: false }
  config.orchestrator = orchestrator
  writeFileAtomic(file, `${JSON.stringify(config, null, 2)}\n`)
  return { path: file, ...(backupPath ? { backupPath } : {}), written: true }
}

const ORCHESTRATOR_MODEL_LABELS: Readonly<Record<string, string>> = {
  "gemini-4-neon": "Gemini 4 Neon",
  "gemini-4-carbon": "Gemini 4 Carbon",
  "gemini-4-hydrogen": "Gemini 4 Hydrogen",
  "gemini-helium": "Gemini 4 Helium",
  "gemini-4-argon": "Gemini 4 Argon",
  "claude-opus-5-5": "Claude Opus 5.5",
  "claude-sonnet-5-5": "Claude Sonnet 5.5",
}

export function effortDisplayLabel(effort: string): string {
  switch (effort.trim().toLowerCase()) {
    case "minimal":
    case "min":
      return "Minimal"
    case "low":
      return "Low"
    case "medium":
      return "Medium"
    case "high":
      return "High"
    case "xhigh":
      return "XHigh"
    case "max":
      return "Max"
    case "balanced":
      return "Balanced"
    case "quality":
      return "Quality"
    case "claude":
      return "Claude"
    case "none":
      return "None"
    default:
      return effort.trim()
  }
}

export function orchestratorRoleLabel(modelID: string, modelName?: string, effort?: string): string {
  const base =
    ORCHESTRATOR_MODEL_LABELS[modelID] ??
    (modelName?.trim() ? modelName.trim() : modelID)
  const level = effort?.trim() ? effortDisplayLabel(effort) : ""
  return level ? `${base} (${level})` : base
}

export const ORCHESTRATOR_PRESET_IDS = ["balanced", "quality", "max", "claude"] as const
export type OrchestratorPresetID = (typeof ORCHESTRATOR_PRESET_IDS)[number]

export interface OrchestratorPreset {
  readonly id: OrchestratorPresetID
  readonly modelID: string
  readonly plannerModelID: string
  readonly plannerEffort: string
  readonly executorModelID: string
  readonly executorEffort: string
  readonly plannerLabel: string
  readonly executorLabel: string
}

const ORCHESTRATOR_MODEL_NAMES: Readonly<Record<string, string>> = {
  "gemini-4-neon": "Gemini Neon",
  "gemini-4-carbon": "Gemini Carbon",
  "gemini-4-hydrogen": "Gemini Hydrogen",
  "claude-sonnet-5-5": "Claude Sonnet 5.5",
}

/**
 * Orchestrator variants exposed in OpenCode's Switch Model menu. The model ID
 * selects the planner family (Neon or Carbon); each variant maps to a
 * Planner/Executor pair written to Antigravity settings when selected.
 */
export function orchestratorPresetsFor(
  modelID: string,
  availableModelIDs?: readonly string[],
): OrchestratorPreset[] {
  if (!/^gemini-pro-orchestrator(?:-|$)/i.test(modelID)) return []
  const plannerModelID = /neon/i.test(modelID) ? "gemini-4-neon" : "gemini-4-carbon"
  const hasSonnet = !availableModelIDs || availableModelIDs.includes("claude-sonnet-5-5")
  const defs: Array<{
    id: OrchestratorPresetID
    plannerEffort: string
    executorModelID: string
    executorEffort: string
  }> = [
    { id: "balanced", plannerEffort: "medium", executorModelID: "gemini-4-hydrogen", executorEffort: "medium" },
    { id: "quality", plannerEffort: "high", executorModelID: "gemini-4-hydrogen", executorEffort: "medium" },
    { id: "max", plannerEffort: "xhigh", executorModelID: "gemini-4-hydrogen", executorEffort: "high" },
    ...(hasSonnet
      ? [
          {
            id: "claude" as const,
            plannerEffort: "high",
            executorModelID: "claude-sonnet-5-5",
            executorEffort: "medium",
          },
        ]
      : []),
  ]
  return defs.map((def) => ({
    id: def.id,
    modelID,
    plannerModelID,
    plannerEffort: def.plannerEffort,
    executorModelID: def.executorModelID,
    executorEffort: def.executorEffort,
    plannerLabel: orchestratorRoleLabel(
      plannerModelID,
      ORCHESTRATOR_MODEL_NAMES[plannerModelID],
      def.plannerEffort,
    ),
    executorLabel: orchestratorRoleLabel(
      def.executorModelID,
      ORCHESTRATOR_MODEL_NAMES[def.executorModelID],
      def.executorEffort,
    ),
  }))
}

export const QUOTA_BASELINES_FILE = "antigravity-quota-baselines.json"

export interface QuotaBaselineEntry {
  readonly remaining: number
  readonly resetAt?: string
}

export type QuotaBaselines = Record<string, Record<string, QuotaBaselineEntry>>

export function resolveQuotaBaselinesFile(options: UiSettingsOptions = {}): string {
  const env = options.env ?? process.env
  const override = env.ATOOL_QUOTA_BASELINES_FILE?.trim()
  if (override) return path.resolve(override)
  const settingsFile = resolveUiSettingsFile(options)
  return path.join(path.dirname(settingsFile), QUOTA_BASELINES_FILE)
}

export function readQuotaBaselines(options: UiSettingsOptions = {}): QuotaBaselines {
  try {
    const parsed = JSON.parse(fs.readFileSync(resolveQuotaBaselinesFile(options), "utf8"))
    const sessions = parsed?.sessions
    if (!sessions || typeof sessions !== "object" || Array.isArray(sessions)) return {}
    const result: QuotaBaselines = {}
    for (const [sessionID, buckets] of Object.entries(sessions as Record<string, unknown>)) {
      if (!sessionID || !buckets || typeof buckets !== "object" || Array.isArray(buckets)) continue
      const clean: Record<string, QuotaBaselineEntry> = {}
      for (const [bucketID, entry] of Object.entries(buckets as Record<string, unknown>)) {
        if (!bucketID || !entry || typeof entry !== "object" || Array.isArray(entry)) continue
        const record = entry as Record<string, unknown>
        if (typeof record.remaining !== "number" || !Number.isFinite(record.remaining)) continue
        clean[bucketID] = {
          remaining: Math.max(0, Math.min(1, record.remaining)),
          ...(typeof record.resetAt === "string" && record.resetAt ? { resetAt: record.resetAt } : {}),
        }
      }
      if (Object.keys(clean).length > 0) result[sessionID] = clean
    }
    return result
  } catch {
    return {}
  }
}

export function writeQuotaBaselines(baselines: QuotaBaselines, options: UiSettingsOptions = {}): void {
  const sessions: QuotaBaselines = {}
  const ids = Object.keys(baselines).slice(-80)
  for (const id of ids) sessions[id] = baselines[id]!
  writeFileAtomic(
    resolveQuotaBaselinesFile(options),
    `${JSON.stringify({ version: 1, sessions, updatedAt: Date.now() }, null, 2)}\n`,
  )
}

export interface QuotaBaselineBucket {
  readonly id: string
  readonly remaining: number
  readonly resetAt?: string
}

/**
 * Records the first observed remaining quota for a session (one entry per
 * bucket) and resets it when a bucket refills or its reset window changes.
 * Used by the server before the first request of a session (so the baseline is
 * captured before the session consumes quota) and by the TUI as a fallback.
 */
export function recordQuotaBaseline(
  sessionID: string,
  buckets: readonly QuotaBaselineBucket[],
  options: UiSettingsOptions = {},
): Record<string, QuotaBaselineEntry> {
  const baselines = readQuotaBaselines(options)
  const session: Record<string, QuotaBaselineEntry> = { ...(baselines[sessionID] ?? {}) }
  let changed = false
  for (const bucket of buckets) {
    if (!bucket?.id || typeof bucket.remaining !== "number" || !Number.isFinite(bucket.remaining)) continue
    const remaining = Math.max(0, Math.min(1, bucket.remaining))
    const resetAt = typeof bucket.resetAt === "string" && bucket.resetAt ? bucket.resetAt : undefined
    const previous = session[bucket.id]
    if (!previous || previous.resetAt !== resetAt || remaining > previous.remaining + 0.0001) {
      session[bucket.id] = {
        remaining,
        ...(resetAt ? { resetAt } : {}),
      }
      changed = true
    }
  }
  if (changed) {
    baselines[sessionID] = session
    writeQuotaBaselines(baselines, options)
  }
  return session
}

export function resolveOrchestratorPreset(
  modelID: string,
  variant: string | undefined,
  availableModelIDs?: readonly string[],
): OrchestratorPreset | undefined {
  if (!variant) return undefined
  const wanted = variant.trim().toLowerCase()
  return orchestratorPresetsFor(modelID, availableModelIDs).find(
    (preset) => preset.id === wanted || `${preset.modelID}#${preset.id}` === wanted,
  )
}
