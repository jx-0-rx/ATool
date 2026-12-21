import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export type AntigravityTransport = "acp" | "direct"

export const DEFAULT_TRANSPORT: AntigravityTransport = "direct"
export const TRANSPORT_ENV = "ANTIGRAVITY_TRANSPORT"

export function normalizeTransport(value: unknown): AntigravityTransport | undefined {
  if (typeof value !== "string") return undefined
  const normalized = value.trim().toLowerCase()
  if (normalized === "acp") return "acp"
  if (normalized === "direct" || normalized === "native") return "direct"
  return undefined
}

export function defaultConfigPath(): string {
  const configuredDir = process.env.OPENCODE_CONFIG_DIR?.trim() || process.env.ATOOL_CONFIG_DIR?.trim()
  const dir = configuredDir ? path.resolve(configuredDir) : path.join(os.homedir(), ".config", "opencode")
  const json = path.join(dir, "opencode.json")
  if (!fs.existsSync(json)) {
    const jsonc = path.join(dir, "opencode.jsonc")
    if (fs.existsSync(jsonc)) return jsonc
  }
  return json
}

/** Strip // and /* comments plus trailing commas so OpenCode JSONC configs can be read. */
function stripJsonc(text: string): string {
  let withoutComments = ""
  let inString = false
  let escape = false
  let lineComment = false
  let blockComment = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    const next = i + 1 < text.length ? text[i + 1]! : ""
    if (lineComment) {
      if (ch === "\n" || ch === "\r") {
        lineComment = false
        withoutComments += ch
      }
      continue
    }
    if (blockComment) {
      if (ch === "*" && next === "/") {
        blockComment = false
        i++
      }
      continue
    }
    if (inString) {
      withoutComments += ch
      if (escape) escape = false
      else if (ch === "\\") escape = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      withoutComments += ch
      continue
    }
    if (ch === "/" && next === "/") {
      lineComment = true
      i++
      continue
    }
    if (ch === "/" && next === "*") {
      blockComment = true
      i++
      continue
    }
    withoutComments += ch
  }

  let out = ""
  inString = false
  escape = false
  for (let i = 0; i < withoutComments.length; i++) {
    const ch = withoutComments[i]!
    if (inString) {
      out += ch
      if (escape) escape = false
      else if (ch === "\\") escape = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      continue
    }
    if (ch === ",") {
      let j = i + 1
      while (j < withoutComments.length && /\s/.test(withoutComments[j]!)) j++
      if (withoutComments[j] === "}" || withoutComments[j] === "]") continue
    }
    out += ch
  }
  return out
}

function parseConfigText(raw: string): any {
  const text = raw.replace(/^\uFEFF/, "")
  if (!text.trim()) return {}
  return JSON.parse(stripJsonc(text))
}

export function readConfigFile(configPath: string = defaultConfigPath()): any {
  try {
    return parseConfigText(fs.readFileSync(configPath, "utf8"))
  } catch {
    return undefined
  }
}

function isAntigravityLocalPackage(packageValue: unknown): boolean {
  if (typeof packageValue !== "string") return false
  const normalized = packageValue.trim().replace(/\\/g, "/").toLowerCase()
  if (!normalized) return false
  return (
    normalized.includes("antigravity-local") ||
    normalized.endsWith("/antigravity-local") ||
    normalized.endsWith("opencode-antigravity-local")
  )
}

function findPluginEntry(config: any): { entry: any; index: number } | undefined {
  if (!config || typeof config !== "object" || !Array.isArray(config.plugins)) return undefined
  for (let index = 0; index < config.plugins.length; index++) {
    const entry = config.plugins[index]
    if (entry && typeof entry === "object" && isAntigravityLocalPackage(entry.package)) {
      return { entry, index }
    }
  }
  return undefined
}

export function readTransportFromConfig(config: unknown): AntigravityTransport | undefined {
  if (!config || typeof config !== "object") return undefined
  const plugin = findPluginEntry(config)
  if (plugin?.entry && typeof plugin.entry.options === "object" && plugin.entry.options) {
    const fromOptions = normalizeTransport(plugin.entry.options.transport)
    if (fromOptions) return fromOptions
  }
  return undefined
}

export const TRANSPORT_STATE_FILE = "antigravity-transport.json"

type TransportReadOptions = {
  readonly configPath?: string
  readonly transportPath?: string
  readonly env?: NodeJS.ProcessEnv
}

interface PersistedTransportState {
  readonly transport: AntigravityTransport
  readonly configTransport: AntigravityTransport | null
}

export function defaultTransportStatePath(options?: { readonly configPath?: string }): string {
  const override = process.env.ATOOL_TRANSPORT_FILE?.trim()
  if (override) return path.resolve(override)
  const configPath = options?.configPath ?? defaultConfigPath()
  return path.join(path.dirname(configPath), TRANSPORT_STATE_FILE)
}

function parseTransportState(raw: unknown): PersistedTransportState | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const transport = normalizeTransport((raw as Record<string, unknown>).transport)
  if (!transport) return undefined
  return {
    transport,
    configTransport: normalizeTransport((raw as Record<string, unknown>).configTransport) ?? null,
  }
}

function readTransportState(file: string): PersistedTransportState | undefined {
  try {
    return parseTransportState(JSON.parse(fs.readFileSync(file, "utf8")))
  } catch {
    return undefined
  }
}

/**
 * Resolves the active transport without mutating opencode.json.
 *
 * Precedence: environment override > live transport state file (while the
 * config option it was based on is unchanged) > `plugins[].options.transport`
 * in opencode.json > caller fallback. Editing `options.transport` in
 * opencode.json therefore still overrides a stale live state file.
 */
function readConfiguredTransport(options?: TransportReadOptions): AntigravityTransport | undefined {
  const configPath = options?.configPath ?? defaultConfigPath()
  const config = readConfigFile(configPath)
  const fromConfig = readTransportFromConfig(config) ?? null
  const statePath = options?.transportPath ?? defaultTransportStatePath({ configPath })
  const state = readTransportState(statePath)
  if (state) {
    // While opencode.json is temporarily unreadable (or absent), keep using
    // the live sidecar instead of briefly falling back to the default mode.
    if (config === undefined) return state.transport
    if (state.configTransport === fromConfig) return state.transport
  }
  return fromConfig ?? undefined
}

export function readTransport(options?: TransportReadOptions): AntigravityTransport {
  const env = options?.env ?? process.env
  const fromEnv = normalizeTransport(env?.[TRANSPORT_ENV])
  if (fromEnv) return fromEnv
  return readConfiguredTransport(options) ?? DEFAULT_TRANSPORT
}

/**
 * Resolves the active transport for a request. The environment override is
 * meant for tests and diagnostics; `settings.transport` is the value captured
 * when the model was built and is used only when neither the live state nor
 * the config option selects a transport.
 */
export function resolveTransport(settingsTransport?: unknown, options?: TransportReadOptions): AntigravityTransport {
  const env = options?.env ?? process.env
  const fromEnv = normalizeTransport(env?.[TRANSPORT_ENV])
  if (fromEnv) return fromEnv
  return readConfiguredTransport(options) ?? normalizeTransport(settingsTransport) ?? DEFAULT_TRANSPORT
}

export interface WriteTransportResult {
  readonly transport: AntigravityTransport
  readonly configPath: string
  readonly transportPath: string
  readonly changed: boolean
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

/**
 * Persists the selected transport in `antigravity-transport.json` next to
 * opencode.json instead of rewriting opencode.json. Rewriting opencode.json
 * makes OpenCode reload config and server plugins, which tears down and
 * re-registers the provider on every mode switch and causes slow switches
 * plus model/provider flicker. Requests select the transport per call, so no
 * provider/model reload is required.
 *
 * The current config option is recorded as a baseline so editing
 * `plugins[].options.transport` in opencode.json still takes effect.
 */
export function writeTransport(
  transport: AntigravityTransport,
  options?: { readonly configPath?: string; readonly transportPath?: string },
): WriteTransportResult {
  const normalized = normalizeTransport(transport)
  if (!normalized) throw new Error(`Invalid transport mode: ${String(transport)}`)
  const configPath = options?.configPath ?? defaultConfigPath()
  const transportPath = options?.transportPath ?? defaultTransportStatePath({ configPath })
  const configTransport = readTransportFromConfig(readConfigFile(configPath)) ?? null
  const previous = readTransportState(transportPath)
  const previousEffective =
    previous && previous.configTransport === configTransport ? previous.transport : undefined
  const content = `${JSON.stringify(
    {
      version: 1,
      transport: normalized,
      configTransport,
      updatedAt: Date.now(),
    },
    null,
    2,
  )}\n`
  writeFileAtomic(transportPath, content)
  return {
    transport: normalized,
    configPath,
    transportPath,
    changed: previousEffective !== normalized,
  }
}
