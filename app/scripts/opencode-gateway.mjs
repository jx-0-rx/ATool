#!/usr/bin/env node
// ATool reverse gateway: exposes OpenCode Go/Console models through an
// OpenAI Chat Completions-compatible local endpoint that Antigravity CLI/App
// can consume in gateway mode (AGY_LLM_GATEWAY_* or ~/.gemini/config/config.json).
//
// Credentials are read from the local OpenCode service descriptor
// (~/.local/state/opencode/service.json) unless overridden by environment:
//   ATOOL_OPENCODE_GATEWAY_API_KEY / OPENCODE_GO_API_KEY / OPENCODE_API_KEY
//   ATOOL_OPENCODE_GATEWAY_BASE_URL / OPENCODE_GO_BASE_URL / OPENCODE_BASE_URL
//   ATOOL_OPENCODE_GATEWAY_ORG_ID / OPENCODE_ORG_ID
//   ATOOL_OPENCODE_GATEWAY_PROVIDER=opencode-go|opencode
//   ATOOL_OPENCODE_GATEWAY_MODELS=model1,model2 (optional allowlist/filter)
// Tokens are never logged or returned.

import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { discoverCodexModels } from "./codex-runtime.mjs"
import { createShortcuts, removeShortcuts } from "./claude-launch.mjs"
import {
  ANTIGRAVITY_PROVIDER_ID,
  hasAgyBinary,
  discoverAntigravityModels,
} from "./antigravity-harness.mjs"
import {
  CHATGPT_PROVIDER_ID,
  CHATGPT_USAGE_URL,
  chatGptStatus,
  discoverChatGptModels,
  signInWithChatGpt,
  signOutOfChatGpt,
} from "./chatgpt-plan.mjs"
import {
  AGENT_APP_IDS,
  configureHermes,
  configureOpenClaw,
  configurePi,
  connectorModels,
  removeHermes,
  removeHermesDelegation,
  removeOpenClaw,
  removeOpenClawDelegation,
  removePi,
  removePiDelegation,
} from "./agent-connectors.mjs"
import {
  ALL_PROVIDERS,
  DEFAULT_PORT,
  DEFAULT_PROVIDER,
  DIRECT_HEADER_ENV,
  GENERIC_PROVIDER_DEFAULTS,
  MAX_ANTIGRAVITY_MODELS,
  PROVIDER_DEFAULTS,
} from "./gateway/constants.mjs"
import {
  debug,
  directHeaderMap,
  isObject,
  timestamp,
  uniqueStrings,
} from "./gateway/util.mjs"
import {
  VISIBILITY_APPS,
  antigravityConfigFile,
  copyBackupFile,
  filterAppCatalog,
  gatewayBaseUrl,
  gatewayStateFile,
  homeDir,
  openCodeConfigFile,
  readDisabledProviders,
  readGatewayState,
  resolveTokenAndPort,
  selectModels,
  visibleCatalog,
  visibleSelection,
  warnAntigravityLimit,
  writeDisabledProviders,
  writePrivateJson,
} from "./gateway/state.mjs"
import {
  resolveProviderCredentials,
  mapAntigravityModel,
  filterUpstreamModels,
  fetchUpstreamModels,
} from "./gateway/providers.mjs"
import { openCodeCatalogCost } from "./gateway/models.mjs"
import { discoverOpenCodeCatalog, isTextOnlyBridge } from "./gateway/catalog.mjs"
import { buildConformanceMatrix, formatConformanceMatrix, validateConformanceMatrix } from "./gateway/conformance.mjs"
import { parseJsonc } from "./gateway/local-providers.mjs"
import { annotateCatalogEntry, createHarnessInfo } from "./gateway/descriptors.mjs"
import {
  directApiKeyEnvName as directProviderKeyEnvName,
  directOpenAiBaseUrl,
  directOpenAiV1BaseUrl,
  directUpstreamModels,
  listDirectProviderIds,
  resolveDirectConnection,
  upstreamModelId,
} from "./gateway/direct-provider.mjs"
import { closeServer, createGatewayServer, listen } from "./gateway/server.mjs"
import { parseArgs, usage } from "./gateway/args.mjs"
import {
  CLOSE_AND_REOPEN_APP,
  RELOAD_APP_MODELS,
  directAgyEnv,
  launchClaude as launchClaudeImpl,
  launchCodex as launchCodexImpl,
  openAgyWindow,
  runAgy,
  runOutsideAntigravity,
  writeDirectCodexProfile,
} from "./gateway/launchers.mjs"
import {
  readPersistedUserEnv,
  removePersistedUserEnv,
  setPersistedUserEnv,
} from "./gateway/persisted-env.mjs"
import {
  asGoogleModel,
  connectAntigravity,
  directTokenMatches,
  ensureOpenCodeService,
  hashDirectToken,
  isOurGatewayUrl,
  isOwnAntigravityConfig,
  readAntigravityConfig,
  removeAntigravityConfig,
  serveAntigravity,
  writeAntigravityConfig,
} from "./gateway/antigravity.mjs"
import {
  readClaudeSettings,
  removeDirectClaudeSettings,
  writeClaudeGatewaySettings,
  writeDirectClaudeSettings,
} from "./gateway/claude-config.mjs"
import {
  codexProfileFile,
  healLegacyCodexBaseConfig,
  removeCodexProfile,
  writeCodexProfile,
} from "./gateway/codex-config.mjs"
import { buildDoctorReport, printDoctorReport } from "./gateway/doctor.mjs"
import { backgroundGatewayStatus, serveBackground, stopBackground } from "./gateway/background.mjs"

// Rewrites the app's model list after its selection changes, only where ATool
// already configured that app. Returns false when there is nothing to refresh.
function refreshAppModels(app, catalog, options) {
  const saved = readGatewayState()
  if (app === "antigravity") {
    if (!isOwnAntigravityConfig(readAntigravityConfig(), saved)) return false
    const host = typeof saved.host === "string" && saved.host.trim() ? saved.host.trim() : "127.0.0.1"
    writeAntigravityConfig({ port: Number(saved.port), token: saved.token, catalog, options: { ...options, host } })
    return true
  }
  if (app === "claude") {
    const info = saved.claudeDirect
    const env = readClaudeSettings().settings.env || {}
    if (info?.provider !== "opencode-gateway" || env.ANTHROPIC_BASE_URL !== info.baseURL || !env.ANTHROPIC_AUTH_TOKEN) return false
    const url = new URL(info.baseURL)
    writeClaudeGatewaySettings({
      host: url.hostname,
      port: Number(url.port),
      token: env.ANTHROPIC_AUTH_TOKEN,
      catalog,
      options: { ...options, directModel: info.model },
    })
    return true
  }
  const info = saved.codexProfile
  if (!info?.baseURL || !fs.existsSync(codexProfileFile())) return false
  const token = fs.readFileSync(codexProfileFile(), "utf8").match(/^experimental_bearer_token = (".*")$/m)?.[1]
  if (!token) return false
  const url = new URL(info.baseURL)
  const keepsModel = visibleCatalog("codex", catalog, options).some((entry) => entry.id === info.model)
  writeCodexProfile({
    host: url.hostname,
    port: Number(url.port),
    token: JSON.parse(token),
    catalog,
    options: { ...options, codexModel: keepsModel ? info.model : "" },
  })
  return true
}

async function runVisibilityCommand(options) {
  const saving = options.select !== undefined
  if (saving && !VISIBILITY_APPS[options.app]) throw new Error("--select needs --app antigravity, claude or codex")
  const clean = { ...options, provider: ALL_PROVIDERS, includeAntigravity: true, providersFilter: [], excludeProviders: [], modelsFilter: [], maxModels: Infinity }
  await ensureOpenCodeService()
  const { catalog, summaries, skipped } = await discoverOpenCodeCatalog(clean)
  const forApp = (app) => filterAppCatalog(app, catalog)
  if (saving) {
    const { name, limit } = VISIBILITY_APPS[options.app]
    const selection = options.select.length === 1 && options.select[0] === "all" ? null : uniqueStrings(options.select)
    if (selection) {
      const available = forApp(options.app)
      const unknown = selection.filter((item) => selectModels(available, [item]).length === 0)
      if (selection.length === 0) throw new Error("Select at least one model.")
      if (unknown.length > 0) throw new Error(`Unknown model(s) for ${name}: ${unknown.join(", ")}. See --visible-models.`)
      const count = selectModels(available, selection).length
      if (limit && count > limit) throw new Error(`${name} accepts up to ${limit} models and ${count} are selected.`)
    }
    const state = readGatewayState()
    const visibleModels = { ...state.visibleModels }
    if (selection) visibleModels[options.app] = selection
    else delete visibleModels[options.app]
    writePrivateJson(gatewayStateFile(), { ...state, visibleModels, updatedAt: new Date().toISOString() })
    const count = selectModels(forApp(options.app), selection).length
    console.log(`${name}: ${limit ? `${Math.min(count, limit)} of ${limit}` : count} models visible.`)
    console.log(
      // Only the gateway of --connect-antigravity always serves Antigravity's own models.
      refreshAppModels(options.app, state.antigravityModels ? catalog.map(asGoogleModel) : catalog.filter((entry) => entry.providerId !== ANTIGRAVITY_PROVIDER_ID), clean)
        ? `Restart ${name} to see the change.`
        : `Saved. It applies when you connect ${name} to the gateway.`,
    )
    return 0
  }
  const report = {
    apps: Object.fromEntries(
      Object.entries(VISIBILITY_APPS).map(([app, info]) => [app, { ...info, selection: visibleSelection(app) }]),
    ),
    skipped,
    providers: summaries.map((summary) => {
      const entries = catalog.filter((entry) => entry.providerId === summary.id)
      const harnessOwners = uniqueStrings(entries.map((entry) => entry.harness?.owner || "host"))
      const harnessModes = uniqueStrings(entries.map((entry) => entry.harness?.mode || "gateway-proxy"))
      return {
        id: summary.id,
        name: summary.name,
        textOnly: entries.every(isTextOnlyBridge),
        harnessOwners,
        harnessModes,
        models: entries.map((entry) => ({
          id: entry.id,
          name: entry.antigravity.displayName.split(" \u00b7 ").slice(1).join(" \u00b7 ") || entry.id,
          protocol: entry.protocol,
          harness: entry.harness,
          capabilities: entry.capabilities,
        })),
      }
    }),
  }
  if (options.json) {
    console.log(JSON.stringify(report))
    return 0
  }
  for (const [app, info] of Object.entries(report.apps)) {
    const count = selectModels(forApp(app), info.selection).length
    console.log(`${info.name} (${app}): ${count}${info.limit ? ` of ${info.limit}` : ""} models - ${info.selection?.join(", ") || "all"}`)
  }
  for (const provider of report.providers) {
    const delegated = provider.harnessOwners.some((owner) => owner !== "host")
    console.log(
      `  ${provider.id}/*  ${provider.name}: ${provider.models.length} models${provider.textOnly ? " (text only, no app tools)" : ""}${
        provider.harnessOwners.length > 0
          ? ` [harness: ${provider.harnessOwners.join(", ")}${delegated ? " (delegated tools)" : " (host tools preserved)"}]`
          : ""
      }`,
    )
  }
  return 0
}

// ---------------------------------------------------------------------------
// Direct Native Mode (native config only: no localhost server, plugin, skill or MCP)
// ---------------------------------------------------------------------------

function savedDirectSelection(providerId) {
  const saved = readGatewayState().directSelection?.[providerId]
  if (Array.isArray(saved) && saved.length > 0) return saved.includes("*") ? null : saved.map(String)
  const prefix = `${providerId}/`
  const own = (visibleSelection("antigravity") || []).filter((id) => id.startsWith(prefix)).map((id) => id.slice(prefix.length))
  return own.length > 0 && !own.includes("*") ? own : null
}

function chooseDirectModels(providerId, available, options) {
  const prefix = `${providerId}/`
  const requested = uniqueStrings(options.modelsFilter).map((id) => (id.startsWith(prefix) ? id.slice(prefix.length) : id))
  const idOf = (model) => upstreamModelId(model) || String(model?.id ?? "")
  const pick = (ids) => available.filter((model) => ids.includes(idOf(model)) || ids.includes(String(model?.id ?? "")))
  if (requested.includes("all") || requested.includes("*")) return { models: available, selection: null }
  if (requested.length > 0) {
    const models = pick(requested)
    if (models.length === 0) throw new Error(`None of the requested models are available from '${providerId}'. See --direct-models.`)
    if (models.length > MAX_ANTIGRAVITY_MODELS) {
      throw new Error(`Antigravity accepts up to ${MAX_ANTIGRAVITY_MODELS} models and ${models.length} are selected.`)
    }
    return { models, selection: models.map(idOf) }
  }
  const saved = savedDirectSelection(providerId)
  const models = saved ? pick(saved) : []
  return models.length > 0 ? { models, selection: undefined } : { models: available, selection: undefined }
}

async function runDirectModelsCommand(options) {
  const providerIds = await listDirectProviderIds()
  const providers = await Promise.all(
    providerIds.map(async (id) => {
      const entry = {
        id,
        name: PROVIDER_DEFAULTS[id]?.label || GENERIC_PROVIDER_DEFAULTS[id]?.label || id,
        models: [],
        selection: savedDirectSelection(id),
        direct: false,
      }
      try {
        const connection = await resolveDirectConnection(id, "antigravity", { ...options, provider: id })
        entry.name = connection.label || entry.name
        entry.protocol = connection.protocol
        entry.endpoint = directOpenAiBaseUrl(connection)
        entry.direct = true
        const scoped = { ...options, provider: id, modelsFilter: [] }
        const upstream = await directUpstreamModels(connection, scoped)
        entry.models = upstream.map((model) => ({ id: upstreamModelId(model), name: String(model.name || upstreamModelId(model)) }))
        const usable = entry.selection?.filter((id) => entry.models.some((model) => model.id === id)) || []
        entry.selection = usable.length > 0 ? usable : null
      } catch (error) {
        entry.error = error instanceof Error ? error.message : String(error)
      }
      return entry
    }),
  )
  if (options.json) {
    console.log(JSON.stringify({ limit: MAX_ANTIGRAVITY_MODELS, providers }))
    return 0
  }
  for (const entry of providers) {
    const detail = entry.error
      ? entry.error
      : `${entry.models.length} models, ${entry.selection ? `${entry.selection.length} selected` : "automatic selection"}${
          entry.protocol ? `, protocol=${entry.protocol}, endpoint=${entry.endpoint}` : ""
        }`
    console.log(`${entry.name} (${entry.id}): ${detail}`)
    for (const model of entry.models) console.log(`  ${model.id}  ${model.name}`)
  }
  return 0
}

function directCatalogModels(providerId, credentials, models, options) {
  const seen = new Set()
  const mapped = []
  for (const model of models) {
    const modelId = upstreamModelId(model)
    if (!modelId || seen.has(modelId)) continue
    seen.add(modelId)
    const normalized = modelId !== model.id ? { ...model, id: modelId } : model
    const antigravity = mapAntigravityModel(providerId, normalized)
    mapped.push({ ...antigravity, modelId })
    if (mapped.length >= Math.min(options.maxModels, MAX_ANTIGRAVITY_MODELS)) break
  }
  if (mapped.length === 0) throw new Error("No OpenCode chat models were found to expose directly to Antigravity.")
  return mapped
}

function writeDirectAntigravityConfig({ credentials, models, selection, options }) {
  const directUrl = directOpenAiBaseUrl(credentials)
  const file = antigravityConfigFile()
  const config = readAntigravityConfig()
  const saved = readGatewayState()
  const existingGateway = config.gateway && typeof config.gateway === "object" ? config.gateway : undefined
  const sameDirect =
    Boolean(existingGateway && existingGateway.enabled === true && existingGateway.url === directUrl) &&
    existingGateway.apiKey === credentials.token
  // ATool's own direct config for another provider (Go <-> Console) can be replaced.
  const directOwned =
    saved.mode === "direct" &&
    existingGateway?.url === saved.directUrl &&
    directTokenMatches(existingGateway?.apiKey, saved)
  const localOwned =
    Boolean(existingGateway && existingGateway.enabled === true && existingGateway.url) &&
    isOurGatewayUrl(existingGateway.url) &&
    typeof saved.token === "string" &&
    saved.token &&
    existingGateway.apiKey === saved.token
  if (
    existingGateway &&
    existingGateway.enabled === true &&
    existingGateway.url &&
    !sameDirect &&
    !directOwned &&
    !localOwned &&
    !options.forceConfig
  ) {
    throw new Error(
      `Antigravity already has a different gateway configured (${existingGateway.url}). Re-run with --force-config to replace it.`,
    )
  }
  const mapped = directCatalogModels(credentials.provider, credentials, models, options)
  const requested = process.env.ATOOL_OPENCODE_GATEWAY_DEFAULT_MODEL?.trim()
  const requestedRaw = requested && requested.includes("/") ? requested.slice(requested.indexOf("/") + 1) : requested
  const preferredDefault = mapped.some((model) => model.modelId === "deepseek-v4.1-flash")
    ? "deepseek-v4.1-flash"
    : mapped[0].modelId
  const defaultModelId = requestedRaw && mapped.some((model) => model.modelId === requestedRaw) ? requestedRaw : preferredDefault
  const sessionId =
    typeof saved.directSessionId === "string" && saved.directSessionId.trim()
      ? saved.directSessionId.trim()
      : `ses_atool_${crypto.randomBytes(12).toString("hex")}`
  const headers = directHeaderMap(credentials, sessionId)
  const headersJson = JSON.stringify(headers)
  const previousEnv = readPersistedUserEnv(DIRECT_HEADER_ENV)
  const wasManaged = saved.mode === "direct" && saved.directEnvManaged
  const previousHeadersJson = saved.directHeaders ? JSON.stringify(saved.directHeaders) : undefined
  let directEnvPrevious = saved.directEnvPrevious
  if (!wasManaged || (previousEnv !== undefined && previousEnv !== previousHeadersJson)) {
    directEnvPrevious = previousEnv
  }
  let backup
  if (fs.existsSync(file)) {
    backup = `${file}.atool-${timestamp()}.bak`
    try {
      copyBackupFile(file, backup)
    } catch {
      backup = undefined
    }
  }
  const next = {
    ...config,
    gateway: {
      enabled: true,
      url: directUrl,
      apiKey: credentials.token,
      wireProtocol: "openai",
      customHeaders: headers,
    },
    models: {
      defaultModelId,
      list: mapped,
    },
  }
  writePrivateJson(file, next)
  const envResult = setPersistedUserEnv(DIRECT_HEADER_ENV, headersJson)
  const directSelection = { ...saved.directSelection }
  if (selection) directSelection[credentials.provider] = selection
  // "all" is stored as "*" so it also overrides the all-provider selection.
  else if (selection === null) directSelection[credentials.provider] = ["*"]
  const nextState = {
    ...saved,
    directSelection,
    mode: "direct",
    provider: credentials.provider,
    providers: [credentials.provider],
    directUrl,
    directHeaders: headers,
    directSessionId: sessionId,
    directTokenHash: hashDirectToken(credentials.token),
    directEnvManaged: !envResult.skipped || Boolean(saved.directEnvManaged),
    ...(typeof directEnvPrevious === "string" && directEnvPrevious ? { directEnvPrevious } : {}),
    maxModels: options.maxModels,
    updatedAt: new Date().toISOString(),
  }
  delete nextState.directToken
  writePrivateJson(gatewayStateFile(), nextState)
  return {
    file,
    backup,
    directUrl,
    models: mapped,
    defaultModelId,
    sessionId,
    headers,
    headersJson,
    envResult,
    previousEnv,
  }
}

const OPENCODE_BRIDGES = {
  codex: { id: "codex", name: "Codex (ChatGPT)", path: "/v1/codex-models", stateKey: "opencodeCodexProvider" },
  chatgpt: { id: "chatgpt", name: "ChatGPT plan", path: "/v1/chatgpt-models", stateKey: "opencodeChatGptProvider" },
}

function writeOpenCodeBridgeProvider(bridge, { host, port, token }) {
  const file = openCodeConfigFile()
  let config = {}
  if (fs.existsSync(file)) {
    try {
      config = parseJsonc(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""))
    } catch (error) {
      throw new Error(`Could not parse ${file}: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (!config || typeof config !== "object" || Array.isArray(config)) {
      throw new Error(`${file} must contain a JSON object`)
    }
  }
  const saved = readGatewayState()
  const previousInfo =
    saved[bridge.stateKey] && typeof saved[bridge.stateKey] === "object"
      ? saved[bridge.stateKey]
      : undefined
  const providers =
    config.providers && typeof config.providers === "object" && !Array.isArray(config.providers)
      ? { ...config.providers }
      : {}
  const previous = previousInfo && Object.prototype.hasOwnProperty.call(previousInfo, "previous")
    ? previousInfo.previous
    : Object.prototype.hasOwnProperty.call(providers, bridge.id)
      ? providers[bridge.id]
      : null
  const baseURL = `${gatewayBaseUrl(host, port)}/v1`
  providers[bridge.id] = {
    name: bridge.name,
    package: "@opencode/ai/providers/openai-compatible",
    settings: {
      baseURL,
      apiKey: token,
    },
    discovery: { format: "openai", path: bridge.path },
  }
  const next = { ...config, providers }
  let backup
  if (fs.existsSync(file)) {
    backup = `${file}.atool-${timestamp()}.bak`
    try {
      copyBackupFile(file, backup)
    } catch {
      backup = undefined
    }
  }
  writePrivateJson(file, next)
  const nextState = {
    ...saved,
    [bridge.stateKey]: {
      file,
      baseURL,
      previous,
      appliedAt: new Date().toISOString(),
    },
    updatedAt: new Date().toISOString(),
  }
  writePrivateJson(gatewayStateFile(), nextState)
  return { file, backup, baseURL, hadPrevious: previous !== null }
}

function removeOpenCodeBridgeProvider(bridge) {
  const file = openCodeConfigFile()
  const saved = readGatewayState()
  const info =
    saved[bridge.stateKey] && typeof saved[bridge.stateKey] === "object"
      ? saved[bridge.stateKey]
      : undefined
  if (!fs.existsSync(file)) return { changed: false, file }
  let config
  try {
    config = parseJsonc(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""))
  } catch (error) {
    throw new Error(`Could not parse ${file}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error(`${file} must contain a JSON object`)
  }
  const providers =
    config.providers && typeof config.providers === "object" && !Array.isArray(config.providers)
      ? { ...config.providers }
      : {}
  let changed = false
  if (info) {
    if (info.previous !== null && info.previous !== undefined) {
      if (JSON.stringify(providers[bridge.id]) !== JSON.stringify(info.previous)) changed = true
      providers[bridge.id] = info.previous
    } else if (Object.prototype.hasOwnProperty.call(providers, bridge.id)) {
      delete providers[bridge.id]
      changed = true
    }
  } else if (Object.prototype.hasOwnProperty.call(providers, bridge.id)) {
    const current = providers[bridge.id]
    if (
      current &&
      current.package === "@opencode/ai/providers/openai-compatible" &&
      current.discovery?.path === bridge.path
    ) {
      delete providers[bridge.id]
      changed = true
    }
  }
  let backup
  if (changed) {
    backup = `${file}.atool-${timestamp()}.bak`
    try {
      copyBackupFile(file, backup)
    } catch {
      backup = undefined
    }
    const next = { ...config }
    if (Object.keys(providers).length > 0) next.providers = providers
    else delete next.providers
    writePrivateJson(file, next)
  }
  if (info) {
    const nextState = { ...saved }
    delete nextState[bridge.stateKey]
    nextState.updatedAt = new Date().toISOString()
    writePrivateJson(gatewayStateFile(), nextState)
  }
  return { changed, file, backup }
}

// Launch helpers live in gateway/launchers.mjs; keep local names for main().
const launchCodex = (options) => launchCodexImpl(options, fileURLToPath(import.meta.url))
const launchClaude = (options) => launchClaudeImpl(options, fileURLToPath(import.meta.url))

function antigravityCatalogPath() {
  const override = process.env.ATOOL_ANTIGRAVITY_MODEL_CATALOG?.trim()
  if (override) return path.resolve(override)
  const configDir = process.env.OPENCODE_CONFIG_DIR?.trim()
  if (configDir) return path.join(path.resolve(configDir), "antigravity-model-catalog.json")
  return path.join(homeDir(), ".config", "opencode", "antigravity-model-catalog.json")
}

async function syncAntigravityCatalogIfNeeded({ force = false, quiet = false } = {}) {
  if (!hasAgyBinary()) return { synced: false, models: 0, reason: "agy is not installed" }
  const existing = discoverAntigravityModels({ env: process.env }).length
  if (!force && existing > 0) return { synced: false, models: existing, existing: true }
  const file = antigravityCatalogPath()
  const previous = process.env.ANTIGRAVITY_MODEL_CATALOG_FILE
  process.env.ANTIGRAVITY_MODEL_CATALOG_FILE = file
  try {
    const mod = await import("../provider/antigravity-catalog.mjs")
    const result = await mod.syncAntigravityCatalog({ cwd: homeDir(), env: process.env, timeoutMs: 30_000 })
    const count = discoverAntigravityModels({ env: process.env }).length
    if (!quiet && count > 0) {
      console.log(`Synced ${count} Antigravity model(s) to ${file}${result.tier ? ` (${result.tier})` : ""}.`)
    }
    return { synced: true, models: count, tier: result.tier }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    debug("antigravity catalog sync failed", error)
    if (!quiet) console.log(`[!] Could not sync Antigravity models: ${message}. Install/sign in to the Antigravity CLI (agy login).`)
    return { synced: false, models: existing, error: message }
  } finally {
    if (previous === undefined) delete process.env.ANTIGRAVITY_MODEL_CATALOG_FILE
    else process.env.ANTIGRAVITY_MODEL_CATALOG_FILE = previous
  }
}

const AGENT_CONNECTORS = {
  hermes: {
    label: "Hermes Agent",
    stateKey: "hermesProvider",
    configure: configureHermes,
    remove: removeHermes,
    removeDelegation: removeHermesDelegation,
  },
  openclaw: {
    label: "OpenClaw",
    stateKey: "openclawProvider",
    configure: configureOpenClaw,
    remove: removeOpenClaw,
    removeDelegation: removeOpenClawDelegation,
  },
  pi: {
    label: "Pi",
    stateKey: "piProvider",
    configure: configurePi,
    remove: removePi,
    removeDelegation: removePiDelegation,
  },
}

function directApiKeyEnvName(providerId) {
  return directProviderKeyEnvName(providerId)
}

function keyFingerprint(token) {
  return crypto.createHash("sha256").update(String(token || "")).digest("hex").slice(0, 16)
}

function prepareDirectKeyEnv(providerId, token, saved, baseName = directApiKeyEnvName(providerId)) {
  const tokenText = String(token)
  const existingEnvs = isObject(saved.directApiKeyEnvs) ? { ...saved.directApiKeyEnvs } : {}
  const belongsToBase = (name) =>
    name === baseName || (name.startsWith(`${baseName}_`) && /^\d+$/.test(name.slice(baseName.length + 1)))
  let envName = ""
  let owned = true
  // Reuse a variable ATool already manages for this provider (not another provider's collision).
  for (const name of Object.keys(existingEnvs)) {
    if (!belongsToBase(name)) continue
    const info = existingEnvs[name]
    if (info && typeof info.provider === "string" && info.provider !== providerId) continue
    envName = name
    owned = info?.owned !== false
    break
  }
  if (!envName) {
    const candidates = [baseName]
    for (let suffix = 2; suffix <= 20; suffix += 1) candidates.push(`${baseName}_${suffix}`)
    for (const candidate of candidates) {
      const managedByOther =
        existingEnvs[candidate] &&
        typeof existingEnvs[candidate].provider === "string" &&
        existingEnvs[candidate].provider !== providerId
      if (managedByOther) continue
      const current = readPersistedUserEnv(candidate)
      if (current === undefined || current === null || current === "") {
        envName = candidate
        owned = true
        break
      }
      if (String(current) === tokenText) {
        envName = candidate
        owned = false
        break
      }
    }
    if (!envName) {
      return {
        envName: baseName,
        envResult: { ok: false, message: "too many existing ATOOL key environment variables" },
        envState: isObject(saved.directApiKeyEnvs) ? existingEnvs : undefined,
        keyHash: keyFingerprint(token),
        useEnv: false,
        created: false,
      }
    }
  }
  const current = readPersistedUserEnv(envName)
  const alreadyStored = String(current ?? "") === tokenText
  let result
  if (!owned) {
    result = alreadyStored
      ? { ok: true, skipped: false, message: "using existing environment variable" }
      : { ok: false, message: `existing environment variable ${envName} has a different value` }
  } else if (alreadyStored) {
    result = { ok: true, skipped: false, message: "already stored" }
  } else {
    result = setPersistedUserEnv(envName, tokenText)
  }
  if (!result.ok) {
    return {
      envName,
      envResult: result,
      envState: isObject(saved.directApiKeyEnvs) ? existingEnvs : undefined,
      keyHash: keyFingerprint(token),
      useEnv: false,
      created: false,
    }
  }
  existingEnvs[envName] = { owned, provider: providerId }
  try {
    process.env[envName] = tokenText
  } catch {}
  return {
    envName,
    envResult: result,
    envState: existingEnvs,
    keyHash: keyFingerprint(token),
    useEnv: true,
    created: owned && !alreadyStored && !result.skipped,
  }
}

/**
 * Stores the key and the headers that come from variables or files in OpenCode's config,
 * so no secret is copied as text into the app's own config.
 */
function prepareDirectSecrets(providerId, credentials, headers, saved) {
  const keyEnv = prepareDirectKeyEnv(providerId, credentials.token, saved)
  const created = [keyEnv]
  const headerEnvs = {}
  let envState = keyEnv.useEnv ? keyEnv.envState : undefined
  const fromTemplate = new Set(credentials.templatedHeaders || [])
  for (const [name, value] of Object.entries(headers)) {
    if (!fromTemplate.has(name.toLowerCase())) continue
    const baseName = `${directApiKeyEnvName(providerId).replace(/_API_KEY$/, "")}_HEADER_${name.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`
    const headerEnv = prepareDirectKeyEnv(providerId, value, envState ? { ...saved, directApiKeyEnvs: envState } : saved, baseName)
    if (!headerEnv.useEnv) continue
    headerEnvs[name] = headerEnv.envName
    envState = headerEnv.envState
    created.push(headerEnv)
  }
  return {
    keyEnv,
    headerEnvs,
    envState,
    rollback: () => created.forEach(rollbackDirectKeyEnv),
  }
}

function rollbackDirectKeyEnv(keyEnv) {
  if (!keyEnv?.created || !keyEnv.envName) return
  try {
    removePersistedUserEnv(keyEnv.envName)
  } catch {}
  try {
    delete process.env[keyEnv.envName]
  } catch {}
}

function cleanupDirectKeyEnvs(nextState) {
  const envs = isObject(nextState.directApiKeyEnvs) ? { ...nextState.directApiKeyEnvs } : null
  if (!envs) return undefined
  const used = new Set()
  for (const app of AGENT_APP_IDS) {
    const info = nextState[AGENT_CONNECTORS[app].stateKey]
    if (!info || typeof info !== "object" || !info.direct) continue
    if (info.apiKeyEnv) used.add(info.apiKeyEnv)
    for (const name of Object.values(info.headerEnvs || {})) used.add(name)
  }
  for (const [name, info] of Object.entries(envs)) {
    if (used.has(name)) continue
    // Variables that existed before ATool and already held the same key are left untouched.
    if (!isObject(info) || info.owned !== false) removePersistedUserEnv(name)
    delete envs[name]
  }
  return Object.keys(envs).length > 0 ? envs : undefined
}

function atoolMcpScriptPath() {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), "atool-mcp.mjs")
}

function mcpConfigForApp(app, options = {}) {
  const roots = String(options.mcpRoots || process.env.ATOOL_MCP_ROOTS || "").trim()
  return {
    command: process.execPath,
    args: [atoolMcpScriptPath()],
    env: { ATOOL_MCP_CLIENT: app, ...(roots ? { ATOOL_MCP_ROOTS: roots } : {}) },
    timeout: 900,
  }
}

function delegateOptionFor(options, app) {
  if (options.delegate) return mcpConfigForApp(app, options)
  if (options.noDelegate) return null
  return undefined
}

function agentGatewayTarget(options, saved, flag) {
  const host =
    (typeof options.host === "string" && options.host.trim()) ||
    (typeof saved.host === "string" && saved.host.trim()) ||
    "127.0.0.1"
  const port =
    options.port !== undefined
      ? Math.round(Number(options.port))
      : Number.isFinite(Number(saved.port)) && Number(saved.port) > 0
        ? Math.round(Number(saved.port))
        : DEFAULT_PORT
  if (!Number.isFinite(port) || port <= 0) throw new Error(`${flag} requires a valid gateway port`)
  const token =
    (typeof options.token === "string" && options.token.trim()) ||
    (typeof saved.token === "string" && saved.token.trim()) ||
    `atool-oc-${crypto.randomBytes(18).toString("base64url")}`
  return { host, port, token }
}

function connectorStateSignature(info) {
  return JSON.stringify({
    models: info.models,
    model: info.model,
    provider: info.provider,
    baseURL: info.baseURL,
    direct: Boolean(info.direct),
    hybrid: Boolean(info.hybrid),
    apiKeyEnv: info.apiKeyEnv,
    keyHash: info.keyHash,
    gateway: info.gateway ? { baseURL: info.gateway.baseURL, models: info.gateway.models } : null,
    harnesses: info.harnesses || null,
    delegated: Boolean(info.delegated),
  })
}

function readConnectorFileSnapshot(info) {
  const files = new Set(Array.isArray(info?.files) ? info.files : info?.file ? [info.file] : [])
  const map = new Map()
  for (const file of files) {
    if (!file) continue
    try {
      map.set(file, fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null)
    } catch {
      map.set(file, null)
    }
  }
  return map
}

async function configureAgentConnector(app, options, { announce = true } = {}) {
  const connector = AGENT_CONNECTORS[app]
  if (!connector) throw new Error(`Unknown agent connector '${app}'.`)
  const saved = readGatewayState()
  const { host, port, token } = agentGatewayTarget(options, saved, `--configure-${app}`)
  const scoped = {
    ...options,
    provider: ALL_PROVIDERS,
    includeAntigravity: true,
    host,
    modelsFilter: options.modelsFilter || [],
  }
  await syncAntigravityCatalogIfNeeded()
  await ensureOpenCodeService()
  const discovery = await discoverOpenCodeCatalog(scoped)
  const { models, defaultModel } = connectorModels(discovery.catalog, {
    defaultModel: options.agentModel || process.env.ATOOL_OPENCODE_GATEWAY_DEFAULT_MODEL || "",
  })
  const baseURL = `${gatewayBaseUrl(host, port)}/v1`
  const previousInfo = saved[connector.stateKey]
  const result = connector.configure({
    models,
    defaultModel,
    baseURL,
    token,
    delegate: delegateOptionFor(options, app),
    previousInfo,
    env: process.env,
  })
  const nextState = {
    ...readGatewayState(),
    token,
    port,
    host,
    [connector.stateKey]: {
      file: result.file,
      files: result.files,
      baseURL,
      model: result.model,
      ...(result.modelRef ? { modelRef: result.modelRef } : {}),
      models: result.models,
      harnesses: result.harnesses || {},
      backup: result.backup || null,
      snapshot: result.snapshot,
      delegated: Boolean(result.snapshot?.mcp),
      appliedAt: new Date().toISOString(),
    },
    updatedAt: new Date().toISOString(),
  }
  const envs = cleanupDirectKeyEnvs(nextState)
  if (envs) nextState.directApiKeyEnvs = envs
  else delete nextState.directApiKeyEnvs
  writePrivateJson(gatewayStateFile(), nextState)
  const files = result.files?.length > 1 ? result.files.join(", ") : result.file
  if (announce) {
    console.log(`${connector.label} configured for the ATool gateway: ${files}${result.backup ? ` (backup ${result.backup})` : ""}`)
    console.log(`  Gateway: ${baseURL} (OpenAI Chat Completions; /v1/models lists model IDs)`)
    console.log(
      `  Models exposed: ${result.models.length}; default=${result.model}${result.modelRef ? ` (OpenClaw ref ${result.modelRef})` : ""}`,
    )
    if (result.snapshot?.mcp) console.log("  Delegation: ATool MCP server added (opencode_delegate, claude_code_delegate, antigravity_delegate, codex_delegate).")
    console.log(`  Keep the gateway running on ${gatewayBaseUrl(host, port)}: node opencode-gateway.mjs --serve-background`)
    console.log(`  Restore with: node opencode-gateway.mjs --remove-${app}`)
  }
  return { result, baseURL, host, port, token, models: result.models, model: result.model }
}

function directAgentCatalog(providerId, models) {
  const entries = []
  const directHarness = createHarnessInfo({
    owner: "host",
    mode: "direct-native",
    promptPreserved: true,
    toolsPreserved: true,
    permissions: "host",
  })
  for (const model of models) {
    // The remote endpoint receives the provider's raw model ID. OpenCode's catalog
    // can expose a different display/catalog id (`id`) than the upstream `modelID`.
    const upstreamId = String(model?.modelID || model?.id || "").trim()
    if (!upstreamId) continue
    const normalized = upstreamId !== model.id ? { ...model, id: upstreamId } : model
    const meta = mapAntigravityModel(providerId, normalized)
    const cost = openCodeCatalogCost(model)
    entries.push(
      annotateCatalogEntry({
        id: meta.modelId,
        upstreamId,
        providerId,
        textOnly: false,
        harness: directHarness,
        antigravity: { ...meta, ...(cost ? { cost } : {}) },
      }),
    )
  }
  return entries
}

async function configureDirectAgentConnector(app, options, { announce = true } = {}) {
  const connector = AGENT_CONNECTORS[app]
  if (!connector) throw new Error(`Unknown agent connector '${app}'.`)
  const providerId = String(options.provider ?? "").trim() || DEFAULT_PROVIDER
  const credentials = await resolveDirectConnection(providerId, app, options)
  const scoped = { ...options, provider: providerId }
  const upstream = await directUpstreamModels(credentials, scoped)
  if (upstream.length === 0) throw new Error(`OpenCode provider '${providerId}' returned no supported chat models.`)
  const built = directAgentCatalog(providerId, upstream)
  const requested = String(options.agentModel || process.env.ATOOL_OPENCODE_GATEWAY_DEFAULT_MODEL || "").trim()
  const rawRequested = requested.startsWith(`${providerId}/`) ? requested.slice(providerId.length + 1) : requested
  const { models, defaultModel } = connectorModels(built, { defaultModel: rawRequested, rawIds: true })
  const saved = readGatewayState()
  const sessions = isObject(saved.directAgentSessions) ? { ...saved.directAgentSessions } : {}
  const sessionId =
    typeof sessions[app] === "string" && sessions[app].trim()
      ? sessions[app].trim()
      : `ses_atool_${app}_${crypto.randomBytes(12).toString("hex")}`
  sessions[app] = sessionId
  const headers = directHeaderMap(credentials, sessionId)
  const baseURL = directOpenAiV1BaseUrl(credentials)
  const secrets = prepareDirectSecrets(providerId, credentials, headers, saved)
  const { keyEnv, headerEnvs } = secrets
  const previousInfo = saved[connector.stateKey]
  let result
  try {
    result = connector.configure({
      models,
      defaultModel,
      baseURL,
      token: credentials.token,
      tokenEnv: keyEnv.useEnv ? keyEnv.envName : undefined,
      headers,
      headerEnvs,
      delegate: delegateOptionFor(options, app),
      previousInfo,
      env: process.env,
    })
  } catch (error) {
    secrets.rollback()
    throw error
  }
  const nextState = {
    ...readGatewayState(),
    directAgentSessions: sessions,
    ...(secrets.envState ? { directApiKeyEnvs: secrets.envState } : {}),
    [connector.stateKey]: {
      file: result.file,
      files: result.files,
      baseURL,
      model: result.model,
      ...(result.modelRef ? { modelRef: result.modelRef } : {}),
      models: result.models,
      harnesses: result.harnesses || {},
      backup: result.backup || null,
      snapshot: result.snapshot,
      direct: true,
      provider: providerId,
      apiKeyEnv: keyEnv.useEnv ? keyEnv.envName : null,
      ...(Object.keys(headerEnvs).length > 0 ? { headerEnvs } : {}),
      keyHash: keyEnv.keyHash,
      delegated: Boolean(result.snapshot?.mcp),
      appliedAt: new Date().toISOString(),
    },
    updatedAt: new Date().toISOString(),
  }
  const envs = cleanupDirectKeyEnvs(nextState)
  if (envs) nextState.directApiKeyEnvs = envs
  else delete nextState.directApiKeyEnvs
  writePrivateJson(gatewayStateFile(), nextState)
  const files = result.files?.length > 1 ? result.files.join(", ") : result.file
  if (announce) {
    console.log(`${connector.label} configured directly for ${credentials.label} (${providerId}) — no localhost:`)
    console.log(`  Config: ${files}${result.backup ? ` (backup ${result.backup})` : ""}`)
    console.log(`  Endpoint: ${baseURL} (remote HTTPS)`)
    console.log(
      `  Models exposed: ${result.models.length}; default=${result.model}${result.modelRef ? ` (OpenClaw ref ${result.modelRef})` : ""}`,
    )
    if (keyEnv.useEnv) {
      console.log(`  API key: stored in user environment variable ${keyEnv.envName} (restart ${connector.label} or open a new terminal).`)
    } else {
      console.log(`  [!] Could not persist ${keyEnv.envName} (${keyEnv.envResult.message}); the API key is stored in the app config instead.`)
    }
    if (result.snapshot?.mcp) console.log("  Delegation: ATool MCP server added (opencode_delegate, claude_code_delegate, antigravity_delegate, codex_delegate).")
    console.log("  No ATool server or port is used; the app talks to the remote endpoint with your OpenCode credential and headers.")
    console.log(`  Restore with: node opencode-gateway.mjs --remove-${app}`)
  }
  return {
    result,
    baseURL,
    providerId,
    headers,
    token: credentials.token,
    models: result.models,
    model: result.model,
    keyEnv,
  }
}

async function configureHybridAgentConnector(app, options, { announce = true } = {}) {
  const connector = AGENT_CONNECTORS[app]
  if (!connector) throw new Error(`Unknown agent connector '${app}'.`)
  const providerId = String(options.provider ?? "").trim() || DEFAULT_PROVIDER
  const credentials = await resolveDirectConnection(providerId, app, options)
  const directScoped = { ...options, provider: providerId }
  const upstream = await directUpstreamModels(credentials, directScoped)
  if (upstream.length === 0) throw new Error(`OpenCode provider '${providerId}' returned no supported chat models.`)
  const directBuilt = directAgentCatalog(providerId, upstream)
  const requested = String(options.agentModel || process.env.ATOOL_OPENCODE_GATEWAY_DEFAULT_MODEL || "").trim()
  const rawRequested = requested.startsWith(`${providerId}/`) ? requested.slice(providerId.length + 1) : requested
  const directPick = connectorModels(directBuilt, { defaultModel: rawRequested, rawIds: true })

  const saved = readGatewayState()
  const { host, port, token } = agentGatewayTarget(options, saved, `--hybrid-${app}`)
  await syncAntigravityCatalogIfNeeded()
  await ensureOpenCodeService()
  const gatewayScoped = {
    ...options,
    provider: ALL_PROVIDERS,
    includeAntigravity: true,
    host,
    modelsFilter: options.modelsFilter || [],
  }
  const discovery = await discoverOpenCodeCatalog(gatewayScoped)
  // The direct provider's other models (another protocol, or beyond the app's list) still go through the gateway.
  const directIds = new Set(directPick.models.map((model) => model.id))
  const gatewayEntries = discovery.catalog.filter(
    (entry) => entry.providerId !== providerId || !directIds.has(entry.upstreamId),
  )
  if (gatewayEntries.length === 0) {
    throw new Error(
      `No gateway-only models are available for ${connector.label} besides '${providerId}'; use --direct instead or connect more providers in OpenCode.`,
    )
  }
  const gatewayPick = connectorModels(gatewayEntries, { defaultModel: "" })

  const sessions = isObject(saved.directAgentSessions) ? { ...saved.directAgentSessions } : {}
  const sessionId =
    typeof sessions[app] === "string" && sessions[app].trim()
      ? sessions[app].trim()
      : `ses_atool_${app}_${crypto.randomBytes(12).toString("hex")}`
  sessions[app] = sessionId
  const headers = directHeaderMap(credentials, sessionId)
  const baseURL = directOpenAiV1BaseUrl(credentials)
  const gatewayBaseURL = `${gatewayBaseUrl(host, port)}/v1`
  const secrets = prepareDirectSecrets(providerId, credentials, headers, saved)
  const { keyEnv, headerEnvs } = secrets
  const previousInfo = saved[connector.stateKey]
  let result
  try {
    result = connector.configure({
      models: directPick.models,
      defaultModel: directPick.defaultModel,
      baseURL,
      token: credentials.token,
      tokenEnv: keyEnv.useEnv ? keyEnv.envName : undefined,
      headers,
      headerEnvs,
      gateway: { models: gatewayPick.models, baseURL: gatewayBaseURL, token },
      delegate: delegateOptionFor(options, app),
      previousInfo,
      env: process.env,
    })
  } catch (error) {
    secrets.rollback()
    throw error
  }
  const nextState = {
    ...readGatewayState(),
    token,
    port,
    host,
    directAgentSessions: sessions,
    ...(secrets.envState ? { directApiKeyEnvs: secrets.envState } : {}),
    [connector.stateKey]: {
      file: result.file,
      files: result.files,
      baseURL,
      model: result.model,
      ...(result.modelRef ? { modelRef: result.modelRef } : {}),
      models: result.models,
      gateway: {
        baseURL: gatewayBaseURL,
        models: gatewayPick.models.map((model) => model.id),
      },
      harnesses: {
        ...(result.harnesses || {}),
        ...Object.fromEntries(
          gatewayPick.models.filter((model) => model?.id && isObject(model.harness)).map((model) => [model.id, model.harness]),
        ),
      },
      backup: result.backup || null,
      snapshot: result.snapshot,
      direct: true,
      hybrid: true,
      provider: providerId,
      apiKeyEnv: keyEnv.useEnv ? keyEnv.envName : null,
      ...(Object.keys(headerEnvs).length > 0 ? { headerEnvs } : {}),
      keyHash: keyEnv.keyHash,
      delegated: Boolean(result.snapshot?.mcp),
      appliedAt: new Date().toISOString(),
    },
    updatedAt: new Date().toISOString(),
  }
  const envs = cleanupDirectKeyEnvs(nextState)
  if (envs) nextState.directApiKeyEnvs = envs
  else delete nextState.directApiKeyEnvs
  writePrivateJson(gatewayStateFile(), nextState)
  const files = result.files?.length > 1 ? result.files.join(", ") : result.file
  if (announce) {
    console.log(`${connector.label} configured in hybrid mode (direct HTTPS + local gateway):`)
    console.log(`  Config: ${files}${result.backup ? ` (backup ${result.backup})` : ""}`)
    console.log(
      `  Direct ${credentials.label} (${providerId}): ${result.models.length} models, default=${result.model}${result.modelRef ? ` (OpenClaw ref ${result.modelRef})` : ""}`,
    )
    console.log(`  Direct endpoint: ${baseURL} (remote HTTPS; no localhost for the default provider)`)
    console.log(`  Gateway provider 'atool-gateway': ${gatewayPick.models.length} models via ${gatewayBaseURL}`)
    if (keyEnv.useEnv) {
      console.log(`  API key: stored in user environment variable ${keyEnv.envName} (restart ${connector.label} or open a new terminal).`)
    } else {
      console.log(`  [!] Could not persist ${keyEnv.envName} (${keyEnv.envResult.message}); the API key is stored in the app config instead.`)
    }
    if (result.snapshot?.mcp) console.log("  Delegation: ATool MCP server added (opencode_delegate, claude_code_delegate, antigravity_delegate, codex_delegate).")
    console.log(`  Keep the gateway running on ${gatewayBaseUrl(host, port)}: node opencode-gateway.mjs --serve-background`)
    console.log(`  Restore with: node opencode-gateway.mjs --remove-${app}`)
  }
  return {
    result,
    baseURL,
    gatewayBaseURL,
    providerId,
    headers,
    token: credentials.token,
    models: result.models,
    gatewayModels: gatewayPick.models.map((model) => model.id),
    model: result.model,
    keyEnv,
  }
}

async function refreshAgentConnector(app, options) {
  const connector = AGENT_CONNECTORS[app]
  if (!connector) throw new Error(`Unknown agent connector '${app}'.`)
  const oldInfo = readGatewayState()[connector.stateKey]
  if (!oldInfo || typeof oldInfo !== "object") {
    console.log(`No ATool ${connector.label} configuration was recorded; use: atool connect ${app} [--direct|--hybrid]`)
    return 0
  }
  const beforeFiles = readConnectorFileSnapshot(oldInfo)
  const refreshOptions = {
    ...options,
    provider: oldInfo.provider || options.provider,
    agentModel: options.agentModel || oldInfo.model || "",
    delegate: options.delegate || (!options.noDelegate && Boolean(oldInfo.delegated)),
    noDelegate: Boolean(options.noDelegate),
  }
  if (oldInfo.hybrid) await configureHybridAgentConnector(app, refreshOptions, { announce: false })
  else if (oldInfo.direct) await configureDirectAgentConnector(app, refreshOptions, { announce: false })
  else await configureAgentConnector(app, refreshOptions, { announce: false })
  const afterInfo = readGatewayState()[connector.stateKey] || {}
  const afterFiles = readConnectorFileSnapshot(afterInfo)
  let filesChanged = false
  for (const [file, content] of beforeFiles) {
    if ((afterFiles.get(file) ?? null) !== content) filesChanged = true
  }
  for (const [file, content] of afterFiles) {
    if (!beforeFiles.has(file) && content !== null) filesChanged = true
  }
  const changed = connectorStateSignature(oldInfo) !== connectorStateSignature(afterInfo) || filesChanged
  const parts = []
  if (afterInfo.hybrid) {
    parts.push(`hybrid (${afterInfo.models?.length || 0} direct + ${afterInfo.gateway?.models?.length || 0} gateway)`)
  } else if (afterInfo.direct) {
    parts.push(`direct (${afterInfo.models?.length || 0} models)`)
  } else {
    parts.push(`gateway (${afterInfo.models?.length || 0} models)`)
  }
  if (afterInfo.delegated) parts.push("delegation")
  console.log(`${connector.label}: ${changed ? "updated" : "up to date"} — ${parts.join(", ")}`)
  if (afterInfo.direct && oldInfo.keyHash !== afterInfo.keyHash) {
    console.log(
      afterInfo.apiKeyEnv
        ? `  API key updated in user environment variable ${afterInfo.apiKeyEnv}.`
        : "  API key updated in the app config.",
    )
  }
  return 0
}

function removeAgentConnector(app) {
  const connector = AGENT_CONNECTORS[app]
  if (!connector) throw new Error(`Unknown agent connector '${app}'.`)
  const saved = readGatewayState()
  const info = saved[connector.stateKey]
  if (!info || typeof info !== "object") {
    console.log(`No ATool ${connector.label} configuration was recorded in ${gatewayStateFile()}.`)
    return 0
  }
  const result = connector.remove({ previousInfo: info, env: process.env })
  const nextState = { ...saved }
  delete nextState[connector.stateKey]
  const envs = cleanupDirectKeyEnvs(nextState)
  if (envs) nextState.directApiKeyEnvs = envs
  else delete nextState.directApiKeyEnvs
  nextState.updatedAt = new Date().toISOString()
  writePrivateJson(gatewayStateFile(), nextState)
  console.log(
    result.changed
      ? `Removed ATool from ${connector.label}: ${result.file}${result.backup ? ` (backup ${result.backup})` : ""}`
      : `No ATool ${connector.label} configuration found at ${result.file}`,
  )
  return 0
}

function removeAgentDelegation(app) {
  const connector = AGENT_CONNECTORS[app]
  if (!connector) throw new Error(`Unknown agent connector '${app}'.`)
  const saved = readGatewayState()
  const info = saved[connector.stateKey]
  if (!info || typeof info !== "object" || !isObject(info.snapshot?.mcp)) {
    console.log(`No ATool delegation MCP server is configured for ${connector.label}.`)
    return 0
  }
  const result = connector.removeDelegation({ previousInfo: info, env: process.env })
  const nextState = {
    ...saved,
    [connector.stateKey]: {
      ...info,
      snapshot: result.snapshot,
      delegated: Boolean(result.snapshot?.mcp),
    },
    updatedAt: new Date().toISOString(),
  }
  writePrivateJson(gatewayStateFile(), nextState)
  console.log(
    result.changed
      ? `Removed ATool delegation MCP server from ${connector.label}: ${result.file}${result.backup ? ` (backup ${result.backup})` : ""}`
      : `No ATool delegation MCP server found for ${connector.label}`,
  )
  return 0
}

async function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`opencode-gateway: ${error instanceof Error ? error.message : String(error)}\n\n${usage()}\n`)
    return 2
  }
  if (options.help) {
    process.stdout.write(`${usage()}\n`)
    return 0
  }
  if (options.serveBackground) {
    return serveBackground({ gatewayScript: fileURLToPath(import.meta.url), syncAntigravityCatalogIfNeeded })
  }
  if (options.stopBackground) return stopBackground()
  if (options.backgroundStatus) return backgroundGatewayStatus()
  if (options.serveAntigravity) return serveAntigravity(options)
  if (options.connectAntigravity) {
    const written = await connectAntigravity(options)
    console.log(`Antigravity shows ${written.models.length} models from your OpenCode providers (default: ${written.defaultModelId}).`)
    console.log("ATool's plugin serves them on this computer only, while Antigravity is open. Restart Antigravity to load them.")
    console.log("Go back to Google with: --remove-antigravity-config")
    return 0
  }
  if (options.directModels) return runDirectModelsCommand(options)
  if (options.visibleModels || options.select !== undefined) return runVisibilityCommand(options)
  if (options.removeHermes) return removeAgentConnector("hermes")
  if (options.removeOpenClaw) return removeAgentConnector("openclaw")
  if (options.removePi) return removeAgentConnector("pi")
  if (options.undelegateHermes) return removeAgentDelegation("hermes")
  if (options.undelegateOpenClaw) return removeAgentDelegation("openclaw")
  if (options.undelegatePi) return removeAgentDelegation("pi")
  if (options.removeDirectClaude) {
    const result = removeDirectClaudeSettings()
    console.log(
      result.changed
        ? `Removed ATool direct Claude Code settings env from ${result.file}${result.backup ? ` (backup ${result.backup})` : ""}`
        : `No ATool direct Claude Code settings env found in ${result.file}`,
    )
    return 0
  }
  if (options.restoreCodexBase) {
    const result = healLegacyCodexBaseConfig()
    console.log(
      result.changed
        ? `Restored Codex base config: ${result.file} (restart any open Codex CLI session)`
        : "No legacy ATool Codex base config found.",
    )
    return 0
  }
  if (options.removeCodex) {
    const result = removeCodexProfile()
    console.log(
      result.changed
        ? result.restored
          ? `Removed ATool Codex profile and restored the previous profile: ${result.file}`
          : `Removed ATool Codex profile: ${result.file}`
        : `No ATool Codex profile found at ${result.file}`,
    )
    return 0
  }
  if (options.removeOpenCodeCodex) {
    const result = removeOpenCodeBridgeProvider(OPENCODE_BRIDGES.codex)
    console.log(
      result.changed
        ? `Removed ATool Codex provider from OpenCode config: ${result.file}${result.backup ? ` (backup ${result.backup})` : ""}`
        : `No ATool Codex provider found in OpenCode config: ${result.file}`,
    )
    return 0
  }
  if (options.chatGptStatus) {
    const status = chatGptStatus()
    if (status.planEnabled) console.log(`Using ChatGPT plan${status.email ? ` (${status.email})` : ""}`)
    else if (status.connected) console.log("Signed in, but permission to use the ChatGPT plan was not granted. Run --chatgpt-login.")
    else console.log("ChatGPT plan: not connected. Run --chatgpt-login.")
    console.log(`  Manage usage: ${CHATGPT_USAGE_URL}`)
    return 0
  }
  if (options.chatGptLogin) {
    const result = await signInWithChatGpt()
    if (!result.planEnabled) {
      console.log("Signed in, but permission to use your ChatGPT plan was not granted. Run --chatgpt-login again and allow it.")
      return 1
    }
    console.log(`You're using your ChatGPT plan${result.email ? ` (${result.email})` : ""}`)
    if (result.firstSignIn) console.log("  Requests to chatgpt/* models in ATool use your ChatGPT plan.")
    console.log(`  Manage usage: ${CHATGPT_USAGE_URL}`)
    return 0
  }
  if (options.chatGptLogout) {
    const result = await signOutOfChatGpt({ forget: options.chatGptForget })
    console.log(result.changed ? "ChatGPT plan disconnected from ATool." : "ChatGPT plan was not connected.")
    if (result.changed && !result.revoked) {
      console.log("  [!] OpenAI did not confirm the sign-out. Disconnect ATool in ChatGPT Settings to be sure.")
    }
    return 0
  }
  if (options.removeOpenCodeChatGpt) {
    const result = removeOpenCodeBridgeProvider(OPENCODE_BRIDGES.chatgpt)
    console.log(
      result.changed
        ? `Removed ATool ChatGPT provider from OpenCode config: ${result.file}${result.backup ? ` (backup ${result.backup})` : ""}`
        : `No ATool ChatGPT provider found in OpenCode config: ${result.file}`,
    )
    return 0
  }
  if (options.configureOpenCodeChatGpt) {
    const { token, port } = resolveTokenAndPort(options, false)
    const models = await discoverChatGptModels()
    writePrivateJson(gatewayStateFile(), { ...readGatewayState(), token, port, host: options.host })
    const result = writeOpenCodeBridgeProvider(OPENCODE_BRIDGES.chatgpt, { host: options.host, port, token })
    console.log(`OpenCode ChatGPT provider configured: ${result.file}${result.backup ? ` (backup ${result.backup})` : ""}`)
    console.log(`  Models: ${models.map((model) => `chatgpt/${model.id}`).join(", ")}`)
    console.log(`  Keep the gateway running: node opencode-gateway.mjs --provider chatgpt --port ${port}`)
    console.log("  Restore with: node opencode-gateway.mjs --remove-opencode-chatgpt")
    return 0
  }
  if (options.configureOpenCodeCodex) {
    const saved = readGatewayState()
    const port =
      options.port !== undefined
        ? Math.round(Number(options.port))
        : Number.isFinite(Number(saved.port)) && Number(saved.port) > 0
          ? Math.round(Number(saved.port))
          : DEFAULT_PORT
    const host =
      (typeof options.host === "string" && options.host.trim()) ||
      (typeof saved.host === "string" && saved.host.trim()) ||
      "127.0.0.1"
    const token =
      (typeof options.token === "string" && options.token.trim()) ||
      (typeof saved.token === "string" && saved.token.trim()) ||
      ""
    if (!token) {
      throw new Error(
        "No gateway token is saved yet. Start/configure the gateway once (for example `--provider all --configure-antigravity`) or pass --token.",
      )
    }
    const codexModels = await discoverCodexModels({ env: process.env, timeoutMs: 12_000 }).catch((error) => {
      throw new Error(
        `Codex models unavailable: ${error instanceof Error ? error.message : String(error)}. Install/sign in to Codex CLI (codex login).`,
      )
    })
    const result = writeOpenCodeBridgeProvider(OPENCODE_BRIDGES.codex, { host, port, token })
    console.log(`OpenCode Codex provider configured: ${result.file}${result.backup ? ` (backup ${result.backup})` : ""}`)
    console.log(`  Gateway: ${result.baseURL} (discovery /v1/codex-models)`)
    console.log(`  Models discovered: ${codexModels.map((model) => `codex/${model.id}`).join(", ")}`)
    console.log("  Keep the local gateway running with --provider all (or --provider codex).")
    console.log("  Select them in OpenCode as codex/gpt-6-luna, codex/gpt-5.6-luna, ... (restart/reload OpenCode).")
    console.log("  Restore with: node opencode-gateway.mjs --remove-opencode-codex")
    return 0
  }
  if (options.syncAntigravityCatalog) {
    if (!hasAgyBinary()) throw new Error("The Antigravity CLI (agy) is not installed.")
    const synced = await syncAntigravityCatalogIfNeeded({ force: true, quiet: true })
    if (synced.error) throw new Error(`Could not sync Antigravity models: ${synced.error}`)
    console.log(`Synced ${synced.models} Antigravity model(s) to ${antigravityCatalogPath()}${synced.tier ? ` (${synced.tier})` : ""}.`)
    return synced.models > 0 ? 0 : 1
  }
  if (options.configureHermes) {
    await configureAgentConnector("hermes", options)
    return 0
  }
  if (options.configureOpenClaw) {
    await configureAgentConnector("openclaw", options)
    return 0
  }
  if (options.configurePi) {
    await configureAgentConnector("pi", options)
    return 0
  }
  if (options.directHermes) {
    await configureDirectAgentConnector("hermes", options)
    return 0
  }
  if (options.directOpenClaw) {
    await configureDirectAgentConnector("openclaw", options)
    return 0
  }
  if (options.directPi) {
    await configureDirectAgentConnector("pi", options)
    return 0
  }
  if (options.hybridHermes) {
    await configureHybridAgentConnector("hermes", options)
    return 0
  }
  if (options.hybridOpenClaw) {
    await configureHybridAgentConnector("openclaw", options)
    return 0
  }
  if (options.hybridPi) {
    await configureHybridAgentConnector("pi", options)
    return 0
  }
  if (options.refreshHermes) return refreshAgentConnector("hermes", options)
  if (options.refreshOpenClaw) return refreshAgentConnector("openclaw", options)
  if (options.refreshPi) return refreshAgentConnector("pi", options)
  if (options.conformance) {
    const report = buildConformanceMatrix()
    validateConformanceMatrix(report)
    if (options.json) console.log(JSON.stringify(report, null, 2))
    else console.log(formatConformanceMatrix(report))
    return 0
  }
  if (options.doctor) {
    const report = await buildDoctorReport()
    if (options.json) console.log(JSON.stringify(report, null, 2))
    else printDoctorReport(report)
    return 0
  }
  if (options.restartAntigravity) {
    runOutsideAntigravity(CLOSE_AND_REOPEN_APP)
    console.log("Antigravity is restarting.")
    return 0
  }
  if (options.reloadAntigravity) {
    runOutsideAntigravity(RELOAD_APP_MODELS)
    console.log("Antigravity is loading its models again. Its window stays open.")
    return 0
  }
  if (options.shortcuts || options.removeShortcuts) {
    const names = options.shortcuts ? createShortcuts(path.dirname(fileURLToPath(import.meta.url))) : removeShortcuts()
    console.log(`${options.shortcuts ? "Start menu shortcuts" : "Shortcuts removed"}: ${names.join(", ") || "none"}`)
    return 0
  }
  if (options.directCodex) {
    const { result, credentials } = await writeDirectCodexProfile(options)
    console.log(`Codex profile connected directly to ${credentials.label}: ${result.file}`)
    console.log(`  Remote endpoint: ${result.baseURL} (no localhost, no open port)`)
    console.log(`  Models: ${result.models.length}; default=${result.model}`)
    console.log("  Open with: codex -p atool-opencode   (plain codex keeps your own account and models)")
    console.log("  Undo with: node opencode-gateway.mjs --remove-codex")
    return 0
  }
  if (options.configureCodex) {
    const saved = readGatewayState()
    const port =
      options.port !== undefined
        ? Math.round(Number(options.port))
        : Number.isFinite(Number(saved.port)) && Number(saved.port) > 0
          ? Math.round(Number(saved.port))
          : DEFAULT_PORT
    if (!Number.isFinite(port) || port <= 0) throw new Error("--configure-codex requires a valid gateway port")
    const host =
      (typeof options.host === "string" && options.host.trim()) ||
      (typeof saved.host === "string" && saved.host.trim()) ||
      "127.0.0.1"
    const token =
      (typeof options.token === "string" && options.token.trim()) ||
      (typeof saved.token === "string" && saved.token.trim()) ||
      ""
    if (!token) {
      throw new Error(
        "No gateway token is saved yet. Start/configure the gateway once (for example `--provider all --configure-antigravity`) or pass --token.",
      )
    }
    const discovery = await discoverOpenCodeCatalog({
      ...options,
      provider: ALL_PROVIDERS,
      maxModels: options.maxModels,
    })
    const result = writeCodexProfile({ host, port, token, catalog: discovery.catalog, options })
    console.log(`Codex profile configured: ${result.file}${result.backup ? ` (backup ${result.backup})` : ""}`)
    console.log(`  Gateway: ${result.baseURL} (OpenAI Responses API)`)
    console.log(`  Models exposed: ${result.models.length}; default=${result.model}`)
    console.log("  Uses the local OpenCode gateway credential; requires_openai_auth=false (no Codex/OpenAI account needed).")
    console.log(`  Launch: codex -p atool-opencode   (override model with: codex -p atool-opencode -m <gateway-model-id>)`)
    console.log(`  Keep the gateway running on ${gatewayBaseUrl(host, port)}.`)
    console.log("  Restore with: node opencode-gateway.mjs --remove-codex")
    return 0
  }
  if (options.gatewayClaude) {
    const saved = readGatewayState()
    const port =
      options.port !== undefined
        ? Math.round(Number(options.port))
        : Number.isFinite(Number(saved.port)) && Number(saved.port) > 0
          ? Math.round(Number(saved.port))
          : DEFAULT_PORT
    if (!Number.isFinite(port) || port <= 0) throw new Error("--gateway-claude requires a valid gateway port")
    const host =
      (typeof options.host === "string" && options.host.trim()) ||
      (typeof saved.host === "string" && saved.host.trim()) ||
      "127.0.0.1"
    const token =
      (typeof options.token === "string" && options.token.trim()) ||
      (typeof saved.token === "string" && saved.token.trim()) ||
      ""
    if (!token) {
      throw new Error(
        "No gateway token is saved yet. Start/configure the gateway once (for example `--provider all --configure-antigravity`) or pass --token.",
      )
    }
    const discovery = await discoverOpenCodeCatalog({
      ...options,
      provider: options.provider === CHATGPT_PROVIDER_ID ? CHATGPT_PROVIDER_ID : ALL_PROVIDERS,
      maxModels: options.maxModels,
    })
    const result = writeClaudeGatewaySettings({ host, port, token, catalog: discovery.catalog, options })
    console.log(`Claude Code gateway settings configured: ${result.baseURL}`)
    console.log(`  Settings updated: ${result.file}${result.backup ? ` (backup ${result.backup})` : ""}`)
    console.log(`  Models exposed: ${result.models.length}; default=${result.defaultModel}`)
    console.log(
      `  Aliases: sonnet=${result.sonnetModel}, haiku=${result.haikuModel}, opus=${result.opusModel}`,
    )
    console.log("  Gateway model discovery enabled (CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1).")
    console.log(`  Keep the gateway running on ${result.baseURL} (node opencode-gateway.mjs --provider ${options.provider === CHATGPT_PROVIDER_ID ? CHATGPT_PROVIDER_ID : ALL_PROVIDERS} --port ${port}).`)
    console.log("  Restart Claude Code / open a new terminal, then use /model to inspect available models.")
    console.log("  Restore Claude Code settings with: node opencode-gateway.mjs --remove-direct-claude")
    return 0
  }
  if (options.directClaude) {
    const providerId = String(options.provider ?? "").trim() || DEFAULT_PROVIDER
    const credentials = await resolveDirectConnection(providerId, "claude", options)
    const filtered = await directUpstreamModels(credentials, options)
    if (filtered.length === 0) throw new Error(`OpenCode provider '${providerId}' returned no supported chat models.`)
    const result = writeDirectClaudeSettings({ credentials, models: filtered, options })
    console.log(`Claude Code direct Native Mode configured: ${credentials.label} (${providerId})`)
    console.log(`  Anthropic endpoint: ${result.anthropicUrl} (remote, no ATool localhost)`)
    console.log(`  Settings updated: ${result.file}${result.backup ? ` (backup ${result.backup})` : ""}`)
    console.log(
      `  Models: default=${result.defaultModel}, haiku=${result.haikuModel}, sonnet=${result.sonnetModel}, opus=${result.opusModel}`,
    )
    for (const conflict of result.conflicts) {
      console.log(`  [!] Existing settings.env ${conflict} differs and may take precedence; review ${result.file}.`)
    }
    console.log("  No local server was started and no port was opened.")
    console.log("  Restart Claude Code (new terminal) to use it; Claude Code now uses OpenCode instead of its native login.")
    console.log("  Restore native Claude Code login with: node opencode-gateway.mjs --remove-direct-claude")
    return 0
  }
  if (options.directAntigravity) {
    const providerId = String(options.provider ?? "").trim() || DEFAULT_PROVIDER
    const credentials = await resolveDirectConnection(providerId, "antigravity", options)
    const scoped = { ...options, provider: providerId, modelsFilter: [] }
    const available = await directUpstreamModels(credentials, scoped)
    if (available.length === 0) throw new Error(`OpenCode provider '${providerId}' returned no supported chat models.`)
    const chosen = chooseDirectModels(providerId, available, options)
    if (chosen.models.length > MAX_ANTIGRAVITY_MODELS) {
      console.log(`[!] Antigravity accepts ${MAX_ANTIGRAVITY_MODELS} models, so ${chosen.models.length - MAX_ANTIGRAVITY_MODELS} are hidden. Choose which ones with --models LIST.`)
    }
    if (options.launchAgy) {
      const env = directAgyEnv({ credentials, models: chosen.models })
      if (options.newWindow) {
        await openAgyWindow(env)
        console.log(`Opened agy with ${credentials.label} models. Antigravity's saved config is unchanged.`)
        return 0
      }
      return runAgy(env, options.agyArgs)
    }
    const result = writeDirectAntigravityConfig({ credentials, ...chosen, options })
    console.log(`Antigravity direct Native Mode configured: ${credentials.label} (${providerId})`)
    console.log(`  Remote OpenAI endpoint: ${result.directUrl} (no ATool localhost)`)
    console.log(`  Antigravity config updated: ${result.file}${result.backup ? ` (backup ${result.backup})` : ""}`)
    console.log(`  Models exposed: ${result.models.length} (default: ${result.defaultModelId})`)
    for (const model of result.models.slice(0, 8)) console.log(`    - ${model.modelId}  ${model.displayName}`)
    if (result.models.length > 8) console.log(`    ... +${result.models.length - 8} more`)
    console.log(`  Header env: ${DIRECT_HEADER_ENV}=${result.headersJson}`)
    console.log(`  Env persistence: ${result.envResult.message}`)
    if (!result.envResult.ok) {
      console.log(
        `  [!] Set ${DIRECT_HEADER_ENV} manually before starting Antigravity, or direct requests fail with MissingSessionID.`,
      )
    }
    console.log("  No local server was started and no port was opened.")
    console.log("  Fully quit and restart Antigravity CLI/App, then pick an OpenCode model.")
    console.log("  While configured, Antigravity uses this remote endpoint instead of Google sign-in.")
    console.log("  Restore normal sign-in with: node opencode-gateway.mjs --remove-antigravity-config")
    return 0
  }
  if (options.removeConfig) {
    const result = removeAntigravityConfig()
    console.log(
      result.changed
        ? `Removed ATool gateway/models keys from ${result.file}`
        : `No ATool gateway/models keys found in ${result.file}`,
    )
    return 0
  }

  if (options.enableProviders.length > 0 && options.disableProviders.length > 0) {
    throw new Error("Use --enable-provider or --disable-provider, not both in one command.")
  }
  const isToggleCommand = options.enableProviders.length > 0 || options.disableProviders.length > 0
  if (options.providersStatus || isToggleCommand) {
    const statusOptions = {
      ...options,
      provider: ALL_PROVIDERS,
      providersFilter: [],
      excludeProviders: [],
      modelsFilter: [],
      maxModels: Infinity,
      ignoreDisabledProviders: true,
      listModels: false,
      configureAntigravity: false,
      configureOnly: false,
      launchAgy: false,
      removeConfig: false,
      providersStatus: false,
      enableProviders: [],
      disableProviders: [],
    }
    const discovery = await discoverOpenCodeCatalog(statusOptions)
    const disabled = readDisabledProviders()
    const knownProviderIds = uniqueStrings([
      ...discovery.summaries.map((summary) => summary.id),
      ...discovery.skipped.map((skip) => skip.id),
    ])
    if (options.providersStatus) {
      const summaryIds = new Set(discovery.summaries.map((summary) => summary.id))
      const harnessByProvider = new Map()
      for (const entry of discovery.catalog) {
        if (!harnessByProvider.has(entry.providerId)) harnessByProvider.set(entry.providerId, entry.harness)
      }
      console.log("Configured providers:")
      for (const summary of discovery.summaries) {
        const label = disabled.has(summary.id) ? "disabled" : "enabled"
        const harness = harnessByProvider.get(summary.id)
        console.log(
          `  [${label}] ${summary.name} (${summary.id}): ${summary.compatible} compatible model(s)${
            summary.protocol ? `, ${summary.protocol}` : ""
          }${harness ? `, harness=${harness.owner}${harness.toolsPreserved ? "" : " (delegated tools)"}` : ""}`,
        )
      }
      for (const skip of discovery.skipped) {
        if (summaryIds.has(skip.id)) continue
        console.log(`  [skipped] ${skip.id}: ${skip.reason}`)
      }
      console.log("")
      console.log("Toggle with --enable-provider <id> / --disable-provider <id> (applies to --provider all).")
      return 0
    }
    const requestedIds = [...options.enableProviders, ...options.disableProviders]
    const unknownIds = requestedIds.filter((id) => !knownProviderIds.includes(id))
    if (unknownIds.length > 0) {
      throw new Error(
        `unknown provider(s): ${uniqueStrings(unknownIds).join(", ")} (configured: ${knownProviderIds.join(", ") || "none"})`,
      )
    }
    const nextDisabled = new Set(disabled)
    for (const id of options.enableProviders) nextDisabled.delete(id)
    for (const id of options.disableProviders) nextDisabled.add(id)
    writeDisabledProviders(nextDisabled)
    console.log(
      nextDisabled.size > 0
        ? `Disabled providers: ${[...nextDisabled].sort().join(", ")}`
        : "All configured providers are enabled.",
    )
    const saved = readGatewayState()
    let existingConfig
    try {
      existingConfig = readAntigravityConfig()
    } catch {
      existingConfig = undefined
    }
    const configIsOurs = isOwnAntigravityConfig(existingConfig, saved)
    if (!configIsOurs) {
      console.log(
        "Antigravity gateway config is not active; changes apply next time you run --configure-antigravity (with --provider all).",
      )
    } else {
      const effectiveOptions = {
        ...options,
        provider: ALL_PROVIDERS,
        providersFilter: [],
        excludeProviders: [],
        modelsFilter: [],
        maxModels:
          Number.isFinite(Number(saved.maxModels)) && Number(saved.maxModels) > 0
            ? Math.round(Number(saved.maxModels))
            : options.maxModels,
        host: typeof saved.host === "string" && saved.host.trim() ? saved.host.trim() : "127.0.0.1",
        ignoreDisabledProviders: false,
        listModels: false,
        configureAntigravity: true,
        configureOnly: true,
        launchAgy: false,
        removeConfig: false,
        providersStatus: false,
        enableProviders: [],
        disableProviders: [],
      }
      try {
        const refreshed = await discoverOpenCodeCatalog(effectiveOptions)
        const written = writeAntigravityConfig({
          port: Math.round(Number(saved.port)),
          token: saved.token,
          catalog: refreshed.catalog,
          options: effectiveOptions,
        })
        console.log(
          `Antigravity config updated: ${written.file}${written.backup ? ` (backup ${written.backup})` : ""}`,
        )
        console.log(`Models exposed: ${written.models.length} (default: ${written.defaultModelId})`)
      } catch (error) {
        console.log(
          `[!] Could not refresh Antigravity config: ${
            error instanceof Error ? error.message : String(error)
          }. Enable at least one provider and rerun --configure-antigravity.`,
        )
      }
    }
    console.log("Restart the running gateway process (if any) and Antigravity to refresh the model picker.")
    return 0
  }

  if (options.launchClaude) return launchClaude(options)
  if (options.launchCodex) return launchCodex(options)

  const ephemeral = options.launchAgy || options.listModels
  const { token, port } = resolveTokenAndPort(options, ephemeral)
  const legacyProvider = options.provider !== ALL_PROVIDERS && Boolean(PROVIDER_DEFAULTS[options.provider])
  let credentials
  let catalog
  let totalMatches
  let summaries = []
  let skipped = []

  if (legacyProvider) {
    credentials = await resolveProviderCredentials(options.provider)
    debug("credentials", { provider: credentials.provider, source: credentials.source, baseURL: credentials.baseURL })
    const upstreamModels = await fetchUpstreamModels(credentials, options)
    const filtered = filterUpstreamModels(upstreamModels, options)
    if (filtered.length === 0) {
      throw new Error(
        `OpenCode provider '${options.provider}' returned no supported chat models (check --models or sign in/subscription).`,
      )
    }
    const exposedCount = Math.min(filtered.length, options.maxModels)
    totalMatches = filtered.length
    catalog = filtered.slice(0, exposedCount).map((model) => {
      const antigravity = mapAntigravityModel(options.provider, model)
      return {
        id: antigravity.modelId,
        upstreamId: String(model.id),
        protocol: "openai-chat",
        providerId: options.provider,
        providerLabel: credentials.label,
        baseURL: credentials.baseURL,
        apiKey: credentials.token,
        authType: "bearer",
        headers: credentials.headers || {},
        body: {},
        compatibility: {},
        limit: isObject(model.limit) ? model.limit : {},
        antigravity,
      }
    })
    summaries = [
      {
        id: options.provider,
        name: credentials.label,
        protocol: "openai-chat",
        compatible: filtered.length,
        selected: exposedCount,
        total: filtered.length,
        baseURL: credentials.baseURL,
        source: credentials.source,
      },
    ]
  } else {
    const discovery = await discoverOpenCodeCatalog(options)
    catalog = discovery.catalog
    totalMatches = discovery.totalMatches
    summaries = discovery.summaries
    skipped = discovery.skipped
    debug(
      "discovered providers",
      summaries.map((summary) => ({
        id: summary.id,
        protocol: summary.protocol,
        selected: summary.selected,
        compatible: summary.compatible,
      })),
    )
    debug("skipped providers", skipped)
  }

  const describeProviders = () =>
    summaries
      .map(
        (summary) =>
          `${summary.name} (${summary.id}, ${summary.selected}/${summary.compatible} models${
            summary.protocol ? `, ${summary.protocol}` : ""
          }${summary.source ? `, ${summary.source}` : ""})`,
      )
      .join("; ")
  const printSkipped = () => {
    for (const skip of skipped) console.log(`Skipped ${skip.id}: ${skip.reason}`)
  }
  // Antigravity accepts 32 gateway models; always include the one being launched.
  const modelFlag = options.agyArgs.findIndex((arg) => arg === "--model" || arg.startsWith("--model="))
  const launchModel = modelFlag < 0 ? "" : options.agyArgs[modelFlag].slice("--model=".length) || options.agyArgs[modelFlag + 1]
  const launchIds = options.launchAgy ? visibleCatalog("antigravity", catalog, options).map((entry) => entry.id) : []
  const catalogModelIds = uniqueStrings([
    ...catalog.map((entry) => entry.id).filter((id) => id === launchModel),
    ...(options.launchAgy ? launchIds : catalog.map((entry) => entry.id)),
  ]).slice(0, MAX_ANTIGRAVITY_MODELS)
  if (options.launchAgy) warnAntigravityLimit(launchIds.length)

  if (options.listModels) {
    if (legacyProvider) {
      console.log(`Provider: ${credentials.label} (${credentials.provider}) -> ${credentials.baseURL}`)
      for (const entry of catalog) console.log(`${entry.id}\t${entry.antigravity.displayName}`)
      if (totalMatches > catalog.length) console.log(`... +${totalMatches - catalog.length} more upstream models`)
      return 0
    }
    console.log(`Providers: ${describeProviders() || "none"}`)
    for (const entry of catalog) console.log(`${entry.id}\t${entry.antigravity.displayName}`)
    if (totalMatches > catalog.length) {
      console.log(
        `... +${totalMatches - catalog.length} more compatible models (raise --max-models to include them)`,
      )
    }
    printSkipped()
    return 0
  }

  if (options.configureOnly && port === 0) {
    throw new Error("--configure-only requires a fixed port (cannot use --port 0)")
  }

  let server
  let resolvedPort = port
  if (!options.configureOnly) {
    const loadCatalog = legacyProvider
      ? undefined
      : async () => {
          // Hot reload uses the service when reachable and local config/snapshot when not;
          // it must never start OpenCode on behalf of a bridged provider like ChatGPT.
          const next = await discoverOpenCodeCatalog({ ...options, ignoreDisabledProviders: true })
          return next.catalog
        }
    server = createGatewayServer({ token, options, catalog, ...(loadCatalog ? { loadCatalog } : {}) })
    resolvedPort = await listen(server, port, options.host)
  }
  const baseUrl = gatewayBaseUrl(options.host, resolvedPort)

  let written
  if (options.configureAntigravity) {
    try {
      written = writeAntigravityConfig({ port: resolvedPort, token, catalog, options })
    } catch (error) {
      await closeServer(server)
      throw error
    }
  }

  if (!ephemeral) {
    const savedState = readGatewayState()
    const nextState = {
      ...savedState,
      provider: options.provider,
      providers: uniqueStrings(catalog.map((entry) => entry.providerId)),
      host: options.host,
      port: resolvedPort,
      maxModels: options.maxModels,
      token,
      updatedAt: new Date().toISOString(),
    }
    writePrivateJson(gatewayStateFile(), nextState)
  }

  if (options.configureAntigravity) {
    console.log(
      options.configureOnly
        ? `Antigravity gateway config written for ${baseUrl}`
        : `OpenCode gateway listening on ${baseUrl}`,
    )
    if (legacyProvider) console.log(`Provider: ${credentials.label} (${credentials.provider}) using ${credentials.source}`)
    else console.log(`Providers: ${describeProviders() || "none"}`)
    console.log(
      `Antigravity config updated: ${written.file}${written.backup ? ` (backup ${written.backup})` : ""}`,
    )
    console.log(`Models exposed: ${written.models.length} (default: ${written.defaultModelId})`)
    for (const model of written.models.slice(0, 8)) console.log(`  - ${model.modelId}  ${model.displayName}`)
    if (written.models.length > 8) console.log(`  ... +${written.models.length - 8} more`)
    if (!legacyProvider) printSkipped()
    console.log("")
    if (options.configureOnly) {
      console.log("Start the gateway with: node opencode-gateway.mjs")
      console.log("It will reuse the saved port and token.")
    } else {
      console.log("Keep this process running, then fully quit and restart Antigravity CLI/App, and pick an OpenCode model.")
    }
    console.log("While configured, Antigravity runs in gateway mode instead of Google sign-in.")
    console.log("Run 'node opencode-gateway.mjs --remove-antigravity-config' to restore normal sign-in.")
    if (options.configureOnly) return 0
  } else if (!options.launchAgy) {
    console.log(`OpenCode gateway listening on ${baseUrl}`)
    if (legacyProvider) console.log(`Provider: ${credentials.label} (${credentials.provider}) using ${credentials.source}`)
    else console.log(`Providers: ${describeProviders() || "none"}`)
    const quietStart = process.env.ATOOL_OPENCODE_GATEWAY_QUIET_START === "1"
    if (!quietStart) console.log(`Bearer token: ${token}`)
    console.log(`Models: ${catalog.length}`)
    if (!legacyProvider) printSkipped()
    if (!quietStart) {
      console.log("")
      console.log("Antigravity CLI example (PowerShell):")
      console.log(`  $env:AGY_LLM_GATEWAY_URL = "${baseUrl}"`)
      console.log(`  $env:AGY_LLM_GATEWAY_API_KEY = "${token}"`)
      console.log('  $env:AGY_LLM_GATEWAY_WIRE_PROTOCOL = "openai"')
      console.log(`  $env:AGY_LLM_GATEWAY_MODELS = "${catalogModelIds.join(",")}"`)
      console.log("  agy")
      console.log("")
      console.log("Or run: node opencode-gateway.mjs --configure-antigravity")
    }
  }

  if (options.launchAgy) {
    const env = { ...process.env }
    env.AGY_LLM_GATEWAY_URL = baseUrl
    env.AGY_LLM_GATEWAY_API_KEY = token
    env.AGY_LLM_GATEWAY_WIRE_PROTOCOL = "openai"
    env.AGY_LLM_GATEWAY_MODELS = catalogModelIds.join(",")
    console.log(`Launching agy through ATool OpenCode gateway on ${baseUrl}`)
    if (legacyProvider) console.log(`Provider: ${credentials.label} (${catalog.length} models)`)
    else {
      console.log(`Providers: ${describeProviders() || "none"}`)
      printSkipped()
    }
    console.log("Gateway mode applies to this agy process only; saved Antigravity config is unchanged.")
    const code = await runAgy(env, options.agyArgs)
    await closeServer(server)
    return code
  }

  if (!options.configureOnly) {
    const shutdown = () => {
      void closeServer(server).then(() => process.exit(0))
    }
    process.on("SIGINT", shutdown)
    process.on("SIGTERM", shutdown)
    return new Promise(() => {})
  }
  return 0
}

main()
  .then((code) => {
    if (typeof code === "number") process.exitCode = code
  })
  .catch((error) => {
    process.stderr.write(`opencode-gateway: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
