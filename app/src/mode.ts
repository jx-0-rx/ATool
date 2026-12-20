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

export function readTransport(options?: {
  readonly configPath?: string
  readonly env?: NodeJS.ProcessEnv
}): AntigravityTransport {
  const env = options?.env ?? process.env
  const fromEnv = normalizeTransport(env?.[TRANSPORT_ENV])
  if (fromEnv) return fromEnv
  const config = readConfigFile(options?.configPath ?? defaultConfigPath())
  return readTransportFromConfig(config) ?? DEFAULT_TRANSPORT
}

/**
 * Resolves the active transport. The environment override is meant for tests
 * and diagnostics; `settings.transport` is the value captured when the model
 * was built and is only a fallback when the config file cannot be read.
 */
export function resolveTransport(settingsTransport?: unknown, options?: {
  readonly configPath?: string
  readonly env?: NodeJS.ProcessEnv
}): AntigravityTransport {
  const env = options?.env ?? process.env
  const fromEnv = normalizeTransport(env?.[TRANSPORT_ENV])
  if (fromEnv) return fromEnv
  const config = readConfigFile(options?.configPath ?? defaultConfigPath())
  if (config !== undefined) {
    const fromConfig = readTransportFromConfig(config)
    if (fromConfig) return fromConfig
    return normalizeTransport(settingsTransport) ?? DEFAULT_TRANSPORT
  }
  return normalizeTransport(settingsTransport) ?? DEFAULT_TRANSPORT
}

export interface WriteTransportResult {
  readonly transport: AntigravityTransport
  readonly configPath: string
  readonly changed: boolean
}

/**
 * Persists the selected transport in opencode.json inside the options of the
 * `antigravity-local` plugin (`plugins[].options.transport`), preserving the
 * rest of the file. `providers.antigravity.settings` is not used because
 * OpenCode's config normalizer rejects reserved keys such as `transport`
 * inside the provider.
 */
export function writeTransport(
  transport: AntigravityTransport,
  options?: { readonly configPath?: string },
): WriteTransportResult {
  const normalized = normalizeTransport(transport)
  if (!normalized) throw new Error(`Invalid transport mode: ${String(transport)}`)
  const configPath = options?.configPath ?? defaultConfigPath()
  let config: any = {}
  try {
    const raw = fs.readFileSync(configPath, "utf8")
    config = parseConfigText(raw)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw new Error(
        `Could not read ${configPath} to change the mode: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) config = {}
  if (!Array.isArray(config.plugins)) config.plugins = []
  const plugin = findPluginEntry(config)
  if (!plugin) {
    throw new Error(
      `The antigravity-local plugin was not found in the plugins of ${configPath}; cannot save the mode without breaking the OpenCode configuration.`,
    )
  }
  if (!plugin.entry.options || typeof plugin.entry.options !== "object" || Array.isArray(plugin.entry.options)) {
    plugin.entry.options = {}
  }
  const previous = readTransportFromConfig(config)
  plugin.entry.options.transport = normalized
  fs.mkdirSync(path.dirname(configPath), { recursive: true })
  const content = `${JSON.stringify(config, null, 2)}\n`
  const tempPath = `${configPath}.tmp-${process.pid}-${Date.now()}`
  try {
    fs.writeFileSync(tempPath, content, "utf8")
    try {
      fs.renameSync(tempPath, configPath)
    } catch {
      fs.copyFileSync(tempPath, configPath)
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
  return { transport: normalized, configPath, changed: previous !== normalized }
}
