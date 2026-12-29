import { Plugin } from "@opencode/plugin/tui"
import type {
  DialogAlertOptions,
  DialogConfirmOptions,
  DialogSelectOptions,
} from "@opencode/plugin/tui/context"
import { normalizeTransport, readTransport, type AntigravityTransport } from "./mode.ts"
import {
  formatPercentFraction,
  formatReleaseNotes,
  formatUsageView,
  quotaGroupKey,
  quotaGroupSource,
  sidebarBucketLabel,
  type UsageViewOptions,
} from "./ui-format.ts"
import {
  effortDisplayLabel,
  readUiSettings,
  recordQuotaBaseline,
  sidebarRingPreset,
  writeUiSettings,
  SIDEBAR_RING_HEIGHT,
  SIDEBAR_RING_SIZES,
  SIDEBAR_RING_WIDTH,
  type SidebarColorName,
  type SidebarPercentFormat,
  type SidebarQuotaScope,
  type SidebarRingSize,
  type SidebarStyle,
  type SidebarVisibility,
} from "./ui-settings.ts"
import {
  describeTaskPlan,
  flipTaskPlan,
  isTaskTransportPlan,
  normalizeTaskPlan,
  readTaskTransportState,
  taskPlanCurrent,
  taskPlanIndicatorLabel,
  taskPlanShortLabel,
  type TaskTransportSetting,
} from "./task-transport.ts"
import { AntigravityRpc } from "./rpc.ts"
import {
  checkForUpdateCached,
  compareVersions,
  markUpdateNotified,
  parseVersion,
  resolveCurrentVersion,
  wasUpdateNotified,
} from "./update.ts"
import { resolveTuiOptions, TUI_COMMAND_DEFAULTS, type TuiCommandKey } from "./tui-options.ts"
import {
  compactSelection,
  expandSelection,
  loadVisibilityCatalog,
  providersForApp,
  saveVisibility,
  type VisibilityApp,
  type VisibleProvider,
} from "./model-visibility.ts"
import { markIntroShown, shouldShowIntro } from "./intro-state.ts"
import {
  loadAntigravitySessionImport,
  listAntigravitySessions,
  searchAntigravitySessions,
  type AntigravitySessionSummary,
  type AntigravityStoreId,
} from "./antigravity-sessions.ts"
import {
  SessionSyncWatcher,
  configureSessionSync,
  readSessionSyncState,
  registerSessionLink,
  setSessionSyncOverwrite,
} from "./session-sync.ts"


const UPDATE_RECHECK_INTERVAL_MS = 5 * 60 * 1000

function transportLabel(transport: string): string {
  return transport === "direct" ? "Direct (opt-in, OpenCode harness)" : "ACP (default, agy acp)"
}

function isPlainTabEvent(event: any): boolean {
  return Boolean(
    event &&
      event.name === "tab" &&
      !event.ctrl &&
      !event.shift &&
      !event.meta &&
      !event.option,
  )
}

function formatSessionDate(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "unknown date"
  try {
    return new Date(timestamp).toLocaleString("en-US", {
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
  } catch {
    return new Date(timestamp).toISOString().slice(0, 16).replace("T", " ")
  }
}

function normalizedPath(value: unknown): string {
  return String(value ?? "")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "")
    .toLowerCase()
}

function truncateText(value: unknown, max: number): string {
  const text = typeof value === "string" ? value.trim() : ""
  if (!text) return ""
  if (text.length <= max) return text
  return `${text.slice(0, Math.max(0, max - 3))}...`
}

function updateNotes(notes: string | undefined): string {
  return truncateText(formatReleaseNotes(notes ?? ""), 1200)
}

function formatReleaseDate(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : ""
  return text ? text.slice(0, 10) : ""
}

const SIDEBAR_COLOR_HEX: Readonly<Record<SidebarColorName, string | null>> = {
  theme: null,
  white: "#e6e6e6",
  gray: "#909090",
  green: "#7bd88f",
  cyan: "#5ccfe6",
  orange: "#ffa94d",
  yellow: "#f5d76e",
  red: "#ff6b6b",
  magenta: "#ff79c6",
}

const SIDEBAR_COLOR_LABELS: Readonly<Record<SidebarColorName, string>> = {
  theme: "Theme text",
  white: "White",
  gray: "Gray",
  green: "Green",
  cyan: "Cyan",
  orange: "Orange",
  yellow: "Yellow",
  red: "Red",
  magenta: "Magenta",
}

const SIDEBAR_VISIBILITY_LABELS: Readonly<Record<SidebarVisibility, string>> = {
  always: "Always",
  antigravity: "Antigravity model only",
  shortcut: "Shortcut only",
}

const SIDEBAR_PERCENT_FORMAT_LABELS: Readonly<Record<SidebarPercentFormat, string>> = {
  normal: "Normal (one decimal)",
  rounded: "Rounded (whole %)",
  exact: "Exact (up to 4 decimals)",
}

const SIDEBAR_QUOTA_SCOPE_LABELS: Readonly<Record<SidebarQuotaScope, string>> = {
  auto: "Auto (active model)",
  all: "All providers",
}

const SIDEBAR_RING_PRESET_LABELS: Readonly<Record<SidebarRingSize, string>> = {
  small: "Small",
  medium: "Medium",
  large: "Large",
  xlarge: "Extra large",
}

const SIDEBAR_RING_WIDTH_OPTIONS = [15, 17, 19, 21, 23, 25, 27, 29, 31, 33, 35] as const
const SIDEBAR_RING_HEIGHT_OPTIONS = [7, 9, 11, 13, 15, 17, 19, 21, 23] as const

interface RingCell {
  readonly char: string
  readonly color: string
}

interface RingRun {
  readonly text: string
  readonly color: string
}

const BRAILLE_BITS = [
  [0x01, 0x08],
  [0x02, 0x10],
  [0x04, 0x20],
  [0x40, 0x80],
] as const

/**
 * High-resolution terminal ring gauge: every cell is a 2x4 dot Braille glyph,
 * so the default 23x11 gauge resolves 46x44 dots (~2,024 sub-cell pixels and
 * a thick ring band) with a smooth outer/inner edge. The remaining arc uses
 * primaryColor, the used arc secondaryColor and centerText sits in the hole.
 */
function buildRingRows(
  fraction: number,
  primaryColor: string,
  secondaryColor: string,
  centerText: string,
  width = 23,
  height = 11,
): RingCell[][] {
  const remaining = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0))
  const dotWidth = width * 2
  const dotHeight = height * 4
  const cx = (dotWidth - 1) / 2
  const cy = (dotHeight - 1) / 2
  const innerRadius = 0.56
  const outerRadius = 0.985
  const rows: RingCell[][] = []
  for (let r = 0; r < height; r += 1) {
    const row: RingCell[] = []
    for (let c = 0; c < width; c += 1) {
      let bits = 0
      let primaryCount = 0
      let secondaryCount = 0
      for (let dy = 0; dy < 4; dy += 1) {
        for (let dx = 0; dx < 2; dx += 1) {
          const px = c * 2 + dx
          const py = r * 4 + dy
          const nx = (px - cx) / (dotWidth / 2)
          const ny = (py - cy) / (dotHeight / 2)
          const radius = Math.sqrt(nx * nx + ny * ny)
          if (radius < innerRadius || radius > outerRadius) continue
          let angle = Math.atan2(nx, -ny) / (2 * Math.PI)
          if (angle < 0) angle += 1
          bits |= BRAILLE_BITS[dy]![dx]!
          if (angle < remaining) primaryCount += 1
          else secondaryCount += 1
        }
      }
      const color = primaryCount >= secondaryCount ? primaryColor : secondaryColor
      row.push({
        char: bits === 0 ? " " : String.fromCharCode(0x2800 + bits),
        color,
      })
    }
    rows.push(row)
  }
  const middle = Math.floor(height / 2)
  const text = String(centerText ?? "")
  if (text && rows[middle]) {
    const start = Math.max(0, Math.floor((width - text.length) / 2))
    for (let index = 0; index < text.length; index += 1) {
      const col = start + index
      if (col >= 0 && col < width) {
        rows[middle]![col] = { char: text[index]!, color: primaryColor }
      }
    }
  }
  return rows
}

function ringRowRuns(row: readonly RingCell[]): RingRun[] {
  const runs: RingRun[] = []
  for (const cell of row) {
    const last = runs[runs.length - 1]
    if (last && last.color === cell.color) {
      runs[runs.length - 1] = { text: last.text + cell.char, color: last.color }
    } else {
      runs.push({ text: cell.char, color: cell.color })
    }
  }
  return runs
}

function formatResetCountdown(resetAt: unknown, nowMs: number): string | undefined {
  const raw = typeof resetAt === "string" ? resetAt.trim() : ""
  if (!raw) return undefined
  const target = Date.parse(raw)
  if (!Number.isFinite(target)) return undefined
  let seconds = Math.max(0, Math.round((target - nowMs) / 1000))
  if (seconds <= 0) return "now"
  const days = Math.floor(seconds / 86400)
  seconds -= days * 86400
  const hours = Math.floor(seconds / 3600)
  seconds -= hours * 3600
  const minutes = Math.floor(seconds / 60)
  seconds -= minutes * 60
  if (days > 0) return `${days}d ${hours}h ${minutes}m`
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`
  if (minutes > 0) return `${minutes}m ${seconds}s`
  return `${seconds}s`
}

function formatCompactCount(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "?"
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (Math.abs(value) >= 1_000) return `${(value / 1_000).toFixed(1)}k`
  return String(Math.round(value))
}

function formatUsdShort(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—"
  if (value === 0) return "$0.00"
  if (Math.abs(value) < 1) return `$${value.toFixed(4)}`
  return `$${value.toFixed(2)}`
}

function currentVersionLabel(): string {
  try {
    return resolveCurrentVersion()
  } catch {
    return "?"
  }
}

// Rich welcome intro shown automatically once ever per user profile (and on demand with
// /atool-intro): a banner-style hero at the top plus what ATool is, how it fits
// together, feature cards, commands, requirements and the GitHub star shortcut.
const ATOOL_INTRO_HERO = {
  badge: "OPENCODE V2",
  badgeTail: " - FOUR-APP LOCAL HUB",
  tagline: "OpenCode, Antigravity, Claude Code and Codex - one local hub",
  pills: ["Shared models", "Shared conversations", "Desktop apps + CLIs", "agy optional"],
  providers: [
    { glyph: "*", name: "OpenCode", color: "#7DD3FC" },
    { glyph: "+", name: "Antigravity", color: "#C4B5FD" },
    { glyph: ">", name: "Claude", color: "#FB923C" },
    { glyph: "#", name: "Codex", color: "#F8FAFC" },
  ],
  asciiColors: ["#F8FAFC", "#E0F2FE", "#BAE6FD", "#93C5FD", "#7DD3FC"],
  ascii: [
    [" ####  ", " ##### ", " ####  ", " ####  ", "#      "],
    ["#    # ", "   #   ", "#    # ", "#    # ", "#      "],
    ["#    # ", "   #   ", "#    # ", "#    # ", "#      "],
    ["###### ", "   #   ", "#    # ", "#    # ", "#      "],
    ["#    # ", "   #   ", "#    # ", "#    # ", "#      "],
    ["#    # ", "   #   ", " ####  ", " ####  ", "###### "],
  ],
  bg: "#0F1D36",
  panelBg: "#13243F",
  tileBg: "#162A47",
  pillBg: "#1B2F50",
  text: "#F8FAFC",
  sub: "#CBD5E1",
  muted: "#8FA6C4",
  accent: "#7DD3FC",
  code: "#BFDBFE",
} as const

const ATOOL_INTRO_FEATURES = [
  {
    glyph: "+",
    title: "One hub, four apps",
    body: "OpenCode, Antigravity, Claude Code and Codex share models and conversations while each keeps its own harness, tools and permissions.",
  },
  {
    glyph: "/",
    title: "/use in Claude and Antigravity",
    body: "OpenCode and Antigravity models answer in Claude Code, the Claude app, Remote Control and Antigravity chat. The Claude app gets a Model menu too.",
  },
  {
    glyph: ">",
    title: "Codex app menu",
    body: "Run `atool connect codex-app` on Windows to add Antigravity and OpenCode models next to ChatGPT's.",
  },
  {
    glyph: "#",
    title: "All providers in Antigravity",
    body: "The ATool Providers panel switches to every OpenCode provider (Codex, Claude, API keys, local servers) or connects a new provider.",
  },
  {
    glyph: "$",
    title: "Quota, cost and updates",
    body: "Quota, cache, tokens and API-equivalent cost with `/atool-usage` and `/atool-stats`; updates and rollback via `/atool-update`.",
  },
  {
    glyph: "V",
    title: "No agy required",
    body: "Node.js 18+ is the only hard requirement. `agy` is optional, only for Antigravity's own models in other apps; desktop apps and CLIs work without it.",
  },
] as const

const ATOOL_INTRO_COMMANDS = ["/atool-intro", "/atool-mode", "/atool-usage", "/atool-update", "/atool-providers"] as const

export default Plugin.define({
  id: "antigravity-local.tui",
  setup(context) {
    // OpenCode renders plugin dialogs left/top anchored unless centered is set
    // on the active dialog. Set it before and after opening so every Antigravity
    // alert, confirm and selector is centered on screen.
    const presentDialog = (size: "medium" | "large" | "xlarge") => {
      try {
        context.ui.dialog.set({ centered: true, size })
      } catch {}
    }
    const showAlert = (options: DialogAlertOptions) => {
      presentDialog("large")
      const pending = context.ui.dialog.alert(options)
      presentDialog("large")
      return pending
    }
    const showConfirm = (options: DialogConfirmOptions) => {
      presentDialog("large")
      const pending = context.ui.dialog.confirm(options)
      presentDialog("large")
      return pending
    }
    function showSelect<Value>(options: DialogSelectOptions<Value>): Promise<Value | undefined> {
      presentDialog("xlarge")
      const pending = context.ui.dialog.select<Value>(options)
      presentDialog("xlarge")
      return pending
    }
    const tuiOptions = resolveTuiOptions((context.options as any)?.tui)
    const initialUiSettings = readUiSettings()
    const [uiSettings, updateUiSettings] = context.storage.memory<{
      showIndicator: boolean
      sidebarContext: boolean
      sidebarVisibility: SidebarVisibility
      sidebarStyle: SidebarStyle
      sidebarColor: SidebarColorName
      sidebarSecondaryColor: SidebarColorName
      sidebarSessionPercent: boolean
      sidebarResetTime: boolean
      sidebarPercentFormat: SidebarPercentFormat
      sidebarQuotaScope: SidebarQuotaScope
      sidebarRingWidth: number
      sidebarRingHeight: number
      modelPanel: boolean
      tabToggle: boolean
      updateNotifications: boolean
      autoDownloadUpdates: boolean
    }>("ui-settings", {
      initial: {
        showIndicator: initialUiSettings.showIndicator ?? tuiOptions.commands.toggle.enabled,
        sidebarContext: initialUiSettings.sidebarContext ?? false,
        sidebarVisibility: initialUiSettings.sidebarVisibility ?? "always",
        sidebarStyle: initialUiSettings.sidebarStyle ?? "text",
        sidebarColor: initialUiSettings.sidebarColor ?? "theme",
        sidebarSecondaryColor: initialUiSettings.sidebarSecondaryColor ?? "gray",
        sidebarSessionPercent: initialUiSettings.sidebarSessionPercent ?? true,
        sidebarResetTime: initialUiSettings.sidebarResetTime ?? true,
        sidebarPercentFormat: initialUiSettings.sidebarPercentFormat ?? "normal",
        sidebarQuotaScope: initialUiSettings.sidebarQuotaScope ?? "auto",
        sidebarRingWidth: initialUiSettings.sidebarRingWidth ?? SIDEBAR_RING_WIDTH.default,
        sidebarRingHeight: initialUiSettings.sidebarRingHeight ?? SIDEBAR_RING_HEIGHT.default,
        modelPanel: initialUiSettings.modelPanel ?? true,
        tabToggle: initialUiSettings.tabToggle ?? true,
        updateNotifications: initialUiSettings.updateNotifications ?? tuiOptions.updateNotifications,
        autoDownloadUpdates: initialUiSettings.autoDownloadUpdates ?? true,
      },
    })
    const syncUiSettings = () => {
      const current = readUiSettings()
      const next = {
        showIndicator: current.showIndicator ?? tuiOptions.commands.toggle.enabled,
        sidebarContext: current.sidebarContext ?? false,
        sidebarVisibility: current.sidebarVisibility ?? ("always" as SidebarVisibility),
        sidebarStyle: current.sidebarStyle ?? ("text" as SidebarStyle),
        sidebarColor: current.sidebarColor ?? ("theme" as SidebarColorName),
        sidebarSecondaryColor: current.sidebarSecondaryColor ?? ("gray" as SidebarColorName),
        sidebarSessionPercent: current.sidebarSessionPercent ?? true,
        sidebarResetTime: current.sidebarResetTime ?? true,
        sidebarPercentFormat: current.sidebarPercentFormat ?? ("normal" as SidebarPercentFormat),
        sidebarQuotaScope: current.sidebarQuotaScope ?? ("auto" as SidebarQuotaScope),
        sidebarRingWidth: current.sidebarRingWidth ?? SIDEBAR_RING_WIDTH.default,
        sidebarRingHeight: current.sidebarRingHeight ?? SIDEBAR_RING_HEIGHT.default,
        modelPanel: current.modelPanel ?? true,
        tabToggle: current.tabToggle ?? true,
        updateNotifications: current.updateNotifications ?? tuiOptions.updateNotifications,
        autoDownloadUpdates: current.autoDownloadUpdates ?? true,
      }
      if (
        next.showIndicator === uiSettings.showIndicator &&
        next.sidebarContext === uiSettings.sidebarContext &&
        next.sidebarVisibility === uiSettings.sidebarVisibility &&
        next.sidebarStyle === uiSettings.sidebarStyle &&
        next.sidebarColor === uiSettings.sidebarColor &&
        next.sidebarSecondaryColor === uiSettings.sidebarSecondaryColor &&
        next.sidebarSessionPercent === uiSettings.sidebarSessionPercent &&
        next.sidebarResetTime === uiSettings.sidebarResetTime &&
        next.sidebarPercentFormat === uiSettings.sidebarPercentFormat &&
        next.sidebarQuotaScope === uiSettings.sidebarQuotaScope &&
        next.sidebarRingWidth === uiSettings.sidebarRingWidth &&
        next.sidebarRingHeight === uiSettings.sidebarRingHeight &&
        next.modelPanel === uiSettings.modelPanel &&
        next.tabToggle === uiSettings.tabToggle &&
        next.updateNotifications === uiSettings.updateNotifications &&
        next.autoDownloadUpdates === uiSettings.autoDownloadUpdates
      ) {
        return
      }
      updateUiSettings((draft) => {
        draft.showIndicator = next.showIndicator
        draft.sidebarContext = next.sidebarContext
        draft.sidebarVisibility = next.sidebarVisibility
        draft.sidebarStyle = next.sidebarStyle
        draft.sidebarColor = next.sidebarColor
        draft.sidebarSecondaryColor = next.sidebarSecondaryColor
        draft.sidebarSessionPercent = next.sidebarSessionPercent
        draft.sidebarResetTime = next.sidebarResetTime
        draft.sidebarPercentFormat = next.sidebarPercentFormat
        draft.sidebarQuotaScope = next.sidebarQuotaScope
        draft.sidebarRingWidth = next.sidebarRingWidth
        draft.sidebarRingHeight = next.sidebarRingHeight
        draft.modelPanel = next.modelPanel
        draft.tabToggle = next.tabToggle
        draft.updateNotifications = next.updateNotifications
        draft.autoDownloadUpdates = next.autoDownloadUpdates
      })
    }
    const persistUiSettings = (patch: Partial<{
      showIndicator: boolean
      sidebarContext: boolean
      sidebarVisibility: SidebarVisibility
      sidebarStyle: SidebarStyle
      sidebarColor: SidebarColorName
      sidebarSecondaryColor: SidebarColorName
      sidebarSessionPercent: boolean
      sidebarResetTime: boolean
      sidebarPercentFormat: SidebarPercentFormat
      sidebarQuotaScope: SidebarQuotaScope
      sidebarRingWidth: number
      sidebarRingHeight: number
      modelPanel: boolean
      tabToggle: boolean
      updateNotifications: boolean
      autoDownloadUpdates: boolean
      orchestrator: { planner?: string; executor?: string }
    }>) => {
      const base = readUiSettings()
      writeUiSettings({
        showIndicator: patch.showIndicator ?? base.showIndicator ?? tuiOptions.commands.toggle.enabled,
        sidebarContext: patch.sidebarContext ?? base.sidebarContext ?? false,
        sidebarVisibility: patch.sidebarVisibility ?? base.sidebarVisibility ?? "always",
        sidebarStyle: patch.sidebarStyle ?? base.sidebarStyle ?? "text",
        sidebarColor: patch.sidebarColor ?? base.sidebarColor ?? "theme",
        sidebarSecondaryColor: patch.sidebarSecondaryColor ?? base.sidebarSecondaryColor ?? "gray",
        sidebarSessionPercent: patch.sidebarSessionPercent ?? base.sidebarSessionPercent ?? true,
        sidebarResetTime: patch.sidebarResetTime ?? base.sidebarResetTime ?? true,
        sidebarPercentFormat: patch.sidebarPercentFormat ?? base.sidebarPercentFormat ?? "normal",
        sidebarQuotaScope: patch.sidebarQuotaScope ?? base.sidebarQuotaScope ?? "auto",
        sidebarRingWidth: patch.sidebarRingWidth ?? base.sidebarRingWidth ?? SIDEBAR_RING_WIDTH.default,
        sidebarRingHeight: patch.sidebarRingHeight ?? base.sidebarRingHeight ?? SIDEBAR_RING_HEIGHT.default,
        modelPanel: patch.modelPanel ?? base.modelPanel ?? true,
        tabToggle: patch.tabToggle ?? base.tabToggle ?? true,
        updateNotifications: patch.updateNotifications ?? base.updateNotifications ?? tuiOptions.updateNotifications,
        autoDownloadUpdates: patch.autoDownloadUpdates ?? base.autoDownloadUpdates ?? true,
        ...((patch.orchestrator ?? base.orchestrator)
          ? { orchestrator: (patch.orchestrator ?? base.orchestrator)! }
          : {}),
      })
      syncUiSettings()
    }
    const [sidebarReveal, updateSidebarReveal] = context.storage.memory<{ visible: boolean }>("sidebar-reveal", {
      initial: { visible: false },
    })
    let syncWatcher: SessionSyncWatcher | undefined
    const [modeIndicator, updateModeIndicator] = context.storage.memory<{ transport: AntigravityTransport }>(
      "mode-indicator",
      { initial: { transport: readTransport() } },
    )
    const setModeIndicator = (transport: AntigravityTransport) => {
      if (modeIndicator.transport !== transport) {
        updateModeIndicator((draft) => {
          draft.transport = transport
        })
      }
    }
    const syncModeIndicator = () => setModeIndicator(readTransport())

    const readTaskSnapshot = () => {
      const state = readTaskTransportState()
      return JSON.stringify({ pending: state.pending ?? "", sessions: state.sessions })
    }
    const emptyTaskSnapshot = JSON.stringify({ pending: "", sessions: {} })
    let initialTaskSnapshot = emptyTaskSnapshot
    try {
      initialTaskSnapshot = readTaskSnapshot()
    } catch {}
    const [taskIndicator, updateTaskIndicator] = context.storage.memory<{ snapshot: string }>("task-indicator", {
      initial: { snapshot: initialTaskSnapshot },
    })
    const syncTaskIndicator = () => {
      let snapshot: string
      try {
        snapshot = readTaskSnapshot()
      } catch {
        return
      }
      if (taskIndicator.snapshot === snapshot) return
      updateTaskIndicator((draft) => {
        draft.snapshot = snapshot
      })
    }
    const currentTaskIndicator = (): { pending: string; sessions: Record<string, string> } => {
      try {
        const parsed = JSON.parse(taskIndicator.snapshot)
        if (parsed && typeof parsed === "object") {
          return {
            pending: typeof parsed.pending === "string" ? parsed.pending : "",
            sessions:
              parsed.sessions && typeof parsed.sessions === "object"
                ? (parsed.sessions as Record<string, string>)
                : {},
          }
        }
      } catch {}
      return { pending: "", sessions: {} }
    }
    const currentSessionID = (): string | undefined => {
      try {
        const route = context.ui.router.current()
        if (route?.type === "session") return route.sessionID
      } catch {}
      return undefined
    }
    const emptySidebarData = () =>
      JSON.stringify({ sessionID: "", buckets: [], session: null, error: false })
    const [sidebarState, updateSidebarState] = context.storage.memory<{ data: string; now: number }>("sidebar-context", {
      initial: { data: emptySidebarData(), now: Date.now() },
    })
    const sidebarData = (): {
      sessionID: string
      buckets: Array<{
        id: string
        label: string
        group: string
        source: "antigravity" | "opencode-go"
        remaining: number
        resetAt?: string
        sessionUsed: number
      }>
      session: { found: boolean; cost?: number; tokens?: number; turns?: number } | null
      error: boolean
    } => {
      try {
        const parsed = JSON.parse(sidebarState.data)
        if (parsed && typeof parsed === "object") {
          return {
            sessionID: typeof parsed.sessionID === "string" ? parsed.sessionID : "",
            buckets: Array.isArray(parsed.buckets)
              ? parsed.buckets
                  .filter((bucket: any) => bucket && typeof bucket.label === "string")
                  .map((bucket: any) => ({
                    id: typeof bucket.id === "string" ? bucket.id : String(bucket.label),
                    label: String(bucket.label),
                    group: typeof bucket.group === "string" ? bucket.group : "",
                    source: bucket.source === "opencode-go" ? "opencode-go" : "antigravity",
                    remaining: Number.isFinite(bucket.remaining) ? Number(bucket.remaining) : 0,
                    ...(typeof bucket.resetAt === "string" && bucket.resetAt ? { resetAt: bucket.resetAt } : {}),
                    sessionUsed: Number.isFinite(bucket.sessionUsed) ? Number(bucket.sessionUsed) : 0,
                  }))
              : [],
            session:
              parsed.session && typeof parsed.session === "object"
                ? {
                    found: Boolean(parsed.session.found),
                    ...(typeof parsed.session.cost === "number" ? { cost: parsed.session.cost } : {}),
                    ...(typeof parsed.session.tokens === "number" ? { tokens: parsed.session.tokens } : {}),
                    ...(typeof parsed.session.turns === "number" ? { turns: parsed.session.turns } : {}),
                  }
                : null,
            error: Boolean(parsed.error),
          }
        }
      } catch {}
      return { sessionID: "", buckets: [], session: null, error: false }
    }
    let sidebarRefreshInFlight = false
    const refreshSidebarContext = async () => {
      if (!uiSettings.sidebarContext || sidebarRefreshInFlight) return
      const sessionID = currentSessionID()
      if (!sessionID) return
      sidebarRefreshInFlight = true
      try {
        const client = context.client as any
        const usage = await client.rpc(AntigravityRpc).usage({ includeQuota: true })
        const groups: any[] = Array.isArray(usage?.groups) ? usage.groups : []
        const buckets: Array<{
          id: string
          label: string
          group: string
          source: "antigravity" | "opencode-go"
          remaining: number
          resetAt?: string
          sessionUsed: number
        }> = []
        for (const group of groups) {
          const groupName =
            typeof group?.name === "string" && group.name.trim() ? group.name.trim() : "Antigravity"
          const source = quotaGroupSource(groupName)
          for (const bucket of Array.isArray(group?.buckets) ? group.buckets : []) {
            if (bucket?.disabled) continue
            if (typeof bucket?.remaining !== "number" || !Number.isFinite(bucket.remaining)) continue
            const id = String(bucket.id ?? bucket.name ?? "quota")
            const resetAt = typeof bucket.resetAt === "string" && bucket.resetAt ? bucket.resetAt : undefined
            buckets.push({
              id,
              label: sidebarBucketLabel(groupName, bucket),
              group: groupName,
              source,
              remaining: Math.max(0, Math.min(1, bucket.remaining)),
              ...(resetAt ? { resetAt } : {}),
              sessionUsed: 0,
            })
          }
        }
        try {
          const sessionBaselines = recordQuotaBaseline(sessionID, buckets)
          for (const bucket of buckets) {
            const baseline = sessionBaselines[bucket.id]
            bucket.sessionUsed = baseline
              ? Math.max(0, Math.min(1, baseline.remaining - bucket.remaining))
              : 0
          }
        } catch {}
        let visibleBuckets = buckets
        if ((uiSettings.sidebarQuotaScope ?? "auto") === "auto") {
          let currentModel: { providerID?: string; modelID?: string } | undefined
          try {
            const current = context.ui.model.current()
            if (current) currentModel = { providerID: current.providerID, modelID: current.modelID }
          } catch {}
          if (currentModel?.providerID === "opencode-go") {
            const matched = buckets.filter((bucket) => bucket.source === "opencode-go")
            if (matched.length > 0) visibleBuckets = matched
          } else if (currentModel?.providerID === "antigravity") {
            const modelID = String(currentModel.modelID ?? "").toLowerCase()
            const wanted =
              modelID.startsWith("claude") || modelID.startsWith("gpt") || modelID.includes("openai")
                ? "claude-gpt"
                : modelID.includes("gemini") || modelID.includes("orchestrator")
                  ? "gemini"
                  : ""
            const matched = wanted
              ? buckets.filter(
                  (bucket) => bucket.source === "antigravity" && quotaGroupKey(bucket.group) === wanted,
                )
              : buckets.filter((bucket) => bucket.source === "antigravity")
            if (matched.length > 0) visibleBuckets = matched
          }
        }
        const sessions: any[] = Array.isArray(usage?.sessions) ? usage.sessions : []
        let rootID = sessionID
        try {
          rootID = (context.data.session as any)?.root?.(sessionID) || sessionID
        } catch {}
        const stat =
          sessions.find((entry) => String(entry?.sessionID) === sessionID) ??
          sessions.find((entry) => String(entry?.sessionID) === rootID)
        const cumulative = stat?.cumulative
        const cost =
          typeof cumulative?.costUsd === "number"
            ? cumulative.costUsd
            : typeof stat?.costUsd === "number"
              ? stat.costUsd
              : undefined
        const tokens =
          typeof cumulative?.totalTokens === "number"
            ? cumulative.totalTokens
            : typeof stat?.totalTokens === "number"
              ? stat.totalTokens
              : undefined
        const turns =
          typeof cumulative?.turns === "number"
            ? cumulative.turns
            : typeof stat?.turns === "number"
              ? stat.turns
              : undefined
        const snapshot = {
          sessionID,
          buckets: visibleBuckets.slice(0, 8),
          session: stat
            ? {
                found: true,
                ...(cost !== undefined ? { cost } : {}),
                ...(tokens !== undefined ? { tokens } : {}),
                ...(turns !== undefined ? { turns } : {}),
              }
            : { found: false },
          error: false,
        }
        updateSidebarState((draft) => {
          draft.data = JSON.stringify(snapshot)
        })
      } catch {
        updateSidebarState((draft) => {
          draft.data = JSON.stringify({ sessionID, buckets: [], session: null, error: true })
        })
      } finally {
        sidebarRefreshInFlight = false
      }
    }
    const [modelPanelState, updateModelPanelState] = context.storage.memory<{
      open: boolean
      data: string
      sessionID: string
      cursorModel: string
      cursorVariant: string
    }>("model-panel", {
      initial: { open: false, data: "[]", sessionID: "", cursorModel: "", cursorVariant: "" },
    })
    const modelPanelModels = (): Array<{
      id: string
      name: string
      variants: string[]
      defaultVariant?: string
    }> => {
      try {
        const parsed = JSON.parse(modelPanelState.data)
        if (Array.isArray(parsed)) {
          return parsed
            .filter((entry: any) => entry && typeof entry.id === "string")
            .map((entry: any) => ({
              id: String(entry.id),
              name: typeof entry.name === "string" && entry.name ? entry.name : String(entry.id),
              variants: Array.isArray(entry.variants) ? entry.variants.map(String) : [],
              ...(typeof entry.defaultVariant === "string" ? { defaultVariant: entry.defaultVariant } : {}),
            }))
        }
      } catch {}
      return []
    }
    const defaultVariantForModel = (model: {
      readonly variants: readonly string[]
      readonly defaultVariant?: string
    }): string => {
      if (model.defaultVariant && model.variants.includes(model.defaultVariant)) return model.defaultVariant
      if (model.variants.includes("medium")) return "medium"
      return model.variants[0] ?? ""
    }
    const normalizeModelPanelCursor = () => {
      const models = modelPanelModels()
      if (models.length === 0) return
      const current = context.ui.model.current()
      const model =
        models.find((entry) => entry.id === modelPanelState.cursorModel) ??
        models.find((entry) => entry.id === current?.modelID) ??
        models[0]!
      const preferred =
        current?.providerID === "antigravity" &&
        current.modelID === model.id &&
        current.variant &&
        model.variants.includes(current.variant)
          ? current.variant
          : defaultVariantForModel(model)
      const variant =
        modelPanelState.cursorVariant && model.variants.includes(modelPanelState.cursorVariant)
          ? modelPanelState.cursorVariant
          : preferred
      if (modelPanelState.cursorModel !== model.id || modelPanelState.cursorVariant !== variant) {
        updateModelPanelState((draft) => {
          draft.cursorModel = model.id
          draft.cursorVariant = variant
        })
      }
    }
    const loadModelCatalog = async () => {
      try {
        const client = context.client as any
        const result = await client.rpc(AntigravityRpc).catalog({})
        const models = Array.isArray(result?.models) ? result.models : []
        updateModelPanelState((draft) => {
          draft.data = JSON.stringify(models)
        })
        normalizeModelPanelCursor()
      } catch {}
    }
    const modelPanelVisible = (): boolean => {
      const sessionID = currentSessionID() ?? ""
      return (
        uiSettings.modelPanel &&
        modelPanelState.open &&
        isAntigravityModel() &&
        modelPanelState.sessionID === sessionID
      )
    }
    const openModelPanel = () => {
      const current = context.ui.model.current()
      const models = modelPanelModels()
      const selected = models.find((model) => model.id === current?.modelID) ?? models[0]
      const variant = selected
        ? current?.providerID === "antigravity" &&
          current.modelID === selected.id &&
          current.variant &&
          selected.variants.includes(current.variant)
          ? current.variant
          : defaultVariantForModel(selected)
        : ""
      updateModelPanelState((draft) => {
        draft.open = true
        draft.sessionID = currentSessionID() ?? ""
        draft.cursorModel = selected?.id ?? ""
        draft.cursorVariant = variant
      })
      void loadModelCatalog()
    }
    const toggleModelPanel = () => {
      if (modelPanelState.open) closeModelPanel()
      else openModelPanel()
    }
    const closeModelPanel = () => {
      if (modelPanelState.open) {
        updateModelPanelState((draft) => {
          draft.open = false
        })
      }
    }
    const moveModelPanelCursor = (delta: 1 | -1) => {
      const models = modelPanelModels()
      if (models.length === 0) return
      let index = models.findIndex((model) => model.id === modelPanelState.cursorModel)
      if (index < 0) index = 0
      const next = models[(index + delta + models.length) % models.length]!
      const current = context.ui.model.current()
      const variant =
        current?.providerID === "antigravity" &&
        current.modelID === next.id &&
        current.variant &&
        next.variants.includes(current.variant)
          ? current.variant
          : defaultVariantForModel(next)
      updateModelPanelState((draft) => {
        draft.cursorModel = next.id
        draft.cursorVariant = variant
      })
    }
    const moveModelPanelVariant = (delta: 1 | -1) => {
      const model = modelPanelModels().find((entry) => entry.id === modelPanelState.cursorModel)
      if (!model || model.variants.length === 0) return
      let index = model.variants.indexOf(modelPanelState.cursorVariant)
      if (index < 0) index = 0
      const next = model.variants[(index + delta + model.variants.length) % model.variants.length]!
      updateModelPanelState((draft) => {
        draft.cursorVariant = next
      })
    }
    const applyModelPanelCursor = () => {
      if (!modelPanelState.cursorModel) return
      void chooseModel(modelPanelState.cursorModel, modelPanelState.cursorVariant || undefined)
    }
    const chooseModel = async (modelID: string, variant?: string) => {
      try {
        const client = context.client as any
        const sessionID = currentSessionID()
        if (sessionID && typeof client?.session?.switchModel === "function") {
          await client.session.switchModel({
            sessionID,
            model: { id: modelID, providerID: "antigravity", ...(variant ? { variant } : {}) },
          })
          closeModelPanel()
          return
        }
        const current = context.ui.model.current()
        if (current?.providerID === "antigravity" && current.modelID === modelID) {
          const ok = context.ui.model.variant.set(variant)
          if (ok) {
            closeModelPanel()
            return
          }
        }
        context.ui.toast.show({
          title: "Antigravity",
          message: "Open a session to switch Antigravity models from the panel (or pick the current model to change its variant).",
          variant: "warning",
          duration: 7000,
        })
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Could not switch model: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }
    // OpenCode's prompt metadata row (agent · model · provider · variant) has
    // no plugin slot, so clicking the Antigravity model name is wired by
    // locating its text renderable in the live OpenTUI tree. The patch only
    // reacts while an Antigravity model is active and the picker is enabled.
    const patchedModelLabels = new Map<any, (event: any) => void>()
    let activeModelLabelNode: any
    const modelLabelMatches = (label: string, name: string): boolean => {
      const normalizedName = name.replace(/\s+/g, " ").trim()
      if (!normalizedName || !label) return false
      if (label === normalizedName) return true
      if (label.endsWith("…") || label.endsWith("...")) {
        const stem = label.replace(/(?:…|\.{3})$/, "").replace(/[\s·-]+$/g, "").trim()
        return stem.length >= 4 && normalizedName.toLowerCase().startsWith(stem.toLowerCase())
      }
      return label.length >= 4 && normalizedName.toLowerCase().startsWith(label.toLowerCase()) && label.length < normalizedName.length && /[\s·-]$/.test(label)
    }
    const promptModelNames = (): string[] => {
      const current = context.ui.model.current()
      if (!current || current.providerID !== "antigravity") return []
      const names = new Set<string>()
      try {
        const models = (context.data as any)?.location?.model?.list?.(context.location) ?? []
        const info = Array.isArray(models)
          ? models.find((entry: any) => entry?.id === current.modelID && entry?.providerID === "antigravity") ??
            models.find((entry: any) => entry?.id === current.modelID)
          : undefined
        if (typeof info?.name === "string" && info.name.trim()) names.add(info.name.trim())
      } catch {}
      const fromPanel = modelPanelModels().find((model) => model.id === current.modelID)
      if (fromPanel?.name) names.add(fromPanel.name)
      names.add(current.modelID)
      return [...names]
    }
    const patchPromptModelClick = () => {
      try {
        if (!uiSettings.modelPanel) return
        const names = promptModelNames()
        if (names.length === 0) return
        const previous = activeModelLabelNode
        if (
          previous &&
          !previous._isDestroyed &&
          typeof previous.plainText === "string" &&
          names.some((name) => modelLabelMatches(previous.plainText.replace(/\s+/g, " ").trim(), name)) &&
          patchedModelLabels.has(previous)
        ) {
          return
        }
        activeModelLabelNode = undefined
        const renderer = context.renderer as any
        const root = renderer?.root
        if (!root || typeof root.getChildren !== "function") return
        const height = Number(renderer?.height ?? 0)
        const minY = height > 0 ? height * 0.45 : 0
        const stack: any[] = [root]
        const visited = new Set<any>()
        let best: { node: any; y: number } | undefined
        while (stack.length > 0) {
          const node = stack.pop()
          if (!node || visited.has(node)) continue
          visited.add(node)
          try {
            const children = typeof node.getChildren === "function" ? node.getChildren() : undefined
            if (Array.isArray(children)) {
              for (const child of children) stack.push(child)
            }
          } catch {}
          if (typeof node.plainText !== "string") continue
          const text = node.plainText.replace(/\s+/g, " ").trim()
          if (!text || !names.some((name) => modelLabelMatches(text, name))) continue
          const y = Number(node.screenY ?? node.y ?? 0)
          if (height > 0 && y < minY) continue
          if (!best || y > best.y) best = { node, y }
        }
        if (!best) return
        activeModelLabelNode = best.node
        const targets = [best.node, best.node.parent].filter(Boolean)
        for (const target of targets) {
          if (patchedModelLabels.has(target)) continue
          const handler = (event: any) => {
            if (!uiSettings.modelPanel || !isAntigravityModel()) return
            event?.preventDefault?.()
            event?.stopPropagation?.()
            toggleModelPanel()
          }
          try {
            target.onMouseUp = handler
            patchedModelLabels.set(target, handler)
          } catch {}
        }
      } catch {}
    }
    const unpatchPromptModelClick = () => {
      activeModelLabelNode = undefined
      for (const [target, handler] of [...patchedModelLabels.entries()]) {
        try {
          if (target?._mouseListeners?.up === handler) target.onMouseUp = undefined
        } catch {}
        patchedModelLabels.delete(target)
      }
    }
    // Dedicated Antigravity page/tab for long content (logs, release notes,
    // usage, help). It hosts an OpenTUI scrollbox so content can be scrolled
    // with the keyboard or mouse wheel instead of overflowing a dialog.
    const [pageState, updatePageState] = context.storage.memory<{
      kind: string
      title: string
      subtitle: string
      body: string
      footer: string
      revision: number
    }>("antigravity-page", {
      initial: {
        kind: "welcome",
        title: "Antigravity",
        subtitle: "ATool",
        body: "Run /atool-update to open the update center, or /atool-update log, /atool-update notes, /atool-usage and /atool-stats to view scrollable content here.",
        footer: "Esc to go back",
        revision: 0,
      },
    })
    let pageReturnRoute: { type: "home" } | { type: "session"; sessionID: string } = { type: "home" }
    const isAntigravityPageOpen = () => {
      try {
        const route: any = context.ui.router.current()
        return route?.type === "plugin" && route.name === "antigravity"
      } catch {
        return false
      }
    }
    const closeAntigravityPage = () => {
      try {
        const target = pageReturnRoute?.type === "session" ? pageReturnRoute : { type: "home" as const }
        context.ui.router.navigate(target)
      } catch {}
    }
    const openAntigravityPage = (view: {
      readonly kind: string
      readonly title: string
      readonly subtitle?: string
      readonly body: string
      readonly footer?: string
    }) => {
      try {
        const currentRoute: any = context.ui.router.current()
        if (currentRoute && !(currentRoute.type === "plugin" && currentRoute.name === "antigravity")) {
          pageReturnRoute =
            currentRoute.type === "session" && currentRoute.sessionID
              ? { type: "session", sessionID: String(currentRoute.sessionID) }
              : { type: "home" }
        }
      } catch {}
      updatePageState((draft) => {
        draft.kind = view.kind
        draft.title = view.title
        draft.subtitle = view.subtitle ?? ""
        draft.body = view.body
        draft.footer = view.footer ?? "↑/↓ PgUp/PgDn or mouse wheel to scroll · Esc to go back"
        draft.revision += 1
      })
      try {
        context.ui.router.navigate({
          type: "plugin",
          name: "antigravity",
          data: { kind: view.kind, revision: pageState.revision },
        })
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Could not open the Antigravity page: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }
    // Page palette: use the theme's neutral text colors instead of blue/cyan.
    const themeText = (context.theme as any)?.text ?? {}
    const pickThemeColor = (value: any): string | undefined => {
      if (typeof value === "string") return value
      if (value && typeof value.base === "string") return value.base
      return undefined
    }
    const pageTextColor =
      pickThemeColor(themeText.base) ??
      pickThemeColor(themeText.default) ??
      pickThemeColor(themeText.feedback?.info) ??
      "#d0d0d0"
    const pageMutedColor =
      pickThemeColor(themeText.muted) ?? pickThemeColor(themeText.faint) ?? pageTextColor
    const handlePageKeyDown = (key: any): boolean => {
      if (key?.name === "escape" || key?.name === "esc") {
        key.preventDefault?.()
        key.stopPropagation?.()
        closeAntigravityPage()
        return true
      }
      return false
    }
    // Non-tab summary dialog with Short / Normal / Long levels and a
    // "More info" button that opens the full Antigravity page/tab on demand.
    type SummaryLevel = "short" | "normal" | "long"
    const [summaryState, updateSummaryState] = context.storage.memory<{
      open: boolean
      kind: string
      title: string
      subtitle: string
      level: SummaryLevel
      shortBody: string
      normalBody: string
      longBody: string
      pageBody: string
      pageFooter: string
      footer: string
      revision: number
    }>("antigravity-summary", {
      initial: {
        open: false,
        kind: "",
        title: "",
        subtitle: "",
        level: "normal",
        shortBody: "",
        normalBody: "",
        longBody: "",
        pageBody: "",
        pageFooter: "",
        footer: "",
        revision: 0,
      },
    })
    const buildSummaryBodies = (
      full: string,
      options: {
        readonly tail?: boolean
        readonly shortLines?: number
        readonly normalLines?: number
        readonly shortChars?: number
        readonly normalChars?: number
        readonly longChars?: number
      } = {},
    ) => {
      const text = String(full ?? "")
      const lines = text.split(/\r?\n/)
      const take = (count: number, chars: number) => {
        const selected = options.tail ? lines.slice(-count) : lines.slice(0, count)
        const limitedByLines = selected.length < lines.length
        const joined = selected.join("\n")
        const clipped = truncateText(joined, chars)
        if (!limitedByLines && clipped === joined.trim()) return joined
        const marker = options.tail
          ? `… (last ${selected.length} of ${lines.length} lines)`
          : `… (${selected.length} of ${lines.length} lines)`
        return options.tail ? `${marker}\n${clipped}` : `${clipped}\n${marker}`
      }
      return {
        shortBody: take(options.shortLines ?? 8, options.shortChars ?? 600),
        normalBody: take(options.normalLines ?? 24, options.normalChars ?? 1800),
        longBody: truncateText(text, options.longChars ?? 64000),
      }
    }
    const summaryDisplayBody = (): string => {
      if (summaryState.level === "short") return summaryState.shortBody
      if (summaryState.level === "long") return summaryState.longBody
      return summaryState.normalBody
    }
    const summaryLevelLabel = (): string => {
      if (summaryState.level === "short") return "Short"
      if (summaryState.level === "long") return "Long"
      return "Normal"
    }
    const setSummaryLevel = (level: SummaryLevel) => {
      updateSummaryState((draft) => {
        draft.level = level
      })
    }
    const closeSummaryDialog = () => {
      try {
        context.ui.dialog.clear()
      } catch {}
      if (summaryState.open) {
        updateSummaryState((draft) => {
          draft.open = false
        })
      }
    }
    const openSummaryMoreInfo = () => {
      const kind = summaryState.kind
      const title = summaryState.title
      const subtitle = summaryState.subtitle
      const body = summaryState.pageBody
      const footer = summaryState.pageFooter
      closeSummaryDialog()
      openAntigravityPage({ kind, title, subtitle, body, footer })
    }
    const handleSummaryKeyDown = (key: any): boolean => {
      const name = String(key?.name ?? "").toLowerCase()
      if (name === "escape" || name === "esc") {
        key.preventDefault?.()
        key.stopPropagation?.()
        closeSummaryDialog()
        return true
      }
      if (name === "1" || name === "s") {
        key.preventDefault?.()
        setSummaryLevel("short")
        return true
      }
      if (name === "2" || name === "n") {
        key.preventDefault?.()
        setSummaryLevel("normal")
        return true
      }
      if (name === "3" || name === "l") {
        key.preventDefault?.()
        setSummaryLevel("long")
        return true
      }
      if (name === "m" || name === "i") {
        key.preventDefault?.()
        openSummaryMoreInfo()
        return true
      }
      return false
    }
    function renderStyledBody(text: string) {
      const lines = String(text || "No content.").split(/\r?\n/)
      return lines.map((line) => {
        const trimmed = line.trimStart()
        const indent = line.length - trimmed.length
        const isUnderline = /^[─━=\-_]{3,}$/.test(trimmed)
        const isHeading =
          !isUnderline &&
          indent === 0 &&
          trimmed.length > 0 &&
          trimmed.length <= 90 &&
          !/[0-9$%]/.test(trimmed) &&
          !/^[\[{(]/.test(trimmed) &&
          !trimmed.startsWith("•") &&
          !trimmed.startsWith("│")
        return (
          <text wrapMode="word" fg={isUnderline ? pageMutedColor : pageTextColor}>
            {isHeading ? <b>{line}</b> : isUnderline ? line : line || " "}
          </text>
        )
      })
    }
    function renderSummaryDialog() {
      const pressShort = (event: any) => {
        event?.stopPropagation?.()
        setSummaryLevel("short")
      }
      const pressNormal = (event: any) => {
        event?.stopPropagation?.()
        setSummaryLevel("normal")
      }
      const pressLong = (event: any) => {
        event?.stopPropagation?.()
        setSummaryLevel("long")
      }
      const pressMore = (event: any) => {
        event?.stopPropagation?.()
        openSummaryMoreInfo()
      }
      const pressClose = (event: any) => {
        event?.stopPropagation?.()
        closeSummaryDialog()
      }
      return (
        <box
          flexDirection="column"
          width="100%"
          height="100%"
          padding={1}
          onKeyDown={handleSummaryKeyDown}
        >
          <box
            flexDirection="row"
            justifyContent="space-between"
            alignItems="flex-start"
            flexShrink={0}
            paddingLeft={1}
            paddingRight={1}
          >
            <box flexDirection="column" flexShrink={1}>
              <text fg={pageTextColor} wrapMode="word">
                <b>{summaryState.title || "Antigravity"}</b>
              </text>
              {summaryState.subtitle ? (
                <text fg={pageMutedColor} wrapMode="word">
                  {summaryState.subtitle}
                </text>
              ) : null}
            </box>
            <box
              border={true}
              borderStyle="rounded"
              borderColor={pageMutedColor}
              paddingLeft={1}
              paddingRight={1}
              flexShrink={0}
            >
              <text fg={pageMutedColor}>{summaryLevelLabel()}</text>
            </box>
          </box>
          <box
            flexDirection="column"
            flexGrow={1}
            marginTop={1}
            border={["top"]}
            borderColor={pageMutedColor}
            paddingTop={1}
          >
            <scrollbox
              flexGrow={1}
              width="100%"
              height="100%"
              scrollY={true}
              scrollX={false}
              focused={true}
              stickyScroll={false}
              onKeyDown={handleSummaryKeyDown}
            >
              <box flexDirection="column">{renderStyledBody(summaryDisplayBody())}</box>
            </scrollbox>
          </box>
          <box
            flexDirection="row"
            gap={1}
            marginTop={1}
            flexShrink={0}
            justifyContent="space-between"
            paddingLeft={1}
            paddingRight={1}
          >
            <box flexDirection="row" gap={1}>
              <box
                border={true}
                borderStyle="rounded"
                borderColor={summaryState.level === "short" ? pageTextColor : pageMutedColor}
                paddingLeft={1}
                paddingRight={1}
                onMouseUp={pressShort}
              >
                <text
                  fg={summaryState.level === "short" ? pageTextColor : pageMutedColor}
                  onMouseUp={pressShort}
                >
                  Short 1
                </text>
              </box>
              <box
                border={true}
                borderStyle="rounded"
                borderColor={summaryState.level === "normal" ? pageTextColor : pageMutedColor}
                paddingLeft={1}
                paddingRight={1}
                onMouseUp={pressNormal}
              >
                <text
                  fg={summaryState.level === "normal" ? pageTextColor : pageMutedColor}
                  onMouseUp={pressNormal}
                >
                  Normal 2
                </text>
              </box>
              <box
                border={true}
                borderStyle="rounded"
                borderColor={summaryState.level === "long" ? pageTextColor : pageMutedColor}
                paddingLeft={1}
                paddingRight={1}
                onMouseUp={pressLong}
              >
                <text
                  fg={summaryState.level === "long" ? pageTextColor : pageMutedColor}
                  onMouseUp={pressLong}
                >
                  Long 3
                </text>
              </box>
            </box>
            <box flexDirection="row" gap={1}>
              <box
                border={true}
                borderStyle="rounded"
                borderColor={pageTextColor}
                paddingLeft={1}
                paddingRight={1}
                onMouseUp={pressMore}
              >
                <text fg={pageTextColor} onMouseUp={pressMore}>
                  More info
                </text>
              </box>
              <box
                border={true}
                borderStyle="rounded"
                borderColor={pageMutedColor}
                paddingLeft={1}
                paddingRight={1}
                onMouseUp={pressClose}
              >
                <text fg={pageMutedColor} onMouseUp={pressClose}>
                  Close
                </text>
              </box>
            </box>
          </box>
          <text fg={pageMutedColor} wrapMode="word" marginTop={1} flexShrink={0} paddingLeft={1} paddingRight={1}>
            {summaryState.footer || "1 Short · 2 Normal · 3 Long · M More info · Esc Close"}
          </text>
        </box>
      )
    }
    const openSummaryDialog = (view: {
      readonly kind: string
      readonly title: string
      readonly subtitle?: string
      readonly full: string
      readonly summaryOptions?: {
        readonly tail?: boolean
        readonly shortLines?: number
        readonly normalLines?: number
        readonly shortChars?: number
        readonly normalChars?: number
        readonly longChars?: number
      }
      readonly footer?: string
      readonly pageFooter?: string
    }) => {
      const bodies = buildSummaryBodies(view.full, view.summaryOptions)
      updateSummaryState((draft) => {
        draft.open = true
        draft.kind = view.kind
        draft.title = view.title
        draft.subtitle = view.subtitle ?? ""
        draft.level = "normal"
        draft.shortBody = bodies.shortBody
        draft.normalBody = bodies.normalBody
        draft.longBody = bodies.longBody
        draft.pageBody = view.full
        draft.pageFooter = view.pageFooter ?? "↑/↓ PgUp/PgDn or mouse wheel to scroll · Esc to go back"
        draft.footer = view.footer ?? "1 Short · 2 Normal · 3 Long · M More info · Esc Close"
        draft.revision += 1
      })
      try {
        context.ui.dialog.show(
          () => renderSummaryDialog(),
          () => {
            if (summaryState.open) {
              updateSummaryState((draft) => {
                draft.open = false
              })
            }
          },
        )
        presentDialog("xlarge")
      } catch (error) {
        openAntigravityPage({
          kind: view.kind,
          title: view.title,
          ...(view.subtitle ? { subtitle: view.subtitle } : {}),
          body: view.full,
          ...(view.pageFooter ? { footer: view.pageFooter } : {}),
        })
      }
    }
    // Rich welcome intro (shown once ever, and on demand with /atool-intro): a
    // banner-style hero at the top plus "What is ATool?", the architecture flow,
    // feature cards, commands, requirements and the GitHub star shortcut. It is
    // a standalone TUI surface and does not hook into OpenCode highlights or
    // /atool-update.
    const [introState, updateIntroState] = context.storage.memory<{ open: boolean; agyVersion?: string }>(
      "antigravity-intro",
      {
        initial: { open: false },
      },
    )
    const introTheme = context.theme as any
    const introTextColor = introTheme?.text?.base ?? "#ffffff"
    const introMutedColor = introTheme?.text?.muted ?? "#808080"
    const introSecondaryColor = introTheme?.hue?.neutral?.[200] ?? introTheme?.text?.muted ?? "#b0b0b0"
    const introCardColor = introTheme?.background?.raised?.high ?? "#202020"
    const introButtonBackground = introTheme?.background?.action?.primary?.focused ?? "#23344b"
    const introButtonText = introTheme?.text?.action?.primary?.focused ?? "#ffffff"
    const introAccentColor = context.themeMode === "light" ? "#0284c7" : "#7dd3fc"
    let introScrollRef: any
    const introScrollHeight = () => {
      const rawHeight = Number((context.renderer as any)?.height ?? 0)
      const rows = Number.isFinite(rawHeight) && rawHeight > 0 ? rawHeight : 36
      return Math.max(8, Math.min(52, rows - 7))
    }
    const introPageSize = () => Math.max(4, introScrollHeight() - 2)
    const scrollIntroBy = (delta: number) => {
      try {
        introScrollRef?.scrollBy?.(delta)
      } catch {}
    }
    const scrollIntroTo = (position: number) => {
      try {
        introScrollRef?.scrollTo?.(position)
      } catch {}
    }
    const closeIntroDialog = () => {
      try {
        context.ui.dialog.clear()
      } catch {}
      introScrollRef = undefined
      if (introState.open) {
        updateIntroState((draft) => {
          draft.open = false
        })
      }
    }
    const openStar = async () => {
      try {
        const client = context.client as any
        const result = await client.rpc(AntigravityRpc).openRepository({})
        const url = String(result?.url || "https://github.com/jx-0-rx/ATool")
        context.ui.toast.show({
          title: "ATool",
          message: result?.opened ? `Opening GitHub to star ATool: ${url}` : `Star ATool on GitHub: ${url}`,
          variant: result?.opened ? "success" : "info",
        })
      } catch {
        try {
          context.ui.toast.show({ title: "ATool", message: "Star ATool on GitHub: https://github.com/jx-0-rx/ATool", variant: "info" })
        } catch {}
      }
    }
    const handleIntroKeyDown = (key: any): boolean => {
      const name = String(key?.name ?? "").toLowerCase()
      if (name === "s") {
        key.preventDefault?.()
        key.stopPropagation?.()
        void openStar()
        return true
      }
      if (name === "escape" || name === "esc" || name === "return" || name === "enter") {
        key.preventDefault?.()
        key.stopPropagation?.()
        closeIntroDialog()
        return true
      }
      return false
    }
    function renderIntroDialog() {
      const pressClose = (event: any) => {
        event?.stopPropagation?.()
        closeIntroDialog()
      }
      const pressStar = (event: any) => {
        event?.stopPropagation?.()
        void openStar()
      }
      const hero = ATOOL_INTRO_HERO
      const renderCode = (text: string) =>
        text.split("`").map((part, index) =>
          index % 2 === 1 ? <span style={{ fg: introTextColor }}>{part}</span> : part,
        )
      return (
        <box flexDirection="column" width="100%" onKeyDown={handleIntroKeyDown}>
          {/* Header */}
          <box
            flexDirection="row"
            justifyContent="space-between"
            alignItems="center"
            paddingLeft={2}
            paddingRight={2}
            flexShrink={0}
          >
            <text fg={introTextColor}>
              <b>Welcome to ATool</b>
            </text>
            <text fg={introMutedColor} onMouseUp={pressClose}>
              esc
            </text>
          </box>
          <box height={1} flexShrink={0} />

          {/* Scrollable intro content: hero at the top, features below */}
          <scrollbox
            ref={(element: any) => {
              introScrollRef = element
            }}
            width="100%"
            height={introScrollHeight()}
            scrollY={true}
            scrollX={false}
            stickyScroll={false}
            flexShrink={0}
          >
            <box flexDirection="column" width="100%" flexShrink={0}>
              {/* Banner-style hero */}
              <box
                flexDirection="column"
                width="100%"
                backgroundColor={hero.bg}
                paddingLeft={2}
                paddingRight={2}
                paddingTop={1}
                paddingBottom={1}
                gap={1}
                flexShrink={0}
              >
                <box flexDirection="row" justifyContent="space-between" alignItems="center" flexShrink={0}>
                  <box backgroundColor={hero.pillBg} paddingLeft={1} paddingRight={1} flexShrink={1}>
                    <text fg={hero.accent} wrapMode="none">
                      <b>{hero.badge}</b>
                      <span style={{ fg: hero.sub }}>{hero.badgeTail}</span>
                    </text>
                  </box>
                  <text fg={hero.muted}>{`v${currentVersionLabel()}`}</text>
                </box>
                <box flexDirection="row" flexWrap="wrap" alignItems="center" gap={2} flexShrink={0}>
                  <box flexDirection="column" flexShrink={0}>
                    {hero.ascii.map((row, rowIndex) => (
                      <text key={rowIndex}>
                        {row.map((part, index) => (
                          <span style={{ fg: hero.asciiColors[index] }}>{part}</span>
                        ))}
                      </text>
                    ))}
                  </box>
                  <box
                    flexDirection="column"
                    flexGrow={1}
                    flexBasis={44}
                    backgroundColor={hero.panelBg}
                    paddingLeft={1}
                    paddingRight={1}
                    paddingTop={1}
                    paddingBottom={1}
                    flexShrink={0}
                  >
                    <text fg={hero.accent}>
                      <b>MODELS FROM YOUR PLAN</b>
                    </text>
                    <box height={1} flexShrink={0} />
                    <box flexDirection="row" gap={1} flexShrink={0}>
                      {hero.providers.slice(0, 2).map((provider) => (
                        <box
                          key={provider.name}
                          flexDirection="row"
                          gap={1}
                          flexGrow={1}
                          flexBasis={0}
                          backgroundColor={hero.tileBg}
                          paddingLeft={1}
                          paddingRight={1}
                        >
                          <text fg={provider.color}>{provider.glyph}</text>
                          <text fg={hero.text}>{provider.name}</text>
                        </box>
                      ))}
                    </box>
                    <box flexDirection="row" gap={1} flexShrink={0}>
                      {hero.providers.slice(2).map((provider) => (
                        <box
                          key={provider.name}
                          flexDirection="row"
                          gap={1}
                          flexGrow={1}
                          flexBasis={0}
                          backgroundColor={hero.tileBg}
                          paddingLeft={1}
                          paddingRight={1}
                        >
                          <text fg={provider.color}>{provider.glyph}</text>
                          <text fg={hero.text}>{provider.name}</text>
                        </box>
                      ))}
                    </box>
                    <box height={1} flexShrink={0} />
                    <text fg={hero.muted} wrapMode="word">
                      One hub: shared models and conversations
                    </text>
                  </box>
                </box>
                <text fg={hero.sub} wrapMode="word">
                  <b>{hero.tagline}</b>
                </text>
                <box flexDirection="row" flexWrap="wrap" gap={1} flexShrink={0}>
                  {hero.pills.map((pill) => (
                    <box key={pill} backgroundColor={hero.pillBg} paddingLeft={1} paddingRight={1} flexShrink={0}>
                      <text fg={hero.sub}>{pill}</text>
                    </box>
                  ))}
                </box>
              </box>

              {/* Information sections */}
              <box
                flexDirection="column"
                paddingLeft={2}
                paddingRight={2}
                paddingTop={1}
                paddingBottom={1}
                gap={1}
                flexShrink={0}
              >
                {/* What is ATool? */}
                <box flexDirection="column" flexShrink={0}>
                  <text fg={introAccentColor}>
                    <b>WHAT IS ATOOL?</b>
                  </text>
                  <text fg={introSecondaryColor} wrapMode="word">
                    ATool is the local hub for <span style={{ fg: introTextColor }}>OpenCode</span>, Google Antigravity,{" "}
                    <span style={{ fg: introTextColor }}>Claude Code</span> and <span style={{ fg: introTextColor }}>Codex</span>. They share
                    models and conversations while each app keeps its own harness, tools and permissions. Node.js 18+ is the only hard
                    requirement; <span style={{ fg: introTextColor }}>agy</span> is optional.
                  </text>
                </box>

                {/* How it fits together */}
                <box flexDirection="column" gap={1} flexShrink={0}>
                  <text fg={introAccentColor}>
                    <b>HOW IT FITS TOGETHER</b>
                  </text>
                  <box flexDirection="row" alignItems="center" gap={1} flexShrink={0}>
                    <box
                      flexDirection="column"
                      flexGrow={1}
                      flexBasis={0}
                      border={true}
                      borderStyle="rounded"
                      borderColor={introMutedColor}
                      paddingLeft={1}
                      paddingRight={1}
                    >
                      <text fg={introTextColor}>
                        <b>OpenCode + apps</b>
                      </text>
                      <text fg={introMutedColor}>Claude - Codex - Antigravity</text>
                    </box>
                    <text fg={introAccentColor}>
                      <b>→</b>
                    </text>
                    <box
                      flexDirection="column"
                      flexGrow={1}
                      flexBasis={0}
                      border={true}
                      borderStyle="rounded"
                      borderColor={introAccentColor}
                      paddingLeft={1}
                      paddingRight={1}
                    >
                      <text fg={introTextColor}>
                        <b>ATool</b>
                      </text>
                      <text fg={introSecondaryColor}>models - chats - /use</text>
                    </box>
                    <text fg={introAccentColor}>
                      <b>→</b>
                    </text>
                    <box
                      flexDirection="column"
                      flexGrow={1}
                      flexBasis={0}
                      border={true}
                      borderStyle="rounded"
                      borderColor={introMutedColor}
                      paddingLeft={1}
                      paddingRight={1}
                    >
                      <text fg={introTextColor}>
                        <b>GitHub Releases</b>
                      </text>
                      <text fg={introMutedColor}>setup - updates - rollback</text>
                    </box>
                  </box>
                  <text fg={introSecondaryColor} wrapMode="word">
                    <span style={{ fg: introTextColor }}>Direct (opt-in):</span> OpenCode runs the turn through ATool.{" "}
                    <span style={{ fg: introTextColor }}>ACP (default):</span>{" "}
                    <span style={{ fg: introTextColor }}>agy acp</span> runs its own agent loop.{" "}
                    <span style={{ fg: introTextColor }}>/use</span> lets OpenCode or Antigravity models answer in Claude and Antigravity chat.
                  </text>
                </box>

                {/* What you get */}
                <box flexDirection="column" gap={1} flexShrink={0}>
                  <text fg={introAccentColor}>
                    <b>WHAT YOU GET</b>
                  </text>
                  <box flexDirection="row" flexWrap="wrap" gap={1} flexShrink={0}>
                    {ATOOL_INTRO_FEATURES.map((item) => (
                      <box
                        key={item.title}
                        flexDirection="column"
                        flexGrow={1}
                        flexBasis={34}
                        backgroundColor={introCardColor}
                        paddingLeft={1}
                        paddingRight={1}
                        paddingTop={1}
                        paddingBottom={1}
                        flexShrink={0}
                      >
                        <box flexDirection="row" gap={1} flexShrink={0}>
                          <text fg={introAccentColor}>
                            <b>{item.glyph}</b>
                          </text>
                          <text fg={introTextColor} wrapMode="word">
                            <b>{item.title}</b>
                          </text>
                        </box>
                        <text fg={introSecondaryColor} wrapMode="word">
                          {renderCode(item.body)}
                        </text>
                      </box>
                    ))}
                  </box>
                </box>

                {/* Commands */}
                <box flexDirection="column" gap={1} flexShrink={0}>
                  <text fg={introAccentColor}>
                    <b>COMMANDS</b>
                  </text>
                  <box flexDirection="row" flexWrap="wrap" gap={1} flexShrink={0}>
                    {ATOOL_INTRO_COMMANDS.map((command) => (
                      <box key={command} backgroundColor={introCardColor} paddingLeft={1} paddingRight={1} flexShrink={0}>
                        <text fg={introTextColor}>{command}</text>
                      </box>
                    ))}
                  </box>
                </box>

                {/* Requirements and disclaimer */}
                <box flexDirection="column" flexShrink={0}>
                  <text fg={introSecondaryColor} wrapMode="word">
                    Node.js 18+ - {introState.agyVersion ? `agy ${introState.agyVersion} (optional)` : "agy optional"} - Windows - Linux - macOS
                    - OpenCode - Antigravity - Claude - Codex
                  </text>
                  <text fg={introMutedColor} wrapMode="word">
                    Unofficial community project · MIT · Not affiliated with Google or OpenCode
                  </text>
                </box>
              </box>
            </box>
          </scrollbox>
          <box height={1} flexShrink={0} />

          {/* Footer */}
          <box
            flexDirection="row"
            justifyContent="space-between"
            alignItems="center"
            paddingLeft={2}
            paddingRight={2}
            paddingBottom={1}
            flexShrink={0}
          >
            <text wrapMode="none">
              <span style={{ fg: introTextColor }}>↑/↓</span>
              <span style={{ fg: introMutedColor }}> scroll</span>
              <span style={{ fg: introMutedColor }}>  ·</span>
              <span style={{ fg: introTextColor }}> enter</span>
              <span style={{ fg: introMutedColor }}> start</span>
              <span style={{ fg: introMutedColor }}>  ·</span>
              <span style={{ fg: introTextColor }}> s</span>
              <span style={{ fg: introMutedColor }}> star</span>
              <span style={{ fg: introMutedColor }}>  -</span>
              <span style={{ fg: introTextColor }}> esc</span>
              <span style={{ fg: introMutedColor }}> close</span>
            </text>
            <box flexDirection="row" gap={1} flexShrink={0}>
              <box
                backgroundColor={introButtonBackground}
                paddingLeft={2}
                paddingRight={2}
                flexShrink={0}
                onMouseUp={pressStar}
              >
                <text fg={introButtonText} onMouseUp={pressStar}>
                  ★ Star ATool
                </text>
              </box>
              <box
                backgroundColor={introButtonBackground}
                paddingLeft={2}
                paddingRight={2}
                flexShrink={0}
                onMouseUp={pressClose}
              >
                <text fg={introButtonText} onMouseUp={pressClose}>
                  start
                </text>
              </box>
            </box>
          </box>
        </box>
      )
    }
    const openIntroDialog = () => {
      try {
        markIntroShown(currentVersionLabel())
      } catch {}
      presentDialog("xlarge")
      updateIntroState((draft) => {
        draft.open = true
      })
      try {
        context.ui.dialog.show(
          () => renderIntroDialog(),
          () => {
            introScrollRef = undefined
            if (introState.open) {
              updateIntroState((draft) => {
                draft.open = false
              })
            }
          },
        )
        presentDialog("xlarge")
      } catch (error) {
        if (introState.open) {
          updateIntroState((draft) => {
            draft.open = false
          })
        }
        context.ui.toast.show({
          title: "Antigravity",
          message: `Could not open the welcome card: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }

    const readIntroAgyVersion = async (): Promise<string | undefined> => {
      try {
        const client = context.client as any
        const request = Promise.resolve(client.rpc(AntigravityRpc).status({})).then((status: any) => {
          const version = typeof status?.agyVersion === "string" ? status.agyVersion.trim() : ""
          return version || undefined
        })
        const timeout = new Promise<undefined>((resolve) => {
          const timer = setTimeout(() => resolve(undefined), 2500)
          timer.unref?.()
        })
        const result = await Promise.race([request, timeout])
        return typeof result === "string" && result.trim() ? result.trim() : undefined
      } catch {
        return undefined
      }
    }

    const openIntroWithStatus = () => {
      void readIntroAgyVersion()
        .then((agyVersion) => {
          try {
            updateIntroState((draft) => {
              draft.agyVersion = agyVersion
            })
          } catch {}
          openIntroDialog()
        })
        .catch(() => {
          openIntroDialog()
        })
    }

    // The intro is shown automatically once ever (the marker survives
    // reinstalls, updates and uninstalls). /atool-intro opens it on demand.
    const maybeShowInstallIntro = () => {
      try {
        const version = currentVersionLabel()
        if (!shouldShowIntro(version)) return
        openIntroWithStatus()
      } catch {}
    }

    const isAntigravityModel = () => {
      try {
        return context.ui.model.current()?.providerID === "antigravity"
      } catch {
        return false
      }
    }
    const canToggleFromTab = () => {
      if (!isAntigravityModel()) return false
      const mode = context.keymap.mode.current()
      if (mode !== "base" && mode !== "composer") return false
      const editor = (context.renderer as any)?.currentFocusedEditor
      return Boolean(editor)
    }

    const currentImportModel = () => {
      try {
        const model = context.ui.model.current()
        return model
          ? {
              id: model.modelID,
              providerID: model.providerID,
              ...(model.variant ? { variant: model.variant } : {}),
            }
          : undefined
      } catch {
        return undefined
      }
    }

    const currentDirectory = (): string | undefined => {
      try {
        const route = context.ui.router.current()
        if (route?.type === "session") {
          const current = context.data.session.get(route.sessionID) as any
          const directory = String(current?.location?.directory ?? "").trim()
          if (directory) return directory
        }
      } catch {}
      const directory = String(
        (context as any).location?.directory ?? context.data.location.default?.()?.directory ?? "",
      ).trim()
      return directory || undefined
    }

    const isSessionOpen = (sessionID: string): boolean => {
      try {
        const route = context.ui.router.current()
        if (route?.type === "session" && route.sessionID === sessionID) return true
      } catch {}
      try {
        const tabs = context.ui.tabs?.list?.() ?? []
        return tabs.some((tab) => tab.sessionID === sessionID)
      } catch {
        return false
      }
    }

    const startSyncWatcher = () => {
      syncWatcher?.stop()
      syncWatcher = undefined
      const state = readSessionSyncState()
      if (!state.enabled || state.stores.length === 0) return
      const client = context.client as any
      syncWatcher = new SessionSyncWatcher({
        getSessionStatus: (sessionID) => context.data.session.status(sessionID),
        getCurrentModel: currentImportModel,
        getLocationDirectory: currentDirectory,
        isSessionOpen,
        importSession: (payload) => client.experimental.session.import(payload),
        exportSession: (sessionID) => client.experimental.session.export({ sessionID }),
        deleteSession: (sessionID) => client.session.remove({ sessionID }),
        toast: (toast) => context.ui.toast.show(toast),
        log: (message, error) => console.error(`[antigravity] ${message}`, error ?? ""),
      })
      syncWatcher.start()
    }

    let updateCheckInFlight = false
    const notifyAvailableUpdate = async () => {
      if (updateCheckInFlight) return
      if (!tuiOptions.enabled) return
      if (process.env.ATOOL_DISABLE_UPDATE_CHECK === "1") return
      const notify = uiSettings.updateNotifications
      const autoDownload = uiSettings.autoDownloadUpdates
      if (!notify && !autoDownload) return
      updateCheckInFlight = true
      try {
        // Always refresh the release info at startup and on the recurring
        // check while the TUI stays open. A cached "up to date" result from an
        // earlier check used to hide releases published after it for up to 24
        // hours, so no toast or background download appeared even with
        // auto-download enabled. The cache is still kept for notification
        // deduplication (wasUpdateNotified/markUpdateNotified).
        const result = await checkForUpdateCached({ force: true })
        if (!result.updateAvailable) return
        const version = result.latestVersion
        if (!autoDownload) {
          if (!notify || wasUpdateNotified(version)) return
          markUpdateNotified(version)
          context.ui.toast.show({
            title: "Antigravity",
            message: `ATool v${version} is available (current v${result.currentVersion}). Run /atool-update to download and install.`,
            variant: "info",
            duration: 8000,
          })
          return
        }
        const client = context.client as any
        let downloaded: any
        try {
          // The TUI plugin can start before the background server plugin has
          // finished loading its RPC namespace. Retry briefly instead of
          // silently losing the automatic download on a cold start.
          let lastError: unknown
          for (let attempt = 1; attempt <= 5; attempt += 1) {
            try {
              downloaded = await client.rpc(AntigravityRpc).downloadUpdate({})
              lastError = undefined
              break
            } catch (error) {
              lastError = error
              if (attempt >= 5) break
              await new Promise((resolve) => setTimeout(resolve, 1500 * attempt))
            }
          }
          if (lastError !== undefined) throw lastError
        } catch (error) {
          if (!notify || wasUpdateNotified(version)) return
          markUpdateNotified(version)
          context.ui.toast.show({
            title: "Antigravity",
            message: `ATool v${version} is available, but automatic download failed: ${
              error instanceof Error ? error.message : String(error)
            }. Run /atool-update to retry.`,
            variant: "warning",
            duration: 10000,
          })
          return
        }
        if (!downloaded?.downloaded) return
        if (notify && (!wasUpdateNotified(version) || downloaded.cached === false)) {
          markUpdateNotified(version)
          context.ui.toast.show({
            title: "Antigravity",
            message: downloaded.cached
              ? `ATool v${version} is already downloaded and verified (current v${result.currentVersion}). Run /atool-update to install.`
              : `ATool v${version} downloaded and verified automatically (current v${result.currentVersion}). Run /atool-update to install.`,
            variant: "success",
            duration: 10000,
          })
        }
      } catch {
      } finally {
        updateCheckInFlight = false
      }
    }

    const showUpdateHelp = async () => {
      openSummaryDialog({
        kind: "help",
        title: "ATool update help",
        subtitle: "/atool-update opens the centered update center; subcommands run actions directly",
        full: [
          "Usage: /atool-update [action]",
          "",
          "  (no action)   Open the update center (update, release notes, rollback, uninstall, logs, help)",
          "  check         Check GitHub for the latest release and show its notes without installing",
          "  download [tag] Download and verify the update archive now without installing it",
          "  install [tag] Install the latest release, or a specific tag (for example 0.4.0), without confirmation",
          "  notes [n|tag] Browse recent GitHub releases and read full release notes",
          "                (optional n = number of releases to list, or a version tag such as 0.4.1)",
          "  status        Show the installed version, rollback backup and log path",
          "  rollback      Restore the previous version: local backup first, otherwise an older GitHub release",
          "  uninstall     Remove ATool from OpenCode (config, cli.json and app files)",
          "  log           Open the scrollable ATool log summary (More info opens the full page)",
          "  openlog       Open the ATool log file with the default system app",
          "",
          "Updates, rollbacks, task plans and task handoffs are recorded in the ATool log.",
        ].join("\n"),
        summaryOptions: { shortLines: 6, normalLines: 26, shortChars: 500, normalChars: 1800, longChars: 4000 },
        footer: "1 Short · 2 Normal · 3 Long · M More info · Esc Close",
        pageFooter: "Esc to go back · /atool-update opens the update center · /atool-update openlog opens the log file",
      })
    }

    const showReleaseDetail = async (release: any, installed = currentVersionLabel()) => {
      const version = String(release?.version ?? release?.tag ?? "?")
      const date = formatReleaseDate(release?.publishedAt)
      const flags = [
        release?.prerelease ? "pre-release" : "",
        version === installed ? "installed" : "",
      ].filter(Boolean)
      const header = `ATool v${version}${date ? ` - ${date}` : ""}${flags.length ? ` [${flags.join(", ")}]` : ""}`
      const name = String(release?.name ?? "").trim()
      const extraName =
        name && name !== `ATool v${version}` && name !== `ATool ${String(release?.tag ?? "")}` ? name : ""
      const url = String(release?.url ?? "").trim()
      const notes = truncateText(formatReleaseNotes(String(release?.notes ?? "")), 4000)
      const bodyLines: string[] = []
      if (extraName) bodyLines.push(extraName)
      if (url) bodyLines.push(url)
      if (extraName || url) bodyLines.push("")
      bodyLines.push(notes || "No release notes were provided for this release.")
      let installHint = ""
      try {
        if (parseVersion(version) && compareVersions(version, installed) !== 0) {
          installHint = `Install this version with: /atool-update install ${version}`
          bodyLines.push("", installHint)
        }
      } catch {}
      openSummaryDialog({
        kind: "release",
        title: `ATool v${version} release notes`,
        subtitle: header,
        full: bodyLines.join("\n"),
        summaryOptions: { shortLines: 12, normalLines: 40, shortChars: 480, normalChars: 1600, longChars: 4000 },
        footer: "1 Short · 2 Normal · 3 Long · M More info · Esc Close",
        pageFooter: installHint
          ? `Esc to go back · /atool-update install ${version} to install · /atool-update notes to browse`
          : "Esc to go back · /atool-update notes to browse GitHub releases",
      })
    }

    const showReleaseNotes = async (argument?: string) => {
      const rawArg = typeof argument === "string" ? argument.trim() : ""
      const parsed = Number(rawArg)
      const numericArg = rawArg !== "" && Number.isFinite(parsed) && parsed > 0
      const limit = numericArg ? Math.max(1, Math.min(50, Math.floor(parsed))) : 20
      try {
        const client = context.client as any
        const result = await client.rpc(AntigravityRpc).releaseNotes({ limit })
        const releases: any[] = Array.isArray(result?.releases) ? result.releases : []
        if (releases.length === 0) {
          context.ui.toast.show({
            title: "Antigravity",
            message: "No ATool releases were found on GitHub.",
            variant: "info",
          })
          return
        }
        const installed = currentVersionLabel()
        if (rawArg && !numericArg) {
          const wanted = rawArg.replace(/^v/i, "").toLowerCase()
          const match = releases.find((release) => {
            const version = String(release?.version ?? "").toLowerCase()
            const tag = String(release?.tag ?? "").toLowerCase()
            return version === wanted || tag === wanted || tag === `v${wanted}`
          })
          if (match) {
            await showReleaseDetail(match, installed)
            return
          }
          context.ui.toast.show({
            title: "Antigravity",
            message: `Release "${rawArg}" was not found in the last ${releases.length} GitHub releases.`,
            variant: "warning",
          })
          return
        }
        const choice = await showSelect<string>({
          title: "Antigravity - ATool release notes (GitHub)",
          placeholder: "Select a release to read its full notes",
          options: releases.map((release) => {
            const version = String(release?.version ?? "?")
            const date = formatReleaseDate(release?.publishedAt)
            const flags = [
              release?.prerelease ? "pre-release" : "",
              version === installed ? "installed" : "",
            ].filter(Boolean)
            const name = String(release?.name ?? "").trim()
            const extraName =
              name && name !== `ATool v${version}` && name !== `ATool ${String(release?.tag ?? "")}`
                ? name
                : ""
            const summary = truncateText(
              String(release?.notes ?? "").replace(/\s+/g, " "),
              160,
            )
            const description = [date, extraName, summary].filter(Boolean).join(" · ")
            return {
              title: `v${version}${flags.length ? ` [${flags.join(", ")}]` : ""}`,
              value: String(release?.tag || version),
              ...(description ? { description } : {}),
            }
          }),
        })
        if (!choice) return
        const selected = releases.find(
          (release) => String(release?.tag || release?.version || "") === choice,
        )
        if (selected) await showReleaseDetail(selected, installed)
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Could not load ATool release notes: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }

    const showUpdateStatus = async () => {
      try {
        const client = context.client as any
        const info = await client.rpc(AntigravityRpc).updateInfo({})
        const stagedVersion =
          typeof info?.stagedVersion === "string" && info.stagedVersion ? info.stagedVersion : undefined
        const lines = [
          `Installed version: v${String(info?.installedVersion ?? info?.currentVersion ?? currentVersionLabel())}`,
          `Downloaded update: ${
            stagedVersion
              ? `v${stagedVersion} ready to install (${String(info?.stagedArchiveName ?? "archive")})`
              : "none"
          }`,
          `Rollback backup: ${
            info?.rollbackAvailable ? `available (v${String(info?.previousVersion ?? "?")})` : "none"
          }`,
          `Backup folder: ${String(info?.backupDir ?? "?")}`,
          `Log file: ${String(info?.logPath ?? "?")}`,
          "",
          "Use /atool-update notes for GitHub release notes, /atool-update log to view the log or /atool-update openlog to open it.",
        ]
        await showAlert({ title: "Antigravity - ATool update status", message: lines.join("\n") })
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Could not read ATool update status: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }

    const showUpdateLog = async () => {
      try {
        const client = context.client as any
        const result = await client.rpc(AntigravityRpc).readUpdateLog({})
        const content = String(result?.content ?? "").trim()
        const path = String(result?.path ?? "?")
        if (!content) {
          openSummaryDialog({
            kind: "log",
            title: "ATool update log",
            subtitle: path,
            full: "The ATool log is empty.\n\nUpdate, rollback, uninstall, task-plan and task-handoff events will appear here.",
            summaryOptions: { tail: true, shortLines: 8, normalLines: 30, shortChars: 800, normalChars: 2600, longChars: 64000 },
            footer: "1 Short · 2 Normal · 3 Long · M More info · Esc Close",
            pageFooter: "Esc to go back · /atool-update openlog opens the log file with the system app",
          })
          return
        }
        const allLines = content.split(/\r?\n/)
        const shown = allLines.length > 3000 ? allLines.slice(-3000) : allLines
        const truncated =
          allLines.length > shown.length ? ` · showing last ${shown.length} of ${allLines.length} lines` : ""
        openSummaryDialog({
          kind: "log",
          title: "ATool update log",
          subtitle: `${path}${truncated}`,
          full: shown.join("\n"),
          summaryOptions: { tail: true, shortLines: 8, normalLines: 30, shortChars: 800, normalChars: 2600, longChars: 64000 },
          footer: "1 Short · 2 Normal · 3 Long · M More info · Esc Close",
          pageFooter: "Esc to go back · ↑/↓ PgUp/PgDn mouse wheel to scroll · /atool-update openlog opens the file",
        })
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Could not read the ATool log: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }

    const openAtoolLog = async () => {
      try {
        const client = context.client as any
        const result = await client.rpc(AntigravityRpc).openUpdateLog({})
        if (result?.opened) {
          context.ui.toast.show({
            title: "Antigravity",
            message: `Opened ATool log: ${String(result.path ?? "")}`,
            variant: "success",
          })
          return
        }
        context.ui.toast.show({
          title: "Antigravity",
          message: `Could not open the ATool log automatically. Log file: ${String(result?.path ?? "?")}`,
          variant: "warning",
          duration: 8000,
        })
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Could not open the ATool log: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }

    const installSpecificRelease = async (tagInput: string) => {
      try {
        const rawTag = String(tagInput ?? "").trim()
        if (!rawTag) return
        const normalizedTag = /^v/i.test(rawTag) ? rawTag : `v${rawTag}`
        const client = context.client as any
        const current = currentVersionLabel()
        const confirmed = await showConfirm({
          title: "Antigravity - install ATool release",
          message: `Install ATool ${normalizedTag} (current v${current})?\n\nThe release is downloaded from GitHub and verified against its SHA-256 checksum. A backup of the current files is saved for rollback. OpenCode must be restarted (or reloaded) afterwards.`,
          label: { confirm: `Install ${normalizedTag}`, cancel: "Cancel" },
        })
        if (!confirmed) return
        context.ui.toast.show({
          title: "Antigravity",
          message: `Downloading and installing ATool ${normalizedTag}...`,
          variant: "info",
        })
        const result = await client.rpc(AntigravityRpc).installUpdate({ tag: normalizedTag, allowDowngrade: true })
        if (!result?.updated) {
          context.ui.toast.show({
            title: "Antigravity",
            message: `ATool is already at v${String(result?.installedVersion ?? current)}.`,
            variant: "info",
          })
          return
        }
        const backupNote = result.previousVersion ? `; backup of v${result.previousVersion} kept for rollback` : ""
        context.ui.toast.show({
          title: "Antigravity",
          message: `ATool installed v${result.installedVersion} (was v${result.currentVersion ?? current})${backupNote}. Restart OpenCode (or run "opencode reload") to apply it.`,
          variant: "success",
          duration: 10000,
        })
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Could not install that ATool release: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }

    const rollbackAtoolUpdate = async () => {
      try {
        const client = context.client as any
        const info = await client.rpc(AntigravityRpc).updateInfo({})
        const current = String(info?.installedVersion ?? info?.currentVersion ?? currentVersionLabel())
        if (info?.rollbackAvailable && info?.previousVersion) {
          const previous = String(info.previousVersion)
          const confirmed = await showConfirm({
            title: "Antigravity - roll back ATool update",
            message: `Roll back ATool from v${current} to v${previous}?\n\nThe installed files are replaced by the local backup. OpenCode must be restarted (or reloaded) afterwards.`,
            label: { confirm: "Roll back", cancel: "Cancel" },
          })
          if (!confirmed) return
          const result = await client.rpc(AntigravityRpc).rollbackUpdate({})
          context.ui.toast.show({
            title: "Antigravity",
            message: `ATool rolled back to v${result.installedVersion} (was v${result.fromVersion}). Restart OpenCode (or run "opencode reload") to apply it.`,
            variant: "success",
            duration: 10000,
          })
          return
        }
        let releaseResult: any
        try {
          releaseResult = await client.rpc(AntigravityRpc).releaseNotes({ limit: 50 })
        } catch (error) {
          throw new Error(
            `No local update backup is available and GitHub releases could not be loaded: ${
              error instanceof Error ? error.message : String(error)
            }`,
          )
        }
        const releases: any[] = Array.isArray(releaseResult?.releases) ? releaseResult.releases : []
        const older = releases.filter((release) => {
          const version = String(release?.version ?? "")
          if (!parseVersion(version)) return false
          try {
            return compareVersions(version, current) < 0
          } catch {
            return false
          }
        })
        if (older.length === 0) {
          context.ui.toast.show({
            title: "Antigravity",
            message: `No local update backup is available and no older ATool release was found among the last ${releases.length} GitHub releases.`,
            variant: "warning",
            duration: 8000,
          })
          return
        }
        const choice = await showSelect<string>({
          title: "Antigravity - roll back to an older release",
          placeholder: `Current v${current}: choose an older GitHub release`,
          options: older.map((release) => {
            const version = String(release?.version ?? "?")
            const date = formatReleaseDate(release?.publishedAt)
            const summary = truncateText(String(release?.notes ?? "").replace(/\s+/g, " "), 160)
            const description = [date, summary].filter(Boolean).join(" · ")
            return {
              title: `v${version}${release?.prerelease ? " [pre-release]" : ""}`,
              value: String(release?.tag || version),
              ...(description ? { description } : {}),
            }
          }),
        })
        if (!choice) return
        const target = older.find((release) => String(release?.tag || release?.version || "") === choice)
        if (!target) return
        const version = String(target?.version ?? choice)
        const tag = String(target?.tag || `v${version}`)
        const confirmed = await showConfirm({
          title: "Antigravity - roll back to an older release",
          message: `Roll back ATool from v${current} to v${version}?\n\nThe GitHub release is downloaded and verified against its SHA-256 checksum. A backup of the current files is saved for rollback. OpenCode must be restarted (or reloaded) afterwards.`,
          label: { confirm: `Install v${version}`, cancel: "Cancel" },
        })
        if (!confirmed) return
        context.ui.toast.show({
          title: "Antigravity",
          message: `Downloading and installing ATool v${version}...`,
          variant: "info",
        })
        const result = await client.rpc(AntigravityRpc).installUpdate({ tag, allowDowngrade: true })
        if (!result?.updated) {
          context.ui.toast.show({
            title: "Antigravity",
            message: `ATool is already at v${String(result?.installedVersion ?? current)}.`,
            variant: "info",
          })
          return
        }
        context.ui.toast.show({
          title: "Antigravity",
          message: `ATool rolled back to v${result.installedVersion} (was v${result.currentVersion ?? current}). Restart OpenCode (or run "opencode reload") to apply it.`,
          variant: "success",
          duration: 10000,
        })
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Could not roll back ATool: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }

    const uninstallAtoolPlugin = async () => {
      try {
        const confirmed = await showConfirm({
          title: "Antigravity - uninstall ATool",
          message:
            "Uninstall ATool from OpenCode?\n\nThis removes the antigravity provider entry, the companion plugin from opencode.json, the TUI plugin from cli.json and the installed app folder. Local backups and the ATool log are kept. Your agy session is not touched.",
          label: { confirm: "Uninstall ATool", cancel: "Cancel" },
        })
        if (!confirmed) return
        const client = context.client as any
        const result = await client.rpc(AntigravityRpc).uninstallAtool({})
        if (!result?.removed) {
          context.ui.toast.show({
            title: "Antigravity",
            message: "ATool was not installed; nothing to remove.",
            variant: "info",
          })
          return
        }
        const count = Array.isArray(result.removedFiles) ? result.removedFiles.length : 0
        context.ui.toast.show({
          title: "Antigravity",
          message: `ATool uninstalled (${count} path${count === 1 ? "" : "s"} removed). Restart OpenCode to finish.`,
          variant: "success",
          duration: 10000,
        })
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Could not uninstall ATool: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }

    const performUpdateCheck = async (mode: "default" | "check" | "install") => {
      try {
        const client = context.client as any
        const check = await client.rpc(AntigravityRpc).checkUpdate({})
        const current = String(check?.currentVersion ?? currentVersionLabel())
        const latest = String(check?.latestVersion ?? current)
        if (!check?.updateAvailable) {
          let message = `ATool is up to date (v${current}). Use /atool-update notes to browse GitHub release notes.`
          try {
            const info = await client.rpc(AntigravityRpc).updateInfo({})
            if (info?.rollbackAvailable) {
              message += ` Previous version v${String(info.previousVersion ?? "?")} can be restored with /atool-update rollback.`
            }
          } catch {}
          context.ui.toast.show({
            title: "Antigravity",
            message,
            variant: "success",
            duration: 8000,
          })
          return
        }
        const lines = [`ATool v${latest} is available (current v${current}).`]
        if (check.releaseName) lines.push(String(check.releaseName))
        if (check.releaseUrl) lines.push(String(check.releaseUrl))
        const notes = updateNotes(check.notes)
        if (notes) lines.push("", notes)
        if (mode === "check") {
          lines.push(
            "",
            "Run /atool-update install to update. Use /atool-update notes to browse other GitHub releases.",
          )
          await showAlert({ title: "Antigravity - ATool update", message: lines.join("\n") })
          return
        }
        if (mode !== "install") {
          const confirmed = await showConfirm({
            title: "Antigravity - ATool update available",
            message: `${lines.join("\n")}\n\nThe update is verified against its SHA-256 checksum and OpenCode will need to be reloaded afterwards.`,
            label: { confirm: "Update ATool", cancel: "Later" },
          })
          if (!confirmed) return
        }
        context.ui.toast.show({
          title: "Antigravity",
          message: `Downloading and installing ATool v${latest}...`,
          variant: "info",
        })
        const result = await client.rpc(AntigravityRpc).installUpdate({})
        if (!result?.updated) {
          context.ui.toast.show({
            title: "Antigravity",
            message: `ATool is already up to date (v${result?.installedVersion ?? current}).`,
            variant: "info",
          })
          return
        }
        const previousNote = result.previousVersion
          ? ` (previous v${result.previousVersion} kept for rollback)`
          : ""
        context.ui.toast.show({
          title: "Antigravity",
          message: `ATool updated to v${result.installedVersion}${previousNote}. Restart OpenCode (or run "opencode reload") to apply it.`,
          variant: "success",
          duration: 10000,
        })
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Could not update ATool: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }

    const downloadAvailableUpdate = async (input?: string) => {
      try {
        const client = context.client as any
        const tag = typeof input === "string" ? input.trim() : ""
        context.ui.toast.show({
          title: "Antigravity",
          message: `Downloading ATool ${tag && tag.toLowerCase() !== "latest" ? `v${tag.replace(/^v/i, "")}` : "update"}...`,
          variant: "info",
        })
        const result = await client.rpc(AntigravityRpc).downloadUpdate(
          tag && tag.toLowerCase() !== "latest" ? { tag, allowDowngrade: true } : {},
        )
        if (!result?.downloaded) {
          context.ui.toast.show({
            title: "Antigravity",
            message: `ATool is already up to date (v${String(result?.installedVersion ?? result?.currentVersion ?? currentVersionLabel())}).`,
            variant: "info",
          })
          return
        }
        context.ui.toast.show({
          title: "Antigravity",
          message: result.cached
            ? `ATool v${result.latestVersion} is already downloaded and verified. Run /atool-update to install.`
            : `ATool v${result.latestVersion} downloaded and verified. Run /atool-update to install.`,
          variant: "success",
          duration: 10000,
        })
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Could not download the ATool update: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }

    const showUpdateCenter = async () => {
      const client = context.client as any
      let info: any
      try {
        info = await client.rpc(AntigravityRpc).updateInfo({})
      } catch {}
      let check: any
      let checkError: string | undefined
      try {
        check = await client.rpc(AntigravityRpc).checkUpdate({})
      } catch (error) {
        checkError = error instanceof Error ? error.message : String(error)
      }
      const current = String(
        info?.installedVersion ?? info?.currentVersion ?? check?.currentVersion ?? currentVersionLabel(),
      )
      const latest = String(check?.latestVersion ?? current)
      const updateAvailable = Boolean(check?.updateAvailable)
      const stagedVersion = typeof info?.stagedVersion === "string" ? info.stagedVersion : undefined
      const stagedReady = Boolean(updateAvailable && stagedVersion === latest)
      if (updateAvailable && !stagedReady && uiSettings.autoDownloadUpdates) void notifyAvailableUpdate()
      const previous =
        typeof info?.previousVersion === "string" && info.previousVersion ? info.previousVersion : undefined
      type UpdateCenterAction =
        | "update"
        | "download"
        | "check"
        | "notes"
        | "status"
        | "rollback"
        | "uninstall"
        | "log"
        | "openlog"
        | "help"
      const options: Array<{ title: string; value: UpdateCenterAction; description?: string }> = []
      if (checkError) {
        options.push({
          title: `Retry GitHub update check (installed v${current})`,
          value: "check",
          description: `Could not check GitHub: ${truncateText(checkError, 160)}`,
        })
      } else if (updateAvailable) {
        const preview = truncateText(
          formatReleaseNotes(String(check?.notes ?? "")).replace(/\s+/g, " "),
          180,
        )
        options.push({
          title: stagedReady
            ? `Install downloaded ATool v${latest} (installed v${current})`
            : `Update ATool to v${latest} (installed v${current})`,
          value: "update",
          description: stagedReady
            ? preview
              ? `v${latest} is already downloaded and SHA-256 verified. Notes: ${preview}`
              : `v${latest} is already downloaded and SHA-256 verified; extract and install it now.`
            : preview || "Download, verify its SHA-256 checksum and install the latest release.",
        })
        if (!stagedReady) {
          options.push({
            title: `Download ATool v${latest} now (without installing)`,
            value: "download",
            description: "Download and verify the update archive so the install step can run immediately later.",
          })
        }
      } else {
        options.push({
          title: `Check GitHub again (v${latest} is the latest release)`,
          value: "check",
          description: `Installed v${current}. ATool is up to date; opens the latest release notes.`,
        })
      }
      options.push({
        title: "Browse GitHub release notes",
        value: "notes",
        description: "Pick any recent release to read its full notes.",
      })
      options.push({
        title: "View update status and backups",
        value: "status",
        description: previous
          ? `Installed v${current}; rollback backup v${previous} is available.`
          : `Installed v${current}; no rollback backup available.`,
      })
      options.push({
        title: previous ? `Roll back to v${previous}` : "Roll back update",
        value: "rollback",
        description: previous
          ? "Restore the previous installed version from the local backup."
          : "No local backup: choose an older GitHub release to downgrade to (SHA-256 verified).",
      })
      options.push({
        title: "Uninstall ATool from OpenCode",
        value: "uninstall",
        description: "Remove provider/plugin entries, cli.json registration and installed files.",
      })
      options.push({
        title: "View ATool log",
        value: "log",
        description: "Show recent update, rollback and task-handoff log lines.",
      })
      options.push({
        title: "Open ATool log in the system app",
        value: "openlog",
        description: "Open antigravity-update.log with the default application.",
      })
      options.push({
        title: "Help",
        value: "help",
        description: "List every /atool-update action.",
      })
      const choice = await showSelect<UpdateCenterAction>({
        title: "Antigravity - ATool update center",
        placeholder: "Choose an update action",
        options,
      })
      if (!choice) return
      if (choice === "update") await performUpdateCheck("default")
      else if (choice === "download") await downloadAvailableUpdate()
      else if (choice === "check") await performUpdateCheck("check")
      else if (choice === "notes") await showReleaseNotes()
      else if (choice === "status") await showUpdateStatus()
      else if (choice === "rollback") await rollbackAtoolUpdate()
      else if (choice === "uninstall") await uninstallAtoolPlugin()
      else if (choice === "log") await showUpdateLog()
      else if (choice === "openlog") await openAtoolLog()
      else if (choice === "help") await showUpdateHelp()
    }

    const runUpdate = async (input?: string) => {
      const raw = typeof input === "string" ? input.trim().toLowerCase() : ""
      const [action = "", ...rest] = raw ? raw.split(/\s+/) : []
      if (action === "" || action === "menu" || action === "center") {
        await showUpdateCenter()
        return
      }
      if (action === "notes" || action === "releases" || action === "release-notes") {
        await showReleaseNotes(rest[0])
        return
      }
      if (action === "status" || action === "info") {
        await showUpdateStatus()
        return
      }
      if (action === "rollback" || action === "revert") {
        if (rest[0]) await installSpecificRelease(rest[0])
        else await rollbackAtoolUpdate()
        return
      }
      if (action === "uninstall" || action === "remove") {
        await uninstallAtoolPlugin()
        return
      }
      if (action === "log" || action === "logs") {
        await showUpdateLog()
        return
      }
      if (action === "openlog" || action === "open-log" || action === "log-open") {
        await openAtoolLog()
        return
      }
      if (action === "help" || action === "?") {
        await showUpdateHelp()
        return
      }
      if (action === "check") {
        await performUpdateCheck("check")
        return
      }
      if (action === "download") {
        await downloadAvailableUpdate(rest.join(" ").trim())
        return
      }
      if (action === "install") {
        const target = rest.join(" ").trim()
        if (target && target !== "latest") await installSpecificRelease(target)
        else await performUpdateCheck("install")
        return
      }
      if (action === "update") {
        await performUpdateCheck("default")
        return
      }
      context.ui.toast.show({
        title: "Antigravity",
        message: `Unknown update option "${raw}". Use /atool-update help to see the available actions.`,
        variant: "warning",
      })
    }
    let importIndexCache: { at: number; sessions: AntigravitySessionSummary[] } | undefined
    const loadImportIndex = async () => {
      if (importIndexCache && Date.now() - importIndexCache.at < 5000) return importIndexCache.sessions
      const sessions = await listAntigravitySessions()
      importIndexCache = { at: Date.now(), sessions }
      return sessions
    }

    const importSession = async (input?: string) => {
      try {
        const raw = typeof input === "string" ? input.trim() : ""
        const allSessions = await loadImportIndex()
        if (allSessions.length === 0) {
          context.ui.toast.show({
            title: "Antigravity",
            message: "No Antigravity sessions were found in the CLI or app/IDE stores.",
            variant: "warning",
          })
          return
        }
        const searching = Boolean(raw) && raw.toLowerCase() !== "list"
        const matches = searching ? searchAntigravitySessions(allSessions, raw) : allSessions
        if (matches.length === 0) {
          context.ui.toast.show({
            title: "Antigravity",
            message: `No Antigravity sessions match "${raw}".`,
            variant: "warning",
          })
          return
        }
        const candidates = matches.slice(0, searching ? 60 : 120)
        const choice = await showSelect<AntigravitySessionSummary>({
          title: "Antigravity - import session into OpenCode",
          placeholder: searching
            ? `${matches.length} match${matches.length === 1 ? "" : "es"} for "${raw}"`
            : "Choose an Antigravity session (search by title, workspace or ID)",
          options: candidates.map((session) => ({
            title: `${session.title || "(untitled)"} - ${session.stepCount} step${session.stepCount === 1 ? "" : "s"}`,
            value: session,
            description: `${session.store} - ${formatSessionDate(session.updatedAt)} - ${
              session.workspacePaths[0] ?? session.workspaceUris[0] ?? "no workspace"
            } - ${session.id}`,
          })),
          search: (query, options) => {
            const needle = String(query ?? "").trim().toLowerCase()
            if (!needle) return options
            return options.filter((option) =>
              `${option.title}\n${option.description ?? ""}`.toLowerCase().includes(needle),
            )
          },
        })
        if (!choice) return

        let target: { projectID: string; directory: string } | undefined
        try {
          const route = context.ui.router.current()
          if (route?.type === "session") {
            const current = context.data.session.get(route.sessionID) as any
            const directory = String(current?.location?.directory ?? "").trim()
            const projectID = String(current?.projectID ?? "").trim()
            if (projectID && directory) target = { projectID, directory }
          }
        } catch {}
        if (!target) {
          const directory = String(
            (context as any).location?.directory ?? context.data.location.default?.()?.directory ?? "",
          ).trim()
          if (directory) {
            let projectID = "global"
            try {
              const client = context.client as any
              let projects: any[] = []
              try {
                projects = (context.data.project.list() as any[]) ?? []
              } catch {}
              if (!Array.isArray(projects) || projects.length === 0) {
                projects = (await client.project.list()) as any[]
              }
              const targetPath = normalizedPath(directory)
              const sorted = [...(Array.isArray(projects) ? projects : [])].sort(
                (a, b) => normalizedPath(b?.canonical).length - normalizedPath(a?.canonical).length,
              )
              const match = sorted.find((project) => {
                const canonical = normalizedPath(project?.canonical)
                return canonical && (targetPath === canonical || targetPath.startsWith(`${canonical}/`))
              })
              if (match?.id) projectID = String(match.id)
            } catch {}
            target = { projectID, directory }
          }
        }
        if (!target) {
          context.ui.toast.show({
            title: "Antigravity",
            message: "Open a session or project first so OpenCode has a target directory for the imported session.",
            variant: "warning",
          })
          return
        }

        const currentModel = context.ui.model.current()
        const model = currentModel
          ? {
              id: currentModel.modelID,
              providerID: currentModel.providerID,
              ...(currentModel.variant ? { variant: currentModel.variant } : {}),
            }
          : undefined
        const built = await loadAntigravitySessionImport(choice, {
          projectID: target.projectID,
          directory: target.directory,
          ...(model ? { model } : {}),
        })
        const { payload, report } = built
        const summaryLines = [
          `Import "${String(payload.info.title).slice(0, 120)}" into OpenCode?`,
          "",
          `Source: ${choice.id} (${choice.store})`,
          `Messages: ${report.userMessages} user, ${report.assistantMessages} assistant`,
          `Tools: ${report.toolCalls} call${report.toolCalls === 1 ? "" : "s"}, ${report.toolResults} result${report.toolResults === 1 ? "" : "s"}`,
          ...(report.skippedSteps
            ? [
                `Skipped steps: ${report.skippedSteps}${
                  Object.keys(report.skippedUnknownTypes).length > 0
                    ? ` (${Object.entries(report.skippedUnknownTypes)
                        .map(([type, count]) => `type ${type}: ${count}`)
                        .join(", ")})`
                    : ""
                }`,
              ]
            : []),
          ...report.warnings.map((warning) => `Note: ${warning}`),
          "",
          `Target directory: ${target.directory}`,
          "The original Antigravity conversation is read-only and will not be modified.",
        ]
        const confirmed = await showConfirm({
          title: "Antigravity - import session",
          message: summaryLines.join("\n"),
          label: { confirm: "Import session", cancel: "Cancel" },
        })
        if (!confirmed) return

        context.ui.toast.show({
          title: "Antigravity",
          message: `Importing Antigravity session "${String(payload.info.title).slice(0, 80)}"...`,
          variant: "info",
        })
        const client = context.client as any
        const imported = await client.experimental.session.import(payload)
        const sessionID = String(imported?.id ?? payload.info.id)
        try {
          const lastMessage = payload.messages[payload.messages.length - 1]
          registerSessionLink({
            conversationID: choice.id,
            store: choice.store,
            openCodeSessionID: sessionID,
            source: "manual",
            importedStepCount: report.sourceSteps,
            importedMessageCount: payload.messages.length,
            importedUpdatedAt: choice.updatedAt,
            ...(lastMessage?.id ? { lastMessageID: String(lastMessage.id) } : {}),
            lastSyncedAt: Date.now(),
          })
        } catch {}
        context.ui.toast.show({
          title: "Antigravity",
          message: `Imported ${report.userMessages} user and ${report.assistantMessages} assistant messages into OpenCode.`,
          variant: "success",
          duration: 9000,
          sessionID,
        })
        try {
          void context.data.session.sync(sessionID).catch(() => {})
        } catch {}
        try {
          context.ui.router.navigate({ type: "session", sessionID })
        } catch {}
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Could not import Antigravity session: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
          duration: 9000,
        })
      }
    }

    const SYNC_CHOICES: Record<
      "off" | "cli" | "app" | "all",
      {
        readonly title: string
        readonly description: string
        readonly enabled: boolean
        readonly stores: readonly AntigravityStoreId[]
      }
    > = {
      off: {
        title: "Disabled",
        description: "Stop watching Antigravity conversations.",
        enabled: false,
        stores: [],
      },
      cli: {
        title: "CLI only (agy)",
        description: "Watch ~/.gemini/antigravity-cli conversations.",
        enabled: true,
        stores: ["antigravity-cli"],
      },
      app: {
        title: "App/IDE only (shared store)",
        description: "Watch Antigravity 2.0 and IDE conversations in ~/.gemini/antigravity.",
        enabled: true,
        stores: ["antigravity"],
      },
      all: {
        title: "All Antigravity (CLI + App/IDE)",
        description: "Watch conversations from both Antigravity stores.",
        enabled: true,
        stores: ["antigravity-cli", "antigravity"],
      },
    }

    const syncChoiceFromState = (): "off" | "cli" | "app" | "all" => {
      const state = readSessionSyncState()
      if (!state.enabled || state.stores.length === 0) return "off"
      if (state.stores.length === 2) return "all"
      return state.stores[0] === "antigravity-cli" ? "cli" : "app"
    }

    const syncStoresLabel = (stores: readonly AntigravityStoreId[]): string =>
      stores.length === 0
        ? "none"
        : stores.map((store) => (store === "antigravity-cli" ? "CLI" : "App/IDE")).join(" + ")

    const showSyncStatus = async () => {
      const state = readSessionSyncState()
      const links = Object.values(state.links)
      const paused = links.filter((link) => link.paused).length
      const lines = [
        `Status: ${state.enabled ? "enabled" : "disabled"}`,
        `Stores: ${syncStoresLabel(state.stores)}`,
        `Watcher: ${syncWatcher ? "running" : "stopped"}`,
        `Linked sessions: ${links.length}${paused ? ` (${paused} paused)` : ""}`,
        `Overwrite OpenCode mirrors: ${state.overwrite === true ? "on (Antigravity wins)" : "off (pause on conflicts)"}`,
        "",
        "New Antigravity conversations are imported into OpenCode after they settle.",
        state.overwrite === true
          ? "Linked mirrors are replaced by the Antigravity version when Antigravity changes, even if OpenCode edited the mirror; paused links are retried once the mirror is closed."
          : "Linked mirrors are refreshed when Antigravity changes and OpenCode is idle.",
        "OpenCode changes are not written back into Antigravity; Antigravity stores are read-only and never modified.",
        state.overwrite === true
          ? "Close a linked OpenCode session before Antigravity updates it so overwrite mode can replace it."
          : "If both apps change the same linked session, automatic mirror updates pause and a warning is shown.",
        "Use /atool-sync overwrite on|off to change conflict handling.",
      ]
      await showAlert({ title: "Antigravity - session sync", message: lines.join("\n") })
    }

    const syncSessions = async (input?: string) => {
      try {
        const raw = typeof input === "string" ? input.trim().toLowerCase() : ""
        if (raw === "status") {
          await showSyncStatus()
          return
        }
        if (raw === "overwrite" || raw.startsWith("overwrite ")) {
          const tokens = raw.split(/\s+/)
          const flag = tokens[1] || ""
          if (flag !== "on" && flag !== "off") {
            context.ui.toast.show({
              title: "Antigravity",
              message: "Use /atool-sync overwrite on or /atool-sync overwrite off.",
              variant: "warning",
            })
            return
          }
          const next = setSessionSyncOverwrite(flag === "on")
          startSyncWatcher()
          context.ui.toast.show({
            title: "Antigravity",
            message:
              flag === "on"
                ? "Session sync overwrite mode enabled: Antigravity changes replace linked OpenCode mirrors (including paused links once closed). Antigravity stores are never modified."
                : "Session sync overwrite mode disabled: conflicting changes pause the mirror again.",
            variant: flag === "on" ? "warning" : "info",
            duration: 8000,
          })
          if (!next.enabled) {
            context.ui.toast.show({
              title: "Antigravity",
              message: "Overwrite mode saved; enable session sync with /atool-sync cli|app|all to use it.",
              variant: "info",
              duration: 6000,
            })
          }
          return
        }
        let choice: keyof typeof SYNC_CHOICES | undefined
        if (raw) {
          if (raw in SYNC_CHOICES) choice = raw as keyof typeof SYNC_CHOICES
          else {
            context.ui.toast.show({
              title: "Antigravity",
              message: `Unknown sync option "${raw}". Use off, cli, app, all, status or overwrite on|off.`,
              variant: "warning",
            })
            return
          }
        }
        if (!choice) {
          choice = await showSelect<keyof typeof SYNC_CHOICES>({
            title: "Antigravity - session sync",
            placeholder: "Choose which Antigravity stores to watch",
            current: syncChoiceFromState(),
            options: (Object.keys(SYNC_CHOICES) as Array<keyof typeof SYNC_CHOICES>).map((key) => ({
              title: SYNC_CHOICES[key].title,
              value: key,
              description: SYNC_CHOICES[key].description,
            })),
          })
          if (!choice) return
        }
        const selected = SYNC_CHOICES[choice]
        configureSessionSync({ enabled: selected.enabled, stores: selected.stores })
        startSyncWatcher()
        if (!selected.enabled) {
          context.ui.toast.show({
            title: "Antigravity",
            message: "Antigravity session sync disabled.",
            variant: "info",
          })
          return
        }
        context.ui.toast.show({
          title: "Antigravity",
          message: `Session sync enabled for ${syncStoresLabel(selected.stores)}. Watching for new and updated Antigravity conversations.`,
          variant: "success",
          duration: 7000,
        })
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Could not update session sync: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }

    const showUsage = async (
      title: string,
      options: UsageViewOptions = {},
      emptyMessage = "Could not read quota or usage. Did you sign in with `agy login`?",
    ) => {
      try {
        const client = context.client as any
        const includeQuota = options.includeQuota !== false
        const usage = await client.rpc(AntigravityRpc).usage({ includeQuota })
        const message = formatUsageView(usage, options)
        if (!message) {
          context.ui.toast.show({
            title: "Antigravity",
            message: emptyMessage,
            variant: "warning",
          })
          return
        }
        openSummaryDialog({
          kind: "usage",
          title,
          full: message,
          summaryOptions: { shortLines: 10, normalLines: 26, shortChars: 800, normalChars: 2400, longChars: 64000 },
          footer: "1 Short · 2 Normal · 3 Long · M More info · Esc Close",
          pageFooter: "Esc to go back · ↑/↓ PgUp/PgDn mouse wheel to scroll · /atool-usage refreshes quota · /atool-stats shows turns",
        })
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Error: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }

    const showStatus = async () => {
      try {
        const client = context.client as any
        const status = await client.rpc(AntigravityRpc).status({})
        const active: AntigravityTransport = status?.transport === "direct" ? "direct" : "acp"
        setModeIndicator(active)
        const lines = [
          `ATool: v${currentVersionLabel()}`,
          `Transport: ${transportLabel(active)}`,
          `Connected: ${status?.connected ? "yes" : "no"}`,
          `Models: ${typeof status?.modelCount === "number" ? status.modelCount : "?"}`,
          `agy version: ${typeof status?.agyVersion === "string" && status.agyVersion.trim() ? status.agyVersion.trim() : "not detected"}`,
          `agy binary: ${status?.binary || "?"}`,
        ]
        if (status?.lastError) lines.push(`Last error: ${status.lastError}`)
        try {
          const sessionID = currentSessionID()
          const task = await client.rpc(AntigravityRpc).taskMode(sessionID ? { sessionID } : {})
          if (task?.active && isTaskTransportPlan(task.plan)) {
            const effective = taskPlanCurrent(task.plan) === "acp" ? "ACP" : "Direct"
            lines.push(`Task transport: ${taskPlanShortLabel(task.plan)} (effective: ${effective})`)
          } else if (isTaskTransportPlan(task?.pending)) {
            lines.push(`Next task transport: ${taskPlanShortLabel(task.pending)}`)
          }
        } catch {}
        await showAlert({ title: "Antigravity - provider status", message: lines.join("\n") })
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Could not read provider status: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }

    const reloadModels = async () => {
      try {
        context.ui.toast.show({
          title: "Antigravity",
          message: "Reloading the model catalog from agy acp...",
          variant: "info",
        })
        const client = context.client as any
        const result = await client.rpc(AntigravityRpc).reloadModels({})
        const count = typeof result?.modelCount === "number" ? result.modelCount : 0
        context.ui.toast.show({
          title: "Antigravity",
          message: `Model catalog reloaded (${count} model${count === 1 ? "" : "s"}).`,
          variant: "success",
        })
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Could not reload models: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }

    const applyMode = async (choice: AntigravityTransport, current?: AntigravityTransport) => {
      const client = context.client as any
      const activeCurrent =
        current ?? ((await client.rpc(AntigravityRpc).mode({}))?.transport === "direct" ? "direct" : "acp")
      if (choice === activeCurrent) {
        setModeIndicator(activeCurrent)
        context.ui.toast.show({
          title: "Antigravity",
          message: `The ${transportLabel(activeCurrent)} mode is already active.`,
          variant: "info",
        })
        return
      }
      const result = await client.rpc(AntigravityRpc).setMode({ transport: choice })
      const active: AntigravityTransport =
        result?.transport === "direct" ? "direct" : result?.transport === "acp" ? "acp" : choice
      setModeIndicator(active)
      context.ui.toast.show({
        title: "Antigravity",
        message:
          active === "direct"
            ? "Direct mode active: OpenCode manages the harness and Antigravity only provides the model."
            : "ACP mode active: `agy acp` manages the agent and its tools again.",
        variant: "success",
      })
    }

    const switchMode = async (input?: string) => {
      try {
        const raw = typeof input === "string" ? input.trim() : ""
        if (raw) {
          const requested = normalizeTransport(raw)
          if (!requested) {
            context.ui.toast.show({
              title: "Antigravity",
              message: `Unknown mode "${raw}". Use "direct" or "acp".`,
              variant: "warning",
            })
            return
          }
          await applyMode(requested)
          return
        }
        const client = context.client as any
        const currentStatus = await client.rpc(AntigravityRpc).mode({})
        const current: AntigravityTransport = currentStatus?.transport === "direct" ? "direct" : "acp"
        const choice = await showSelect<AntigravityTransport>({
          title: "Antigravity - execution mode",
          placeholder: "Choose how turns are executed",
          current,
          options: [
            {
              title: "ACP (default, official agy acp)",
              value: "acp",
              description:
                "Antigravity runs its unmodified agent runtime with its own tools and context (ToS-compliant default).",
            },
            {
              title: "Direct (opt-in, OpenCode harness)",
              value: "direct",
              description:
                "Experimental opt-in (non-ToS caveat): OpenCode controls context, tools, plans, compaction, and exact usage while Antigravity supplies the model.",
            },
          ],
        })
        if (!choice) return
        await applyMode(choice, current)
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Could not switch mode: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }

    let toggleQueue: Promise<void> = Promise.resolve()
    const toggleMode = () => {
      const task = toggleQueue
        .catch(() => {})
        .then(async () => {
          try {
            const sessionID = currentSessionID()
            const client = context.client as any
            const snapshot = await client.rpc(AntigravityRpc).taskMode(sessionID ? { sessionID } : {})
            const sessionPlan = isTaskTransportPlan(snapshot?.plan) ? snapshot.plan : undefined
            const pendingPlan = isTaskTransportPlan(snapshot?.pending) ? snapshot.pending : undefined
            const activePlan = sessionPlan ?? pendingPlan
            if (activePlan) {
              // Keep the quick toggle visibly effective: when a per-task plan
              // overrides the global mode, flip the plan instead of changing
              // the hidden global default.
              await applyTaskPlan(flipTaskPlan(activePlan), sessionPlan ? sessionID : undefined)
              return
            }
            const current = readTransport()
            await applyMode(current === "direct" ? "acp" : "direct", current)
          } catch (error) {
            context.ui.toast.show({
              title: "Antigravity",
              message: `Could not toggle mode: ${error instanceof Error ? error.message : String(error)}`,
              variant: "error",
            })
          }
        })
      toggleQueue = task
      return task
    }

    const taskPlanChoiceInfo = (
      plan: TaskTransportSetting,
      pendingTarget: boolean,
    ): { title: string; description: string } => {
      if (plan === "off") {
        return {
          title: "Use global mode",
          description: "Clear the per-task override and follow the global Direct/ACP mode.",
        }
      }
      const title =
        plan === "direct"
          ? pendingTarget
            ? "Direct (next task only)"
            : "Direct (this task only)"
          : plan === "acp"
            ? pendingTarget
              ? "ACP (next task only)"
              : "ACP (this task only)"
            : plan === "direct->acp"
              ? "Direct → ACP"
              : plan === "acp->direct"
                ? "ACP → Direct"
                : plan === "direct<->acp"
                  ? "Direct ↔ ACP (alternate)"
                  : "ACP ↔ Direct (alternate)"
      const description = describeTaskPlan(plan).replace(/\bthis task\b/g, pendingTarget ? "the next task" : "this task")
      return { title, description }
    }

    const applyTaskPlan = async (plan: TaskTransportSetting, sessionID?: string) => {
      try {
        const client = context.client as any
        const result = await client.rpc(AntigravityRpc).setTaskMode(sessionID ? { sessionID, plan } : { plan })
        syncTaskIndicator()
        if (plan === "off") {
          const globalMode = result?.transport === "acp" ? "ACP" : "Direct"
          context.ui.toast.show({
            title: "Antigravity",
            message: sessionID
              ? `Task transport override cleared for this session. Global mode: ${globalMode}.`
              : `Pending task transport cleared. Global mode: ${globalMode}.`,
            variant: "success",
          })
          return
        }
        const description = describeTaskPlan(plan).replace(/\bthis task\b/g, sessionID ? "this task" : "the next task")
        context.ui.toast.show({
          title: "Antigravity",
          message: `${sessionID ? "Task transport" : "Next task transport"}: ${taskPlanShortLabel(plan)}. ${description}`,
          variant: "success",
          duration: 7000,
        })
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Could not set task transport: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }

    const runTaskMode = async (input?: string, sessionIDOverride?: string) => {
      try {
        const raw = typeof input === "string" ? input.trim() : ""
        const tokens = raw ? raw.split(/\s+/) : []
        let scope: "auto" | "session" | "pending" = "auto"
        while (tokens.length > 0) {
          const first = tokens[0]!.toLowerCase()
          if (scope === "auto" && (first === "next" || first === "pending" || first === "siguiente")) {
            scope = "pending"
            tokens.shift()
            continue
          }
          if (scope === "auto" && (first === "session" || first === "this" || first === "here")) {
            scope = "session"
            tokens.shift()
            continue
          }
          break
        }
        const currentSession = sessionIDOverride ?? currentSessionID()
        if (scope === "session" && !currentSession) {
          context.ui.toast.show({
            title: "Antigravity",
            message: "No session is open. Run /atool-task <plan> to assign the next task instead.",
            variant: "warning",
          })
          return
        }
        const sessionID = scope === "pending" ? undefined : currentSession
        const planInput = tokens.join(" ")
        if (planInput) {
          const plan = normalizeTaskPlan(planInput)
          if (!plan) {
            context.ui.toast.show({
              title: "Antigravity",
              message: `Unknown task mode "${planInput}". Use off, direct, acp, direct->acp, acp->direct, direct<->acp or acp<->direct (prefix next to target the next new task).`,
              variant: "warning",
            })
            return
          }
          await applyTaskPlan(plan, sessionID)
          return
        }
        const client = context.client as any
        const snapshot = await client.rpc(AntigravityRpc).taskMode(sessionID ? { sessionID } : {})
        const current: TaskTransportSetting = isTaskTransportPlan(snapshot?.plan)
          ? snapshot.plan
          : isTaskTransportPlan(snapshot?.pending)
            ? snapshot.pending
            : "off"
        const pendingTarget = !sessionID
        const scopeLabel = sessionID ? "this task" : "the next task"
        const choices: TaskTransportSetting[] = [
          "off",
          "direct",
          "acp",
          "direct->acp",
          "acp->direct",
          "direct<->acp",
          "acp<->direct",
        ]
        const choice = await showSelect<TaskTransportSetting>({
          title: `Antigravity - transport for ${scopeLabel}`,
          placeholder: "Choose the transport and handoff for this task",
          current,
          options: choices.map((value) => {
            const info = taskPlanChoiceInfo(value, pendingTarget)
            return { title: info.title, value, description: info.description }
          }),
        })
        if (!choice) return
        await applyTaskPlan(choice, sessionID)
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Could not read task transport: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }

    const openSidebarSettings = async () => {
      try {
        while (true) {
          const current = readUiSettings()
          const enabled = current.sidebarContext ?? false
          const visibility = current.sidebarVisibility ?? "always"
          const style = current.sidebarStyle ?? "text"
          const primary = current.sidebarColor ?? "theme"
          const secondary = current.sidebarSecondaryColor ?? "gray"
          const sessionPercent = current.sidebarSessionPercent ?? true
          const resetTime = current.sidebarResetTime ?? true
          const percentFormat = current.sidebarPercentFormat ?? "normal"
          const quotaScope = current.sidebarQuotaScope ?? "auto"
          const ringWidth = current.sidebarRingWidth ?? SIDEBAR_RING_WIDTH.default
          const ringHeight = current.sidebarRingHeight ?? SIDEBAR_RING_HEIGHT.default
          const ringPreset = sidebarRingPreset(ringWidth, ringHeight)
          const ringPresetLabel = ringPreset === "custom" ? "Custom" : SIDEBAR_RING_PRESET_LABELS[ringPreset]
          const styleLabel = style === "bars" ? "Bars" : style === "ring" ? "Ring" : "Text lines"
          type SidebarAction =
            | "toggle"
            | "visibility"
            | "quotaScope"
            | "style"
            | "ringSize"
            | "ringWidth"
            | "ringHeight"
            | "primary"
            | "secondary"
            | "sessionPercent"
            | "resetTime"
            | "percentFormat"
            | "back"
          const ringOptions =
            style === "ring"
              ? ([
                  {
                    title: `Ring size: ${ringPresetLabel} (${ringWidth}×${ringHeight})`,
                    value: "ringSize",
                    description: "Choose a ring preset; use Ring width/height below for any custom size from 15×7 to 35×23 cells.",
                  },
                  {
                    title: `Ring width: ${ringWidth} cells`,
                    value: "ringWidth",
                    description: "Custom ring gauge width in terminal cells (15-35).",
                  },
                  {
                    title: `Ring height: ${ringHeight} cells`,
                    value: "ringHeight",
                    description: "Custom ring gauge height in terminal cells (7-23).",
                  },
                ] satisfies Array<{ title: string; value: SidebarAction; description?: string }>)
              : []
          const primaryDescription =
            style === "ring"
              ? "Remaining quota, ring remaining arc and gauge text."
              : style === "bars"
                ? "Remaining quota, filled bar cells and gauge text."
                : "Remaining quota and gauge text."
          const secondaryDescription =
            style === "ring"
              ? "Used portion, ring used arc and session spend."
              : style === "bars"
                ? "Used portion, empty bar cells and session spend."
                : "Used portion and session spend."
          const action = await showSelect<SidebarAction>({
            title: "Antigravity - Sidebar context info",
            placeholder: "Configure the optional limit/spend display under Context",
            options: [
              {
                title: `Enabled: ${enabled ? "On" : "Off"}`,
                value: "toggle",
                description: "Append remaining quota and current-session spend below the built-in Context block.",
              },
              {
                title: `Visibility: ${SIDEBAR_VISIBILITY_LABELS[visibility]}`,
                value: "visibility",
                description: "Always show the block, only with an Antigravity model selected, or only when toggled with the sidebar shortcut (/atool-sidebar, configurable via tui.shortcuts.sidebar).",
              },
              {
                title: `Quota groups: ${SIDEBAR_QUOTA_SCOPE_LABELS[quotaScope]}`,
                value: "quotaScope",
                description:
                  "Auto follows the active model's quota group (Gemini, Claude/GPT, or OpenCode Go); All shows every available provider group.",
              },
              {
                title: `Style: ${styleLabel}`,
                value: "style",
                description: "Text lines, segmented rectangular bars, or high-resolution Braille ring gauges.",
              },
              ...ringOptions,
              {
                title: `Primary color: ${SIDEBAR_COLOR_LABELS[primary]}`,
                value: "primary",
                description: primaryDescription,
              },
              {
                title: `Secondary color: ${SIDEBAR_COLOR_LABELS[secondary]}`,
                value: "secondary",
                description: secondaryDescription,
              },
              {
                title: `Session quota %: ${sessionPercent ? "On" : "Off"}`,
                value: "sessionPercent",
                description: "Show the quota percentage consumed by the current session (captured before its first request).",
              },
              {
                title: `Reset countdown: ${resetTime ? "On" : "Off"}`,
                value: "resetTime",
                description: "Show reset countdowns; buckets at 100% show 'enter first message to start' until the first message begins the window.",
              },
              {
                title: `Percent format: ${SIDEBAR_PERCENT_FORMAT_LABELS[percentFormat]}`,
                value: "percentFormat",
                description: "Choose normal one-decimal display, rounded whole percentages, or exact values (up to 4 decimals).",
              },
              { title: "Back", value: "back" },
            ],
          })
          if (!action || action === "back") return
          if (action === "toggle") {
            persistUiSettings({ sidebarContext: !enabled })
            if (!enabled) void refreshSidebarContext()
            continue
          }
          if (action === "visibility") {
            const picked = await showSelect<SidebarVisibility>({
              title: "Antigravity - Sidebar visibility",
              current: visibility,
              options: [
                { title: "Always", value: "always", description: "Always show the sidebar limits block while enabled." },
                { title: "Only with Antigravity model", value: "antigravity", description: "Show only while the selected prompt model belongs to Antigravity." },
                { title: "Shortcut only", value: "shortcut", description: "Keep it hidden until you press the sidebar shortcut (/atool-sidebar, default <leader>shift+l; customize in tui.shortcuts.sidebar)." },
              ],
            })
            if (picked) {
              persistUiSettings({ sidebarVisibility: picked })
              if (picked === "shortcut") {
                updateSidebarReveal((draft) => {
                  draft.visible = false
                })
              }
            }
            continue
          }
          if (action === "quotaScope") {
            const picked = await showSelect<SidebarQuotaScope>({
              title: "Antigravity - Sidebar quota groups",
              current: quotaScope,
              options: [
                {
                  title: "Auto (active model)",
                  value: "auto",
                  description: "Show the quota windows for the active model's group: Gemini, Claude/GPT, or OpenCode Go.",
                },
                {
                  title: "All providers",
                  value: "all",
                  description: "Show every enabled quota bucket from Antigravity groups and OpenCode Go.",
                },
              ],
            })
            if (picked) {
              persistUiSettings({ sidebarQuotaScope: picked })
              void refreshSidebarContext()
            }
            continue
          }
          if (action === "sessionPercent") {
            persistUiSettings({ sidebarSessionPercent: !sessionPercent })
            continue
          }
          if (action === "resetTime") {
            persistUiSettings({ sidebarResetTime: !resetTime })
            continue
          }
          if (action === "style") {
            const picked = await showSelect<SidebarStyle>({
              title: "Antigravity - Sidebar display style",
              current: style,
              options: [
                { title: "Text lines", value: "text", description: "Compact labeled lines with percentage and session spend." },
                { title: "Bars", value: "bars", description: "Segmented rectangular bars (filled = remaining, empty = used)." },
                { title: "Ring", value: "ring", description: "High-resolution Braille ring gauge per bucket with the percentage in the center." },
              ],
            })
            if (picked) persistUiSettings({ sidebarStyle: picked })
            continue
          }
          if (action === "ringSize") {
            const picked = await showSelect<SidebarRingSize | "custom">({
              title: "Antigravity - Ring size",
              current: ringPreset,
              options: [
                ...(Object.keys(SIDEBAR_RING_SIZES) as SidebarRingSize[]).map((name) => {
                  const size = SIDEBAR_RING_SIZES[name]
                  return {
                    title: `${SIDEBAR_RING_PRESET_LABELS[name]} (${size.width}×${size.height})`,
                    value: name,
                    description: `${size.width * 2}×${size.height * 4} dot gauge.`,
                  }
                }),
                ...(ringPreset === "custom"
                  ? [{ title: "Custom (current)", value: "custom" as const, description: `Keep ${ringWidth}×${ringHeight} cells.` }]
                  : []),
              ],
            })
            if (picked && picked !== "custom") {
              const size = SIDEBAR_RING_SIZES[picked]
              persistUiSettings({ sidebarRingWidth: size.width, sidebarRingHeight: size.height })
            }
            continue
          }
          if (action === "ringWidth") {
            const picked = await showSelect<number>({
              title: "Antigravity - Ring width",
              current: ringWidth,
              options: SIDEBAR_RING_WIDTH_OPTIONS.map((value) => ({
                title: `${value} cells (${value * 2} dots)`,
                value,
              })),
            })
            if (picked) persistUiSettings({ sidebarRingWidth: picked })
            continue
          }
          if (action === "ringHeight") {
            const picked = await showSelect<number>({
              title: "Antigravity - Ring height",
              current: ringHeight,
              options: SIDEBAR_RING_HEIGHT_OPTIONS.map((value) => ({
                title: `${value} cells (${value * 4} dots)`,
                value,
              })),
            })
            if (picked) persistUiSettings({ sidebarRingHeight: picked })
            continue
          }
          if (action === "percentFormat") {
            const picked = await showSelect<SidebarPercentFormat>({
              title: "Antigravity - Sidebar percent format",
              current: percentFormat,
              options: [
                { title: "Normal", value: "normal", description: "Up to one decimal (86.2%); tiny non-zero session usage shows <0.1%." },
                { title: "Rounded", value: "rounded", description: "Whole percentages (86%)." },
                { title: "Exact", value: "exact", description: "Up to four decimals from the precise quota fraction (86.2218%)." },
              ],
            })
            if (picked) persistUiSettings({ sidebarPercentFormat: picked })
            continue
          }
          if (action === "primary" || action === "secondary") {
            const picked = await showSelect<SidebarColorName>({
              title: `Antigravity - Sidebar ${action} color`,
              current: action === "primary" ? primary : secondary,
              options: (Object.keys(SIDEBAR_COLOR_HEX) as SidebarColorName[]).map((name) => ({
                title: SIDEBAR_COLOR_LABELS[name],
                value: name,
              })),
            })
            if (picked) {
              persistUiSettings(
                action === "primary" ? { sidebarColor: picked } : { sidebarSecondaryColor: picked },
              )
            }
            continue
          }
        }
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Could not open sidebar settings: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }

    const chooseProviderModels = async (provider: VisibleProvider, selected: Set<string>) => {
      let cursor = ""
      while (true) {
        const picked = await showSelect<string>({
          title: `${provider.name} - ${provider.models.filter((model) => selected.has(model.id)).length} of ${provider.models.length}`,
          placeholder: "Search models; Enter shows or hides one",
          ...(cursor ? { current: cursor } : {}),
          options: [
            { title: "Done", value: "" },
            { title: "Show all", value: "*" },
            { title: "Hide all", value: "-" },
            ...provider.models.map((model) => ({
              title: `${selected.has(model.id) ? "[x]" : "[ ]"} ${model.name}`,
              value: model.id,
            })),
          ],
        })
        if (!picked) return
        if (picked === "*") for (const model of provider.models) selected.add(model.id)
        else if (picked === "-") for (const model of provider.models) selected.delete(model.id)
        else if (!selected.delete(picked)) selected.add(picked)
        cursor = picked
      }
    }

    // Chooses which OpenCode providers and models each external app lists.
    const openProviderSelector = async () => {
      const toast = (message: string, variant: "info" | "success" | "error") =>
        context.ui.toast.show({ title: "Antigravity", message, variant })
      try {
        toast("Loading OpenCode providers...", "info")
        while (true) {
          const catalog = await loadVisibilityCatalog()
          const app = await showSelect<VisibilityApp>({
            title: "Models from OpenCode - choose an app",
            options: (Object.keys(catalog.apps) as VisibilityApp[]).map((id) => {
              const info = catalog.apps[id]
              const count = expandSelection(providersForApp(catalog, id), info.selection).size
              return {
                title: `${info.name}: ${count}${info.limit ? ` of ${info.limit}` : ""} models`,
                value: id,
                description: info.limit && count > info.limit ? `${count - info.limit} do not fit; choose which ones to show.` : "",
              }
            }),
          })
          if (!app) return
          const { name, limit, selection } = catalog.apps[app]
          const providers = providersForApp(catalog, app)
          const selected = expandSelection(providers, selection)
          let cursor: string | undefined
          while (true) {
            const picked = await showSelect<string>({
              title: `${name} - ${selected.size}${limit ? ` of ${limit}` : ""} models`,
              ...(cursor ? { current: cursor } : {}),
              options: [
                { title: "Save", value: "save" },
                ...providers.map((provider) => ({
                  title: `${provider.name}: ${provider.models.filter((model) => selected.has(model.id)).length} of ${provider.models.length}`,
                  value: `provider:${provider.id}`,
                  description: provider.textOnly
                    ? `Text only: cannot use ${name}'s tools.`
                    : (provider.harnessOwners || []).some((owner) => owner !== "host")
                      ? `Some models run with ${provider.harnessOwners.filter((owner) => owner !== "host").join(", ")} tools (delegated harness).`
                      : `Uses ${name}'s own tools and keeps its system prompt.`,
                })),
              ],
            })
            if (!picked) break
            if (picked !== "save") {
              cursor = picked
              const provider = providers.find((item) => `provider:${item.id}` === picked)
              if (provider) await chooseProviderModels(provider, selected)
              continue
            }
            if (selected.size === 0 || (limit && selected.size > limit)) {
              await showAlert({
                title: name,
                message:
                  selected.size === 0
                    ? "Select at least one model."
                    : `${name} accepts up to ${limit} models. Hide ${selected.size - limit!} more to save.`,
              })
              continue
            }
            toast(await saveVisibility(app, compactSelection(providers, selected)), "success")
            break
          }
        }
      } catch (error) {
        toast(`Could not choose models: ${error instanceof Error ? error.message : String(error)}`, "error")
      }
    }

    const openUiSettings = async () => {
      try {
        while (true) {
          const current = readUiSettings()
          const showIndicator = current.showIndicator ?? tuiOptions.commands.toggle.enabled
          const sidebarContext = current.sidebarContext ?? false
          const sidebarStyle = current.sidebarStyle ?? "text"
          const modelPanel = current.modelPanel ?? true
          const tabToggle = current.tabToggle ?? true
          const updateNotifications = current.updateNotifications ?? tuiOptions.updateNotifications
          const autoDownloadUpdates = current.autoDownloadUpdates ?? true
          const styleLabel = sidebarStyle === "bars" ? "Bars" : sidebarStyle === "ring" ? "Ring" : "Text"
          type UiSettingsAction =
            | "tab"
            | "indicator"
            | "sidebar"
            | "modelPanel"
            | "notifications"
            | "autoDownload"
            | "reset"
            | "close"
          const action = await showSelect<UiSettingsAction>({
            title: "Antigravity UI settings",
            placeholder: "Configure the Antigravity interface",
            options: [
              {
                title: `Tab switches mode: ${tabToggle ? "On" : "Off"}`,
                value: "tab",
                description: "When on, Tab toggles Direct/ACP (or the active task plan) while the prompt is focused.",
              },
              {
                title: `Footer mode badge: ${showIndicator ? "On" : "Off"}`,
                value: "indicator",
                description: "Clickable Direct/ACP badge in the prompt footer for Antigravity models.",
              },
              {
                title: `Sidebar context info: ${sidebarContext ? "On" : "Off"} · ${styleLabel}`,
                value: "sidebar",
                description: "Optional limit/spend block under Context with visibility, quota groups (Gemini, Claude/GPT, OpenCode Go), Text/Bars/Ring styles, ring sizes, colors, percent formats, session % and reset countdown.",
              },
              {
                title: `Model picker: ${modelPanel ? "On" : "Off"}`,
                value: "modelPanel",
                description: "Click the Antigravity model name in the prompt box to open the model/variant picker (Esc closes).",
              },
              {
                title: `Update notifications: ${updateNotifications ? "On" : "Off"}`,
                value: "notifications",
                description: "Startup toast when a newer ATool release is available.",
              },
              {
                title: `Auto-download updates: ${autoDownloadUpdates ? "On" : "Off"}`,
                value: "autoDownload",
                description: "Download and verify available ATool updates in the background so /atool-update can install them immediately (no silent install).",
              },
              {
                title: "Reset UI settings to defaults",
                value: "reset",
                description: "Tab on, badge on, model picker on, sidebar info off (Text), notifications on, auto-download on.",
              },
              { title: "Close", value: "close" },
            ],
          })
          if (!action || action === "close") return
          if (action === "tab") {
            persistUiSettings({ tabToggle: !tabToggle })
            continue
          }
          if (action === "indicator") {
            persistUiSettings({ showIndicator: !showIndicator })
            continue
          }
          if (action === "sidebar") {
            await openSidebarSettings()
            continue
          }
          if (action === "modelPanel") {
            persistUiSettings({ modelPanel: !modelPanel })
            if (!modelPanel) updateModelPanelState((draft) => { draft.open = false })
            else {
              void loadModelCatalog()
              patchPromptModelClick()
            }
            continue
          }
          if (action === "notifications") {
            persistUiSettings({ updateNotifications: !updateNotifications })
            continue
          }
          if (action === "autoDownload") {
            persistUiSettings({ autoDownloadUpdates: !autoDownloadUpdates })
            continue
          }
          if (action === "reset") {
            const keep = readUiSettings().orchestrator
            writeUiSettings({
              showIndicator: true,
              sidebarContext: false,
              sidebarVisibility: "always",
              sidebarStyle: "text",
              sidebarColor: "theme",
              sidebarSecondaryColor: "gray",
              sidebarSessionPercent: true,
              sidebarResetTime: true,
              sidebarPercentFormat: "normal",
              sidebarQuotaScope: "auto",
              sidebarRingWidth: SIDEBAR_RING_WIDTH.default,
              sidebarRingHeight: SIDEBAR_RING_HEIGHT.default,
              modelPanel: true,
              tabToggle: true,
              updateNotifications: true,
              autoDownloadUpdates: true,
              ...(keep ? { orchestrator: keep } : {}),
            })
            syncUiSettings()
            updateSidebarState((draft) => {
              draft.data = emptySidebarData()
            })
            updateSidebarReveal((draft) => {
              draft.visible = false
            })
          }
        }
      } catch (error) {
        context.ui.toast.show({
          title: "Antigravity",
          message: `Could not open UI settings: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }

    const tuiCommand = (
      key: TuiCommandKey,
      base: {
        readonly title: string
        readonly description: string
        readonly group: string
        readonly slash?: { readonly name: string; readonly aliases?: string[]; readonly arguments?: true }
        readonly run: (input?: string, event?: any) => void | false | Promise<void>
      },
    ) => {
      const settings = tuiOptions.commands[key]
      if (!settings.enabled) return undefined
      const { slash, ...rest } = base
      return {
        ...rest,
        id: TUI_COMMAND_DEFAULTS[key].id,
        ...(settings.bind ? { bind: settings.bind } : {}),
        ...(settings.palette ? { palette: true as const } : {}),
        ...(settings.slash && slash ? { slash } : {}),
      }
    }
    const tuiCommands = [
      tuiCommand("mode", {
        title: "ATool: switch mode",
        description: "Switch Direct or ACP execution (/atool-mode direct|acp)",
        group: "ATool",
        slash: { name: "atool-mode", aliases: ["agy-mode", "antigravity-mode"], arguments: true },
        run: (input?: string) => switchMode(input),
      }),
      tuiCommand("task", {
        title: "ATool: task transport",
        description: "Assign Direct/ACP or Direct→ACP handoff per task (/atool-task [next] <plan>)",
        group: "ATool",
        slash: { name: "atool-task", aliases: ["agy-task", "antigravity-task", "agy-task-mode", "atool-task-mode"], arguments: true },
        run: (input?: string) => runTaskMode(input),
      }),
      tuiCommand("toggle", {
        title: "ATool: toggle mode",
        description: "Switch Direct / ACP instantly without reload (Tab)",
        group: "ATool",
        run: (_input?: string, event?: any) => {
          if (isPlainTabEvent(event) && (!uiSettings.tabToggle || !canToggleFromTab())) return false
          void toggleMode()
        },
      }),
      tuiCommand("import", {
        title: "ATool: import session",
        description: "Import an Antigravity CLI/App conversation into OpenCode",
        group: "ATool",
        slash: { name: "atool-import", aliases: ["agy-import", "antigravity-import"], arguments: true },
        run: (input?: string) => importSession(input),
      }),
      tuiCommand("sync", {
        title: "ATool: session sync",
        description: "Choose Antigravity stores for real-time session sync (off|cli|app|all|status)",
        group: "ATool",
        slash: { name: "atool-sync", aliases: ["agy-sync", "antigravity-sync"], arguments: true },
        run: (input?: string) => syncSessions(input),
      }),
      tuiCommand("usage", {
        title: "ATool: quota and usage",
        description: "Weekly quota, context, cache, tokens and API cost (scrollable page)",
        group: "ATool",
        slash: { name: "atool-usage", aliases: ["agy-usage", "antigravity-usage"] },
        run: () => showUsage("Antigravity - quota and usage"),
      }),
      tuiCommand("stats", {
        title: "ATool: session stats",
        description: "Session-only totals, recent turns, cache and API cost (scrollable page)",
        group: "ATool",
        slash: { name: "atool-stats", aliases: ["agy-stats", "antigravity-stats"] },
        run: () =>
          showUsage(
            "Antigravity - session usage and cache",
            { includeQuota: false },
            "No session usage recorded yet. Run a turn through the Antigravity provider first.",
          ),
      }),
      tuiCommand("status", {
        title: "ATool: provider status",
        description: "Transport, model count, agy version/binary and last provider error",
        group: "ATool",
        slash: { name: "atool-status", aliases: ["agy-status", "antigravity-status"] },
        run: () => showStatus(),
      }),
      tuiCommand("reload", {
        title: "ATool: reload models",
        description: "Re-discover models and limits from `agy acp` (a few seconds)",
        group: "ATool",
        slash: { name: "atool-reload", aliases: ["agy-reload", "antigravity-reload", "agy-models", "atool-models"] },
        run: () => reloadModels(),
      }),
      tuiCommand("update", {
        title: "ATool: update center",
        description: "Updates, release notes, rollback, uninstall and logs (/atool-update)",
        group: "ATool",
        slash: { name: "atool-update", aliases: ["agy-update", "antigravity-update"], arguments: true },
        run: (input?: string) => runUpdate(input),
      }),
      tuiCommand("ui", {
        title: "ATool: UI settings",
        description: "Mode switch, model picker, sidebar limits/gauges, notifications",
        group: "ATool",
        slash: { name: "atool-ui", aliases: ["agy-ui", "antigravity-ui", "agy-settings", "atool-settings"] },
        run: () => openUiSettings(),
      }),
      tuiCommand("intro", {
        title: "ATool: welcome intro",
        description: "Open the ATool overview and the GitHub star shortcut (/atool-intro)",
        group: "ATool",
        slash: { name: "atool-intro", aliases: ["agy-intro", "antigravity-intro"] },
        run: () => openIntroWithStatus(),
      }),
      tuiCommand("providers", {
        title: "ATool: models in other apps",
        description: "Choose which OpenCode providers and models Antigravity, Claude Code and Codex list",
        group: "ATool",
        slash: { name: "atool-providers", aliases: ["agy-providers", "antigravity-providers"] },
        run: () => openProviderSelector(),
      }),
      tuiCommand("sidebar", {
        title: "ATool: sidebar limits",
        description: "Toggle the Antigravity limits block in the sidebar (shortcut-only visibility)",
        group: "ATool",
        slash: { name: "atool-sidebar", aliases: ["agy-sidebar", "antigravity-sidebar"] },
        run: () => {
          updateSidebarReveal((draft) => {
            draft.visible = !draft.visible
          })
        },
      }),
    ].filter((command): command is NonNullable<typeof command> => Boolean(command))

    const sidebarVisible = (): boolean => {
      if (!uiSettings.sidebarContext) return false
      const visibility = uiSettings.sidebarVisibility
      if (visibility === "antigravity") return isAntigravityModel()
      if (visibility === "shortcut") return sidebarReveal.visible
      return true
    }
    const quotaPercent = (fraction: number, options: { readonly minVisible?: boolean } = {}): string =>
      formatPercentFraction(fraction, { ...options, mode: uiSettings.sidebarPercentFormat })
    const sidebarRingWidth = (): number => {
      const value = Math.round(Number(uiSettings.sidebarRingWidth))
      return Number.isFinite(value)
        ? Math.max(SIDEBAR_RING_WIDTH.min, Math.min(SIDEBAR_RING_WIDTH.max, value))
        : SIDEBAR_RING_WIDTH.default
    }
    const sidebarRingHeight = (): number => {
      const value = Math.round(Number(uiSettings.sidebarRingHeight))
      return Number.isFinite(value)
        ? Math.max(SIDEBAR_RING_HEIGHT.min, Math.min(SIDEBAR_RING_HEIGHT.max, value))
        : SIDEBAR_RING_HEIGHT.default
    }
    const sidebarPrimaryColor = (): string =>
      SIDEBAR_COLOR_HEX[uiSettings.sidebarColor as SidebarColorName] ?? pageTextColor
    const sidebarSecondaryColor = (): string =>
      SIDEBAR_COLOR_HEX[uiSettings.sidebarSecondaryColor as SidebarColorName] ?? pageMutedColor
    const sidebarSessionText = (data: ReturnType<typeof sidebarData>): string => {
      const session = data.session
      if (!session?.found) return "Session: no Antigravity usage yet"
      const parts = [
        session.cost !== undefined ? formatUsdShort(session.cost) : "—",
        session.tokens !== undefined ? `${formatCompactCount(session.tokens)} tok` : "? tok",
        ...(session.turns !== undefined ? [`${session.turns} turn${session.turns === 1 ? "" : "s"}`] : []),
      ]
      return `Session: ${parts.join(" · ")}`
    }
    const sidebarNow = (): number => (Number.isFinite(sidebarState.now) ? sidebarState.now : Date.now())
    const sidebarBucketExtras = (bucket: ReturnType<typeof sidebarData>["buckets"][number]): string[] => {
      const extras: string[] = []
      if (uiSettings.sidebarSessionPercent) {
        extras.push(`Session ${quotaPercent(bucket.sessionUsed, { minVisible: true })} used`)
      }
      if (uiSettings.sidebarResetTime) {
        if (bucket.remaining >= 0.99995 && bucket.source !== "opencode-go") {
          extras.push("resets: enter first message to start")
        } else if (bucket.resetAt) {
          const countdown = formatResetCountdown(bucket.resetAt, sidebarNow())
          if (countdown) extras.push(countdown === "now" ? "resets now" : `resets in ${countdown}`)
        }
      }
      return extras
    }
    const renderSidebarText = () => {
      const data = sidebarData()
      return (
        <box flexDirection="column">
          {data.buckets.length === 0 ? (
            <text fg={sidebarSecondaryColor()} wrapMode="word">
              {data.error ? "Limit: unavailable" : "Limit: loading…"}
            </text>
          ) : (
            data.buckets.map((bucket) => {
              const pct = quotaPercent(bucket.remaining)
              const extras = sidebarBucketExtras(bucket)
              return (
                <text fg={sidebarPrimaryColor()} wrapMode="word">
                  {`● ${bucket.label}  ${pct} left${extras.length ? ` · ${extras.join(" · ")}` : ""}`}
                </text>
              )
            })
          )}
          <text fg={sidebarSecondaryColor()} wrapMode="word">
            {sidebarSessionText(data)}
          </text>
        </box>
      )
    }
    const renderSidebarBars = () => {
      const data = sidebarData()
      const cells = 12
      return (
        <box flexDirection="column">
          {data.buckets.length === 0 ? (
            <text fg={sidebarSecondaryColor()} wrapMode="word">
              {data.error ? "Limit: unavailable" : "Limit: loading…"}
            </text>
          ) : (
            data.buckets.map((bucket) => {
              const pct = quotaPercent(bucket.remaining)
              const used = quotaPercent(1 - bucket.remaining)
              const filled = Math.max(0, Math.min(cells, Math.round(bucket.remaining * cells)))
              const extras = sidebarBucketExtras(bucket)
              return (
                <box flexDirection="column" marginBottom={1}>
                  <text fg={pageMutedColor} wrapMode="word">
                    {bucket.label}
                  </text>
                  <box flexDirection="row">
                    {Array.from({ length: cells }, (_, index) => (
                      <text fg={index < filled ? sidebarPrimaryColor() : sidebarSecondaryColor()}>
                        {index < filled ? "█" : "░"}
                      </text>
                    ))}
                    <text fg={sidebarPrimaryColor()}>{` ${pct}`}</text>
                  </box>
                  <text fg={pageMutedColor} wrapMode="word">
                    {`${pct} left · ${used} used${extras.length ? ` · ${extras.join(" · ")}` : ""}`}
                  </text>
                </box>
              )
            })
          )}
          <text fg={sidebarSecondaryColor()} wrapMode="word">
            {sidebarSessionText(data)}
          </text>
        </box>
      )
    }
    const renderSidebarRing = () => {
      const data = sidebarData()
      const width = sidebarRingWidth()
      const height = sidebarRingHeight()
      return (
        <box flexDirection="column">
          {data.buckets.length === 0 ? (
            <text fg={sidebarSecondaryColor()} wrapMode="word">
              {data.error ? "Limit: unavailable" : "Limit: loading…"}
            </text>
          ) : (
            data.buckets.map((bucket) => {
              const pct = quotaPercent(bucket.remaining)
              const rows = buildRingRows(
                bucket.remaining,
                sidebarPrimaryColor(),
                sidebarSecondaryColor(),
                pct,
                width,
                height,
              )
              const extras = sidebarBucketExtras(bucket)
              return (
                <box flexDirection="column" alignItems="center" marginBottom={1}>
                  {rows.map((row) => (
                    <box flexDirection="row">
                      {ringRowRuns(row).map((run) => (
                        <text fg={run.color}>{run.text}</text>
                      ))}
                    </box>
                  ))}
                  <text fg={sidebarPrimaryColor()} wrapMode="word">
                    {`${bucket.label} · ${pct} left`}
                  </text>
                  {extras.map((extra) => (
                    <text fg={pageMutedColor} wrapMode="word">
                      {extra}
                    </text>
                  ))}
                </box>
              )
            })
          )}
          <text fg={sidebarSecondaryColor()} wrapMode="word">
            {sidebarSessionText(data)}
          </text>
        </box>
      )
    }

    const renderModelPanel = () => {
      const current = context.ui.model.current()
      const models = modelPanelModels()
      return (
        <box
          flexDirection="column"
          border={true}
          borderStyle="rounded"
          borderColor={pageMutedColor}
          paddingLeft={1}
          paddingRight={1}
          paddingBottom={1}
          marginBottom={1}
          flexShrink={0}
        >
          <box flexDirection="row" justifyContent="space-between" flexShrink={0}>
            <text fg={pageTextColor} wrapMode="word">
              <b>Antigravity models</b>
            </text>
            <text fg={pageMutedColor}>↑↓ model · ←→ variant · Enter · Esc</text>
          </box>
          {models.length === 0 ? (
            <text fg={pageMutedColor}>Loading models…</text>
          ) : (
            models.map((model) => {
              const isCurrent = current?.providerID === "antigravity" && current.modelID === model.id
              const isCursor = modelPanelState.cursorModel === model.id
              const defaultVariant = defaultVariantForModel(model)
              return (
                <box flexDirection="row" gap={1} flexShrink={0}>
                  <text
                    fg={isCursor || isCurrent ? sidebarPrimaryColor() : pageMutedColor}
                    onMouseUp={(event: any) => {
                      event?.stopPropagation?.()
                      updateModelPanelState((draft) => {
                        draft.cursorModel = model.id
                        draft.cursorVariant = defaultVariant
                      })
                      void chooseModel(model.id, defaultVariant || undefined)
                    }}
                  >
                    {`${isCursor ? "▸" : " "}${isCurrent ? "●" : "○"} ${model.name}`}
                  </text>
                  {model.variants.length > 0 ? (
                    <box flexDirection="row" gap={1}>
                      {model.variants.map((variant) => {
                        const active = isCurrent && current?.variant === variant
                        const focused = isCursor && modelPanelState.cursorVariant === variant
                        const label = effortDisplayLabel(variant)
                        return (
                          <text
                            fg={active || focused ? sidebarPrimaryColor() : pageMutedColor}
                            onMouseUp={(event: any) => {
                              event?.stopPropagation?.()
                              updateModelPanelState((draft) => {
                                draft.cursorModel = model.id
                                draft.cursorVariant = variant
                              })
                              void chooseModel(model.id, variant)
                            }}
                          >
                            {active ? `[${label}]` : focused ? `‹${label}›` : label}
                          </text>
                        )
                      })}
                    </box>
                  ) : null}
                </box>
              )
            })
          )}
        </box>
      )
    }

    if (tuiOptions.enabled) {
      context.ui.slot({
        append: "session.composer.top",
        render: () => (
          <>
            {modelPanelVisible() ? renderModelPanel() : null}
          </>
        ),
      })
      context.ui.slot({
        append: "prompt.footer.status",
        render: (slotInput: any) => {
          // The slot render body runs once, untracked. Reactive reads must stay
          // inside JSX expressions (or helpers called from them) so Solid can
          // update the label, color and click behavior without remounting.
          const currentTask = () => {
            const sid: string | undefined = slotInput?.sessionID ?? currentSessionID()
            const taskState = currentTaskIndicator()
            const sessionPlan = sid ? taskState.sessions[sid] : undefined
            if (isTaskTransportPlan(sessionPlan)) {
              return { sid, plan: sessionPlan as string, pending: false }
            }
            if (isTaskTransportPlan(taskState.pending)) {
              return { sid, plan: taskState.pending as string, pending: true }
            }
            return { sid, plan: undefined as string | undefined, pending: false }
          }
          const effectiveTransport = (): AntigravityTransport => {
            const task = currentTask()
            return isTaskTransportPlan(task.plan) ? taskPlanCurrent(task.plan) : modeIndicator.transport
          }
          const indicatorLabel = (): string => {
            const task = currentTask()
            if (isTaskTransportPlan(task.plan)) return taskPlanIndicatorLabel(task.plan, task.pending)
            return modeIndicator.transport === "acp" ? "ACP" : "Direct"
          }
          const openIndicatorAction = () => {
            const task = currentTask()
            if (isTaskTransportPlan(task.plan) && !task.pending) {
              void runTaskMode(undefined, task.sid)
              return
            }
            if (isTaskTransportPlan(task.plan) && task.pending && !task.sid) {
              void runTaskMode(undefined, undefined)
              return
            }
            void toggleMode()
          }
          return (
            <>
              {isAntigravityModel() && uiSettings.showIndicator ? (
                <text
                  flexShrink={0}
                  wrapMode="none"
                  fg={
                    effectiveTransport() === "acp"
                      ? context.theme.text.feedback.warning.base
                      : context.theme.hue.interactive[200]
                  }
                  onMouseUp={(event: any) => {
                    event?.stopPropagation?.()
                    openIndicatorAction()
                  }}
                >
                  {indicatorLabel()}
                </text>
              ) : null}
            </>
          )
        },
      })
      // Optional Context sidebar extension: appended after the built-in
      // sidebar content so the original Context block stays untouched.
      context.ui.slot({
        append: "sidebar.content",
        render: () => (
          <>
            {sidebarVisible() ? (
              <box
                flexDirection="column"
                border={["top"]}
                borderColor={pageMutedColor}
                marginTop={1}
                paddingTop={1}
              >
                <text fg={pageMutedColor} wrapMode="word">
                  Antigravity
                </text>
                {uiSettings.sidebarStyle === "bars"
                  ? renderSidebarBars()
                  : uiSettings.sidebarStyle === "ring"
                    ? renderSidebarRing()
                    : renderSidebarText()}
              </box>
            ) : null}
          </>
        ),
      })
    }

    if (tuiOptions.enabled && tuiCommands.length > 0) {
      context.keymap.layer(() => ({
        mode: "global",
        priority: 10,
        commands: tuiCommands,
      }))
      // Model panel shortcuts: arrows navigate models/variants, Enter applies,
      // Escape closes. The layer only exists while the panel is visible in the
      // active session with an Antigravity model selected.
      context.keymap.layer(() => ({
        mode: "global",
        priority: 130,
        enabled: () => modelPanelVisible(),
        commands: [
          {
            title: "ATool: previous model",
            group: "ATool",
            bind: "up",
            run: () => {
              if (!modelPanelVisible()) return false
              moveModelPanelCursor(-1)
            },
          },
          {
            title: "ATool: next model",
            group: "ATool",
            bind: "down",
            run: () => {
              if (!modelPanelVisible()) return false
              moveModelPanelCursor(1)
            },
          },
          {
            title: "ATool: previous model variant",
            group: "ATool",
            bind: "left",
            run: () => {
              if (!modelPanelVisible()) return false
              moveModelPanelVariant(-1)
            },
          },
          {
            title: "ATool: next model variant",
            group: "ATool",
            bind: "right",
            run: () => {
              if (!modelPanelVisible()) return false
              moveModelPanelVariant(1)
            },
          },
          {
            title: "ATool: apply model selection",
            group: "ATool",
            bind: "return",
            run: () => {
              if (!modelPanelVisible()) return false
              applyModelPanelCursor()
            },
          },
          {
            title: "ATool: close model panel",
            group: "ATool",
            bind: "escape",
            run: () => {
              if (!modelPanelVisible()) return false
              closeModelPanel()
            },
          },
        ],
      }))
      // Escape closes the Antigravity page/tab and returns to the previous
      // route. This layer only exists while the Antigravity page is active.
      context.keymap.layer(() => ({
        mode: "global",
        priority: 100,
        enabled: () => isAntigravityPageOpen(),
        commands: [
          {
            title: "ATool: close page",
            group: "ATool",
            bind: "escape",
            run: () => {
              if (!isAntigravityPageOpen()) return false
              closeAntigravityPage()
            },
          },
        ],
      }))
      // Summary dialog shortcuts: 1/2/3 switch Short/Normal/Long, M opens the
      // full Antigravity page/tab, Escape closes the dialog.
      context.keymap.layer(() => ({
        mode: "global",
        priority: 120,
        enabled: () => summaryState.open,
        commands: [
          {
            title: "ATool: summary short",
            group: "ATool",
            bind: "1",
            run: () => {
              if (!summaryState.open) return false
              setSummaryLevel("short")
            },
          },
          {
            title: "ATool: summary normal",
            group: "ATool",
            bind: "2",
            run: () => {
              if (!summaryState.open) return false
              setSummaryLevel("normal")
            },
          },
          {
            title: "ATool: summary long",
            group: "ATool",
            bind: "3",
            run: () => {
              if (!summaryState.open) return false
              setSummaryLevel("long")
            },
          },
          {
            title: "ATool: summary more info",
            group: "ATool",
            bind: "m",
            run: () => {
              if (!summaryState.open) return false
              openSummaryMoreInfo()
            },
          },
          {
            title: "ATool: close summary",
            group: "ATool",
            bind: "escape",
            run: () => {
              if (!summaryState.open) return false
              closeSummaryDialog()
            },
          },
        ],
      }))
      // Welcome card shortcuts: arrows/j/k and PgUp/PgDn scroll, Home/End jump,
      // Enter or Escape dismisses the welcome intro dialog.
      context.keymap.layer(() => ({
        mode: "global",
        priority: 125,
        enabled: () => introState.open,
        commands: [
          {
            title: "ATool: start welcome card",
            group: "ATool",
            bind: "return",
            run: () => {
              if (!introState.open) return false
              closeIntroDialog()
            },
          },
          {
            title: "ATool: close welcome card",
            group: "ATool",
            bind: "escape",
            run: () => {
              if (!introState.open) return false
              closeIntroDialog()
            },
          },
          {
            title: "ATool: welcome card scroll up",
            group: "ATool",
            bind: "up",
            run: () => {
              if (!introState.open) return false
              scrollIntroBy(-1)
            },
          },
          {
            title: "ATool: welcome card scroll up line",
            group: "ATool",
            bind: "k",
            run: () => {
              if (!introState.open) return false
              scrollIntroBy(-1)
            },
          },
          {
            title: "ATool: welcome card scroll down",
            group: "ATool",
            bind: "down",
            run: () => {
              if (!introState.open) return false
              scrollIntroBy(1)
            },
          },
          {
            title: "ATool: welcome card scroll down line",
            group: "ATool",
            bind: "j",
            run: () => {
              if (!introState.open) return false
              scrollIntroBy(1)
            },
          },
          {
            title: "ATool: welcome card page up",
            group: "ATool",
            bind: "pageup",
            run: () => {
              if (!introState.open) return false
              scrollIntroBy(-introPageSize())
            },
          },
          {
            title: "ATool: welcome card page down",
            group: "ATool",
            bind: "pagedown",
            run: () => {
              if (!introState.open) return false
              scrollIntroBy(introPageSize())
            },
          },
          {
            title: "ATool: welcome card scroll to top",
            group: "ATool",
            bind: "home",
            run: () => {
              if (!introState.open) return false
              scrollIntroTo(0)
            },
          },
          {
            title: "ATool: welcome card scroll to bottom",
            group: "ATool",
            bind: "end",
            run: () => {
              if (!introState.open) return false
              scrollIntroTo(Infinity)
            },
          },
        ],
      }))
    }

    const disposeAntigravityPage = tuiOptions.enabled
      ? context.ui.router.register({
          name: "antigravity",
          render: () => (
            <box
              flexDirection="column"
              flexGrow={1}
              width="100%"
              height="100%"
              paddingLeft={2}
              paddingRight={2}
              paddingTop={1}
              paddingBottom={1}
              onKeyDown={handlePageKeyDown}
            >
              <box
                flexDirection="column"
                flexShrink={0}
                border={["bottom"]}
                borderColor={pageMutedColor}
                paddingBottom={1}
              >
                <text fg={pageTextColor} wrapMode="word">
                  <b>{pageState.title || "Antigravity"}</b>
                </text>
                {pageState.subtitle ? (
                  <text fg={pageMutedColor} wrapMode="word">
                    {pageState.subtitle}
                  </text>
                ) : null}
              </box>
              <box flexDirection="column" flexGrow={1} marginTop={1}>
                <scrollbox
                  flexGrow={1}
                  width="100%"
                  height="100%"
                  scrollY={true}
                  scrollX={false}
                  focused={true}
                  stickyScroll={false}
                  onKeyDown={handlePageKeyDown}
                >
                  <box flexDirection="column">{renderStyledBody(pageState.body)}</box>
                </scrollbox>
              </box>
              <box
                flexDirection="column"
                flexShrink={0}
                marginTop={1}
                border={["top"]}
                borderColor={pageMutedColor}
                paddingTop={1}
              >
                <text fg={pageMutedColor} wrapMode="word">
                  {pageState.footer || "↑/↓ PgUp/PgDn or mouse wheel to scroll · Esc to go back"}
                </text>
              </box>
            </box>
          ),
        })
      : undefined

    syncModeIndicator()
    syncTaskIndicator()
    syncUiSettings()
    if (uiSettings.modelPanel) void loadModelCatalog()
    patchPromptModelClick()
    const refreshAfterActivity = () => {
      syncTaskIndicator()
      if (uiSettings.sidebarContext) {
        updateSidebarState((draft) => {
          draft.now = Date.now()
        })
        void refreshSidebarContext()
      }
    }
    const stopConfigUpdates = context.data.on("config.updated", () => {
      syncModeIndicator()
      syncTaskIndicator()
      syncUiSettings()
      if (uiSettings.sidebarContext) void refreshSidebarContext()
    })
    const stopIdleUpdates = context.data.on("session.idle", refreshAfterActivity)
    const stopSucceededUpdates = context.data.on("session.execution.succeeded", refreshAfterActivity)
    const stopUsageUpdates = context.data.on("session.usage.updated" as any, refreshAfterActivity)
    const modeSyncTimer = setInterval(() => {
      syncModeIndicator()
      syncTaskIndicator()
      syncUiSettings()
      if (modelPanelState.open) {
        const sessionID = currentSessionID() ?? ""
        if (!isAntigravityModel() || modelPanelState.sessionID !== sessionID) closeModelPanel()
      }
      if (uiSettings.modelPanel) patchPromptModelClick()
      if (uiSettings.sidebarContext) {
        updateSidebarState((draft) => {
          draft.now = Date.now()
        })
        void refreshSidebarContext()
      }
    }, 1000)
    modeSyncTimer.unref?.()
    if (uiSettings.sidebarContext) {
      updateSidebarState((draft) => {
        draft.now = Date.now()
      })
      void refreshSidebarContext()
    }
    void notifyAvailableUpdate()
    const updateCheckTimer = setInterval(() => {
      void notifyAvailableUpdate()
    }, UPDATE_RECHECK_INTERVAL_MS)
    updateCheckTimer.unref?.()
    startSyncWatcher()
    let installIntroTimer: ReturnType<typeof setTimeout> | undefined
    if (tuiOptions.enabled) {
      installIntroTimer = setTimeout(() => {
        installIntroTimer = undefined
        maybeShowInstallIntro()
      }, 1400)
      installIntroTimer.unref?.()
    }
    return () => {
      if (installIntroTimer) {
        clearTimeout(installIntroTimer)
        installIntroTimer = undefined
      }
      stopConfigUpdates()
      stopIdleUpdates()
      stopSucceededUpdates()
      stopUsageUpdates()
      clearInterval(modeSyncTimer)
      clearInterval(updateCheckTimer)
      unpatchPromptModelClick()
      disposeAntigravityPage?.()
      syncWatcher?.stop()
      syncWatcher = undefined
    }
  },
})
