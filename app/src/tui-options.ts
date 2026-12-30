export const TUI_COMMAND_KEYS = [
  "mode",
  "task",
  "toggle",
  "import",
  "sync",
  "usage",
  "stats",
  "status",
  "reload",
  "update",
  "sidebar",
  "ui",
  "providers",
  "intro",
] as const
export type TuiCommandKey = (typeof TUI_COMMAND_KEYS)[number]

export interface TuiCommandDefaults {
  readonly key: TuiCommandKey
  readonly id: string
  readonly defaultBind: string | false
  /** Whether the command is shown in the Ctrl+P palette by default. */
  readonly defaultPalette?: boolean
}

export const TUI_COMMAND_DEFAULTS: Readonly<Record<TuiCommandKey, TuiCommandDefaults>> = {
  mode: { key: "mode", id: "antigravity.mode", defaultBind: "<leader>d", defaultPalette: true },
  task: { key: "task", id: "antigravity.task", defaultBind: "<leader>shift+t", defaultPalette: true },
  toggle: { key: "toggle", id: "antigravity.toggle", defaultBind: "tab", defaultPalette: false },
  import: { key: "import", id: "antigravity.import", defaultBind: "<leader>shift+i", defaultPalette: true },
  sync: { key: "sync", id: "antigravity.sync", defaultBind: "<leader>shift+y", defaultPalette: true },
  usage: { key: "usage", id: "antigravity.usage", defaultBind: "<leader>v", defaultPalette: true },
  stats: { key: "stats", id: "antigravity.stats", defaultBind: "<leader>shift+v", defaultPalette: true },
  status: { key: "status", id: "antigravity.status", defaultBind: "<leader>shift+s", defaultPalette: true },
  reload: { key: "reload", id: "antigravity.reload", defaultBind: "<leader>shift+r", defaultPalette: true },
  update: { key: "update", id: "antigravity.update", defaultBind: "<leader>shift+u", defaultPalette: true },
  sidebar: { key: "sidebar", id: "antigravity.sidebar", defaultBind: "<leader>shift+l", defaultPalette: false },
  ui: { key: "ui", id: "antigravity.ui", defaultBind: "<leader>shift+g", defaultPalette: true },
  providers: { key: "providers", id: "antigravity.providers", defaultBind: false, defaultPalette: true },
  intro: { key: "intro", id: "antigravity.intro", defaultBind: false, defaultPalette: true },
}

export interface TuiCommandSettings {
  readonly enabled: boolean
  readonly palette: boolean
  readonly slash: boolean
  readonly bind: string | false
}

export interface ResolvedTuiOptions {
  readonly enabled: boolean
  readonly updateNotifications: boolean
  readonly commands: Readonly<Record<TuiCommandKey, TuiCommandSettings>>
}

interface RawCommandOverride {
  enabled?: boolean
  palette?: boolean
  slash?: boolean
  bind?: string | false | null
}

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function normalizeBind(value: unknown): string | false | undefined {
  if (value === false || value === null) return false
  if (typeof value === "string" && value.trim()) return value.trim()
  return undefined
}

function commandKeyFromInput(value: unknown): TuiCommandKey | undefined {
  if (typeof value !== "string") return undefined
  const normalized = value.trim().toLowerCase()
  for (const key of TUI_COMMAND_KEYS) {
    if (normalized === key || normalized === TUI_COMMAND_DEFAULTS[key].id) return key
  }
  return undefined
}

function parseCommandOverride(value: unknown): RawCommandOverride | undefined {
  if (value === false) return { enabled: false }
  if (value === true) return {}
  if (!isRecord(value)) return undefined
  const override: RawCommandOverride = {}
  if (typeof value.enabled === "boolean") override.enabled = value.enabled
  if (typeof value.palette === "boolean") override.palette = value.palette
  if (typeof value.slash === "boolean") override.slash = value.slash
  if (Object.hasOwn(value, "bind")) override.bind = value.bind as string | false | null
  return override
}

function mapCommands(value: unknown): Partial<Record<TuiCommandKey, RawCommandOverride>> {
  const result: Partial<Record<TuiCommandKey, RawCommandOverride>> = {}
  if (!isRecord(value)) return result
  for (const [rawKey, rawValue] of Object.entries(value)) {
    const key = commandKeyFromInput(rawKey)
    if (!key) continue
    const override = parseCommandOverride(rawValue)
    if (override) result[key] = override
  }
  return result
}

function mapShortcuts(value: unknown): {
  defaultDisabled: boolean
  binds: Partial<Record<TuiCommandKey, string | false>>
} {
  const result: { defaultDisabled: boolean; binds: Partial<Record<TuiCommandKey, string | false>> } = {
    defaultDisabled: false,
    binds: {},
  }
  if (!isRecord(value)) return result
  for (const [rawKey, rawValue] of Object.entries(value)) {
    const normalized = rawKey.trim().toLowerCase()
    if (normalized === "*" || normalized === "default") {
      const bind = normalizeBind(rawValue)
      if (bind === false) result.defaultDisabled = true
      continue
    }
    const key = commandKeyFromInput(rawKey)
    if (!key) continue
    const bind = normalizeBind(rawValue)
    if (bind !== undefined) result.binds[key] = bind
  }
  return result
}

function defaultCommandSettings(): Record<TuiCommandKey, TuiCommandSettings> {
  return Object.fromEntries(
    TUI_COMMAND_KEYS.map((key) => [
      key,
      {
        enabled: true,
        palette: TUI_COMMAND_DEFAULTS[key].defaultPalette !== false,
        slash: true,
        bind: TUI_COMMAND_DEFAULTS[key].defaultBind,
      },
    ]),
  ) as Record<TuiCommandKey, TuiCommandSettings>
}

function disabledCommands(): Record<TuiCommandKey, TuiCommandSettings> {
  return Object.fromEntries(
    TUI_COMMAND_KEYS.map((key) => [
      key,
      { enabled: false, palette: false, slash: false, bind: false },
    ]),
  ) as Record<TuiCommandKey, TuiCommandSettings>
}

/**
 * Resolves the plugin's `tui` option. `false` hides every ATool TUI command,
 * shortcut, slash command and startup update toast; an object can remove only
 * the menu entries, override shortcuts (`"*": false` disables unspecified
 * defaults) or configure each command individually. Backend RPCs are never
 * affected.
 */
export function resolveTuiOptions(raw: unknown): ResolvedTuiOptions {
  if (raw === false) {
    return { enabled: false, updateNotifications: false, commands: disabledCommands() }
  }
  if (raw === undefined || raw === true) {
    return { enabled: true, updateNotifications: true, commands: defaultCommandSettings() }
  }
  if (!isRecord(raw)) {
    return { enabled: true, updateNotifications: true, commands: defaultCommandSettings() }
  }
  const enabled = raw.enabled !== false
  if (!enabled) {
    return { enabled: false, updateNotifications: false, commands: disabledCommands() }
  }

  const palette = typeof raw.palette === "boolean" ? raw.palette : undefined
  const slash = raw.slash !== false
  const shortcuts = raw.shortcuts
  const globalShortcutOff = shortcuts === false
  const shortcutMap = isRecord(shortcuts) ? mapShortcuts(shortcuts) : { defaultDisabled: false, binds: {} }
  const commandOverrides = mapCommands(raw.commands)

  const commands = {} as Record<TuiCommandKey, TuiCommandSettings>
  for (const key of TUI_COMMAND_KEYS) {
    const override = commandOverrides[key]
    const shortcutBind = shortcutMap.binds[key]
    const fallbackBind = globalShortcutOff || shortcutMap.defaultDisabled ? false : TUI_COMMAND_DEFAULTS[key].defaultBind
    const bind =
      override && Object.hasOwn(override, "bind")
        ? normalizeBind(override.bind) ?? fallbackBind
        : shortcutBind !== undefined
          ? shortcutBind
          : fallbackBind
    const paletteDefault = palette ?? (TUI_COMMAND_DEFAULTS[key].defaultPalette !== false)
    const commandEnabled = override?.enabled !== false
    // An explicit per-command `true` wins over global/default false; only an explicit false disables.
    const paletteEnabled =
      override?.palette !== undefined ? override.palette !== false : paletteDefault && override?.palette !== false
    const slashEnabled =
      override?.slash !== undefined ? override.slash !== false : slash && override?.slash !== false
    commands[key] = {
      enabled: commandEnabled,
      palette: commandEnabled && paletteEnabled,
      slash: commandEnabled && slashEnabled,
      bind: commandEnabled ? bind : false,
    }
  }
  return {
    enabled: true,
    updateNotifications: raw.updateNotifications !== false,
    commands,
  }
}
