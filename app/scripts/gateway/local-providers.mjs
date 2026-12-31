// Local provider catalog sources that work without a running OpenCode service:
// OpenCode config files (`opencode.json`/`opencode.jsonc`), a metadata-only
// catalog snapshot written by previous runs, and environment-only providers.

import fs from "node:fs"
import path from "node:path"
import {
  GENERIC_PROVIDER_DEFAULTS,
  KNOWN_PROVIDER_ENV,
  PROVIDER_DEFAULTS,
} from "./constants.mjs"
import {
  collectConfigProviders,
  detectProviderProtocol,
  resolveCatalogRoute,
} from "./providers.mjs"
import { gatewayCatalogFile, homeDir, writePrivateJson } from "./state.mjs"
import { isObject, mergeRawObject, uniqueStrings } from "./util.mjs"

const SNAPSHOT_VERSION = 1
const SNAPSHOT_STALE_MS = 24 * 60 * 60 * 1000
const MODEL_FETCH_TIMEOUT_MS = 8_000
const SENSITIVE_KEY =
  /^(authorization|proxy-authorization|x-api-key|x-goog-api-key|x-auth-token|api[-_]?key|cookie|set-cookie|password|secret|client[-_]?secret|auth[-_]?token|access[-_]?token|refresh[-_]?token|id[-_]?token|private[-_]?key|token)$/i

function configFileForEnv(env) {
  const override = env.ATOOL_OPENCODE_CONFIG?.trim()
  if (override) return path.resolve(override)
  const home = env.HOME || env.USERPROFILE || homeDir()
  const dir = env.OPENCODE_CONFIG_DIR?.trim()
    ? path.resolve(env.OPENCODE_CONFIG_DIR.trim())
    : env.ATOOL_CONFIG_DIR?.trim()
      ? path.resolve(env.ATOOL_CONFIG_DIR.trim())
      : env.XDG_CONFIG_HOME?.trim()
        ? path.join(path.resolve(env.XDG_CONFIG_HOME.trim()), "opencode")
        : path.join(home, ".config", "opencode")
  const jsonc = path.join(dir, "opencode.jsonc")
  const json = path.join(dir, "opencode.json")
  if (fs.existsSync(jsonc)) return jsonc
  if (fs.existsSync(json)) return json
  return json
}

/**
 * Parses OpenCode/OpenClaw JSONC/JSON5-lite config: comments, trailing commas,
 * single-quoted strings, unquoted identifier keys and basic JSON5 literals.
 */
export function parseJsonc(text) {
  const source = String(text ?? "").replace(/^\uFEFF/, "")
  let pos = 0
  const fail = (message) => {
    const line = source.slice(0, pos).split(/\r?\n/).length
    throw new SyntaxError(`${message} at line ${line}`)
  }
  const skip = () => {
    for (;;) {
      while (pos < source.length && /\s/.test(source[pos])) pos += 1
      if (source[pos] === "/" && source[pos + 1] === "/") {
        pos += 2
        while (pos < source.length && source[pos] !== "\n" && source[pos] !== "\r") pos += 1
        continue
      }
      if (source[pos] === "/" && source[pos + 1] === "*") {
        pos += 2
        while (pos < source.length && !(source[pos] === "*" && source[pos + 1] === "/")) pos += 1
        if (pos >= source.length) fail("Unterminated comment")
        pos += 2
        continue
      }
      break
    }
  }
  const parseString = () => {
    const quote = source[pos++]
    let out = ""
    while (pos < source.length) {
      const char = source[pos++]
      if (char === quote) return out
      if (char === "\n" || char === "\r") fail("Unterminated string")
      if (char !== "\\") {
        out += char
        continue
      }
      if (pos >= source.length) fail("Unterminated escape")
      const escape = source[pos++]
      const simple = { '"': '"', "'": "'", "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", "0": "\0" }
      if (escape in simple) {
        out += simple[escape]
        continue
      }
      if (escape === "\n") continue
      if (escape === "\r") {
        if (source[pos] === "\n") pos += 1
        continue
      }
      if (escape === "x" || escape === "u") {
        const length = escape === "x" ? 2 : 4
        const hex = source.slice(pos, pos + length)
        if (!new RegExp(`^[0-9a-fA-F]{${length}}$`).test(hex)) fail("Invalid Unicode escape")
        out += String.fromCharCode(parseInt(hex, 16))
        pos += length
        continue
      }
      out += escape
    }
    return fail("Unterminated string")
  }
  const parseIdentifier = () => {
    const match = /^[A-Za-z_$][A-Za-z0-9_$-]*/.exec(source.slice(pos))
    if (!match) fail("Expected a key or value")
    pos += match[0].length
    return match[0]
  }
  const parseNumber = () => {
    const match = /^[+-]?(?:0[xX][0-9a-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|Infinity|NaN)/.exec(source.slice(pos))
    if (!match) fail("Invalid number")
    pos += match[0].length
    const raw = match[0]
    if (/NaN$/.test(raw)) return NaN
    if (/Infinity$/.test(raw)) return raw.startsWith("-") ? -Infinity : Infinity
    if (/^[+-]?0[xX]/.test(raw)) {
      const value = parseInt(raw.replace(/^[+]/, ""), 16)
      return Number.isNaN(value) ? fail("Invalid number") : value
    }
    const value = Number(raw)
    return Number.isNaN(value) ? fail("Invalid number") : value
  }
  const parseValue = () => {
    skip()
    if (pos >= source.length) fail("Unexpected end of input")
    const char = source[pos]
    if (char === "{") {
      pos += 1
      const obj = {}
      skip()
      if (source[pos] === "}") {
        pos += 1
        return obj
      }
      for (;;) {
        skip()
        if (source[pos] === "}") {
          pos += 1
          return obj
        }
        const key = source[pos] === '"' || source[pos] === "'" ? parseString() : parseIdentifier()
        skip()
        if (source[pos] !== ":") fail("Expected ':'")
        pos += 1
        Object.defineProperty(obj, key, {
          value: parseValue(),
          enumerable: true,
          writable: true,
          configurable: true,
        })
        skip()
        if (source[pos] === ",") {
          pos += 1
          continue
        }
        if (source[pos] === "}") {
          pos += 1
          return obj
        }
        fail("Expected ',' or '}'")
      }
    }
    if (char === "[") {
      pos += 1
      const list = []
      skip()
      if (source[pos] === "]") {
        pos += 1
        return list
      }
      for (;;) {
        skip()
        if (source[pos] === "]") {
          pos += 1
          return list
        }
        list.push(parseValue())
        skip()
        if (source[pos] === ",") {
          pos += 1
          continue
        }
        if (source[pos] === "]") {
          pos += 1
          return list
        }
        fail("Expected ',' or ']'")
      }
    }
    if (char === '"' || char === "'") return parseString()
    if (char === "+" || char === "-" || char === "." || (char >= "0" && char <= "9")) return parseNumber()
    const word = parseIdentifier()
    if (word === "true") return true
    if (word === "false") return false
    if (word === "null") return null
    if (word === "Infinity") return Infinity
    if (word === "NaN") return NaN
    return fail(`Unexpected token '${word}'`)
  }
  const value = parseValue()
  skip()
  if (pos < source.length) fail("Unexpected trailing content")
  return value
}

function modelEntriesFromProvider(providerId, definition, providerPackage) {
  const models = definition?.models
  const entries = []
  const push = (key, value) => {
    const raw = isObject(value) ? value : {}
    const id = String(raw.id || key || raw.modelID || "").trim()
    if (!id) return
    const modelID = String(raw.modelID || raw.id || key || id).trim()
    entries.push({
      id,
      modelID,
      providerID: providerId,
      type: typeof raw.type === "string" ? raw.type : "chat",
      package: typeof raw.package === "string" ? raw.package : providerPackage,
      name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : id,
      family: typeof raw.family === "string" ? raw.family : undefined,
      description: typeof raw.description === "string" ? raw.description : undefined,
      enabled: raw.enabled !== false,
      limit: isObject(raw.limit) ? { ...raw.limit } : {},
      ...(isObject(raw.capabilities) ? { capabilities: { ...raw.capabilities } } : {}),
      ...(isObject(raw.modalities) ? { modalities: { ...raw.modalities } } : {}),
      ...(Array.isArray(raw.variants) ? { variants: raw.variants.map((item) => (isObject(item) ? { ...item } : item)) } : {}),
      ...(raw.experimental !== undefined ? { experimental: raw.experimental } : {}),
      ...(raw.cost !== undefined ? { cost: raw.cost } : {}),
      ...(isObject(raw.settings) ? { settings: { ...raw.settings } } : {}),
      ...(isObject(raw.headers) ? { headers: { ...raw.headers } } : {}),
      ...(isObject(raw.body) ? { body: { ...raw.body } } : {}),
      ...(isObject(raw.compatibility) ? { compatibility: { ...raw.compatibility } } : {}),
    })
  }
  if (Array.isArray(models)) {
    for (const item of models) push(item?.id || item?.modelID, item)
  } else if (isObject(models)) {
    for (const [key, value] of Object.entries(models)) push(key, value)
  }
  return entries
}

/** Reads providers and model definitions from the local OpenCode config file. */
export function readLocalProviderConfig(env = process.env) {
  const file = configFileForEnv(env)
  const result = {
    file,
    exists: false,
    providerConfigs: {},
    configProviders: {},
    models: [],
    error: undefined,
  }
  if (!fs.existsSync(file)) return result
  result.exists = true
  let config
  try {
    config = parseJsonc(fs.readFileSync(file, "utf8"))
  } catch (error) {
    result.error = `Could not parse ${file}: ${error instanceof Error ? error.message : String(error)}`
    return result
  }
  if (!isObject(config)) {
    result.error = `${file} must contain a JSON object`
    return result
  }
  const providers = isObject(config.providers)
    ? config.providers
    : isObject(config.provider)
      ? config.provider
      : {}
  for (const [rawId, rawDefinition] of Object.entries(providers)) {
    const id = String(rawId ?? "").trim()
    if (!id || !isObject(rawDefinition)) continue
    const definition = { ...rawDefinition }
    const providerPackage = typeof definition.package === "string" ? definition.package : ""
    const providerConfig = {
      id,
      name: typeof definition.name === "string" && definition.name.trim() ? definition.name.trim() : id,
      activation: typeof definition.activation === "string" ? definition.activation : "enabled",
      package: providerPackage,
      ...(typeof definition.canonical === "string" ? { canonical: definition.canonical } : {}),
      ...(typeof definition.integrationID === "string" ? { integrationID: definition.integrationID } : {}),
      ...(Array.isArray(definition.env) ? { env: definition.env.map(String) } : {}),
      settings: isObject(definition.settings) ? { ...definition.settings } : {},
      headers: isObject(definition.headers) ? { ...definition.headers } : {},
      body: isObject(definition.body) ? { ...definition.body } : {},
    }
    result.providerConfigs[id] = providerConfig
    result.configProviders[id] = {
      ...definition,
      settings: providerConfig.settings,
      headers: providerConfig.headers,
      body: providerConfig.body,
      package: providerPackage,
      ...(Array.isArray(definition.env) ? { env: definition.env.map(String) } : {}),
    }
    result.models.push(...modelEntriesFromProvider(id, definition, providerPackage))
  }
  return result
}

function isTemplateValue(value) {
  if (typeof value !== "string") return false
  const trimmed = value.trim()
  if (trimmed === "***" || trimmed === "") return true
  if (/^\{(?:env|ENV):[^}]+\}$/.test(trimmed) || /^\$\{[^}]+\}$/.test(trimmed)) return true
  // Mixed forms like "Bearer {env:KEY}" or "Token ${KEY}" are safe to keep (only a scheme + templates).
  return /^(?:(?:Bearer|Basic|Token|Bot)\s+)?(?:\{(?:env|ENV):[^}]+\}|\$\{[^}]+\})(?:\s+(?:\{(?:env|ENV):[^}]+\}|\$\{[^}]+\}))*$/i.test(
    trimmed,
  )
}

function sanitizeForSnapshot(value, key = "") {
  if (Array.isArray(value)) return value.map((item) => sanitizeForSnapshot(item))
  if (isObject(value)) {
    const out = {}
    for (const [name, item] of Object.entries(value)) {
      if (SENSITIVE_KEY.test(name)) {
        if (typeof item === "string" && isTemplateValue(item)) out[name] = item
        else if (isObject(item) || Array.isArray(item)) {
          const sanitized = sanitizeForSnapshot(item, name)
          if (Object.keys(sanitized).length > 0 || Array.isArray(sanitized) && sanitized.length > 0) out[name] = sanitized
        }
        continue
      }
      out[name] = sanitizeForSnapshot(item, name)
    }
    return out
  }
  return value
}

/** Persists metadata only (no resolved keys) so later starts can work while OpenCode is closed. */
export function writeCatalogSnapshot({ providers, models, configDocs }, env = process.env) {
  try {
    const file = env.ATOOL_OPENCODE_GATEWAY_CATALOG?.trim() ? path.resolve(env.ATOOL_OPENCODE_GATEWAY_CATALOG.trim()) : gatewayCatalogFile()
    const snapshot = {
      version: SNAPSHOT_VERSION,
      updatedAt: new Date().toISOString(),
      providers: sanitizeForSnapshot(Array.isArray(providers) ? providers : []),
      models: sanitizeForSnapshot(Array.isArray(models) ? models : []),
      configProviders: sanitizeForSnapshot(collectConfigProviders(configDocs)),
    }
    writePrivateJson(file, snapshot)
    return true
  } catch {
    return false
  }
}

export function readCatalogSnapshot(env = process.env) {
  const file = env.ATOOL_OPENCODE_GATEWAY_CATALOG?.trim() ? path.resolve(env.ATOOL_OPENCODE_GATEWAY_CATALOG.trim()) : gatewayCatalogFile()
  const empty = { file, valid: false, providers: [], models: [], configProviders: {}, updatedAt: undefined, ageMs: undefined, stale: false }
  if (!fs.existsSync(file)) return empty
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"))
    if (!isObject(parsed) || parsed.version !== SNAPSHOT_VERSION) return { ...empty, valid: false }
    const updatedAt = typeof parsed.updatedAt === "string" ? parsed.updatedAt : undefined
    const updatedMs = updatedAt ? Date.parse(updatedAt) : NaN
    const ageMs = Number.isFinite(updatedMs) ? Math.max(0, Date.now() - updatedMs) : undefined
    return {
      file,
      valid: true,
      providers: Array.isArray(parsed.providers) ? parsed.providers : [],
      models: Array.isArray(parsed.models) ? parsed.models : [],
      configProviders: isObject(parsed.configProviders) ? parsed.configProviders : {},
      updatedAt,
      ageMs,
      stale: ageMs !== undefined && ageMs > SNAPSHOT_STALE_MS,
    }
  } catch {
    return empty
  }
}

function fileSignature(file) {
  try {
    const stat = fs.statSync(file)
    return `${file}:${stat.mtimeMs}:${stat.size}`
  } catch {
    return `${file}:missing`
  }
}

/** Changes whenever the local config, snapshot or service descriptor changes. */
export function localCatalogSignature(env = process.env) {
  const configFile = configFileForEnv(env)
  const snapshotFile = env.ATOOL_OPENCODE_GATEWAY_CATALOG?.trim()
    ? path.resolve(env.ATOOL_OPENCODE_GATEWAY_CATALOG.trim())
    : env.ATOOL_OPENCODE_GATEWAY_STATE?.trim()
      ? path.join(path.dirname(path.resolve(env.ATOOL_OPENCODE_GATEWAY_STATE.trim())), "atool-opencode-gateway-catalog.json")
      : gatewayCatalogFile()
  const home = env.HOME || env.USERPROFILE || homeDir()
  const serviceFile = env.ATOOL_OPENCODE_SERVICE_FILE?.trim()
    ? path.resolve(env.ATOOL_OPENCODE_SERVICE_FILE.trim())
    : path.join(env.XDG_STATE_HOME?.trim() || path.join(home, ".local", "state"), "opencode", "service.json")
  return [fileSignature(configFile), fileSignature(snapshotFile), fileSignature(serviceFile)].join("|")
}

/** Diagnostics for doctor/status: local config validity, snapshot age and env providers. */
export function localCatalogReport(env = process.env) {
  const local = readLocalProviderConfig(env)
  const snapshot = readCatalogSnapshot(env)
  const envProviders = []
  for (const id of Object.keys(GENERIC_PROVIDER_DEFAULTS)) if (hasConfiguredEnvKey(id, env)) envProviders.push(id)
  for (const id of Object.keys(PROVIDER_DEFAULTS)) if (hasConfiguredEnvKey(id, env) && !envProviders.includes(id)) envProviders.push(id)
  const source = local.exists && (local.error === undefined || Object.keys(local.providerConfigs).length > 0)
    ? "local-config"
    : snapshot.valid
      ? "catalog-snapshot"
      : envProviders.length > 0
        ? "environment"
        : "none"
  return {
    source,
    configFile: local.file,
    configExists: local.exists,
    configError: local.error,
    configProviders: Object.keys(local.providerConfigs).length,
    configModels: local.models.length,
    snapshotFile: snapshot.file,
    snapshotValid: snapshot.valid,
    snapshotUpdatedAt: snapshot.updatedAt,
    snapshotAgeMs: snapshot.ageMs,
    snapshotStale: Boolean(snapshot.stale),
    envProviders,
  }
}

function providerEnvSuffix(id) {
  return String(id ?? "").trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_")
}

function baseUrlOverride(id, env) {
  const suffix = providerEnvSuffix(id)
  const keys = [`ATOOL_${suffix}_BASE_URL`]
  if (id === "opencode-go") keys.push("OPENCODE_GO_BASE_URL", "ATOOL_OPENCODE_GATEWAY_BASE_URL")
  if (id === "opencode") keys.push("OPENCODE_BASE_URL", "ATOOL_OPENCODE_GATEWAY_BASE_URL")
  for (const key of keys) {
    if (typeof env[key] === "string" && env[key].trim()) return env[key].trim()
  }
  return ""
}

function defaultBaseUrl(id) {
  return GENERIC_PROVIDER_DEFAULTS[id]?.baseURL || PROVIDER_DEFAULTS[id]?.baseURL || ""
}

function envNamesFor(id, providerConfig, configProvider) {
  const suffix = providerEnvSuffix(id)
  const lower = id.toLowerCase()
  return uniqueStrings([
    ...(Array.isArray(configProvider?.env) ? configProvider.env : []),
    ...(Array.isArray(providerConfig?.env) ? providerConfig.env : []),
    ...(KNOWN_PROVIDER_ENV[id] || []),
    ...(KNOWN_PROVIDER_ENV[lower] || []),
    `ATOOL_${suffix}_API_KEY`,
  ])
}

function hasConfiguredEnvKey(id, env) {
  const lower = id.toLowerCase()
  return envNamesFor(id, undefined, undefined).some((name) => typeof env[name] === "string" && env[name].length > 0) ||
    (KNOWN_PROVIDER_ENV[lower] || []).some((name) => typeof env[name] === "string" && env[name].length > 0)
}

function defaultPackageFor(id) {
  if (id === "anthropic") return "@opencode/ai/providers/anthropic"
  if (id === "google" || id === "google-ai-plan") return "@opencode/ai/providers/google"
  return "@opencode/ai/providers/openai-compatible"
}

function providerDefinition(id, existingProvider, existingConfig, env) {
  const label = GENERIC_PROVIDER_DEFAULTS[id]?.label || PROVIDER_DEFAULTS[id]?.label || id
  const override = baseUrlOverride(id, env)
  const baseURL = override || defaultBaseUrl(id)
  const provider = {
    id,
    name: existingProvider?.name || existingConfig?.name || label,
    activation: existingProvider?.activation || "enabled",
    package: existingProvider?.package || existingConfig?.package || defaultPackageFor(id),
    ...(existingProvider?.canonical || existingConfig?.canonical
      ? { canonical: existingProvider.canonical || existingConfig.canonical }
      : {}),
    ...(existingProvider?.integrationID || existingConfig?.integrationID
      ? { integrationID: existingProvider.integrationID || existingConfig.integrationID }
      : {}),
    env: envNamesFor(id, existingProvider, existingConfig),
    settings: {
      ...(baseURL ? { baseURL } : {}),
      ...(isObject(existingProvider?.settings) ? existingProvider.settings : {}),
      ...(isObject(existingConfig?.settings) ? existingConfig.settings : {}),
      ...(override ? { baseURL: override } : {}),
    },
    headers: mergeRawObject(existingProvider?.headers, existingConfig?.headers),
    body: mergeRawObject(existingProvider?.body, existingConfig?.body),
  }
  const config = {
    ...(isObject(existingConfig) ? existingConfig : {}),
    package: provider.package,
    env: provider.env,
    settings: provider.settings,
    headers: provider.headers,
    body: provider.body,
  }
  return { provider, config }
}

function parseModelListPayload(protocol, payload, providerId, providerPackage) {
  const raw =
    protocol === "google-gemini"
      ? Array.isArray(payload?.models)
        ? payload.models
        : []
      : Array.isArray(payload?.data)
        ? payload.data
        : Array.isArray(payload)
          ? payload
          : []
  const models = []
  for (const item of raw) {
    if (!item || typeof item !== "object") continue
    if (protocol === "google-gemini") {
      const id = String(item.name || item.id || item.modelID || "").trim().replace(/^models\//, "")
      if (!id) continue
      if (Array.isArray(item.supportedGenerationMethods) && !item.supportedGenerationMethods.includes("generateContent")) continue
      models.push({
        id,
        modelID: id,
        providerID: providerId,
        type: item.type || "chat",
        package: providerPackage,
        name: item.displayName || item.name || id,
        enabled: true,
        limit: {
          ...(Number(item.inputTokenLimit) > 0 ? { context: Number(item.inputTokenLimit) } : {}),
          ...(Number(item.outputTokenLimit) > 0 ? { output: Number(item.outputTokenLimit) } : {}),
        },
        capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
        settings: {},
        headers: {},
        cost: [],
      })
      continue
    }
    if (item.type && item.type !== "chat" && item.type !== "model") continue
    const id = String(item.id || item.modelID || item.name || "").trim()
    if (!id) continue
    models.push({
      id,
      modelID: String(item.modelID || item.id || id).trim(),
      providerID: providerId,
      type: "chat",
      package: providerPackage,
      name: String(item.name || item.display_name || item.displayName || id),
      enabled: item.enabled !== false,
      limit: isObject(item.limit) ? { ...item.limit } : {},
      ...(isObject(item.capabilities) ? { capabilities: { ...item.capabilities } } : {}),
      ...(isObject(item.modalities) ? { modalities: { ...item.modalities } } : {}),
      ...(isObject(item.settings) ? { settings: { ...item.settings } } : {}),
      ...(isObject(item.headers) ? { headers: { ...item.headers } } : {}),
      ...(isObject(item.body) ? { body: { ...item.body } } : {}),
      ...(item.cost !== undefined ? { cost: item.cost } : {}),
    })
  }
  return models
}

async function fetchProviderModels({ providerId, provider, config, env }) {
  const probe = { id: "__list__", modelID: "__list__", package: provider.package }
  const protocolInfo = detectProviderProtocol(providerId, provider, config, probe)
  if (protocolInfo.protocol === "unsupported") throw new Error(protocolInfo.reason || `Provider '${providerId}' is not supported.`)
  if (protocolInfo.protocol === "opencode-session") {
    throw new Error(`Provider '${providerId}' needs OpenCode's service or sign-in; it cannot be read from local configuration alone.`)
  }
  const route = resolveCatalogRoute({
    providerId,
    protocolInfo,
    providerConfig: provider,
    configProvider: config,
    model: probe,
    activeCredentials: new Map(),
    env,
  })
  if (route.protocol === "opencode-session" || !route.baseURL) {
    throw new Error(`Provider '${providerId}' has no static endpoint/credentials for direct model discovery.`)
  }
  const baseURL = String(route.baseURL).replace(/\/+$/, "")
  const headers = { ...(isObject(route.headers) ? route.headers : {}), accept: "application/json" }
  const hasHeaderCI = (name) => Object.keys(headers).some((key) => key.toLowerCase() === name.toLowerCase())
  const apiKey = route.apiKey || ""
  let url
  if (route.protocol === "anthropic-messages") {
    if (apiKey) {
      if (route.authType === "bearer") {
        if (!hasHeaderCI("authorization")) headers.authorization = `Bearer ${apiKey}`
      } else if (!hasHeaderCI("x-api-key")) headers["x-api-key"] = apiKey
    }
    if (!hasHeaderCI("anthropic-version")) headers["anthropic-version"] = "2023-06-01"
    url = /\/v1$/i.test(baseURL) ? `${baseURL}/models` : `${baseURL}/v1/models`
  } else if (route.protocol === "google-gemini") {
    if (apiKey) {
      if (route.authType === "oauth") {
        if (!hasHeaderCI("authorization")) headers.authorization = `Bearer ${apiKey}`
      } else if (!hasHeaderCI("x-goog-api-key")) headers["x-goog-api-key"] = apiKey
    }
    const apiBase = /\/(v1beta|v1alpha|v1)$/i.test(baseURL) ? baseURL : `${baseURL}/v1beta`
    url = `${apiBase}/models`
  } else {
    if (apiKey) {
      if (route.authType === "azure-key") {
        if (!hasHeaderCI("api-key")) headers["api-key"] = apiKey
      } else if (!hasHeaderCI("authorization")) headers.authorization = `Bearer ${apiKey}`
    }
    const chatBase = baseURL.replace(/\/chat\/completions$/i, "").replace(/\/responses$/i, "")
    url = `${chatBase}/models`
  }
  let response
  try {
    response = await fetch(url, { headers, signal: AbortSignal.timeout(MODEL_FETCH_TIMEOUT_MS) })
  } catch (error) {
    throw new Error(`Could not read models from ${url}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!response.ok) throw new Error(`GET ${url} returned ${response.status}`)
  const payload = await response.json().catch(() => undefined)
  if (!payload) throw new Error(`Could not read models from ${url}: invalid JSON`)
  return parseModelListPayload(route.protocol, payload, providerId, provider.package)
}

function mergeProviderEntries(base, extra) {
  return {
    ...base,
    ...extra,
    settings: mergeRawObject(base?.settings, extra?.settings),
    headers: mergeRawObject(base?.headers, extra?.headers),
    body: mergeRawObject(base?.body, extra?.body),
  }
}

/**
 * Builds the provider/model catalog from local OpenCode config, the on-disk
 * snapshot and environment credentials when the OpenCode service is unavailable.
 */
export async function loadFallbackProviders({
  options = {},
  env = process.env,
  serviceError,
  fetchMissingModels = true,
} = {}) {
  const provider = String(options.provider ?? "all").trim() || "all"
  const targetOnly = provider !== "all" ? provider : null
  const providersFilter = Array.isArray(options.providersFilter) ? options.providersFilter.map(String) : []
  const includeSet = !targetOnly && providersFilter.length > 0 ? new Set(providersFilter) : null
  const local = readLocalProviderConfig(env)
  const snapshot = readCatalogSnapshot(env)
  const notes = []
  if (local.error) notes.push(local.error)

  const providerConfigs = new Map()
  const configProviders = new Map()
  for (const entry of snapshot.providers) {
    if (!entry || typeof entry !== "object") continue
    const id = String(entry.id || entry.providerID || "").trim()
    if (id) providerConfigs.set(id, { ...entry, id })
  }
  for (const [id, entry] of Object.entries(snapshot.configProviders || {})) {
    if (isObject(entry)) configProviders.set(id, { ...entry })
  }
  for (const [id, entry] of Object.entries(local.providerConfigs)) {
    providerConfigs.set(id, mergeProviderEntries(providerConfigs.get(id), entry))
  }
  for (const [id, entry] of Object.entries(local.configProviders)) {
    configProviders.set(id, mergeProviderEntries(configProviders.get(id), entry))
  }

  const snapshotModels = new Map()
  for (const model of snapshot.models) {
    if (!model || typeof model !== "object" || !model.providerID) continue
    const id = String(model.providerID)
    if (!snapshotModels.has(id)) snapshotModels.set(id, [])
    snapshotModels.get(id).push(model)
  }
  const localModels = new Map()
  for (const model of local.models) {
    if (!model?.providerID) continue
    const id = String(model.providerID)
    if (!localModels.has(id)) localModels.set(id, [])
    localModels.get(id).push(model)
  }
  const modelsByProvider = new Map(snapshotModels)
  for (const [id, list] of localModels) modelsByProvider.set(id, list)

  const candidateIds = []
  if (targetOnly) candidateIds.push(targetOnly)
  else if (includeSet) candidateIds.push(...includeSet)
  else {
    for (const id of Object.keys(GENERIC_PROVIDER_DEFAULTS)) {
      if (hasConfiguredEnvKey(id, env)) candidateIds.push(id)
    }
    for (const id of Object.keys(PROVIDER_DEFAULTS)) {
      if (hasConfiguredEnvKey(id, env)) candidateIds.push(id)
    }
    // Custom/local providers from opencode.json (Ollama, LM Studio, vLLM, ...)
    // may have no env key and no known defaults; still try listing them.
    for (const id of [...providerConfigs.keys(), ...configProviders.keys()]) candidateIds.push(id)
  }
  const modelErrors = new Map()
  const fetchQueue = []
  for (const id of uniqueStrings(candidateIds)) {
    if (!id) continue
    const hasModels = (modelsByProvider.get(id) || []).some((model) => model?.enabled !== false)
    const known = Boolean(GENERIC_PROVIDER_DEFAULTS[id] || PROVIDER_DEFAULTS[id] || KNOWN_PROVIDER_ENV[id])
    if (hasModels) continue
    if (!known && !providerConfigs.has(id) && !hasConfiguredEnvKey(id, env)) continue
    const built = providerDefinition(id, providerConfigs.get(id), configProviders.get(id), env)
    providerConfigs.set(id, mergeProviderEntries(providerConfigs.get(id), built.provider))
    configProviders.set(id, mergeProviderEntries(configProviders.get(id), built.config))
    if (fetchMissingModels) fetchQueue.push(id)
  }
  if (fetchQueue.length > 0) {
    const results = await Promise.all(
      fetchQueue.map(async (id) => {
        try {
          const models = await fetchProviderModels({
            providerId: id,
            provider: providerConfigs.get(id),
            config: configProviders.get(id),
            env,
          })
          return { id, models }
        } catch (error) {
          return { id, error: error instanceof Error ? error.message : String(error) }
        }
      }),
    )
    for (const result of results) {
      if (result.error) modelErrors.set(result.id, result.error)
      else if (result.models.length > 0) modelsByProvider.set(result.id, result.models)
      else modelErrors.set(result.id, "no visible chat models returned by the provider")
    }
  }

  const providerList = []
  const allIds = uniqueStrings([...providerConfigs.keys(), ...configProviders.keys(), ...modelsByProvider.keys()])
  for (const id of allIds) {
    const providerEntry = providerConfigs.get(id)
    const configEntry = configProviders.get(id)
    let merged = mergeProviderEntries(providerEntry, configEntry)
    if (!providerEntry && !configEntry) {
      const built = providerDefinition(id, undefined, undefined, env)
      providerConfigs.set(id, built.provider)
      configProviders.set(id, built.config)
      merged = mergeProviderEntries(built.provider, built.config)
    }
    providerList.push({
      ...merged,
      id,
      name: merged.name || GENERIC_PROVIDER_DEFAULTS[id]?.label || PROVIDER_DEFAULTS[id]?.label || id,
      activation: merged.activation || "enabled",
      package: merged.package || "",
      settings: isObject(merged.settings) ? merged.settings : {},
      headers: isObject(merged.headers) ? merged.headers : {},
      body: isObject(merged.body) ? merged.body : {},
    })
  }
  const modelList = []
  for (const list of modelsByProvider.values()) modelList.push(...list)

  return {
    providers: providerList,
    models: modelList,
    configDocs: [{ type: "document", info: { providers: Object.fromEntries(configProviders) } }],
    source:
      local.exists && (local.error === undefined || Object.keys(local.providerConfigs).length > 0)
        ? "local-config"
        : snapshot.valid
          ? "catalog-snapshot"
          : "environment",
    modelErrors,
    notes,
    serviceError: serviceError instanceof Error ? serviceError.message : serviceError ? String(serviceError) : undefined,
    snapshotFile: snapshot.file,
    snapshotValid: snapshot.valid,
    snapshotAgeMs: snapshot.ageMs,
    snapshotStale: Boolean(snapshot.stale),
    localConfigFile: local.file,
    localConfigError: local.error,
  }
}
