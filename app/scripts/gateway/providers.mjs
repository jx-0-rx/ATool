// OpenCode service discovery, provider credentials, protocol detection and routes.

import fs from "node:fs"
import {
  DEFAULT_PROVIDER,
  GENERIC_PROVIDER_DEFAULTS,
  KNOWN_PROVIDER_ENV,
  PROVIDER_DEFAULTS,
} from "./constants.mjs"
import { openCodeReady } from "../opencode-ready.mjs"
import { openCodeStateFile } from "./state.mjs"
import { ATOOL_VERSION } from "./version.mjs"
import {
  isLocalBaseUrl,
  isObject,
  mergeRawObject,
  resolveTemplateString,
  resolveTemplatesDeep,
  uniqueStrings,
} from "./util.mjs"

function envOverrideToken(provider) {
  return (
    process.env.ATOOL_OPENCODE_GATEWAY_API_KEY?.trim() ||
    (provider === "opencode-go"
      ? process.env.OPENCODE_GO_API_KEY?.trim()
      : process.env.OPENCODE_API_KEY?.trim()) ||
    ""
  )
}

function envOverrideBaseUrl(provider) {
  return (
    process.env.ATOOL_OPENCODE_GATEWAY_BASE_URL?.trim() ||
    (provider === "opencode-go"
      ? process.env.OPENCODE_GO_BASE_URL?.trim()
      : process.env.OPENCODE_BASE_URL?.trim()) ||
    ""
  )
}

function unwrapData(value) {
  return value && typeof value === "object" && "data" in value ? value.data : value
}

async function readOpenCodeService() {
  const file = openCodeStateFile()
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"))
  } catch (error) {
    throw new Error(
      `Could not read the local OpenCode service descriptor at ${file}: ${error instanceof Error ? error.message : String(error)}. Start OpenCode once or set ATOOL_OPENCODE_GATEWAY_API_KEY/ATOOL_OPENCODE_GATEWAY_BASE_URL.`,
    )
  }
  const url = typeof parsed?.url === "string" ? parsed.url.replace(/\/+$/, "") : ""
  const password = typeof parsed?.password === "string" ? parsed.password : ""
  if (!url || !password) throw new Error(`The OpenCode service descriptor at ${file} is missing url/password`)
  return { url, password }
}

async function openCodeServiceGet(service, pathname) {
  await openCodeReady(service, pathname)
  const response = await fetch(`${service.url}${pathname}`, {
    headers: {
      Authorization: `Basic ${Buffer.from(`opencode:${service.password}`, "utf8").toString("base64")}`,
    },
    signal: AbortSignal.timeout(15_000),
  })
  const text = await response.text().catch(() => "")
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {}
  if (!response.ok) {
    throw new Error(`OpenCode service ${pathname} failed (${response.status})`)
  }
  return unwrapData(parsed)
}

async function resolveProviderCredentials(provider, options = {}) {
  const definition = PROVIDER_DEFAULTS[provider] || PROVIDER_DEFAULTS[DEFAULT_PROVIDER]
  const envBase = envOverrideBaseUrl(provider)
  const envToken = envOverrideToken(provider)
  let baseURL = envBase || definition.baseURL
  let token = envToken
  let headers = {}
  let orgId = process.env.ATOOL_OPENCODE_GATEWAY_ORG_ID?.trim() || process.env.OPENCODE_ORG_ID?.trim() || ""
  let credentialType = envToken ? "environment" : "opencode-service"

  if (!envToken) {
    const service = await readOpenCodeService()
    let providerConfig
    try {
      providerConfig = await openCodeServiceGet(service, `/api/provider/${encodeURIComponent(provider)}`)
    } catch (error) {
      throw new Error(
        `Could not read OpenCode provider '${provider}' from the local service: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    const credentials = await openCodeServiceGet(service, "/api/credential")
    const active = Array.isArray(credentials)
      ? credentials.filter((entry) => entry && entry.integrationID === "opencode" && entry.active === true)
      : []
    const credential = active.find((entry) => entry.value?.type === "key" && entry.value?.key) || active[0]
    const value = credential?.value
    credentialType = value?.type === "oauth" ? "oauth" : "key"
    token =
      value?.type === "oauth"
        ? typeof value.access === "string"
          ? value.access
          : ""
        : typeof value?.key === "string"
          ? value.key
          : ""
    if (!token) {
      throw new Error(
        `No active OpenCode credential was found for provider '${provider}'. Sign in with OpenCode or set ATOOL_OPENCODE_GATEWAY_API_KEY.`,
      )
    }
    if (!envBase && typeof providerConfig?.settings?.baseURL === "string" && providerConfig.settings.baseURL.trim()) {
      baseURL = providerConfig.settings.baseURL.trim()
    }
    if (providerConfig?.headers && typeof providerConfig.headers === "object") {
      for (const [key, val] of Object.entries(providerConfig.headers)) {
        if (typeof val === "string" && val) headers[key] = val
      }
    }
    if (!orgId) {
      const fromHeaders =
        headers["x-opencode-org-id"] ||
        headers["X-OpenCode-Org-Id"] ||
        (value?.metadata && typeof value.metadata.orgID === "string" ? value.metadata.orgID : "")
      if (fromHeaders) orgId = String(fromHeaders)
    }
  }
  if (orgId) headers["x-opencode-org-id"] = orgId
  baseURL = baseURL.replace(/\/+$/, "")
  return {
    provider,
    label: definition.label,
    baseURL,
    token,
    headers,
    source: envToken || envBase ? "environment" : "opencode-service",
    credentialType,
  }
}

function authHeadersFor(creds, extra = {}) {
  return {
    ...creds.headers,
    Authorization: `Bearer ${creds.token}`,
    Accept: "application/json",
    "User-Agent": `atool-opencode-gateway/${ATOOL_VERSION}`,
    ...extra,
  }
}

function modelGatewayId(provider, upstreamId) {
  return `${provider}/${upstreamId}`
}

function splitGatewayModel(modelId, defaultProvider) {
  const value = String(modelId ?? "").trim()
  const slash = value.indexOf("/")
  if (slash > 0) {
    const prefix = value.slice(0, slash)
    if (PROVIDER_DEFAULTS[prefix]) return { provider: prefix, model: value.slice(slash + 1) }
  }
  return { provider: defaultProvider, model: value }
}

function providerVendorForModel(upstreamId, model) {
  const id = String(upstreamId ?? "").toLowerCase()
  if (id.includes("claude") || /anthropic/i.test(String(model?.owned_by ?? ""))) return "anthropic"
  if (id.includes("gemini") || /google/i.test(String(model?.owned_by ?? ""))) return "google"
  return "openai"
}

function mapAntigravityModel(provider, model) {
  const upstreamId = String(model?.id ?? "")
  const name = typeof model?.name === "string" && model.name.trim() ? model.name.trim() : upstreamId
  const inputs = Array.isArray(model?.modalities?.input) ? model.modalities.input.map(String) : []
  const reasoning = model?.capabilities?.reasoning
  const supportsThinking = Boolean(reasoning && reasoning.supported !== false)
  const reasoningEfforts =
    reasoning && typeof reasoning === "object" && Array.isArray(reasoning.effort)
      ? uniqueStrings(reasoning.effort.map(String))
      : []
  const limit = model?.limit && typeof model.limit === "object" ? model.limit : {}
  const maxTokens = Number.isFinite(Number(limit.input ?? limit.context))
    ? Math.round(Number(limit.input ?? limit.context))
    : 128000
  const maxOutputTokens = Number.isFinite(Number(limit.output)) ? Math.round(Number(limit.output)) : 32768
  const label = PROVIDER_DEFAULTS[provider]?.label || provider
  const vendor = providerVendorForModel(upstreamId, model)
  return {
    modelId: modelGatewayId(provider, upstreamId),
    displayName: `${label} · ${name}`,
    description: typeof model?.description === "string" ? model.description.slice(0, 240) : `OpenCode ${name}`,
    provider: vendor,
    maxTokens,
    maxOutputTokens,
    supportsThinking,
    ...(supportsThinking ? { thinkingBudget: -1 } : { supportsThinking: false }),
    ...(supportsThinking && vendor !== "google" ? { supportsThoughtCirculation: true } : {}),
    supportsImages: inputs.some((item) => item.startsWith("image/")),
    supportsPdf: inputs.includes("application/pdf"),
    supportsVideo: inputs.some((item) => item.startsWith("video/")),
    ...(reasoningEfforts.length > 0 ? { reasoningEfforts } : {}),
  }
}

function isFreeTierConsoleModel(model) {
  const id = String(model?.id ?? model?.modelID ?? "").toLowerCase()
  if (id === "big-pickle" || id.endsWith("-free") || id.includes("-free-")) return true
  if (model?.go) return false
  const price = model?.cost?.text
  const input = Number(price?.input?.price)
  const output = Number(price?.output?.price)
  if (Number.isFinite(input) && Number.isFinite(output) && input <= 0 && output <= 0) return true
  if (Array.isArray(model?.cost) && model.cost.length > 0) {
    const priced = model.cost.filter(
      (entry) => entry && typeof entry === "object" && (entry.input !== undefined || entry.output !== undefined),
    )
    if (
      priced.length > 0 &&
      priced.every((entry) => Number(entry.input ?? 0) <= 0 && Number(entry.output ?? 0) <= 0)
    ) {
      return true
    }
  }
  return false
}

function filterUpstreamModels(models, options) {
  // OpenCode refuses its free models in other programs.
  const chatOnly = models.filter(
    (model) =>
      (!model?.type || model.type === "chat") &&
      (options.provider !== "opencode" || !isFreeTierConsoleModel(model)),
  )
  const wanted = Array.isArray(options.modelsFilter) ? options.modelsFilter.map((item) => String(item).trim()).filter(Boolean) : []
  if (wanted.length === 0) return chatOnly
  const wantedSet = new Set(wanted.map((item) => item.replace(/^opencode-go\//, "").replace(/^opencode\//, "")))
  return chatOnly.filter((model) => wantedSet.has(String(model?.id ?? "")) || wantedSet.has(String(model?.modelID ?? "")))
}

async function fetchUpstreamModels(creds, options) {
  const candidates = [`${creds.baseURL}/models`]
  if (/\/openai\/v1$/i.test(creds.baseURL)) {
    candidates.push(`${creds.baseURL.replace(/\/openai\/v1$/i, "/v1")}/models`)
  }
  let lastError
  for (const url of candidates) {
    try {
      const response = await fetch(url, { headers: authHeadersFor(creds), signal: AbortSignal.timeout(15_000) })
      if (!response.ok) {
        lastError = new Error(`GET ${url} returned ${response.status}`)
        continue
      }
      const payload = await response.json()
      const list = Array.isArray(payload?.data) ? payload.data : []
      if (list.length > 0) return list
    } catch (error) {
      lastError = error
    }
  }
  throw new Error(
    `Could not read models from ${creds.baseURL}/models${lastError ? `: ${lastError instanceof Error ? lastError.message : String(lastError)}` : ""}`,
  )
}

// ---------------------------------------------------------------------------
// Generic OpenCode provider discovery (all configured providers)
// ---------------------------------------------------------------------------

function resolveCatalogHeaders({ model, providerConfig, configProvider }) {
  const merged = new Map()
  const unresolved = []
  for (const source of [configProvider?.headers, providerConfig?.headers, model?.headers]) {
    if (!isObject(source)) continue
    for (const [name, rawValue] of Object.entries(source)) {
      if (typeof rawValue !== "string") continue
      const resolved = resolveTemplateString(rawValue)
      const key = name.toLowerCase()
      if (resolved.unresolved) {
        unresolved.push(name)
        merged.delete(key)
        continue
      }
      merged.set(key, { name, value: resolved.value })
    }
  }
  const headers = {}
  for (const { name, value } of merged.values()) headers[name] = value
  return { headers, unresolved: uniqueStrings(unresolved) }
}

function buildActiveCredentialMap(credentials) {
  const active = new Map()
  for (const entry of Array.isArray(credentials) ? credentials : []) {
    if (!entry || entry.active !== true || !entry.integrationID) continue
    const previous = active.get(entry.integrationID)
    if (!previous || (previous.value?.type !== "key" && entry.value?.type === "key")) {
      active.set(entry.integrationID, entry)
    }
  }
  return active
}

function collectConfigProviders(configDocs) {
  const configProviders = {}
  for (const doc of Array.isArray(configDocs) ? configDocs : []) {
    const providers = doc?.info?.providers
    if (!isObject(providers)) continue
    for (const [id, provider] of Object.entries(providers)) {
      if (!isObject(provider)) continue
      configProviders[id] = {
        ...(configProviders[id] || {}),
        ...provider,
        settings: mergeRawObject(configProviders[id]?.settings, provider.settings),
        headers: mergeRawObject(configProviders[id]?.headers, provider.headers),
        body: mergeRawObject(configProviders[id]?.body, provider.body),
      }
    }
  }
  return configProviders
}

function findProviderCredential(activeCredentials, providerId, providerConfig, configProvider) {
  const canonical = String(providerConfig?.canonical || configProvider?.canonical || "").toLowerCase()
  const candidates = uniqueStrings([
    providerConfig?.integrationID,
    providerId,
    canonical,
    ...(providerId === "google" || providerId === "google-ai-plan" ? ["google-ai-plan", "google"] : []),
    ...(providerId === "opencode-go" || providerId === "opencode" ? ["opencode"] : []),
  ])
  for (const integrationID of candidates) {
    const credential = activeCredentials.get(integrationID)
    if (credential) return { integrationID, credential }
  }
  return undefined
}

function detectProviderProtocol(providerId, providerConfig, configProvider, model) {
  const id = String(providerId || "").toLowerCase()
  const canonical = String(providerConfig?.canonical || configProvider?.canonical || "").toLowerCase()
  const packageName = String(model?.package || providerConfig?.package || configProvider?.package || "")
  const pkg = packageName.toLowerCase()
  if (id === "antigravity" || pkg.includes("antigravity-local")) {
    return { protocol: "unsupported", reason: "Antigravity is the target harness itself (self-reference)." }
  }
  if (id === "claude-agent" || pkg.includes("claude-agent")) {
    return { protocol: "opencode-session" }
  }
  if (id === "opencode-go" || id === "opencode" || pkg.includes("providers/opencode")) {
    // OpenCode serves some models only on its Anthropic or Google routes.
    if (pkg.includes("/anthropic")) return { protocol: "anthropic-messages" }
    if (pkg.includes("/google")) return { protocol: "google-gemini" }
    return { protocol: "openai-chat" }
  }
  // These sign or refresh their requests in ways only OpenCode knows.
  if (
    /^(google-vertex|amazon-bedrock|bedrock|copilot|github-copilot)/.test(id) ||
    /google-vertex|bedrock|copilot|\/azure\/(responses|messages)/.test(pkg)
  ) {
    return { protocol: "opencode-session", reason: "provider signs or refreshes requests inside OpenCode" }
  }
  if (id === "azure" || pkg.includes("/azure")) return { protocol: "openai-chat", authType: "azure-key" }
  const configuredBase = String(
    model?.settings?.baseURL || providerConfig?.settings?.baseURL || configProvider?.settings?.baseURL || "",
  ).toLowerCase()
  if (pkg.includes("/responses") || pkg.includes("responses-compatible") || /\/responses\/?$/.test(configuredBase)) {
    return { protocol: "responses" }
  }
  if (pkg.includes("/anthropic") || pkg.includes("anthropic-compatible") || id === "anthropic" || canonical === "anthropic") {
    return { protocol: "anthropic-messages" }
  }
  if (pkg.includes("/google") || id === "google" || id === "google-ai-plan" || canonical === "google") {
    return { protocol: "google-gemini" }
  }
  if (pkg.startsWith("aisdk:") && !pkg.includes("openai")) {
    return { protocol: "opencode-session", reason: "provider is an AISDK adapter that runs inside OpenCode" }
  }
  return { protocol: "openai-chat" }
}

function defaultProviderBaseURL(providerId, canonical) {
  return (
    GENERIC_PROVIDER_DEFAULTS[providerId]?.baseURL ||
    GENERIC_PROVIDER_DEFAULTS[canonical]?.baseURL ||
    PROVIDER_DEFAULTS[providerId]?.baseURL ||
    PROVIDER_DEFAULTS[canonical]?.baseURL ||
    ""
  )
}

function resolveCatalogBaseURL({ providerId, canonical, providerConfig, configProvider, model }) {
  for (const raw of [model?.settings?.baseURL, providerConfig?.settings?.baseURL, configProvider?.settings?.baseURL]) {
    if (typeof raw !== "string" || !raw.trim()) continue
    const resolved = resolveTemplateString(raw.trim())
    if (resolved.unresolved) return { error: "baseURL references an unset environment variable" }
    return { baseURL: resolved.value.replace(/\/+$/, "") }
  }
  const fallback = defaultProviderBaseURL(providerId, canonical)
  if (fallback) return { baseURL: fallback }
  return { error: "no baseURL configured" }
}

function defaultAuthType(protocol, providerId, credential) {
  const credentialType = credential?.value?.type
  if (protocol === "anthropic-messages") return credentialType === "oauth" ? "bearer" : "anthropic-key"
  if (protocol === "google-gemini") return credentialType === "oauth" ? "oauth" : "google-key"
  if (providerId === "azure") return credentialType === "oauth" ? "bearer" : "azure-key"
  return "bearer"
}

function resolveCatalogAuth({ providerId, protocol, providerConfig, configProvider, model, credential, baseURL, env }) {
  for (const raw of [model?.settings?.authToken, providerConfig?.settings?.authToken, configProvider?.settings?.authToken]) {
    if (typeof raw !== "string" || !raw.trim()) continue
    const resolved = resolveTemplateString(raw.trim(), env)
    if (!resolved.unresolved && resolved.value) {
      return { apiKey: resolved.value, authType: "bearer", source: "settings.authToken" }
    }
  }
  for (const raw of [model?.settings?.apiKey, providerConfig?.settings?.apiKey, configProvider?.settings?.apiKey]) {
    if (typeof raw !== "string" || !raw.trim() || raw.trim() === "***") continue
    const resolved = resolveTemplateString(raw.trim(), env)
    if (!resolved.unresolved && resolved.value && resolved.value !== "***") {
      return {
        apiKey: resolved.value,
        authType: defaultAuthType(protocol, providerId, credential),
        source: "settings.apiKey",
      }
    }
  }
  const configuredEnv = uniqueStrings([
    ...(Array.isArray(configProvider?.env) ? configProvider.env : []),
    ...(Array.isArray(providerConfig?.env) ? providerConfig.env : []),
  ])
  const knownEnv = KNOWN_PROVIDER_ENV[providerId] || []
  for (const name of uniqueStrings([...configuredEnv, ...knownEnv])) {
    if (typeof env[name] === "string" && env[name].length > 0) {
      return {
        apiKey: env[name],
        authType: defaultAuthType(protocol, providerId, credential),
        source: `env:${name}`,
      }
    }
  }
  if (credential?.value) {
    const value = credential.value
    if (value.type === "key" && typeof value.key === "string" && value.key) {
      return { apiKey: value.key, authType: defaultAuthType(protocol, providerId, credential), source: "credential" }
    }
    if (value.type === "oauth" && typeof value.access === "string" && value.access) {
      return { apiKey: value.access, authType: defaultAuthType(protocol, providerId, credential), source: "oauth" }
    }
    if (value.type === "external") {
      return {
        error: `credentials use external login '${value.methodID || "external"}' with no raw API key; use the opencode-delegate skill instead.`,
      }
    }
  }
  const local = isLocalBaseUrl(baseURL)
  const envMissing = configuredEnv.length > 0 && !local
  const remoteNeedsKey =
    !local &&
    (protocol === "anthropic-messages" ||
      protocol === "google-gemini" ||
      (knownEnv.length > 0 && !["ollama", "lmstudio", "vllm"].includes(providerId)))
  if (envMissing || remoteNeedsKey) {
    const names = uniqueStrings([...configuredEnv, ...knownEnv])
    return {
      error:
        names.length > 0
          ? `missing credentials (set ${names.join(" or ")} or connect the provider in OpenCode).`
          : "missing credentials; connect the provider in OpenCode.",
    }
  }
  return { apiKey: "", authType: defaultAuthType(protocol, providerId, credential), source: "none" }
}

/**
 * How the gateway reaches one model: straight to its provider when a plain HTTP request
 * is enough, and through OpenCode itself for everything else (signed requests, sign-ins
 * that expire, settings only OpenCode knows). No provider that works in OpenCode is lost.
 */
function resolveCatalogRoute({
  providerId,
  protocolInfo,
  providerConfig,
  configProvider,
  model,
  activeCredentials,
  env = process.env,
}) {
  const throughOpenCode = (reason) => ({
    protocol: "opencode-session",
    baseURL: "",
    apiKey: "",
    authType: "none",
    headers: {},
    body: {},
    ...(typeof reason === "string" && reason ? { reason } : {}),
  })
  if (protocolInfo.protocol === "opencode-session") {
    return throughOpenCode(protocolInfo.reason || "provider requires OpenCode's session engine or sign-in")
  }
  const { credential } = findProviderCredential(activeCredentials, providerId, providerConfig, configProvider) || {}
  // OpenCode renews these sign-ins; a copy of the token stops working within the hour.
  if (credential?.value?.type === "oauth" && !PROVIDER_DEFAULTS[providerId]) {
    return throughOpenCode("OpenCode manages this OAuth sign-in and refreshes its token")
  }
  const canonical = String(providerConfig?.canonical || configProvider?.canonical || "").toLowerCase()
  const base = resolveCatalogBaseURL({ providerId, canonical, providerConfig, configProvider, model })
  const headers = resolveCatalogHeaders({ model, providerConfig, configProvider })
  const unresolved = [...headers.unresolved]
  const body = resolveTemplatesDeep(mergeRawObject(configProvider.body, providerConfig.body, model.body), env, unresolved)
  if (base.error) return throughOpenCode(base.error)
  if (unresolved.length > 0) {
    const distinctHeaders = uniqueStrings(unresolved.filter((item) => !item.includes(" ") && item.length < 80))
    return throughOpenCode(
      `unresolved templates reference unset environment variables or settings${distinctHeaders.length > 0 ? `: ${distinctHeaders.join(", ")}` : ""}`,
    )
  }
  const auth = resolveCatalogAuth({
    providerId,
    protocol: protocolInfo.protocol,
    providerConfig,
    configProvider,
    model,
    credential,
    baseURL: base.baseURL,
    env,
  })
  if (auth.error) return throughOpenCode(auth.error)
  return {
    protocol: protocolInfo.protocol,
    baseURL: base.baseURL,
    apiKey: auth.apiKey,
    authType: protocolInfo.authType || auth.authType,
    headers: headers.headers,
    body,
  }
}

export {
  envOverrideToken,
  envOverrideBaseUrl,
  unwrapData,
  readOpenCodeService,
  openCodeServiceGet,
  resolveProviderCredentials,
  authHeadersFor,
  modelGatewayId,
  splitGatewayModel,
  providerVendorForModel,
  mapAntigravityModel,
  isFreeTierConsoleModel,
  filterUpstreamModels,
  fetchUpstreamModels,
  resolveCatalogHeaders,
  buildActiveCredentialMap,
  collectConfigProviders,
  findProviderCredential,
  detectProviderProtocol,
  defaultProviderBaseURL,
  resolveCatalogBaseURL,
  defaultAuthType,
  resolveCatalogAuth,
  resolveCatalogRoute,
}
