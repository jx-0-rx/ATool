// Model metadata mapping for OpenCode, Codex, ChatGPT plan and Antigravity entries.

import { ANTIGRAVITY_PROVIDER_ID, resolveAntigravityAcpMode } from "../antigravity-harness.mjs"
import { CHATGPT_PROVIDER_ID } from "../chatgpt-plan.mjs"
import {
  CODEX_PROVIDER_ID,
  GENERIC_PROVIDER_DEFAULTS,
  PROVIDER_DEFAULTS,
} from "./constants.mjs"
import { modelGatewayId, providerVendorForModel } from "./providers.mjs"
import { isObject, uniqueStrings } from "./util.mjs"

function collectModelInputTypes(model) {
  const inputs = new Set()
  const add = (value) => {
    if (typeof value !== "string") return
    const lower = value.toLowerCase()
    if (lower.includes("image")) inputs.add("image")
    if (lower.includes("pdf")) inputs.add("pdf")
    if (lower.includes("video")) inputs.add("video")
    if (lower.includes("audio")) inputs.add("audio")
  }
  for (const value of Array.isArray(model?.capabilities?.input) ? model.capabilities.input : []) add(value)
  for (const value of Array.isArray(model?.modalities?.input) ? model.modalities.input : []) add(value)
  return inputs
}

const ATTACHMENT_KINDS = ["image", "pdf", "audio", "video"]

// Models that do not declare their inputs are trusted to accept everything.
function declaredInputs(model) {
  if (!Array.isArray(model?.capabilities?.input) && !Array.isArray(model?.modalities?.input)) return {}
  return { inputs: [...collectModelInputTypes(model)] }
}

function modelSupportsReasoning(model) {
  const reasoning = model?.capabilities?.reasoning
  if (reasoning !== undefined && reasoning !== null) {
    if (typeof reasoning === "boolean") return reasoning
    return reasoning.supported !== false
  }
  if (model?.capabilities?.thinking === true || model?.reasoning === true) return true
  const variants = Array.isArray(model?.variants) ? model.variants : []
  return variants.some((variant) => {
    const settings = isObject(variant?.settings) ? variant.settings : {}
    return Boolean(
      settings.reasoningEffort ||
        settings.reasoning ||
        settings.thinking ||
        (Array.isArray(settings.include) && settings.include.includes("reasoning.encrypted_content")),
    )
  })
}

function providerVendorForOpenCodeModel(providerId, model) {
  const haystack = `${providerId} ${model?.id || ""} ${model?.modelID || ""} ${model?.family || ""}`.toLowerCase()
  if (haystack.includes("claude") || haystack.includes("anthropic") || providerId === "anthropic") return "anthropic"
  if (haystack.includes("gemini") || haystack.includes("gemma") || haystack.includes("google") || providerId === "google") {
    return "google"
  }
  return "openai"
}

function openCodeCatalogCost(model) {
  const read = (value) => {
    const number = Number(value)
    return Number.isFinite(number) && number >= 0 ? number : 0
  }
  const candidates = Array.isArray(model?.cost) ? model.cost : []
  for (const candidate of candidates) {
    if (!isObject(candidate)) continue
    const input = Number(candidate.input)
    const output = Number(candidate.output)
    if (!Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) continue
    const cache = isObject(candidate.cache) ? candidate.cache : {}
    return {
      input,
      output,
      cacheRead: read(candidate.cache_read ?? candidate.cacheRead ?? cache.read),
      cacheWrite: read(candidate.cache_write ?? candidate.cacheWrite ?? cache.write),
    }
  }
  const textCost = isObject(model?.cost?.text) ? model.cost.text : undefined
  if (textCost) {
    const inputPrice = isObject(textCost.input) ? textCost.input.price : textCost.input
    const outputPrice = isObject(textCost.output) ? textCost.output.price : textCost.output
    const input = Number(inputPrice)
    const output = Number(outputPrice)
    if (Number.isFinite(input) && Number.isFinite(output) && input >= 0 && output >= 0) {
      const inputInfo = isObject(textCost.input) ? textCost.input : {}
      const outputInfo = isObject(textCost.output) ? textCost.output : {}
      return {
        input,
        output,
        cacheRead: read(inputInfo.cache?.read ?? inputInfo.cache_read ?? inputInfo.cacheRead),
        cacheWrite: read(outputInfo.cache?.write ?? outputInfo.cache_write ?? outputInfo.cacheWrite),
      }
    }
  }
  return undefined
}

function mapOpenCodeCatalogModel({ providerId, providerLabel, model, gatewayId }) {
  const upstreamId = String(model.modelID || model.id)
  const name = typeof model.name === "string" && model.name.trim() ? model.name.trim() : String(model.id)
  const inputs = collectModelInputTypes(model)
  const limit = isObject(model.limit) ? model.limit : {}
  const contextCandidate = Number(limit.input ?? limit.context)
  const maxTokens =
    Number.isFinite(contextCandidate) && contextCandidate > 0 ? Math.round(contextCandidate) : 128000
  const outputCandidate = Number(limit.output)
  const maxOutputTokens =
    Number.isFinite(outputCandidate) && outputCandidate > 0 ? Math.round(outputCandidate) : 32768
  const supportsThinking = modelSupportsReasoning(model)
  const reasoningEfforts = Array.isArray(model?.capabilities?.reasoning?.effort)
    ? uniqueStrings(model.capabilities.reasoning.effort.map(String))
    : Array.isArray(model?.variants)
      ? uniqueStrings(
          model.variants
            .map((variant) => (isObject(variant?.settings) ? variant.settings.reasoningEffort : undefined))
            .filter(Boolean)
            .map(String),
        )
      : []
  const cost = openCodeCatalogCost(model)
  const vendor = providerVendorForOpenCodeModel(providerId, model)
  const label =
    providerLabel ||
    GENERIC_PROVIDER_DEFAULTS[providerId]?.label ||
    PROVIDER_DEFAULTS[providerId]?.label ||
    providerId
  return {
    modelId: gatewayId,
    displayName: `${label} · ${name}`,
    description:
      typeof model.description === "string" && model.description
        ? model.description.slice(0, 240)
        : `OpenCode ${label} model ${model.id}`,
    provider: vendor,
    maxTokens,
    maxOutputTokens,
    supportsThinking,
    ...(supportsThinking ? { thinkingBudget: -1 } : {}),
    ...(supportsThinking && vendor !== "google" ? { supportsThoughtCirculation: true } : {}),
    supportsImages: inputs.has("image"),
    supportsPdf: inputs.has("pdf"),
    supportsVideo: inputs.has("video"),
    ...(reasoningEfforts.length > 0 ? { reasoningEfforts } : {}),
    ...(cost ? { cost } : {}),
  }
}

function mapCodexCatalogModel(model) {
  const slug = String(model?.id ?? "").trim()
  const name = typeof model?.name === "string" && model.name.trim() ? model.name.trim() : slug
  const modalities = Array.isArray(model?.inputModalities) ? model.inputModalities : ["text"]
  const reasoningEfforts = Array.isArray(model?.supportedReasoningEfforts) ? model.supportedReasoningEfforts : []
  const supportsThinking = reasoningEfforts.length > 0
  return {
    modelId: `${CODEX_PROVIDER_ID}/${slug}`,
    displayName: `Codex \u00b7 ${name}`,
    description:
      typeof model?.description === "string" && model.description.trim()
        ? model.description.trim().slice(0, 240)
        : `Codex ChatGPT model ${slug}`,
    provider: "openai",
    maxTokens: 272000,
    maxOutputTokens: 32768,
    supportsThinking,
    ...(supportsThinking ? { thinkingBudget: -1 } : {}),
    supportsImages: modalities.includes("image"),
    supportsPdf: false,
    supportsVideo: false,
  }
}

function codexCatalogDescriptors(models) {
  const descriptors = []
  for (const model of Array.isArray(models) ? models : []) {
    const slug = String(model?.id ?? "").trim()
    if (!slug) continue
    const antigravity = mapCodexCatalogModel(model)
    descriptors.push({
      id: antigravity.modelId,
      upstreamId: slug,
      protocol: "codex-app-server",
      providerId: CODEX_PROVIDER_ID,
      providerLabel: "Codex (ChatGPT)",
      baseURL: "",
      apiKey: "",
      authType: "none",
      headers: {},
      body: {},
      compatibility: {},
      limit: {},
      inputs: ATTACHMENT_KINDS.filter((kind) => Array.isArray(model?.inputModalities) && model.inputModalities.includes(kind)),
      antigravity,
    })
  }
  return descriptors
}

function mapChatGptCatalogModel(model) {
  return {
    modelId: `${CHATGPT_PROVIDER_ID}/${model.id}`,
    displayName: `ChatGPT plan \u00b7 ${model.name}`,
    description: (model.description.trim() || `${model.name} using your ChatGPT plan`).slice(0, 240),
    provider: "openai",
    maxTokens: model.context || 272000,
    maxOutputTokens: 32768,
    supportsThinking: model.reasoning,
    ...(model.reasoning ? { thinkingBudget: -1 } : {}),
    supportsImages: model.inputModalities.includes("image"),
    supportsPdf: false,
    supportsVideo: false,
  }
}

function chatGptCatalogDescriptors(models) {
  return models.map((model) => ({
    id: `${CHATGPT_PROVIDER_ID}/${model.id}`,
    upstreamId: model.id,
    protocol: "chatgpt-responses",
    providerId: CHATGPT_PROVIDER_ID,
    providerLabel: "ChatGPT plan",
    baseURL: "",
    apiKey: "",
    authType: "none",
    headers: {},
    body: {},
    compatibility: {},
    limit: {},
    inputs: ["pdf", ...(model.inputModalities.includes("image") ? ["image"] : [])],
    antigravity: mapChatGptCatalogModel(model),
  }))
}

function mapAntigravityCatalogModel(model, mode = "acp") {
  return {
    modelId: `${ANTIGRAVITY_PROVIDER_ID}/${model.id}`,
    displayName: `Antigravity \u00b7 ${model.name}`,
    description: (
      mode === "model-only"
        ? `${model.name} via Antigravity direct Cloud Code (model-only runtime)`
        : `${model.name} via Antigravity ACP (official agy acp runtime)`
    ).slice(0, 240),
    provider: model.provider || "google",
    maxTokens: model.context || 200000,
    maxOutputTokens: model.output || 32768,
    supportsThinking: model.supportsThinking !== false,
    ...(model.supportsThinking !== false ? { thinkingBudget: -1 } : {}),
    supportsImages: Boolean(model.supportsImages),
    supportsPdf: Boolean(model.supportsPdf),
    supportsVideo: Boolean(model.supportsVideo),
  }
}

function antigravityCatalogDescriptors(models, options = {}) {
  const acpMode = resolveAntigravityAcpMode(options.antigravityAcpMode, process.env)
  const modelOnly = options.antigravityModelOnly === true
  return models.map((model) => ({
    id: `${ANTIGRAVITY_PROVIDER_ID}/${model.id}`,
    upstreamId: model.id,
    protocol: modelOnly ? "antigravity-direct" : "antigravity-acp",
    providerId: ANTIGRAVITY_PROVIDER_ID,
    providerLabel: modelOnly ? "Antigravity (model-only)" : "Antigravity (ACP)",
    ...(modelOnly ? { modelOnly: true } : { acpMode }),
    baseURL: "",
    apiKey: "",
    authType: "none",
    headers: {},
    body: {},
    compatibility: {},
    limit: {},
    variant: model.defaultVariant || "",
    inputs: ATTACHMENT_KINDS.filter((kind) => model.modelInfo?.inputModalities?.includes(kind)),
    modelInfo: model.modelInfo,
    antigravity: mapAntigravityCatalogModel(model, modelOnly ? "model-only" : "acp"),
  }))
}

export {
  ATTACHMENT_KINDS,
  collectModelInputTypes,
  declaredInputs,
  modelSupportsReasoning,
  providerVendorForOpenCodeModel,
  openCodeCatalogCost,
  mapOpenCodeCatalogModel,
  mapCodexCatalogModel,
  codexCatalogDescriptors,
  mapChatGptCatalogModel,
  chatGptCatalogDescriptors,
  mapAntigravityCatalogModel,
  antigravityCatalogDescriptors,
}
