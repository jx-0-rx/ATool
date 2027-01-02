// Resolves direct-native connections (no ATool localhost) for any OpenCode
// provider with a static HTTP endpoint and credentials, using descriptors to
// validate the protocol each destination app accepts.
import fs from "node:fs"
import { DEFAULT_PROVIDER, PROVIDER_DEFAULTS } from "./constants.mjs"
import { describeProvider } from "./descriptors.mjs"
import { loadFallbackProviders, parseJsonc } from "./local-providers.mjs"
import {
  buildActiveCredentialMap,
  collectConfigProviders,
  detectProviderProtocol,
  fetchUpstreamModels,
  filterUpstreamModels,
  openCodeServiceGet,
  readOpenCodeService,
  resolveCatalogRoute,
  resolveProviderCredentials,
} from "./providers.mjs"
import { isObject, uniqueStrings } from "./util.mjs"

const BRIDGED_PROVIDERS = new Set(["antigravity", "codex", "chatgpt", "claude-agent"])
const DESTINATION_APP = {
  antigravity: "Antigravity",
  claude: "Claude Code",
  codex: "Codex",
  hermes: "Hermes Agent",
  openclaw: "OpenClaw",
  pi: "Pi",
}

export function directApiKeyEnvName(providerId) {
  const id = String(providerId ?? "").trim().toLowerCase()
  if (id === "opencode-go") return "ATOOL_OPENCODE_GO_API_KEY"
  if (id === "opencode" || !id) return "ATOOL_OPENCODE_API_KEY"
  return `ATOOL_${id.replace(/[^a-z0-9]+/g, "_").toUpperCase()}_API_KEY`
}

/** The model name the upstream endpoint expects. OpenCode catalog `id` may be a display key. */
export function upstreamModelId(model) {
  return String(model?.modelID || model?.id || "").trim()
}

function stripChatEndpoint(baseURL) {
  return String(baseURL || "")
    .replace(/\/+$/, "")
    .replace(/\/(chat\/completions|responses)$/i, "")
}

function openAiV1UrlFromBase(baseURL) {
  const base = stripChatEndpoint(baseURL)
  if (!base) return ""
  // Already versioned (/v1, /v4, /v1beta...), an OpenAI-compatible subpath
  // (.../v1beta/openai, .../go/openai) or a multi-segment /v1/<vendor> path.
  if (/\/v\d+(?:[a-z0-9._-]*)?$/i.test(base)) return base
  if (/\/openai$/i.test(base)) return base
  if (/\/v1\/[^/]+$/i.test(base)) return base
  return `${base}/v1`
}

export function directOpenAiBaseUrl(credentials) {
  if (credentials?.endpoints?.openaiBaseUrl) return credentials.endpoints.openaiBaseUrl
  return stripChatEndpoint(credentials?.baseURL)
    .replace(/\/v1beta$/i, "")
    .replace(/\/v1$/i, "")
}

export function directOpenAiV1BaseUrl(credentials) {
  if (credentials?.endpoints?.openaiV1Url) return credentials.endpoints.openaiV1Url
  return openAiV1UrlFromBase(credentials?.baseURL)
}

export function directAnthropicBaseUrl(credentials) {
  if (credentials?.endpoints?.anthropicBaseUrl) return credentials.endpoints.anthropicBaseUrl
  if (credentials?.protocol === "anthropic-messages") {
    return String(credentials.baseURL || "").replace(/\/+$/, "").replace(/\/v1$/i, "")
  }
  const base = directOpenAiBaseUrl(credentials)
  if (/\/openai$/i.test(base)) return base.replace(/\/openai$/i, "/anthropic")
  if (/\/v1beta$/i.test(base)) return base.replace(/\/v1beta$/i, "/anthropic")
  throw new Error(`Provider '${credentials.provider}' does not expose an Anthropic-compatible endpoint.`)
}

function endpointError(providerId, destination, protocol, descriptor) {
  const app = DESTINATION_APP[destination] || destination
  if (protocol === "opencode-session") {
    return `Provider '${providerId}' needs OpenCode signing or a refreshed sign-in, so it cannot use direct native mode in ${app}; use the local gateway.`
  }
  if (protocol === "google-gemini") {
    return `Provider '${providerId}' speaks Google Gemini, which ${app} does not accept natively; use the local gateway for protocol translation.`
  }
  if (destination === "claude") {
    return `Provider '${providerId}' speaks '${protocol}', not Anthropic Messages; Claude Code direct native mode requires an Anthropic-compatible endpoint (use --gateway-claude or the local gateway).`
  }
  if (destination === "codex") {
    return `Provider '${providerId}' has no verified OpenAI Responses endpoint for Codex direct mode; use --configure-codex or the local gateway.`
  }
  return `Provider '${providerId}' speaks '${protocol}' and cannot be used directly by ${app}; use the local gateway.`
}

function decorateConnection(connection) {
  const endpoints = {}
  const rawBase = stripChatEndpoint(connection.baseURL)
  if (connection.protocol === "openai-chat") {
    endpoints.openaiBaseUrl = rawBase.replace(/\/v1beta$/i, "").replace(/\/v1$/i, "")
    // Preserve provider paths that already embed `/v1/...` (e.g. DeepInfra `/v1/openai`) or another version.
    endpoints.openaiV1Url = openAiV1UrlFromBase(rawBase)
    if (PROVIDER_DEFAULTS[connection.provider]) {
      const base = endpoints.openaiBaseUrl
      if (/\/openai$/i.test(base)) endpoints.anthropicBaseUrl = base.replace(/\/openai$/i, "/anthropic")
      else if (/\/v1beta$/i.test(base)) endpoints.anthropicBaseUrl = base.replace(/\/v1beta$/i, "/anthropic")
      if (connection.descriptor?.direct?.codex) endpoints.responsesBaseUrl = endpoints.openaiV1Url
    }
  } else if (connection.protocol === "anthropic-messages") {
    endpoints.anthropicBaseUrl = rawBase.replace(/\/v1$/i, "")
  } else if (connection.protocol === "responses") {
    // Codex (`wire_api = "responses"`) appends `/responses` to `base_url` itself.
    endpoints.responsesBaseUrl = rawBase.replace(/\/responses$/i, "")
    endpoints.openaiBaseUrl = endpoints.responsesBaseUrl.replace(/\/v1$/i, "")
  }
  return { ...connection, endpoints }
}

/**
 * Headers the user wrote as `{env:NAME}` or `{file:PATH}`. OpenCode's API only gives their
 * value, so they are looked up in the config files it lists.
 */
export function templatedHeaderNames(providerId, configDocs) {
  const names = new Set()
  for (const doc of Array.isArray(configDocs) ? configDocs : []) {
    let config = isObject(doc?.info) ? doc.info : doc
    try {
      if (doc?.path) config = parseJsonc(fs.readFileSync(doc.path, "utf8").replace(/^\uFEFF/, ""))
    } catch {}
    const provider = (config?.providers ?? config?.provider)?.[providerId]
    for (const source of [provider, ...Object.values(isObject(provider?.models) ? provider.models : {})]) {
      for (const headers of [source?.headers, source?.options?.headers]) {
        for (const [name, value] of Object.entries(isObject(headers) ? headers : {})) {
          if (/\{(?:env|file):|\$\{/i.test(String(value))) names.add(name.toLowerCase())
        }
      }
    }
  }
  return [...names]
}

export async function resolveDirectConnection(providerId, destination, options = {}) {
  const id = String(providerId ?? "").trim() || DEFAULT_PROVIDER
  if (!DESTINATION_APP[destination]) throw new Error(`Unknown direct destination '${destination}'`)
  if (BRIDGED_PROVIDERS.has(id)) {
    throw new Error(`Provider '${id}' is supplied by another harness/bridge and cannot use direct native mode; use the local gateway.`)
  }
  if (PROVIDER_DEFAULTS[id]) {
    const credentials = await resolveProviderCredentials(id)
    if (credentials.credentialType === "oauth") {
      throw new Error(
        `Provider '${id}' is signed in to OpenCode with an OAuth session whose access token expires; direct native mode would copy that token statically and stop working when it expires. Use the local gateway (or --hybrid) instead, or set an API key in ATOOL_OPENCODE_GATEWAY_API_KEY.`,
      )
    }
    const descriptor = describeProvider(id)
    if (!descriptor.direct?.[destination]) {
      throw new Error(endpointError(id, destination, credentials.protocol || "openai-chat", descriptor))
    }
    const configDocs = Object.keys(credentials.headers || {}).length === 0 ? [] : await readOpenCodeService()
      .then((service) => openCodeServiceGet(service, "/api/config"))
      .catch(() => [])
    const legacy = decorateConnection({
      ...credentials,
      templatedHeaders: templatedHeaderNames(id, configDocs),
      protocol: "openai-chat",
      descriptor,
      generic: false,
    })
    return legacy
  }

  try {
    const antigravity = await import("./antigravity.mjs")
    await antigravity.ensureOpenCodeService()
  } catch {}
  let providerListRaw
  let modelListRaw
  let credentialListRaw
  let configDocsRaw
  let fallback
  try {
    const service = await readOpenCodeService()
    ;[providerListRaw, modelListRaw, credentialListRaw, configDocsRaw] = await Promise.all([
      openCodeServiceGet(service, "/api/provider"),
      openCodeServiceGet(service, "/api/model"),
      openCodeServiceGet(service, "/api/credential").catch(() => []),
      openCodeServiceGet(service, "/api/config").catch(() => []),
    ])
  } catch (error) {
    fallback = await loadFallbackProviders({
      options: { provider: id, modelsFilter: options.modelsFilter || [] },
      env: process.env,
      serviceError: error,
    })
    providerListRaw = fallback.providers
    modelListRaw = fallback.models
    credentialListRaw = []
    configDocsRaw = fallback.configDocs
  }
  const providerList = Array.isArray(providerListRaw) ? providerListRaw : []
  const modelList = Array.isArray(modelListRaw) ? modelListRaw : []
  const credentialList = Array.isArray(credentialListRaw) ? credentialListRaw : []
  const configDocs = Array.isArray(configDocsRaw) ? configDocsRaw : []
  const providerConfig = providerList.find((provider) => provider && provider.id === id)
  const rawModels = modelList.filter(
    (model) =>
      model &&
      model.providerID === id &&
      model.enabled !== false &&
      (!model.type || model.type === "chat"),
  )
  if (!providerConfig && rawModels.length === 0) {
    const known = uniqueStrings(providerList.map((provider) => provider?.id))
    const suffix = fallback?.serviceError ? `; OpenCode service unavailable (${fallback.serviceError})` : ""
    throw new Error(`unknown provider '${id}' in OpenCode (available: ${known.join(", ") || "none"})${suffix}`)
  }
  if (rawModels.length === 0) {
    throw new Error(
      `Provider '${id}' has no enabled chat models in OpenCode${
        fallback?.modelErrors?.get(id) ? ` (${fallback.modelErrors.get(id)})` : ""
      }.`,
    )
  }
  const configProviders = collectConfigProviders(configDocs)
  const activeCredentials = buildActiveCredentialMap(credentialList)
  const configProvider = configProviders[id] || {}
  // Probe with the first model that yields a usable direct protocol instead of
  // blindly trusting rawModels[0] (providers can mix model packages).
  let protocolInfo = detectProviderProtocol(id, providerConfig || {}, configProvider, rawModels[0])
  let probeModel = rawModels[0]
  if (protocolInfo.protocol === "unsupported" || protocolInfo.protocol === "opencode-session") {
    for (const model of rawModels) {
      const candidate = detectProviderProtocol(id, providerConfig || {}, configProvider, model)
      if (candidate.protocol !== "unsupported" && candidate.protocol !== "opencode-session") {
        protocolInfo = candidate
        probeModel = model
        break
      }
    }
  }
  if (protocolInfo.protocol === "unsupported") throw new Error(protocolInfo.reason || `Provider '${id}' is not supported.`)
  if (protocolInfo.protocol === "opencode-session" || (fallback && rawModels.length === 0)) {
    throw new Error(endpointError(id, destination, protocolInfo.protocol))
  }
  const route = resolveCatalogRoute({
    providerId: id,
    protocolInfo,
    providerConfig: providerConfig || {},
    configProvider,
    model: probeModel,
    activeCredentials,
  })
  if (route.protocol === "opencode-session") {
    throw new Error(
      `Provider '${id}' has no static endpoint/key OpenCode can share (missing key, unresolved env template, or refreshed OAuth); use the local gateway.`,
    )
  }
  if (route.protocol === "openai-chat" && route.authType && route.authType !== "bearer") {
    throw new Error(
      `Provider '${id}' uses '${route.authType}' authentication, which the direct connectors cannot send (they send the key as Bearer). Use the local gateway instead.`,
    )
  }
  const baseURL = String(route.baseURL || "").replace(/\/+$/, "")
  if (!baseURL) throw new Error(`Provider '${id}' has no baseURL configured for direct native mode.`)
  const descriptor = describeProvider(id, {
    protocol: route.protocol,
    baseURL,
    responses: route.protocol === "responses" || id === "openai",
  })
  if (!descriptor.direct?.[destination]) {
    throw new Error(endpointError(id, destination, route.protocol, descriptor))
  }
  // Only expose models that resolve through the same protocol as the probe; a mixed provider
  // may have some models on a different route the direct destination cannot use.
  const compatibleModels = rawModels.filter((model) => {
    try {
      return detectProviderProtocol(id, providerConfig || {}, configProvider, model).protocol === protocolInfo.protocol
    } catch {
      return false
    }
  })
  return decorateConnection({
    provider: id,
    label: providerConfig?.name || configProvider?.name || descriptor.label || id,
    protocol: route.protocol,
    baseURL,
    token: route.apiKey || "atool-local",
    headers: isObject(route.headers) ? route.headers : {},
    templatedHeaders: templatedHeaderNames(id, configDocs),
    body: isObject(route.body) ? route.body : {},
    source: "opencode-catalog",
    models: compatibleModels.length > 0 ? compatibleModels : rawModels,
    generic: true,
    descriptor,
  })
}

export async function directUpstreamModels(connection, options = {}) {
  const provider = connection.provider
  const normalizeFilter = (list) =>
    (Array.isArray(list) ? list : [])
      .map((item) => String(item).trim())
      .filter(Boolean)
      .map((item) => (item.startsWith(`${provider}/`) ? item.slice(provider.length + 1) : item))
  const scoped = {
    ...options,
    provider,
    modelsFilter: normalizeFilter(options.modelsFilter),
  }
  const raw = Array.isArray(connection.models) ? connection.models : await fetchUpstreamModels(connection, options)
  return filterUpstreamModels(raw, scoped)
}

export async function listDirectProviderIds() {
  const ids = new Set(Object.keys(PROVIDER_DEFAULTS))
  try {
    const service = await readOpenCodeService()
    const providers = await openCodeServiceGet(service, "/api/provider")
    for (const provider of Array.isArray(providers) ? providers : []) {
      const id = typeof provider?.id === "string" ? provider.id.trim() : ""
      if (id && !BRIDGED_PROVIDERS.has(id)) ids.add(id)
    }
    return [...ids]
  } catch (error) {
    const fallback = await loadFallbackProviders({
      options: { provider: "all", providersFilter: [], excludeProviders: [], modelsFilter: [] },
      env: process.env,
      serviceError: error,
      fetchMissingModels: false,
    })
    for (const provider of fallback.providers) {
      const id = typeof provider?.id === "string" ? provider.id.trim() : ""
      if (id && !BRIDGED_PROVIDERS.has(id)) ids.add(id)
    }
  }
  return [...ids]
}
