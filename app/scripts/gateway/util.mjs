// Small dependency-free helpers shared by the gateway modules.

import { DIRECT_SESSION_HEADER, SERVICE_NAME } from "./constants.mjs"

function splitList(value) {
  return String(value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
}

function debug(...parts) {
  if (!process.env.ATOOL_OPENCODE_GATEWAY_DEBUG) return
  process.stderr.write(
    `[${SERVICE_NAME}] ${parts.map((part) => (typeof part === "string" ? part : JSON.stringify(part))).join(" ")}\n`,
  )
}

/** A readable reason: Node only says "fetch failed" and keeps why in `cause`. */
function errorText(error) {
  const message = error instanceof Error ? error.message : String(error)
  const cause = error?.cause?.code || error?.cause?.message
  return cause && !message.includes(cause) ? `${message} (${cause})` : message
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function uniqueStrings(values) {
  return [...new Set(values.map((value) => String(value ?? "").trim()).filter(Boolean))]
}

function resolveTemplateString(raw, env = process.env) {
  if (typeof raw !== "string") return { value: raw, unresolved: false }
  let unresolved = false
  let value = raw.replace(/\{(?:env|ENV):([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => {
    const found = env[name]
    if (typeof found === "string" && found.length > 0) return found
    unresolved = true
    return ""
  })
  value = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => {
    const found = env[name]
    if (typeof found === "string" && found.length > 0) return found
    unresolved = true
    return ""
  })
  if (/\{(?:env|identity):[^}]+\}/i.test(value)) unresolved = true
  return { value, unresolved }
}

function isLocalBaseUrl(baseURL) {
  try {
    const parsed = new URL(String(baseURL ?? ""))
    const host = parsed.hostname.toLowerCase()
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "[::1]" ||
      host === "0.0.0.0" ||
      host === "::" ||
      host.endsWith(".localhost")
    )
  } catch {
    return false
  }
}

function mergeRawObject(...sources) {
  let out = {}
  for (const source of sources) {
    if (!isObject(source)) continue
    out = { ...out, ...source }
  }
  return out
}

function resolveTemplatesDeep(value, env = process.env, unresolved = []) {
  if (typeof value === "string") {
    const resolved = resolveTemplateString(value, env)
    if (resolved.unresolved) unresolved.push(value)
    return resolved.value
  }
  if (Array.isArray(value)) return value.map((item) => resolveTemplatesDeep(item, env, unresolved))
  if (isObject(value)) {
    const out = {}
    for (const [key, item] of Object.entries(value)) out[key] = resolveTemplatesDeep(item, env, unresolved)
    return out
  }
  return value
}

function wildcardPattern(pattern) {
  const escaped = String(pattern)
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
  return new RegExp(`^${escaped}$`, "i")
}

function headerNameMatches(name, wanted) {
  return String(name).toLowerCase() === String(wanted).toLowerCase()
}

function parseHeadersEnv(value) {
  if (!value) return undefined
  try {
    const parsed = JSON.parse(value)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined
    const headers = {}
    for (const [key, val] of Object.entries(parsed)) {
      if (typeof val === "string") headers[key] = val
    }
    return headers
  } catch {
    return undefined
  }
}

function hasHeader(headers, name) {
  return Object.keys(headers || {}).some((key) => headerNameMatches(key, name) && String(headers[key] || "").trim())
}

function directHeaderMap(credentials, sessionId) {
  const headers = {}
  for (const [key, value] of Object.entries(credentials.headers || {})) {
    if (typeof value !== "string" || !value) continue
    if (/^(authorization|proxy-authorization|x-api-key|x-goog-api-key|x-auth-token|api-key|cookie)$/i.test(key)) continue
    headers[key] = value
  }
  const sessionKey = Object.keys(headers).find((key) => headerNameMatches(key, DIRECT_SESSION_HEADER)) || DIRECT_SESSION_HEADER
  headers[sessionKey] = sessionId
  return headers
}

// The saved choice for one direct provider. Falls back to that provider's entries in
// the all-provider selection (--app antigravity --select). null means automatic.

function timestamp() {
  const now = new Date()
  const pad = (value) => String(value).padStart(2, "0")
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

function tomlString(value) {
  return JSON.stringify(String(value ?? ""))
}

export {
  errorText,
  splitList,
  debug,
  isObject,
  uniqueStrings,
  resolveTemplateString,
  isLocalBaseUrl,
  mergeRawObject,
  resolveTemplatesDeep,
  wildcardPattern,
  headerNameMatches,
  parseHeadersEnv,
  hasHeader,
  directHeaderMap,
  timestamp,
  tomlString,
}
