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

import http from "node:http"
import { spawn, spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Readable } from "node:stream"
import { fileURLToPath } from "node:url"
import {
  answerStatus,
  atoolSignature,
  buildNativeAnthropicRequest,
  buildUpstreamRequest,
  listenOnSafePort,
  readChatStream,
  reasoningFieldFor,
  relayRawResponse,
  relayUpstreamResponse,
} from "./opencode-gateway-adapters.mjs"
import {
  attachmentAsText,
  attachmentText,
  chatContent,
  drained,
  readParts,
  textOf,
  toolCallKey,
  TOOL_ATTACHMENTS_TEXT,
} from "./content-parts.mjs"
import { discoverCodexModels, readBundledCodexCatalog } from "./codex-runtime.mjs"
import { spawnPortable } from "./windows-shim.mjs"
import { keepServer, serveEmptyMcp } from "./antigravity-keeper.mjs"
import { resolveOpenCodeBinary } from "./atool-apps.mjs"
import {
  claudeSessionEnv,
  createPrivateSocket,
  createShortcuts,
  keepClaudeDefaultModel,
  listenOnSocket,
  needsBunRuntime,
  relaunchWithBun,
  removeShortcuts,
  runClaude,
} from "./claude-launch.mjs"
import { createTurnStore, profileOverrides, runCodex } from "./codex-launch.mjs"
import { closeAllCodexHarnessSessions, handleCodexHarnessChat } from "./codex-harness.mjs"
import { handleOpenCodeHarnessChat } from "./opencode-harness.mjs"
import {
  ANTIGRAVITY_PROVIDER_ID,
  hasAgyBinary,
  discoverAntigravityModels,
  disposeAntigravityAcpRuntime,
  handleAntigravityAcpChat,
  resolveAntigravityAcpMode,
  runAntigravityTurn,
} from "./antigravity-harness.mjs"
import {
  CHATGPT_PROVIDER_ID,
  CHATGPT_USAGE_URL,
  chatGptStatus,
  discoverChatGptModels,
  handleChatGptChat,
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
  CLAUDE_DIRECT_ENV_KEYS,
  CODEX_PROVIDER_ID,
  DEFAULT_PORT,
  DEFAULT_PROVIDER,
  DIRECT_HEADER_ENV,
  DIRECT_SESSION_HEADER,
  GENERIC_PROVIDER_DEFAULTS,
  MAX_ANTIGRAVITY_MODELS,
  PREFERRED_DEFAULT_MODEL,
  PROVIDER_DEFAULTS,
  SERVICE_NAME,
} from "./gateway/constants.mjs"
import {
  debug,
  hasHeader,
  headerNameMatches,
  isObject,
  parseHeadersEnv,
  timestamp,
  tomlString,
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
  setPrivateSocket,
  selectModels,
  visibleCatalog,
  visibleSelection,
  warnAntigravityLimit,
  writeDisabledProviders,
  writePrivateJson,
  writePrivateText,
} from "./gateway/state.mjs"
import {
  envOverrideToken,
  readOpenCodeService,
  openCodeServiceGet,
  resolveProviderCredentials,
  mapAntigravityModel,
  filterUpstreamModels,
  fetchUpstreamModels,
} from "./gateway/providers.mjs"
import { openCodeCatalogCost } from "./gateway/models.mjs"
import { discoverOpenCodeCatalog, isTextOnlyBridge } from "./gateway/catalog.mjs"
import { buildConformanceMatrix, formatConformanceMatrix, validateConformanceMatrix } from "./gateway/conformance.mjs"
import { localCatalogReport } from "./gateway/local-providers.mjs"
import { annotateCatalogEntry, createHarnessInfo, harnessForProtocol } from "./gateway/descriptors.mjs"
import {
  directAnthropicBaseUrl,
  directApiKeyEnvName as directProviderKeyEnvName,
  directOpenAiBaseUrl,
  directUpstreamModels,
  listDirectProviderIds,
  resolveDirectConnection,
} from "./gateway/direct-provider.mjs"
import { closeServer, createGatewayServer, listen } from "./gateway/server.mjs"
import { parseArgs, usage } from "./gateway/args.mjs"
import {
  claudeSettingsFile,
  effectiveUserEnv,
  readJsonFileSafe,
  readPersistedUserEnv,
  removePersistedUserEnv,
  setPersistedUserEnv,
} from "./gateway/persisted-env.mjs"
import {
  asGoogleModel,
  connectAntigravity,
  ensureOpenCodeService,
  isOurGatewayRunning,
  isOurGatewayUrl,
  isOwnAntigravityConfig,
  portIsFree,
  readAntigravityConfig,
  removeAntigravityConfig,
  serveAntigravity,
  writeAntigravityConfig,
} from "./gateway/antigravity.mjs"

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

function directHeaderMap(credentials, sessionId) {
  const headers = {}
  for (const [key, value] of Object.entries(credentials.headers || {})) {
    if (typeof value !== "string" || !value) continue
    if (/^(authorization|proxy-authorization|x-api-key|api-key|cookie)$/i.test(key)) continue
    headers[key] = value
  }
  const sessionKey = Object.keys(headers).find((key) => headerNameMatches(key, DIRECT_SESSION_HEADER)) || DIRECT_SESSION_HEADER
  headers[sessionKey] = sessionId
  return headers
}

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
  const pick = (ids) => available.filter((model) => ids.includes(String(model?.id ?? "")))
  if (requested.includes("all") || requested.includes("*")) return { models: available, selection: null }
  if (requested.length > 0) {
    const models = pick(requested)
    if (models.length === 0) throw new Error(`None of the requested models are available from '${providerId}'. See --direct-models.`)
    if (models.length > MAX_ANTIGRAVITY_MODELS) {
      throw new Error(`Antigravity accepts up to ${MAX_ANTIGRAVITY_MODELS} models and ${models.length} are selected.`)
    }
    return { models, selection: models.map((model) => String(model.id)) }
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
        entry.models = upstream.map((model) => ({ id: String(model.id), name: String(model.name || model.id) }))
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
    const modelId = String(model?.id ?? "").trim()
    if (!modelId || seen.has(modelId)) continue
    seen.add(modelId)
    const antigravity = mapAntigravityModel(providerId, model)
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
    Boolean(saved.directToken) &&
    existingGateway?.url === saved.directUrl &&
    existingGateway?.apiKey === saved.directToken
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
  const envResult = setPersistedUserEnv(DIRECT_HEADER_ENV, headersJson)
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
    directToken: credentials.token,
    directEnvManaged: !envResult.skipped || Boolean(saved.directEnvManaged),
    ...(typeof directEnvPrevious === "string" && directEnvPrevious ? { directEnvPrevious } : {}),
    maxModels: options.maxModels,
    updatedAt: new Date().toISOString(),
  }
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

function readClaudeSettings() {
  const file = claudeSettingsFile()
  const parsed = readJsonFileSafe(file)
  if (parsed.error) throw new Error(`Could not parse ${file}: ${parsed.error}`)
  return { file, exists: parsed.exists, settings: parsed.value || {} }
}

function buildClaudeModelPicker(rows) {
  const options = []
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== "object") continue
    const model = typeof row.model === "string" ? row.model.trim() : ""
    if (!model) continue
    const entry = { model }
    if (typeof row.label === "string" && row.label.trim()) entry.label = row.label.trim()
    if (typeof row.description === "string" && row.description.trim()) entry.description = row.description.trim()
    if (typeof row.behavesAs === "string" && row.behavesAs.trim()) entry.behavesAs = row.behavesAs.trim()
    options.push(entry)
  }
  if (options.length === 0) return undefined
  return { replaceBuiltInOptions: true, options }
}

function claudeAgentBehavesAs(entry) {
  if (!entry || entry.providerId !== "claude-agent") return undefined
  const upstream = String(entry.upstreamId || "").toLowerCase()
  const haystack = `${upstream} ${String(entry.antigravity?.displayName || "").toLowerCase()}`
  if (upstream === "sonnet" || /sonnet 5\.6/.test(haystack)) return "claude-sonnet-5-6"
  if (upstream === "opus" || /opus 5\.6/.test(haystack)) return "claude-opus-5-6"
  if (upstream === "fable" || /fable 5\.2/.test(haystack)) return "claude-fable-5-2"
  if (upstream === "haiku" || /haiku 5\.5/.test(haystack)) return "claude-haiku-5-5"
  if (/^claude-(sonnet|opus|haiku|fable)-[a-z0-9-]+$/.test(upstream)) return upstream
  return undefined
}

function gatewayClaudeModelPicker(entries) {
  return buildClaudeModelPicker(
    entries.map((entry) => {
      const model = String(entry?.antigravity?.modelId || entry?.id || "").trim()
      const label = String(entry?.antigravity?.displayName || model).trim()
      const description =
        typeof entry?.antigravity?.description === "string" && entry.antigravity.description.trim()
          ? entry.antigravity.description.trim()
          : `OpenCode ${entry?.providerId || "provider"} model ${entry?.upstreamId || model}`
      return { model, label, description, behavesAs: claudeAgentBehavesAs(entry) }
    }),
  )
}

function directClaudeModelPicker(models) {
  return buildClaudeModelPicker(
    models.map((model) => {
      const id = String(model?.id ?? "").trim()
      const label = typeof model?.name === "string" && model.name.trim() ? model.name.trim() : id
      return { model: id, label }
    }),
  )
}

function writeDirectClaudeSettings({ credentials, models, options }) {
  const anthropicUrl = directAnthropicBaseUrl(credentials)
  const modelIds = models.map((model) => String(model?.id ?? "").trim()).filter(Boolean)
  if (modelIds.length === 0) throw new Error("No OpenCode chat models were found to configure for Claude Code.")
  const requested = String(options.directModel || "").trim()
  if (requested && !modelIds.includes(requested)) {
    throw new Error(
      `Model '${requested}' is not available from ${credentials.provider}. Available: ${modelIds.slice(0, 12).join(", ")}${modelIds.length > 12 ? ", ..." : ""}`,
    )
  }
  const pick = (pattern) => modelIds.find((id) => pattern.test(id))
  const haikuModel = pick(/haiku/i)
  const sonnetModel = pick(/sonnet/i)
  const opusModel = pick(/opus/i)
  const defaultModel =
    requested ||
    haikuModel ||
    (modelIds.includes("deepseek-v4.1-flash") ? "deepseek-v4.1-flash" : modelIds[0])
  const saved = readGatewayState()
  const sessionId =
    typeof saved.claudeDirectSessionId === "string" && saved.claudeDirectSessionId.trim()
      ? saved.claudeDirectSessionId.trim()
      : `ses_atool_cc_${crypto.randomBytes(12).toString("hex")}`
  const headers = directHeaderMap(credentials, sessionId)
  const customHeaders = Object.entries(headers)
    .map(([key, value]) => `${key}: ${value}`)
    .join("\n")
  const desired = {
    ANTHROPIC_BASE_URL: anthropicUrl,
    ANTHROPIC_AUTH_TOKEN: credentials.token,
    ANTHROPIC_CUSTOM_HEADERS: customHeaders,
    ANTHROPIC_MODEL: defaultModel,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: haikuModel || defaultModel,
    ANTHROPIC_DEFAULT_SONNET_MODEL: sonnetModel || defaultModel,
    ANTHROPIC_DEFAULT_OPUS_MODEL: opusModel || defaultModel,
    ANTHROPIC_SMALL_FAST_MODEL: haikuModel || defaultModel,
  }
  const { file, exists, settings } = readClaudeSettings()
  const existingEnv = settings.env && typeof settings.env === "object" && !Array.isArray(settings.env) ? settings.env : {}
  const previousInfo = saved.claudeDirect?.previous && typeof saved.claudeDirect.previous === "object" ? saved.claudeDirect.previous : undefined
  const previous = {}
  for (const key of CLAUDE_DIRECT_ENV_KEYS) {
    if (previousInfo && Object.prototype.hasOwnProperty.call(previousInfo, key)) previous[key] = previousInfo[key]
    else previous[key] = Object.prototype.hasOwnProperty.call(existingEnv, key) ? existingEnv[key] : null
  }
  const conflicts = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"].filter(
    (key) => Object.prototype.hasOwnProperty.call(existingEnv, key) && existingEnv[key],
  )
  let backup
  if (exists) {
    backup = `${file}.atool-${timestamp()}.bak`
    try {
      copyBackupFile(file, backup)
    } catch {
      backup = undefined
    }
  }
  const modelPicker = directClaudeModelPicker(models)
  const previousDirect = saved.claudeDirect && typeof saved.claudeDirect === "object" ? saved.claudeDirect : undefined
  const previousModelPicker = Object.prototype.hasOwnProperty.call(previousDirect || {}, "previousModelPicker")
    ? previousDirect.previousModelPicker
    : Object.prototype.hasOwnProperty.call(settings, "modelPicker")
      ? settings.modelPicker
      : null
  const next = {
    ...settings,
    env: {
      ...existingEnv,
      ...desired,
    },
    ...(modelPicker ? { modelPicker } : {}),
  }
  writePrivateJson(file, next)
  const nextState = {
    ...saved,
    claudeDirectSessionId: sessionId,
    claudeDirect: {
      provider: credentials.provider,
      baseURL: anthropicUrl,
      model: defaultModel,
      envKeys: [...CLAUDE_DIRECT_ENV_KEYS],
      previous,
      previousModelPicker,
      appliedAt: new Date().toISOString(),
    },
    updatedAt: new Date().toISOString(),
  }
  writePrivateJson(gatewayStateFile(), nextState)
  return {
    file,
    backup,
    anthropicUrl,
    defaultModel,
    haikuModel: desired.ANTHROPIC_DEFAULT_HAIKU_MODEL,
    sonnetModel: desired.ANTHROPIC_DEFAULT_SONNET_MODEL,
    opusModel: desired.ANTHROPIC_DEFAULT_OPUS_MODEL,
    headers,
    conflicts,
  }
}

function writeClaudeGatewaySettings({ host, port, token, catalog, options }) {
  const baseURL = gatewayBaseUrl(host, port)
  const entries = visibleCatalog("claude", catalog, options).filter((entry) => entry?.antigravity?.modelId)
  if (entries.length === 0) throw new Error("No OpenCode gateway models were found for Claude Code.")
  const requested = String(options.directModel || "").trim()
  const requestedMatch = requested
    ? entries.find((entry) => entry.antigravity.modelId === requested || entry.id === requested || entry.upstreamId === requested)
    : undefined
  // Aliases and the default need a model that can use Claude Code's tools.
  const aliasEntries = entries.some((entry) => !isTextOnlyBridge(entry))
    ? entries.filter((entry) => !isTextOnlyBridge(entry))
    : entries
  const findId = (pattern) =>
    aliasEntries.find((entry) => pattern.test(entry.id) || pattern.test(entry.upstreamId))?.antigravity.modelId
  const sonnetModel = findId(/^claude-agent\/sonnet$/i) || findId(/sonnet/i) || findId(/^opencode-go\/deepseek-v4\.1-flash$/i)
  const haikuModel = findId(/^claude-agent\/haiku$/i) || findId(/haiku/i)
  const opusModel = findId(/^claude-agent\/opus$/i) || findId(/opus/i)
  const defaultModel =
    requestedMatch?.antigravity.modelId ||
    sonnetModel ||
    (aliasEntries.some((entry) => entry.id === PREFERRED_DEFAULT_MODEL)
      ? PREFERRED_DEFAULT_MODEL
      : aliasEntries[0].antigravity.modelId)
  const desired = {
    ANTHROPIC_BASE_URL: baseURL,
    ANTHROPIC_AUTH_TOKEN: token,
    ANTHROPIC_CUSTOM_HEADERS: "",
    ANTHROPIC_MODEL: defaultModel,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: haikuModel || defaultModel,
    ANTHROPIC_DEFAULT_SONNET_MODEL: sonnetModel || defaultModel,
    ANTHROPIC_DEFAULT_OPUS_MODEL: opusModel || defaultModel,
    ANTHROPIC_SMALL_FAST_MODEL: haikuModel || defaultModel,
    CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "1",
  }
  const { file, exists, settings } = readClaudeSettings()
  const existingEnv = settings.env && typeof settings.env === "object" && !Array.isArray(settings.env) ? settings.env : {}
  const saved = readGatewayState()
  const previousInfo =
    saved.claudeDirect?.previous && typeof saved.claudeDirect.previous === "object" ? saved.claudeDirect.previous : undefined
  const previous = {}
  for (const key of CLAUDE_DIRECT_ENV_KEYS) {
    if (previousInfo && Object.prototype.hasOwnProperty.call(previousInfo, key)) previous[key] = previousInfo[key]
    else previous[key] = Object.prototype.hasOwnProperty.call(existingEnv, key) ? existingEnv[key] : null
  }
  const conflicts = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"].filter(
    (key) => Object.prototype.hasOwnProperty.call(existingEnv, key) && existingEnv[key],
  )
  let backup
  if (exists) {
    backup = `${file}.atool-${timestamp()}.bak`
    try {
      copyBackupFile(file, backup)
    } catch {
      backup = undefined
    }
  }
  const modelPicker = gatewayClaudeModelPicker(entries)
  const previousDirect = saved.claudeDirect && typeof saved.claudeDirect === "object" ? saved.claudeDirect : undefined
  const previousModelPicker = Object.prototype.hasOwnProperty.call(previousDirect || {}, "previousModelPicker")
    ? previousDirect.previousModelPicker
    : Object.prototype.hasOwnProperty.call(settings, "modelPicker")
      ? settings.modelPicker
      : null
  writePrivateJson(file, {
    ...settings,
    env: { ...existingEnv, ...desired },
    ...(modelPicker ? { modelPicker } : {}),
  })
  const nextState = {
    ...saved,
    claudeDirect: {
      provider: "opencode-gateway",
      baseURL,
      model: defaultModel,
      envKeys: [...CLAUDE_DIRECT_ENV_KEYS],
      previous,
      previousModelPicker,
      appliedAt: new Date().toISOString(),
    },
    updatedAt: new Date().toISOString(),
  }
  writePrivateJson(gatewayStateFile(), nextState)
  return {
    file,
    backup,
    baseURL,
    defaultModel,
    haikuModel: desired.ANTHROPIC_DEFAULT_HAIKU_MODEL,
    sonnetModel: desired.ANTHROPIC_DEFAULT_SONNET_MODEL,
    opusModel: desired.ANTHROPIC_DEFAULT_OPUS_MODEL,
    conflicts,
    models: entries.map((entry) => entry.antigravity.modelId),
  }
}

function removeDirectClaudeSettings() {
  const file = claudeSettingsFile()
  const saved = readGatewayState()
  const info = saved.claudeDirect && typeof saved.claudeDirect === "object" ? saved.claudeDirect : undefined
  const parsed = readJsonFileSafe(file)
  if (parsed.error) throw new Error(`Could not parse ${file}: ${parsed.error}`)
  const settings = parsed.value || {}
  const env = settings.env && typeof settings.env === "object" && !Array.isArray(settings.env) ? settings.env : {}
  let envChanged = false
  const keys = Array.isArray(info?.envKeys) && info.envKeys.length > 0 ? info.envKeys : CLAUDE_DIRECT_ENV_KEYS
  const oursWithoutState = (() => {
    try {
      return new URL(String(env.ANTHROPIC_BASE_URL || "")).hostname === "opencode.ai"
    } catch {
      return false
    }
  })()
  if (info || oursWithoutState) {
    const previous = info?.previous && typeof info.previous === "object" ? info.previous : {}
    for (const key of keys) {
      if (!Object.prototype.hasOwnProperty.call(env, key)) continue
      if (info && Object.prototype.hasOwnProperty.call(previous, key)) {
        if (previous[key] === null) delete env[key]
        else env[key] = previous[key]
      } else {
        delete env[key]
      }
      envChanged = true
    }
  }
  const next = { ...settings }
  if (envChanged) {
    if (Object.keys(env).length > 0) next.env = env
    else delete next.env
  }
  let pickerChanged = false
  if (info && Object.prototype.hasOwnProperty.call(info, "previousModelPicker")) {
    const previousPicker = info.previousModelPicker
    if (previousPicker === null) {
      if (Object.prototype.hasOwnProperty.call(next, "modelPicker")) {
        delete next.modelPicker
        pickerChanged = true
      }
    } else if (JSON.stringify(next.modelPicker) !== JSON.stringify(previousPicker)) {
      next.modelPicker = previousPicker
      pickerChanged = true
    }
  }
  const changed = envChanged || pickerChanged
  let backup
  if (changed) {
    if (parsed.exists) {
      backup = `${file}.atool-${timestamp()}.bak`
      try {
        copyBackupFile(file, backup)
      } catch {
        backup = undefined
      }
    }
    writePrivateJson(file, next)
  }
  if (info) {
    const nextState = { ...saved }
    delete nextState.claudeDirect
    nextState.updatedAt = new Date().toISOString()
    writePrivateJson(gatewayStateFile(), nextState)
  }
  return { changed, file, backup }
}

function codexHomeDir() {
  return process.env.CODEX_HOME?.trim() ? path.resolve(process.env.CODEX_HOME.trim()) : path.join(homeDir(), ".codex")
}

function codexProfileFile() {
  return path.join(codexHomeDir(), "atool-opencode.config.toml")
}

function codexModelCatalogFile() {
  return path.join(path.dirname(codexProfileFile()), "atool-opencode.models.json")
}

function codexBaseConfigFile() {
  return path.join(codexHomeDir(), "config.toml")
}

const CODEX_PROVIDER_BLOCK_BEGIN = "# >>> ATool managed Codex provider (remove with: atool gateway --remove-codex)"
const CODEX_PROVIDER_BLOCK_END = "# <<< ATool managed Codex provider"

function findCodexTopLevelKey(lines, key) {
  for (let index = 0; index < lines.length; index += 1) {
    if (/^\s*\[/.test(lines[index])) break
    if (new RegExp(`^${key}\\s*=`).test(lines[index])) return index
  }
  return -1
}

function stripCodexManagedProviderBlock(text) {
  const begin = text.indexOf(CODEX_PROVIDER_BLOCK_BEGIN)
  if (begin < 0) return text
  const end = text.indexOf(CODEX_PROVIDER_BLOCK_END, begin)
  if (end < 0) return text
  const before = text.slice(0, begin).replace(/\r?\n+$/, "")
  const after = text.slice(end + CODEX_PROVIDER_BLOCK_END.length).replace(/^\r?\n+/, "")
  return [before, after].filter((part) => part.length > 0).join("\n\n")
}

// v0.6.5 patched the base config.toml so plain `codex` used ATool. v0.6.6 keeps
// plain Codex native; this restores the snapshot saved before that patch.
function restoreCodexBaseConfig(baseInfo) {
  const file = baseInfo?.file || codexBaseConfigFile()
  if (!fs.existsSync(file)) return false
  const current = fs.readFileSync(file, "utf8")
  const hadBlock = current.includes(CODEX_PROVIDER_BLOCK_BEGIN)
  let text = stripCodexManagedProviderBlock(current)
  let changed = hadBlock
  const lines = text.split(/\r?\n/)
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop()
  // The forced v0.6.5 catalog made Codex write model_reasoning_effort = "none";
  // restore the original value from the pre-patch backup when it is available.
  let backupText = ""
  if (baseInfo?.backup && fs.existsSync(baseInfo.backup)) {
    try {
      backupText = fs.readFileSync(baseInfo.backup, "utf8")
    } catch {}
  }
  const backupReasoning = /^model_reasoning_effort\s*=\s*.*$/m.exec(backupText)?.[0]
  if (backupReasoning) {
    const reasoningIndex = findCodexTopLevelKey(lines, "model_reasoning_effort")
    if (reasoningIndex >= 0) {
      if (lines[reasoningIndex] !== backupReasoning) {
        lines[reasoningIndex] = backupReasoning
        changed = true
      }
    } else {
      const modelIndex = findCodexTopLevelKey(lines, "model")
      lines.splice(modelIndex >= 0 ? modelIndex + 1 : 0, 0, backupReasoning)
      changed = true
    }
  }
  for (const key of ["model", "model_provider", "model_catalog_json"]) {
    const previous = baseInfo?.keys && Object.prototype.hasOwnProperty.call(baseInfo.keys, key) ? baseInfo.keys[key] : undefined
    if (previous === undefined) continue
    const index = findCodexTopLevelKey(lines, key)
    if (previous !== null) {
      if (index >= 0) lines[index] = previous
      else {
        const firstTable = lines.findIndex((entry) => /^\s*\[/.test(entry))
        if (firstTable >= 0) lines.splice(firstTable, 0, previous)
        else lines.push(previous)
      }
      changed = true
    } else if (index >= 0) {
      lines.splice(index, 1)
      changed = true
    }
  }
  const clean = lines.join("\n").replace(/^\s*\n/, "").replace(/\s+$/, "")
  if (!clean) {
    if (baseInfo && baseInfo.existed === false) {
      try {
        fs.rmSync(file, { force: true })
      } catch {}
      return true
    }
    writePrivateText(file, "\n")
    return true
  }
  writePrivateText(file, `${clean}\n`)
  if (baseInfo?.backup && fs.existsSync(baseInfo.backup)) {
    try {
      fs.rmSync(baseInfo.backup, { force: true })
    } catch {}
  }
  return changed
}

function healLegacyCodexBaseConfig() {
  const saved = readGatewayState()
  const info = saved.codexProfile && typeof saved.codexProfile === "object" ? saved.codexProfile : undefined
  if (!info || !info.baseConfig || typeof info.baseConfig !== "object") {
    return { changed: false, file: codexBaseConfigFile() }
  }
  const changed = restoreCodexBaseConfig(info.baseConfig)
  const nextInfo = { ...info }
  delete nextInfo.baseConfig
  writePrivateJson(gatewayStateFile(), { ...saved, codexProfile: nextInfo, updatedAt: new Date().toISOString() })
  return { changed, file: info.baseConfig.file || codexBaseConfigFile() }
}

// Codex only lists models from its own catalog format. Copy an entry from the
// installed CLI so prompts and tools match that version, then describe each model.
function writeCodexModelCatalog(entries, { file = codexModelCatalogFile(), toolSearch = true } = {}) {
  const bundled = readBundledCodexCatalog(process.env).filter((model) => model?.base_instructions)
  const template =
    bundled.find((model) => model.visibility === "list" && model.multi_agent_version !== "v2") ||
    bundled.find((model) => model.visibility === "list") ||
    bundled[0]
  if (!template) {
    fs.rmSync(file, { force: true })
    return undefined
  }
  const {
    model_messages,
    tool_mode,
    multi_agent_version,
    comp_hash,
    upgrade,
    availability_nux,
    available_access_programs,
    default_reasoning_level,
    ...base
  } = template
  const models = entries.map((entry, index) => ({
    ...base,
    slug: entry.antigravity.modelId,
    display_name: entry.antigravity.displayName,
    description: entry.antigravity.description,
    base_instructions: template.base_instructions.replace(/an agent based on GPT-\w+(?:\.\w+)*/, "a coding agent"),
    supported_reasoning_levels: [],
    visibility: "list",
    supported_in_api: true,
    priority: index + 1,
    additional_speed_tiers: [],
    service_tiers: [],
    support_verbosity: false,
    // Without it, Codex sends every tool of every connected app in each request.
    supports_search_tool: toolSearch && template.supports_search_tool === true,
    use_responses_lite: false,
    experimental_supported_tools: [],
    context_window: entry.antigravity.maxTokens,
    max_context_window: entry.antigravity.maxTokens,
    input_modalities: entry.antigravity.supportsImages && !isTextOnlyBridge(entry) ? ["text", "image"] : ["text"],
  }))
  writePrivateJson(file, { models })
  return file
}

function writeCodexProfile({ host, port, token, catalog, options, direct }) {
  const file = codexProfileFile()
  // codex/* would run Codex inside Codex.
  const entries = (direct ? catalog : visibleCatalog("codex", catalog, options)).filter(
    (entry) => entry?.antigravity?.modelId && entry.providerId !== CODEX_PROVIDER_ID,
  )
  if (entries.length === 0) throw new Error("No OpenCode gateway models were found for Codex.")
  const requested = String(options.codexModel || process.env.ATOOL_OPENCODE_GATEWAY_DEFAULT_MODEL || "").trim()
  const resolveModel = (raw) => {
    const value = String(raw || "").trim()
    if (!value) return undefined
    const match = entries.find(
      (entry) =>
        entry.antigravity.modelId === value || entry.id === value || entry.upstreamId === value,
    )
    return match?.antigravity.modelId
  }
  let model = resolveModel(requested)
  if (requested && !model) {
    throw new Error(
      `Model '${requested}' is not exposed by this gateway. Available: ${entries
        .slice(0, 12)
        .map((entry) => entry.antigravity.modelId)
        .join(", ")}${entries.length > 12 ? ", ..." : ""}`,
    )
  }
  if (!model) {
    model =
      resolveModel(PREFERRED_DEFAULT_MODEL) ||
      (entries.find((entry) => !isTextOnlyBridge(entry)) || entries[0]).antigravity.modelId
  }
  const baseURL = direct?.baseURL ?? `${gatewayBaseUrl(host, port)}/v1`
  if (readGatewayState()?.codexProfile?.baseConfig) healLegacyCodexBaseConfig()
  const saved = readGatewayState()
  const previousInfo =
    saved.codexProfile && typeof saved.codexProfile === "object" ? saved.codexProfile : undefined
  let backup = typeof previousInfo?.backup === "string" ? previousInfo.backup : undefined
  let existed = previousInfo && typeof previousInfo.existed === "boolean" ? previousInfo.existed : fs.existsSync(file)
  if (!previousInfo) {
    backup = undefined
    if (fs.existsSync(file)) {
      backup = `${file}.atool-${timestamp()}.bak`
      try {
        copyBackupFile(file, backup)
      } catch {
        backup = undefined
      }
    }
  }
  // Only this gateway translates tool search; OpenCode's own servers get plain tools.
  const modelCatalog = writeCodexModelCatalog(entries, { toolSearch: !direct })
  const content = [
    "# ATool OpenCode gateway profile for Codex (generated; restore with --remove-codex)",
    `model = ${tomlString(model)}`,
    'model_provider = "atool-opencode"',
    ...(modelCatalog ? [`model_catalog_json = ${tomlString(modelCatalog)}`] : []),
    "",
    "[model_providers.atool-opencode]",
    `name = ${tomlString(direct?.name ?? "ATool OpenCode Gateway")}`,
    `base_url = ${tomlString(baseURL)}`,
    `experimental_bearer_token = ${tomlString(token)}`,
    'wire_api = "responses"',
    "requires_openai_auth = false",
    ...(direct
      ? [
          "",
          "[model_providers.atool-opencode.http_headers]",
          ...Object.entries(direct.headers).map(([key, value]) => `${tomlString(key)} = ${tomlString(value)}`),
        ]
      : []),
    "",
  ].join("\n")
  writePrivateText(file, content)
  const nextState = {
    ...saved,
    codexProfile: {
      file,
      baseURL,
      model,
      backup: backup ?? null,
      existed,
      appliedAt: new Date().toISOString(),
    },
    updatedAt: new Date().toISOString(),
  }
  writePrivateJson(gatewayStateFile(), nextState)
  return {
    file,
    backup,
    baseURL,
    model,
    models: entries.map((entry) => entry.antigravity.modelId),
  }
}

function removeCodexProfile() {
  fs.rmSync(codexModelCatalogFile(), { force: true })
  const file = codexProfileFile()
  const saved = readGatewayState()
  const info = saved.codexProfile && typeof saved.codexProfile === "object" ? saved.codexProfile : undefined
  let changed = false
  let restored = false
  if (info) {
    if (info.baseConfig && typeof info.baseConfig === "object") {
      if (restoreCodexBaseConfig(info.baseConfig)) changed = true
    }
    if (typeof info.backup === "string" && info.backup && fs.existsSync(info.backup)) {
      fs.copyFileSync(info.backup, file)
      try {
        fs.rmSync(info.backup, { force: true })
      } catch {}
      changed = true
      restored = true
    } else if (fs.existsSync(file)) {
      fs.rmSync(file, { force: true })
      changed = true
    }
    const nextState = { ...saved }
    delete nextState.codexProfile
    nextState.updatedAt = new Date().toISOString()
    writePrivateJson(gatewayStateFile(), nextState)
  } else if (fs.existsSync(file)) {
    try {
      if (fs.readFileSync(file, "utf8").includes("ATool OpenCode gateway profile for Codex")) {
        fs.rmSync(file, { force: true })
        changed = true
      }
    } catch {}
  }
  return { changed, restored, file }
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
      config = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""))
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
    config = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""))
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

function parseClaudeCustomHeaders(value) {
  const headers = {}
  for (const line of String(value || "").split(/\r?\n/)) {
    const index = line.indexOf(":")
    if (index <= 0) continue
    headers[line.slice(0, index).trim()] = line.slice(index + 1).trim()
  }
  return headers
}

function openCodeAntigravityTransport() {
  const configDir = process.env.OPENCODE_CONFIG_DIR?.trim()
    ? path.resolve(process.env.OPENCODE_CONFIG_DIR.trim())
    : process.env.ATOOL_CONFIG_DIR?.trim()
      ? path.resolve(process.env.ATOOL_CONFIG_DIR.trim())
      : path.join(homeDir(), ".config", "opencode")
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(configDir, "antigravity-transport.json"), "utf8"))
    return String(parsed?.transport || "").trim().toLowerCase() === "direct" ? "direct" : "acp"
  } catch {
    return "acp"
  }
}

async function buildDoctorReport() {
  const savedState = readGatewayState()
  const report = {
    tool: SERVICE_NAME,
    version: "0.5.7",
    platform: process.platform,
    noAtoolServerRequired: true,
    openCode: { available: false },
    antigravity: { configFile: antigravityConfigFile(), configured: false },
    claudeCode: { settingsFile: claudeSettingsFile(), mode: "native-login" },
    codex: { profileFile: codexProfileFile(), configured: false },
    directions: {},
    limitations: {},
    optionalBridges: {
      antigravityPluginInstalled: fs.existsSync(path.join(homeDir(), ".gemini", "config", "plugins", "atool-opencode-bridge")),
      claudeCodeSkillPluginInstalled: fs.existsSync(path.join(homeDir(), ".claude", "skills", "atool-bridge")),
    },
  }
  try {
    const service = await readOpenCodeService()
    const providers = await openCodeServiceGet(service, "/api/provider")
    const list = Array.isArray(providers)
      ? providers
      : providers && typeof providers === "object"
        ? Object.values(providers)
        : []
    const byId = new Map()
    for (const entry of list) {
      if (!entry || typeof entry !== "object") continue
      const id = String(entry.id || entry.providerID || entry.providerId || "")
      if (id) byId.set(id, entry)
    }
    const antigravityProvider = byId.get("antigravity")
    report.openCode = {
      available: true,
      antigravityProvider: antigravityProvider
        ? {
            configured: true,
            package: antigravityProvider.package,
            activation: antigravityProvider.activation,
          }
        : { configured: false },
      opencodeGo: byId.has("opencode-go"),
      opencodeConsole: byId.has("opencode"),
    }
  } catch (error) {
    report.openCode = { available: false, error: error instanceof Error ? error.message : String(error) }
  }
  try {
    const config = readAntigravityConfig()
    const gateway = config.gateway && typeof config.gateway === "object" ? config.gateway : undefined
    if (gateway && gateway.enabled !== false && gateway.url) {
      let host = ""
      let mode = "custom"
      try {
        host = new URL(String(gateway.url)).hostname
      } catch {}
      const matchesDirectState =
        savedState.mode === "direct" &&
        savedState.directUrl === String(gateway.url) &&
        typeof savedState.directToken === "string" &&
        savedState.directToken &&
        gateway.apiKey === savedState.directToken
      if (host === "opencode.ai" || matchesDirectState) mode = "direct-remote"
      else if (isOurGatewayUrl(gateway.url)) mode = "local-gateway"
      const envHeaders = parseHeadersEnv(effectiveUserEnv(DIRECT_HEADER_ENV)) || {}
      const configHeaders =
        gateway.customHeaders && typeof gateway.customHeaders === "object" && !Array.isArray(gateway.customHeaders)
          ? gateway.customHeaders
          : {}
      report.antigravity = {
        configFile: antigravityConfigFile(),
        configured: true,
        url: String(gateway.url),
        host,
        mode,
        wireProtocol: gateway.wireProtocol || "",
        models: Array.isArray(config.models?.list) ? config.models.list.length : 0,
        defaultModelId: config.models?.defaultModelId || "",
        sessionHeader:
          hasHeader(configHeaders, DIRECT_SESSION_HEADER) || hasHeader(envHeaders, DIRECT_SESSION_HEADER),
        configHeadersPresent: hasHeader(configHeaders, DIRECT_SESSION_HEADER),
        headerEnvVarPresent: Boolean(effectiveUserEnv(DIRECT_HEADER_ENV)),
      }
    }
  } catch (error) {
    report.antigravity = {
      configFile: antigravityConfigFile(),
      configured: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
  try {
    const parsed = readJsonFileSafe(claudeSettingsFile())
    const settingsEnv =
      parsed.value?.env && typeof parsed.value.env === "object" && !Array.isArray(parsed.value.env)
        ? parsed.value.env
        : {}
    const baseURL = String(settingsEnv.ANTHROPIC_BASE_URL || process.env.ANTHROPIC_BASE_URL || "")
    let host = ""
    let mode = "native-login"
    if (baseURL) {
      try {
        host = new URL(baseURL).hostname
      } catch {}
      const matchesClaudeDirectState =
        Boolean(savedState.claudeDirect && savedState.claudeDirect.baseURL === baseURL)
      if (host === "opencode.ai" || matchesClaudeDirectState) mode = "direct-remote"
      else if (host === "127.0.0.1" || host === "localhost" || host === "::1") mode = "local-gateway"
      else mode = "custom-gateway"
    }
    const customHeaders = parseClaudeCustomHeaders(
      settingsEnv.ANTHROPIC_CUSTOM_HEADERS || process.env.ANTHROPIC_CUSTOM_HEADERS || "",
    )
    report.claudeCode = {
      settingsFile: claudeSettingsFile(),
      configured: parsed.exists,
      mode,
      baseURL: baseURL || undefined,
      host: host || undefined,
      model: settingsEnv.ANTHROPIC_MODEL || process.env.ANTHROPIC_MODEL || undefined,
      sessionHeader: hasHeader(customHeaders, DIRECT_SESSION_HEADER),
      settingsApiKeyConflict: Boolean(settingsEnv.ANTHROPIC_API_KEY),
      settingsOauthConflict: Boolean(settingsEnv.CLAUDE_CODE_OAUTH_TOKEN),
    }
  } catch (error) {
    report.claudeCode = {
      settingsFile: claudeSettingsFile(),
      mode: "unknown",
      error: error instanceof Error ? error.message : String(error),
    }
  }
  try {
    const file = codexProfileFile()
    if (fs.existsSync(file)) {
      const text = fs.readFileSync(file, "utf8")
      const modelMatch = /^\s*model\s*=\s*"([^"]+)"/m.exec(text)
      const urlMatch = /^\s*base_url\s*=\s*"([^"]+)"/m.exec(text)
      const requiresOpenAIAuth = /^\s*requires_openai_auth\s*=\s*true\b/m.test(text)
      let mode = "custom-gateway"
      let host = ""
      try {
        host = urlMatch ? new URL(urlMatch[1]).hostname : ""
      } catch {}
      if (host === "127.0.0.1" || host === "localhost" || host === "::1") mode = "local-gateway"
      report.codex = {
        profileFile: file,
        configured: true,
        mode,
        baseURL: urlMatch ? urlMatch[1] : undefined,
        model: modelMatch ? modelMatch[1] : undefined,
        requiresOpenAIAuth,
      }
    }
  } catch (error) {
    report.codex = {
      profileFile: codexProfileFile(),
      configured: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
  const antigravityModelsInOpenCode = Boolean(report.openCode.antigravityProvider?.configured)
  const openCodeInAntigravity =
    report.antigravity.mode === "direct-remote" && report.antigravity.sessionHeader
      ? "direct"
      : report.antigravity.mode === "local-gateway"
        ? "local-gateway"
        : report.antigravity.configured
          ? "incomplete"
          : "not-configured"
  const openCodeInClaudeCode =
    report.claudeCode.mode === "direct-remote" && report.claudeCode.sessionHeader
      ? "direct"
      : report.claudeCode.mode === "local-gateway"
        ? "local-gateway"
        : report.claudeCode.mode === "direct-remote"
          ? "incomplete"
          : report.claudeCode.mode
  const antigravityOpenCodeTransport = openCodeAntigravityTransport()
  const antigravityModelOnly = process.env.ATOOL_ANTIGRAVITY_MODEL_ONLY === "1"
  const hostGatewayHarness = harnessForProtocol("openai-chat")
  const hostBridgeHarness = harnessForProtocol("opencode-session")
  const hostDirectHarness = createHarnessInfo({
    owner: "host",
    mode: "direct-native",
    promptPreserved: true,
    toolsPreserved: true,
    permissions: "host",
  })
  const antigravityAcpHarness = harnessForProtocol("antigravity-acp")
  const antigravityDirectHarness = harnessForProtocol("antigravity-direct")
  const opencodeAcpHarness = harnessForProtocol("opencode-acp")
  report.localCatalog = localCatalogReport(process.env)
  const connectorKeys = { hermes: "hermesProvider", openclaw: "openclawProvider", pi: "piProvider" }
  report.agentConnectors = Object.fromEntries(
    Object.entries(connectorKeys).map(([app, key]) => {
      const info = savedState[key]
      if (!info || typeof info !== "object") return [app, { configured: false }]
      const harnesses = isObject(info.harnesses) ? info.harnesses : {}
      const harnessEntries = Object.entries(harnesses).filter(([, value]) => isObject(value))
      const harnessOwners = uniqueStrings(harnessEntries.map(([, value]) => value.owner).filter(Boolean))
      const delegatedModels = harnessEntries
        .filter(([, value]) => value.owner !== "host" || value.toolsPreserved === false)
        .map(([modelId]) => modelId)
      return [
        app,
        {
          configured: true,
          mode: info.hybrid ? "hybrid" : info.direct ? "direct" : "gateway",
          provider: typeof info.provider === "string" ? info.provider : "",
          model: typeof info.model === "string" ? info.model : "",
          models: Array.isArray(info.models) ? info.models.length : 0,
          gatewayModels: Array.isArray(info.gateway?.models) ? info.gateway.models.length : 0,
          delegated: Boolean(info.delegated),
          apiKeyEnv: typeof info.apiKeyEnv === "string" ? info.apiKeyEnv : "",
          file: typeof info.file === "string" ? info.file : "",
          harnessOwners,
          delegatedModels,
          harnesses,
        },
      ]
    }),
  )
  report.harness = {
    "opencode-http-and-api-providers": hostGatewayHarness,
    "claude-agent-bridge": hostBridgeHarness,
    "codex-app-server-bridge": harnessForProtocol("codex-app-server"),
    "chatgpt-responses": harnessForProtocol("chatgpt-responses"),
    "antigravity-acp": antigravityAcpHarness,
    "antigravity-model-only": antigravityDirectHarness,
    "opencode-acp-and-delegation": opencodeAcpHarness,
  }
  report.directions = {
    "Antigravity models in OpenCode": {
      direct: antigravityModelsInOpenCode,
      status: antigravityModelsInOpenCode ? "direct" : "missing",
      mechanism:
        antigravityOpenCodeTransport === "direct"
          ? "OpenCode Direct transport (in-process Cloud Code; OpenCode keeps its system prompt, tools and loop)"
          : "OpenCode provider aisdk:antigravity-local via agy acp (Antigravity's own agent loop and tools; /atool-mode or Tab switches to Direct)",
      harness: antigravityOpenCodeTransport === "direct" ? hostDirectHarness : antigravityAcpHarness,
    },
    "OpenCode models in Antigravity": {
      direct: openCodeInAntigravity === "direct",
      status: openCodeInAntigravity,
      mechanism:
        openCodeInAntigravity === "direct"
          ? "Antigravity native gateway config -> https://opencode.ai remote OpenAI endpoint"
          : openCodeInAntigravity === "local-gateway"
            ? "Every OpenCode provider, served by ATool's plugin on this computer while Antigravity is open (add --antigravity-model-only so antigravity/* uses Cloud Code as model-only)"
            : "Run --connect-antigravity (every OpenCode provider) or --direct-antigravity (OpenCode Go or Console, no local server)",
      harness: openCodeInAntigravity === "direct" ? hostDirectHarness : hostGatewayHarness,
    },
    "OpenCode models in Claude Code": {
      direct: openCodeInClaudeCode === "direct",
      status: openCodeInClaudeCode,
      mechanism:
        openCodeInClaudeCode === "direct"
          ? "Claude Code ~/.claude/settings.json env -> https://opencode.ai remote Anthropic endpoint"
          : "Run --direct-claude (writes ~/.claude/settings.json env)",
      harness: openCodeInClaudeCode === "direct" ? hostDirectHarness : hostGatewayHarness,
    },
    "OpenCode models in Codex": {
      direct: false,
      status: report.codex.mode === "local-gateway" ? "local-gateway" : report.codex.configured ? "custom-gateway" : "not-configured",
      mechanism:
        "Run --launch-codex (every OpenCode provider in one session) or --direct-codex (profile atool-opencode, OpenCode Go or Console, no local server; undo with --remove-codex)",
      harness: hostGatewayHarness,
    },
    "Antigravity models in Claude Code": {
      direct: false,
      status: "per-session",
      mechanism: antigravityModelOnly
        ? "Run --launch-claude with --antigravity-model-only: Antigravity models run model-only in Cloud Code; Claude Code keeps its prompt, tools and permissions"
        : "Run --launch-claude: Antigravity models run in the official agy acp with Antigravity's own tools (add --antigravity-model-only to keep Claude Code's tools)",
      harness: antigravityModelOnly ? antigravityDirectHarness : antigravityAcpHarness,
    },
    "Claude Code models in Antigravity": {
      direct: false,
      status: report.antigravity.mode === "local-gateway" ? "local-gateway" : "not-configured",
      mechanism:
        "Run --connect-antigravity: claude-agent/* models run through OpenCode with your own Claude Code sign-in while Antigravity keeps its own prompt and tools",
      harness: hostBridgeHarness,
    },
  }
  report.limitations = {
    antigravityModelPicker: "Antigravity accepts one model source at a time and up to 32 models. --connect-antigravity lists Google and OpenCode models together by running the Google ones in Antigravity CLI.",
    localServer: "Antigravity and Codex only accept HTTP addresses, so using every OpenCode provider in them needs a server on this computer while they are open.",
  }
  return report
}

function printDoctorReport(report) {
  const mark = (status) =>
    status === "direct"
      ? "[ok]"
      : status === "local-gateway"
        ? "[gateway]"
        : status === "missing" || status === "incomplete"
          ? "[warn]"
          : "[info]"
  console.log("ATool Native Mode doctor (no ATool localhost required for direct paths)")
  console.log("")
  console.log("Direct model directions:")
  for (const [label, info] of Object.entries(report.directions)) {
    console.log(`  ${mark(info.status)} ${label}: ${info.status}`)
    console.log(`       ${info.mechanism}`)
    if (info.harness) {
      console.log(
        `       harness=${info.harness.owner} mode=${info.harness.mode} promptPreserved=${info.harness.promptPreserved ? "yes" : "no"} toolsPreserved=${info.harness.toolsPreserved ? "yes" : "no"}`,
      )
    }
  }
  if (report.harness && Object.keys(report.harness).length > 0) {
    console.log("")
    console.log("Harness ownership by connection type:")
    for (const [name, info] of Object.entries(report.harness)) {
      console.log(
        `  ${name}: owner=${info.owner} mode=${info.mode} promptPreserved=${info.promptPreserved ? "yes" : "no"} toolsPreserved=${info.toolsPreserved ? "yes" : "no"}`,
      )
    }
  }
  if (report.agentConnectors) {
    console.log("")
    console.log("Agent connectors:")
    for (const [app, info] of Object.entries(report.agentConnectors)) {
      if (!info.configured) {
        console.log(`  ${app}: not configured`)
        continue
      }
      console.log(
        `  ${app}: mode=${info.mode} provider=${info.provider || "default"} model=${info.model} models=${info.models}${
          info.mode === "hybrid" ? ` gatewayModels=${info.gatewayModels}` : ""
        } delegated=${info.delegated ? "yes" : "no"}${info.apiKeyEnv ? ` apiKeyEnv=${info.apiKeyEnv}` : ""}${
          info.harnessOwners?.length ? ` harnessOwners=${info.harnessOwners.join(",")}` : ""
        }${info.delegatedModels?.length ? ` delegatedModels=${info.delegatedModels.join(",")}` : ""} file=${info.file}`,
      )
    }
  }
  if (report.localCatalog) {
    const local = report.localCatalog
    console.log("")
    console.log("Local catalog:")
    console.log(
      `  source=${local.source} config=${local.configFile} ${
        local.configExists
          ? `(${local.configProviders} providers, ${local.configModels} models${local.configError ? `, error=${local.configError}` : ""})`
          : "(missing)"
      }`,
    )
    const ageSeconds = Number.isFinite(Number(local.snapshotAgeMs)) ? Math.round(Number(local.snapshotAgeMs) / 1000) : null
    console.log(
      `  snapshot=${local.snapshotFile} valid=${local.snapshotValid ? "yes" : "no"}${
        ageSeconds !== null ? ` age=${ageSeconds}s` : ""
      }${local.snapshotStale ? " (stale)" : ""}`,
    )
    if (Array.isArray(local.envProviders) && local.envProviders.length > 0) {
      console.log(`  environment providers: ${local.envProviders.join(", ")}`)
    }
  }
  console.log("")
  console.log("OpenCode service:")
  if (report.openCode.available) {
    console.log(`  antigravity provider: ${report.openCode.antigravityProvider?.configured ? "configured" : "missing"}`)
  } else {
    console.log(`  unavailable: ${report.openCode.error || "unknown error"}`)
  }
  console.log("")
  console.log("Antigravity:")
  if (report.antigravity.configured) {
    console.log(`  mode=${report.antigravity.mode} url=${report.antigravity.url} models=${report.antigravity.models} sessionHeader=${report.antigravity.sessionHeader}`)
  } else {
    console.log(`  not configured${report.antigravity.error ? ` (${report.antigravity.error})` : ""}`)
  }
  console.log("")
  console.log("Claude Code:")
  console.log(
    `  mode=${report.claudeCode.mode}${report.claudeCode.baseURL ? ` baseURL=${report.claudeCode.baseURL}` : ""}${report.claudeCode.model ? ` model=${report.claudeCode.model}` : ""} sessionHeader=${report.claudeCode.sessionHeader}${report.claudeCode.error ? ` error=${report.claudeCode.error}` : ""}`,
  )
  if (report.claudeCode.settingsApiKeyConflict) {
    console.log("  [!] ~/.claude/settings.json env contains ANTHROPIC_API_KEY; it may take precedence over the direct OpenCode AUTH_TOKEN.")
  }
  console.log("")
  console.log("Codex:")
  if (report.codex.configured) {
    console.log(
      `  mode=${report.codex.mode} baseURL=${report.codex.baseURL} model=${report.codex.model} requiresOpenAIAuth=${report.codex.requiresOpenAIAuth}`,
    )
  } else {
    console.log(`  not configured${report.codex.error ? ` (${report.codex.error})` : ""}`)
  }
  console.log("")
  console.log(
    `Optional delegation plugins present: Antigravity=${report.optionalBridges.antigravityPluginInstalled ? "yes" : "no"}, Claude Code=${report.optionalBridges.claudeCodeSkillPluginInstalled ? "yes" : "no"} (not required for model access).`,
  )
}

// ---------------------------------------------------------------------------
// Launch helpers
// ---------------------------------------------------------------------------

function isExecutable(file) {
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile()) return false
    if (process.platform !== "win32") fs.accessSync(file, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

// Environment for one agy session that talks to OpenCode directly. Antigravity's saved
// config is not touched, so the desktop app keeps its Google sign-in and Remote Control.
function directAgyEnv({ credentials, models }) {
  const env = { ...process.env }
  // Set when this runs from the Antigravity desktop panel; agy must not inherit them.
  for (const key of Object.keys(env)) {
    if (key === "ELECTRON_RUN_AS_NODE" || key.startsWith("ANTIGRAVITY_")) delete env[key]
  }
  const sessionId = `ses_atool_${crypto.randomBytes(12).toString("hex")}`
  env.AGY_LLM_GATEWAY_URL = directOpenAiBaseUrl(credentials)
  env.AGY_LLM_GATEWAY_API_KEY = credentials.token
  env.AGY_LLM_GATEWAY_WIRE_PROTOCOL = "openai"
  env.AGY_LLM_GATEWAY_MODELS = models.slice(0, MAX_ANTIGRAVITY_MODELS).map((model) => String(model.id)).join(",")
  env[DIRECT_HEADER_ENV] = JSON.stringify(directHeaderMap(credentials, sessionId))
  return env
}

function runAgy(env, args) {
  const binary = resolveAgyBinary(process.env)
  const child = spawnPortable(binary, args, { stdio: "inherit", env, windowsHide: true })
  return new Promise((resolve) => {
    child.on("error", (error) => {
      process.stderr.write(`opencode-gateway: could not start agy (${binary}): ${error.message}\n`)
      resolve(1)
    })
    child.on("close", (exitCode) => resolve(exitCode ?? 0))
  })
}

const CLOSE_AND_REOPEN_APP = `
$open = @(Get-Process Antigravity -ErrorAction SilentlyContinue | Where-Object MainWindowHandle -ne 0)
if (-not $open) { exit }
$exe = $open[0].Path
$open | ForEach-Object { [void]$_.CloseMainWindow() }
for ($i = 0; $i -lt 40 -and (Get-Process Antigravity -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 500 }
if (-not (Get-Process Antigravity -ErrorAction SilentlyContinue)) { Start-Process explorer.exe $exe }`

// Antigravity reads its model setup when its language server starts. The app starts
// that server again at once, with its window open, when it ends with exit code 42
// (its own restart code). What the old server had started is closed too, because
// Windows would leave it running. If no new server appears, the app is reopened.
const RELOAD_APP_MODELS = `
$all = Get-CimInstance Win32_Process
$apps = @($all | Where-Object Name -eq 'Antigravity.exe').ProcessId
$servers = @($all | Where-Object { $_.Name -eq 'language_server.exe' -and $apps -contains $_.ParentProcessId })
if (-not $servers) { exit }
function Children($id) { $all | Where-Object { $_.ParentProcessId -eq $id -and $_.ProcessId -ne $id } | ForEach-Object { $_; Children $_.ProcessId } }
$old = @($servers | ForEach-Object { Children $_.ProcessId })
Add-Type -Namespace ATool -Name Native -MemberDefinition '[DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint access, bool inherit, uint id); [DllImport("kernel32.dll")] public static extern bool TerminateProcess(IntPtr handle, uint code);'
$servers | ForEach-Object { [void][ATool.Native]::TerminateProcess([ATool.Native]::OpenProcess(1, $false, $_.ProcessId), 42) }
foreach ($item in $old) {
  $now = Get-CimInstance Win32_Process -Filter "ProcessId=$($item.ProcessId)"
  if ($now -and $now.CreationDate -eq $item.CreationDate) { Stop-Process -Id $item.ProcessId -Force -ErrorAction SilentlyContinue }
}
for ($i = 0; $i -lt 40; $i++) {
  if (Get-Process language_server -ErrorAction SilentlyContinue | Where-Object { $servers.ProcessId -notcontains $_.Id }) { exit }
  Start-Sleep -Milliseconds 500
}${CLOSE_AND_REOPEN_APP}`

// ATool's panel runs inside Antigravity and closes with it, so Windows itself starts
// the helper. A reopened app also gets the updated user variables that way.
function runOutsideAntigravity(helper) {
  if (process.platform !== "win32") throw new Error("This works on Windows only. Quit and reopen Antigravity.")
  const encoded = Buffer.from(helper, "utf16le").toString("base64")
  const result = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$s=New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ShowWindow=[uint16]0};" +
        `exit (Invoke-CimMethod Win32_Process Create -Arguments @{CommandLine='powershell.exe -NoProfile -EncodedCommand ${encoded}';ProcessStartupInformation=$s}).ReturnValue`,
    ],
    { encoding: "utf8", windowsHide: true, timeout: 20_000 },
  )
  if (result.status !== 0) throw new Error(`Antigravity could not be updated. Quit and reopen it. ${result.stderr.trim()}`)
}

async function writeDirectCodexProfile(options) {
  const providerId = String(options.provider ?? "").trim() || DEFAULT_PROVIDER
  const credentials = await resolveDirectConnection(providerId, "codex", options)
  const models = await directUpstreamModels(credentials, options)
  if (models.length === 0) throw new Error(`OpenCode provider '${providerId}' returned no supported chat models.`)
  // The remote endpoint takes OpenCode's own model IDs, without a provider prefix.
  const catalog = models.map((model) => {
    const id = String(model.id)
    return { id: `${providerId}/${id}`, upstreamId: id, providerId, antigravity: { ...mapAntigravityModel(providerId, model), modelId: id } }
  })
  const result = writeCodexProfile({
    token: credentials.token,
    catalog,
    options,
    direct: {
      name: credentials.label,
      baseURL: credentials.endpoints?.responsesBaseUrl || `${directOpenAiBaseUrl(credentials)}/v1`,
      headers: directHeaderMap(credentials, `ses_atool_${crypto.randomBytes(12).toString("hex")}`),
    },
  })
  return { result, credentials }
}

/**
 * Every OpenCode provider for one Codex session. Codex only accepts HTTP addresses for its
 * providers, so this uses a random local port with a random key that closes with Codex.
 */
async function codexSessionGateway({ options, token, model, catalogFile }) {
  const scoped = { ...options, provider: ALL_PROVIDERS, host: "127.0.0.1", maxModels: Infinity, includeAntigravity: false }
  const { catalog } = await discoverOpenCodeCatalog(scoped)
  // This list replaces Codex's own models in the session, so it includes them.
  const entries = [
    ...catalog.filter((entry) => entry.providerId === CODEX_PROVIDER_ID),
    ...visibleCatalog("codex", catalog, scoped).filter((entry) => entry.providerId !== ANTIGRAVITY_PROVIDER_ID),
  ]
  const wanted =
    entries.find((entry) => entry.id === model) ||
    entries.find((entry) => entry.upstreamId === model) ||
    entries.find((entry) => entry.id === PREFERRED_DEFAULT_MODEL) ||
    entries[0]
  const server = createGatewayServer({ token, options: scoped, catalog })
  const port = await listenOnSafePort(server, scoped.host)
  const modelCatalog = writeCodexModelCatalog(entries, { file: catalogFile })
  return {
    server,
    profile: {
      model: wanted.id,
      model_provider: "atool-opencode",
      ...(modelCatalog ? { model_catalog_json: modelCatalog } : {}),
      model_providers: {
        "atool-opencode": {
          name: "OpenCode",
          base_url: `${gatewayBaseUrl(scoped.host, port)}/v1`,
          experimental_bearer_token: token,
          wire_api: "responses",
          requires_openai_auth: false,
        },
      },
    },
  }
}

async function launchCodex(options) {
  // Codex talks WebSocket over the socket, which only Bun serves without extra packages.
  if (!process.versions.bun) return relaunchWithBun(fileURLToPath(import.meta.url), process.argv.slice(2))
  delete process.env.BUN_BE_BUN
  const models = discoverAntigravityModels().map((model) => ({ ...model, id: `${ANTIGRAVITY_PROVIDER_ID}/${model.id}`, upstreamId: model.id }))
  const saved = readGatewayState().codexLaunch ?? {}
  saved.model = options.directModel || saved.model || models[0]?.id || ""
  const isAntigravity = models.some((model) => model.id === saved.model)
  let overrides = { args: [], env: {} }
  const { dir, socket, token } = createPrivateSocket()
  let server
  try {
    await ensureOpenCodeService()
    if (options.providerChosen && options.provider !== ALL_PROVIDERS) {
      const { result } = await writeDirectCodexProfile({ ...options, directModel: "" })
      const profile = globalThis.Bun.TOML.parse(fs.readFileSync(result.file, "utf8"))
      overrides = profileOverrides(profile, result.models.includes(saved.model) ? saved.model : "")
    } else {
      const session = await codexSessionGateway({ options, token, model: saved.model, catalogFile: path.join(dir, "models.json") })
      server = session.server
      overrides = profileOverrides(session.profile)
    }
  } catch (error) {
    if (models.length === 0) throw error
    console.error(`OpenCode models are not available in this session: ${error.message}`)
  }
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true })
  process.on("exit", cleanup)
  for (const signal of ["SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(0))
  const code = await runCodex({
    socket,
    env: process.env,
    overrides,
    models,
    ownDefaults: overrides.args.length > 0,
    preferred: isAntigravity ? saved : {},
    onChosen: (choice) => writePrivateJson(gatewayStateFile(), { ...readGatewayState(), codexLaunch: choice }),
    store: createTurnStore(path.join(path.dirname(gatewayStateFile()), "atool-codex-turns")),
    runTurn: runAntigravityTurn,
    args: options.agyArgs,
  }).finally(() => closeServer(server))
  process.exit(code)
}

async function launchClaude(options) {
  if (needsBunRuntime()) return relaunchWithBun(fileURLToPath(import.meta.url), process.argv.slice(2))
  // The programs this gateway starts must run as themselves, not as Bun.
  delete process.env.BUN_BE_BUN
  const scoped = {
    ...options,
    provider: ALL_PROVIDERS,
    includeAntigravity: true,
    // Claude Code already has Claude; `claude` keeps the user's own account.
    excludeProviders: uniqueStrings([...options.excludeProviders, "claude-agent"]),
  }
  await ensureOpenCodeService()
  const { catalog } = await discoverOpenCodeCatalog(scoped)
  // Antigravity first, then each provider together, so /model reads as one group per app.
  const visible = visibleCatalog("claude", catalog, scoped).filter((entry) => entry?.antigravity?.modelId)
  const providers = uniqueStrings(["antigravity", ...visible.map((entry) => entry.providerId)])
  // agy runs its own tools, so Claude Code's permission prompts do not cover them.
  const agyTools = {
    plan: "Antigravity's own tools, read-only",
    "accept-edits": "Antigravity's own tools: edits files without asking",
    auto: "Antigravity's own tools: edits files and runs commands without asking",
  }
  const entries = providers
    .flatMap((id) => visible.filter((entry) => entry.providerId === id))
    .map((entry) =>
      entry.providerId === "antigravity" && agyTools[entry.acpMode]
        ? { ...entry, antigravity: { ...entry.antigravity, description: agyTools[entry.acpMode] } }
        : entry,
    )
  if (entries.length === 0) throw new Error("No models are available for Claude Code.")
  const ids = new Set(entries.map((entry) => entry.antigravity.modelId))
  const requested = options.directModel || readGatewayState().claudeLaunchModel
  if (options.directModel && !ids.has(options.directModel)) {
    throw new Error(`Model '${options.directModel}' is not available. Use one of: ${[...ids].slice(0, 12).join(", ")}, ...`)
  }
  const main = ids.has(requested) ? requested : [...ids][0]

  const { dir, socket, token } = createPrivateSocket()
  const server = createGatewayServer({ token, options: scoped, catalog })
  let restoreModel = () => {}
  const cleanup = () => {
    restoreModel()
    fs.rmSync(dir, { recursive: true, force: true })
  }
  process.on("exit", cleanup)
  for (const signal of ["SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(0))
  setPrivateSocket(socket)
  await listenOnSocket(server, socket)
  restoreModel = keepClaudeDefaultModel({
    file: claudeSettingsFile(),
    isAtoolModel: (model) => ids.has(model),
    onChosen: (model) => writePrivateJson(gatewayStateFile(), { ...readGatewayState(), claudeLaunchModel: model }),
  })
  const code = await runClaude({
    dir,
    env: claudeSessionEnv({ socket, token, models: { main, fast: main } }),
    modelPicker: gatewayClaudeModelPicker(entries),
    args: options.agyArgs,
  }).finally(() => closeServer(server))
  process.exit(code)
}

// The new console inherits the environment, so the key never appears in a command line.
function openAgyWindow(env) {
  if (process.platform !== "win32") {
    throw new Error("--new-window works on Windows only. Run this in a terminal instead: node opencode-gateway.mjs --direct-antigravity --launch-agy")
  }
  const binary = resolveAgyBinary(process.env)
  // cmd.exe parses &, |, <, >, ^, %, ! and newlines even inside arguments.
  if (/["&|<>^%!\r\n]/.test(binary)) {
    throw new Error("AGY_BIN contains characters cmd.exe cannot open safely in a new window.")
  }
  const child = spawn("cmd.exe", ["/d", "/c", "start", "OpenCode in Antigravity CLI", binary], {
    cwd: homeDir(),
    env,
    stdio: "ignore",
    windowsHide: true,
  })
  return new Promise((resolve, reject) => {
    child.on("error", reject)
    child.on("close", (code) => (code === 0 ? resolve(0) : reject(new Error(`Could not open a terminal for agy (exit ${code}).`))))
  })
}

function resolveAgyBinary(env = process.env) {
  const override = env.AGY_BIN?.trim()
  if (override) return override
  const names = process.platform === "win32" ? ["agy.exe", "agy.cmd", "agy"] : ["agy"]
  const pathValue = env.PATH ?? env.Path ?? ""
  for (const dir of pathValue.split(path.delimiter).filter(Boolean)) {
    for (const name of names) {
      const candidate = path.join(dir, name)
      if (isExecutable(candidate)) return candidate
    }
  }
  const home = env.HOME || env.USERPROFILE || os.homedir()
  const localAppData = env.LOCALAPPDATA || (home ? path.join(home, "AppData", "Local") : undefined)
  const fallbacks =
    process.platform === "win32"
      ? [
          ...(localAppData ? [path.join(localAppData, "agy", "bin", "agy.exe")] : []),
          ...(home ? [path.join(home, ".local", "bin", "agy.exe")] : []),
        ]
      : [
          ...(home ? [path.join(home, ".local", "bin", "agy"), path.join(home, "bin", "agy")] : []),
          "/opt/homebrew/bin/agy",
          "/usr/local/bin/agy",
          "/opt/Antigravity/bin/agy",
          "/usr/bin/agy",
        ]
  for (const candidate of fallbacks) if (isExecutable(candidate)) return candidate
  return "agy"
}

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

function prepareDirectKeyEnv(providerId, token, saved) {
  const baseName = directApiKeyEnvName(providerId)
  const tokenText = String(token)
  const existingEnvs = isObject(saved.directApiKeyEnvs) ? { ...saved.directApiKeyEnvs } : {}
  let envName = ""
  let owned = true
  // Reuse a variable ATool already manages for this provider.
  for (const name of Object.keys(existingEnvs)) {
    if (name === baseName || (name.startsWith(`${baseName}_`) && /^\d+$/.test(name.slice(baseName.length + 1)))) {
      envName = name
      owned = existingEnvs[name]?.owned !== false
      break
    }
  }
  if (!envName) {
    const candidates = [baseName]
    for (let suffix = 2; suffix <= 20; suffix += 1) candidates.push(`${baseName}_${suffix}`)
    for (const candidate of candidates) {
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
  if (!result.ok && !result.skipped) {
    return {
      envName,
      envResult: result,
      envState: isObject(saved.directApiKeyEnvs) ? existingEnvs : undefined,
      keyHash: keyFingerprint(token),
      useEnv: false,
    }
  }
  existingEnvs[envName] = { owned }
  try {
    process.env[envName] = tokenText
  } catch {}
  return {
    envName,
    envResult: result,
    envState: existingEnvs,
    keyHash: keyFingerprint(token),
    useEnv: true,
  }
}

function cleanupDirectKeyEnvs(nextState) {
  const envs = isObject(nextState.directApiKeyEnvs) ? { ...nextState.directApiKeyEnvs } : null
  if (!envs) return undefined
  const used = new Set()
  for (const app of AGENT_APP_IDS) {
    const info = nextState[AGENT_CONNECTORS[app].stateKey]
    if (info && typeof info === "object" && info.direct && info.apiKeyEnv) used.add(info.apiKeyEnv)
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function gatewayLogFile() {
  const file = gatewayStateFile()
  return path.join(path.dirname(file), `${path.basename(file).replace(/\.json$/i, "")}.log`)
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === "EPERM"
  }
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
  const baseURL = `${directOpenAiBaseUrl(credentials)}/v1`
  const keyEnv = prepareDirectKeyEnv(providerId, credentials.token, saved)
  const previousInfo = saved[connector.stateKey]
  const result = connector.configure({
    models,
    defaultModel,
    baseURL,
    token: credentials.token,
    tokenEnv: keyEnv.useEnv ? keyEnv.envName : undefined,
    headers,
    delegate: delegateOptionFor(options, app),
    previousInfo,
    env: process.env,
  })
  const nextState = {
    ...readGatewayState(),
    directAgentSessions: sessions,
    ...(keyEnv.useEnv ? { directApiKeyEnvs: keyEnv.envState } : {}),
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
  const gatewayEntries = discovery.catalog.filter((entry) => entry.providerId !== providerId)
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
  const baseURL = `${directOpenAiBaseUrl(credentials)}/v1`
  const gatewayBaseURL = `${gatewayBaseUrl(host, port)}/v1`
  const keyEnv = prepareDirectKeyEnv(providerId, credentials.token, saved)
  const previousInfo = saved[connector.stateKey]
  const result = connector.configure({
    models: directPick.models,
    defaultModel: directPick.defaultModel,
    baseURL,
    token: credentials.token,
    tokenEnv: keyEnv.useEnv ? keyEnv.envName : undefined,
    headers,
    gateway: { models: gatewayPick.models, baseURL: gatewayBaseURL, token },
    delegate: delegateOptionFor(options, app),
    previousInfo,
    env: process.env,
  })
  const nextState = {
    ...readGatewayState(),
    token,
    port,
    host,
    directAgentSessions: sessions,
    ...(keyEnv.useEnv ? { directApiKeyEnvs: keyEnv.envState } : {}),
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
    delegate: Boolean(oldInfo.delegated),
    noDelegate: false,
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

function backgroundGatewayPid() {
  const saved = readGatewayState()
  const pid = Number(saved.backgroundPid)
  return Number.isInteger(pid) && pid > 0 ? pid : 0
}

async function serveBackground() {
  await syncAntigravityCatalogIfNeeded({ quiet: true })
  const saved = readGatewayState()
  const host =
    (typeof saved.host === "string" && saved.host.trim()) ||
    (typeof process.env.ATOOL_OPENCODE_GATEWAY_HOST === "string" && process.env.ATOOL_OPENCODE_GATEWAY_HOST.trim()) ||
    "127.0.0.1"
  const savedPort = Number(saved.port)
  const port = Number.isFinite(savedPort) && savedPort > 0 ? Math.round(savedPort) : DEFAULT_PORT
  const token =
    (typeof saved.token === "string" && saved.token.trim()) ||
    `atool-oc-${crypto.randomBytes(18).toString("base64url")}`
  if (!saved.token || saved.host !== host || Number(saved.port) !== port) {
    writePrivateJson(gatewayStateFile(), { ...saved, token, host, port, updatedAt: new Date().toISOString() })
  }
  if (await isOurGatewayRunning(port, host)) {
    const pid = backgroundGatewayPid()
    console.log(
      `ATool gateway is already running on ${gatewayBaseUrl(host, port)}${pid ? ` (background pid ${pid})` : ""}.`,
    )
    return 0
  }
  if (!(await portIsFree(port, host))) {
    throw new Error(
      `Port ${port} on ${host} is already in use by another program. Stop it or configure another port with --port.`,
    )
  }
  const log = gatewayLogFile()
  fs.mkdirSync(path.dirname(log), { recursive: true, mode: 0o700 })
  const logFd = fs.openSync(log, "a", 0o600)
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(log, 0o600)
    } catch {}
  }
  const child = spawn(
    process.execPath,
    [
      fileURLToPath(import.meta.url),
      "--provider",
      "all",
      "--include-antigravity",
      "--host",
      host,
      "--port",
      String(port),
    ],
    {
      cwd: homeDir(),
      env: { ...process.env, ATOOL_OPENCODE_GATEWAY_QUIET_START: "1" },
      detached: true,
      stdio: ["ignore", logFd, logFd],
      windowsHide: true,
    },
  )
  let exited
  child.on("exit", (code, signal) => {
    exited = { code, signal }
  })
  child.on("error", (error) => {
    exited = { error }
  })
  child.unref()
  try {
    fs.closeSync(logFd)
  } catch {}
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (await isOurGatewayRunning(port, host)) {
      writePrivateJson(gatewayStateFile(), {
        ...readGatewayState(),
        backgroundPid: child.pid,
        backgroundLog: log,
        backgroundStartedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })
      console.log(`ATool gateway running in the background on ${gatewayBaseUrl(host, port)}/v1 (pid ${child.pid}).`)
      console.log(`  Log: ${log}`)
      console.log("  Stop with: atool gateway stop")
      return 0
    }
    if (exited) break
    await sleep(150)
  }
  try {
    if (processAlive(child.pid)) process.kill(child.pid)
  } catch {}
  let tail = ""
  try {
    tail = fs.readFileSync(log, "utf8").split(/\r?\n/).filter(Boolean).slice(-8).join("\n")
  } catch {}
  throw new Error(
    `The gateway did not start in the background${exited?.code !== undefined ? ` (exit ${exited.code})` : ""}.${tail ? `\n${tail}` : ""}`,
  )
}

async function stopBackground() {
  const saved = readGatewayState()
  const host =
    (typeof saved.host === "string" && saved.host.trim()) ||
    (typeof process.env.ATOOL_OPENCODE_GATEWAY_HOST === "string" && process.env.ATOOL_OPENCODE_GATEWAY_HOST.trim()) ||
    "127.0.0.1"
  const savedPort = Number(saved.port)
  const port = Number.isFinite(savedPort) && savedPort > 0 ? Math.round(savedPort) : DEFAULT_PORT
  const pid = backgroundGatewayPid()
  const running = await isOurGatewayRunning(port, host)
  if (!pid || !processAlive(pid)) {
    if (saved.backgroundPid) {
      const nextState = { ...readGatewayState() }
      delete nextState.backgroundPid
      delete nextState.backgroundLog
      delete nextState.backgroundStartedAt
      nextState.updatedAt = new Date().toISOString()
      writePrivateJson(gatewayStateFile(), nextState)
    }
    if (running) {
      console.log(
        `ATool gateway is running on ${gatewayBaseUrl(host, port)} but was not started with --serve-background. Stop that process manually.`,
      )
      return 1
    }
    console.log("ATool gateway is not running.")
    return 0
  }
  try {
    process.kill(pid)
  } catch {}
  const deadline = Date.now() + 5000
  while (Date.now() < deadline && processAlive(pid)) await sleep(150)
  if (processAlive(pid)) {
    try {
      process.kill(pid, "SIGKILL")
    } catch {}
    await sleep(200)
  }
  const stopped = !processAlive(pid)
  const nextState = { ...readGatewayState() }
  if (stopped) {
    delete nextState.backgroundPid
    delete nextState.backgroundLog
    delete nextState.backgroundStartedAt
    nextState.updatedAt = new Date().toISOString()
    writePrivateJson(gatewayStateFile(), nextState)
  }
  console.log(stopped ? `ATool gateway stopped (pid ${pid}).` : `Could not stop the background gateway (pid ${pid}).`)
  return stopped ? 0 : 1
}

async function backgroundGatewayStatus() {
  const saved = readGatewayState()
  const host =
    (typeof saved.host === "string" && saved.host.trim()) ||
    (typeof process.env.ATOOL_OPENCODE_GATEWAY_HOST === "string" && process.env.ATOOL_OPENCODE_GATEWAY_HOST.trim()) ||
    "127.0.0.1"
  const savedPort = Number(saved.port)
  const port = Number.isFinite(savedPort) && savedPort > 0 ? Math.round(savedPort) : DEFAULT_PORT
  const running = await isOurGatewayRunning(port, host)
  const pid = backgroundGatewayPid()
  if (!running) {
    console.log("ATool gateway is not running. Start it with: atool gateway start")
    return 1
  }
  console.log(
    `ATool gateway is running on ${gatewayBaseUrl(host, port)}${pid ? ` (background pid ${pid})` : ""}.`,
  )
  if (Array.isArray(saved.providers) && saved.providers.length > 0) {
    console.log(`  Providers from last start: ${saved.providers.join(", ")}`)
  }
  if (pid && saved.backgroundLog) console.log(`  Log: ${saved.backgroundLog}`)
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
  if (options.serveBackground) return serveBackground()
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
