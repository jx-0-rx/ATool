// Resolves direct-native connections (no ATool localhost) for any OpenCode
// provider with a static HTTP endpoint and credentials, using descriptors to
// validate the protocol each destination app accepts.
import { DEFAULT_PROVIDER, PROVIDER_DEFAULTS } from "./constants.mjs"
import { describeProvider } from "./descriptors.mjs"
import { loadFallbackProviders } from "./local-providers.mjs"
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

export function directOpenAiBaseUrl(credentials) {
  if (credentials?.endpoints?.openaiBaseUrl) return credentials.endpoints.openaiBaseUrl
  const base = String(credentials?.baseURL || "").replace(/\/+$/, "")
  return base.replace(/\/v1beta$/i, "").replace(/\/v1$/i, "")
}

export function directOpenAiV1BaseUrl(credentials) {
  if (credentials?.endpoints?.openaiV1Url) return credentials.endpoints.openaiV1Url
  const raw = String(credentials?.baseURL || "").replace(/\/+$/, "")
  if (/\/v1\/[^/]+$/i.test(raw)) return raw
  return `${directOpenAiBaseUrl(credentials)}/v1`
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
  const rawBase = String(connection.baseURL || "").replace(/\/+$/, "")
  if (connection.protocol === "openai-chat") {
    endpoints.openaiBaseUrl = rawBase.replace(/\/v1beta$/i, "").replace(/\/v1$/i, "")
    // Preserve provider paths that already embed `/v1/...` (e.g. DeepInfra `/v1/openai`).
    endpoints.openaiV1Url = /\/v1\/[^/]+$/i.test(rawBase) ? rawBase : `${endpoints.openaiBaseUrl}/v1`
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

export async function resolveDirectConnection(providerId, destination, options = {}) {
  const id = String(providerId ?? "").trim() || DEFAULT_PROVIDER
  if (!DESTINATION_APP[destination]) throw new Error(`Unknown direct destination '${destination}'`)
  if (BRIDGED_PROVIDERS.has(id)) {
    throw new Error(`Provider '${id}' is supplied by another harness/bridge and cannot use direct native mode; use the local gateway.`)
  }
  if (PROVIDER_DEFAULTS[id]) {
    const credentials = await resolveProviderCredentials(id)
    const descriptor = describeProvider(id)
    if (!descriptor.direct?.[destination]) {
      throw new Error(endpointError(id, destination, credentials.protocol || "openai-chat", descriptor))
    }
    const legacy = decorateConnection({
      ...credentials,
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
  return decorateConnection({
    provider: id,
    label: providerConfig?.name || configProvider?.name || descriptor.label || id,
    protocol: route.protocol,
    baseURL,
    token: route.apiKey || "atool-local",
    headers: isObject(route.headers) ? route.headers : {},
    body: isObject(route.body) ? route.body : {},
    source: "opencode-catalog",
    models: rawModels,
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
