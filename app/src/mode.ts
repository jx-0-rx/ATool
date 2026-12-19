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
  if (normalized === "direct" || normalized === "directo" || normalized === "native") return "direct"
  return undefined
}

export function defaultConfigPath(): string {
  return path.join(os.homedir(), ".config", "opencode", "opencode.json")
}

function parseConfigText(raw: string): any {
  const text = raw.replace(/^\uFEFF/, "")
  if (!text.trim()) return {}
  return JSON.parse(text)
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
 * Persiste el transporte seleccionado en opencode.json dentro de las opciones
 * del plugin `antigravity-local` (`plugins[].options.transport`), preservando
 * el resto del fichero. No se usa `providers.antigravity.settings` porque el
 * normalizador de configuración de OpenCode rechaza claves reservadas como
 * `transport` dentro del proveedor.
 */
export function writeTransport(
  transport: AntigravityTransport,
  options?: { readonly configPath?: string },
): WriteTransportResult {
  const normalized = normalizeTransport(transport)
  if (!normalized) throw new Error(`Modo de transporte inválido: ${String(transport)}`)
  const configPath = options?.configPath ?? defaultConfigPath()
  let config: any = {}
  try {
    const raw = fs.readFileSync(configPath, "utf8")
    config = parseConfigText(raw)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw new Error(
        `No se pudo leer ${configPath} para cambiar el modo: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) config = {}
  if (!Array.isArray(config.plugins)) config.plugins = []
  const plugin = findPluginEntry(config)
  if (!plugin) {
    throw new Error(
      `No se encontró el plugin antigravity-local en plugins de ${configPath}; no se puede guardar el modo sin romper la configuración de OpenCode.`,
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
