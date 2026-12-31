// Claude Code direct/gateway settings & modelPicker management.

import crypto from "node:crypto"
import fs from "node:fs"
import { CLAUDE_DIRECT_ENV_KEYS, PREFERRED_DEFAULT_MODEL } from "./constants.mjs"
import { directAnthropicBaseUrl, upstreamModelId } from "./direct-provider.mjs"
import { isTextOnlyBridge } from "./catalog.mjs"
import { claudeSettingsFile, readJsonFileSafe } from "./persisted-env.mjs"
import {
  copyBackupFile,
  gatewayBaseUrl,
  gatewayStateFile,
  readGatewayState,
  visibleCatalog,
  writePrivateJson,
} from "./state.mjs"
import { directHeaderMap, timestamp } from "./util.mjs"

export function readClaudeSettings() {
  const file = claudeSettingsFile()
  const parsed = readJsonFileSafe(file)
  if (parsed.error) throw new Error(`Could not parse ${file}: ${parsed.error}`)
  return { file, exists: parsed.exists, settings: parsed.value || {} }
}

export function buildClaudeModelPicker(rows) {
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

export function claudeAgentBehavesAs(entry) {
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

export function gatewayClaudeModelPicker(entries) {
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

export function directClaudeModelPicker(models) {
  return buildClaudeModelPicker(
    models.map((model) => {
      const id = upstreamModelId(model)
      const label = typeof model?.name === "string" && model.name.trim() ? model.name.trim() : id
      return { model: id, label }
    }),
  )
}

export function writeDirectClaudeSettings({ credentials, models, options }) {
  const anthropicUrl = directAnthropicBaseUrl(credentials)
  const modelIds = models.map(upstreamModelId).filter(Boolean)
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
      existed: exists,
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

export function writeClaudeGatewaySettings({ host, port, token, catalog, options }) {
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
      existed: exists,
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

export function removeDirectClaudeSettings() {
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
      const present = Object.prototype.hasOwnProperty.call(env, key)
      const hadPrevious = Object.prototype.hasOwnProperty.call(previous, key)
      if (present) {
        if (hadPrevious && previous[key] !== null) env[key] = previous[key]
        else delete env[key]
        envChanged = true
      } else if (hadPrevious && previous[key] !== null) {
        env[key] = previous[key]
        envChanged = true
      }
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
    if (info && info.existed === false && Object.keys(next).length === 0) {
      // ATool created this file and nothing is left in it.
      fs.rmSync(file, { force: true })
    } else {
      writePrivateJson(file, next)
    }
  }
  if (info) {
    const nextState = { ...saved }
    delete nextState.claudeDirect
    nextState.updatedAt = new Date().toISOString()
    writePrivateJson(gatewayStateFile(), nextState)
  }
  return { changed, file, backup }
}
