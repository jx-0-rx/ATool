// Model catalog discovery: OpenCode providers plus Codex, ChatGPT plan and Antigravity bridges.

import { ANTIGRAVITY_PROVIDER_ID, discoverAntigravityModels, hasAgyBinary } from "../antigravity-harness.mjs"
import { CHATGPT_PROVIDER_ID, discoverChatGptModels } from "../chatgpt-plan.mjs"
import { discoverCodexModels } from "../codex-runtime.mjs"
import {
  ALL_PROVIDERS,
  CODEX_PROVIDER_ID,
  GENERIC_PROVIDER_DEFAULTS,
  PROVIDER_DEFAULTS,
} from "./constants.mjs"
import {
  antigravityCatalogDescriptors,
  chatGptCatalogDescriptors,
  codexCatalogDescriptors,
  declaredInputs,
  mapAntigravityCatalogModel,
  mapOpenCodeCatalogModel,
} from "./models.mjs"
import {
  buildActiveCredentialMap,
  collectConfigProviders,
  detectProviderProtocol,
  isFreeTierConsoleModel,
  openCodeServiceGet,
  readOpenCodeService,
  resolveCatalogRoute,
} from "./providers.mjs"
import { annotateCatalogEntry } from "./descriptors.mjs"
import { loadFallbackProviders, writeCatalogSnapshot } from "./local-providers.mjs"
import { readDisabledProviders } from "./state.mjs"
import { debug, isObject, mergeRawObject, uniqueStrings, wildcardPattern } from "./util.mjs"

// Providers ATool supplies itself instead of discovering them in OpenCode.
// codex/* uses `codex app-server` isolated dynamic tools so the calling harness keeps its prompt and tools;
// chatgpt/* uses Sign in with ChatGPT against the Responses API;
// antigravity/* runs through official `agy acp` (ACP) for Claude Code and Codex.
const BRIDGED_PROVIDERS = [
  {
    id: CODEX_PROVIDER_ID,
    name: "Codex (ChatGPT)",
    label: "Codex",
    protocol: "codex-app-server",
    hint: ". Install/sign in to Codex CLI (codex login).",
    load: async () => {
      const models = await discoverCodexModels({ env: process.env, timeoutMs: 12_000 })
      return { descriptors: codexCatalogDescriptors(models), total: models.length }
    },
  },
  {
    id: CHATGPT_PROVIDER_ID,
    name: "ChatGPT plan",
    label: "ChatGPT plan",
    protocol: "chatgpt-responses",
    hint: "",
    load: async () => {
      const models = await discoverChatGptModels()
      return { descriptors: chatGptCatalogDescriptors(models), total: models.length }
    },
  },
  {
    id: ANTIGRAVITY_PROVIDER_ID,
    name: "Antigravity",
    label: "Antigravity",
    protocol: "antigravity-acp",
    optIn: true,
    hint: ". Sign in with `agy login` and sync models in OpenCode first.",
    load: async (options = {}) => {
      if (!hasAgyBinary()) throw new Error("the Antigravity CLI (agy) is not installed")
      const models = discoverAntigravityModels({ env: process.env })
      const descriptors = antigravityCatalogDescriptors(models, options)
      return {
        descriptors,
        total: models.length,
        protocol: descriptors[0]?.protocol || "antigravity-acp",
        name: descriptors[0]?.providerLabel || "Antigravity (ACP)",
      }
    },
  },
]
const BRIDGED_PROVIDER_IDS = new Set(BRIDGED_PROVIDERS.map((bridge) => bridge.id))

async function discoverBridgedCatalog(bridge, options) {
  const { descriptors, total, protocol, name } = await bridge.load(options).catch((error) => {
    throw new Error(
      `${bridge.label} models unavailable: ${error instanceof Error ? error.message : String(error)}${bridge.hint}`,
    )
  })
  if (descriptors.length === 0) throw new Error(`${bridge.label} returned no visible models for this account.`)
  let ordered = descriptors
  if (Array.isArray(options.modelsFilter) && options.modelsFilter.length > 0) {
    const matched = descriptors
      .map((entry, index) => ({ entry, index, match: modelFilterIndex(entry, options.modelsFilter) }))
      .filter((item) => item.match >= 0)
    if (matched.length === 0) {
      throw new Error(
        `No ${bridge.label} models matched --models ${options.modelsFilter.join(",")} (available: ${descriptors
          .map((entry) => entry.id)
          .join(", ")})`,
      )
    }
    matched.sort((a, b) => a.match - b.match || a.index - b.index)
    ordered = matched.map((item) => item.entry)
  }
  const selected = ordered.slice(0, options.maxModels)
  return {
    service: undefined,
    catalog: selected.map(annotateCatalogEntry),
    totalMatches: ordered.length,
    summaries: [
      {
        id: bridge.id,
        name: name || bridge.name,
        protocol: protocol || bridge.protocol,
        compatible: descriptors.length,
        selected: selected.length,
        total,
      },
    ],
    skipped: [],
  }
}

function modelFilterIndex(entry, patterns) {
  if (!patterns || patterns.length === 0) return 0
  for (let index = 0; index < patterns.length; index++) {
    const pattern = patterns[index]
    if (pattern.includes("*")) {
      const regex = wildcardPattern(pattern)
      if (regex.test(entry.id) || regex.test(entry.upstreamId)) return index
    } else if (
      pattern === entry.id ||
      pattern === entry.upstreamId ||
      pattern === `${entry.providerId}/${entry.upstreamId}`
    ) {
      return index
    }
  }
  return -1
}

// Full-harness protocols (including codex-app-server, opencode-session via
// ATool's context hook and chatgpt-responses) preserve the calling app's
// system prompt and tools. Only explicit textOnly entries lack client tools.
function isTextOnlyBridge(entry) {
  return entry?.textOnly === true
}

function roundRobinGroups(groups) {
  const result = []
  const cursors = groups.map(() => 0)
  let added = true
  while (added) {
    added = false
    for (let groupIndex = 0; groupIndex < groups.length; groupIndex++) {
      const group = groups[groupIndex]
      const cursor = cursors[groupIndex]
      if (cursor < group.length) {
        result.push(group[cursor])
        cursors[groupIndex] = cursor + 1
        added = true
      }
    }
  }
  return result
}

async function discoverOpenCodeCatalog(options) {
  const bridge = BRIDGED_PROVIDERS.find((item) => item.id === options.provider)
  if (bridge) return discoverBridgedCatalog(bridge, options)
  let service
  let providerListRaw
  let modelListRaw
  let credentialListRaw
  let configDocsRaw
  let fallback
  let serviceError
  try {
    service = await readOpenCodeService()
    ;[providerListRaw, modelListRaw, credentialListRaw, configDocsRaw] = await Promise.all([
      openCodeServiceGet(service, "/api/provider"),
      openCodeServiceGet(service, "/api/model"),
      openCodeServiceGet(service, "/api/credential").catch(() => []),
      openCodeServiceGet(service, "/api/config").catch(() => []),
    ])
    writeCatalogSnapshot({
      providers: providerListRaw,
      models: modelListRaw,
      configDocs: configDocsRaw,
    })
  } catch (error) {
    serviceError = error
    fallback = await loadFallbackProviders({ options, env: process.env, serviceError: error })
    providerListRaw = fallback.providers
    modelListRaw = fallback.models
    credentialListRaw = []
    configDocsRaw = fallback.configDocs
    debug("OpenCode service unavailable; using local catalog sources", {
      source: fallback.source,
      providers: providerListRaw.length,
      models: modelListRaw.length,
    })
  }
  const providerList = Array.isArray(providerListRaw) ? providerListRaw : []
  const modelList = Array.isArray(modelListRaw) ? modelListRaw : []
  const credentialList = Array.isArray(credentialListRaw) ? credentialListRaw : []
  const configDocs = Array.isArray(configDocsRaw) ? configDocsRaw : []
  if (providerList.length === 0 && modelList.length === 0) {
    if (fallback) {
      const reason = fallback.notes?.[0]
      throw new Error(
        `OpenCode service is unavailable (${fallback.serviceError || "not running"}) and no local provider catalog was found${
          reason ? ` (${reason})` : ""
        }. Start OpenCode once, configure providers in opencode.json, or set provider environment keys.`,
      )
    }
    throw new Error(
      "OpenCode returned no providers or models. Finish sign-in in OpenCode or check that this OpenCode V2 server exposes /api/model and /api/provider.",
    )
  }
  const configProviders = collectConfigProviders(configDocs)
  const activeCredentials = buildActiveCredentialMap(credentialList)
  const providerConfigs = new Map()
  for (const provider of providerList) {
    if (provider && typeof provider.id === "string") providerConfigs.set(provider.id, provider)
  }
  const providerOrder = uniqueStrings([
    ...providerList.map((provider) => provider?.id),
    ...modelList.map((model) => model?.providerID),
  ])
  const targetOnly = options.provider !== ALL_PROVIDERS ? options.provider : null
  const includeSet = !targetOnly && options.providersFilter.length > 0 ? new Set(options.providersFilter) : null
  const excludeSet = new Set([...(options.excludeProviders || []), "antigravity"])
  if (targetOnly) excludeSet.delete(targetOnly)
  const disabledProviders = options.ignoreDisabledProviders ? new Set() : readDisabledProviders()
  const summaries = []
  const skipped = []
  const providerGroups = []
  const allCandidates = []

  if (targetOnly && !providerOrder.includes(targetOnly) && targetOnly !== ALL_PROVIDERS) {
    const suffix = fallback?.serviceError ? `; OpenCode service unavailable (${fallback.serviceError})` : ""
    throw new Error(
      `unknown provider '${targetOnly}' in OpenCode (available: ${providerOrder.join(", ") || "none"})${suffix}`,
    )
  }
  if (includeSet) {
    for (const requested of includeSet) {
      if (BRIDGED_PROVIDER_IDS.has(requested)) continue
      if (!providerOrder.includes(requested)) {
        skipped.push({ id: requested, reason: "not configured or active in OpenCode" })
      }
    }
  }

  for (const providerId of providerOrder) {
    if (!providerId) continue
    if (targetOnly && providerId !== targetOnly) continue
    if (!targetOnly && includeSet && !includeSet.has(providerId)) continue
    if (providerId === "antigravity") {
      // Its models come from `agy` below, never from OpenCode.
      if (!options.includeAntigravity) skipped.push({ id: "antigravity", reason: "excluded (add --include-antigravity)" })
      continue
    }
    // These may point back at this gateway, so they are never proxied from OpenCode.
    if (BRIDGED_PROVIDER_IDS.has(providerId)) continue
    if (!targetOnly && disabledProviders.has(providerId)) {
      skipped.push({
        id: providerId,
        reason: `disabled (enable with --enable-provider ${providerId})`,
      })
      continue
    }
    if (excludeSet.has(providerId)) {
      skipped.push({ id: providerId, reason: "excluded by --exclude-providers" })
      continue
    }
    const providerConfig = providerConfigs.get(providerId) || { id: providerId, name: providerId }
    const configProvider = configProviders[providerId] || {}
    const providerLabel =
      providerConfig.name ||
      configProvider.name ||
      GENERIC_PROVIDER_DEFAULTS[providerId]?.label ||
      PROVIDER_DEFAULTS[providerId]?.label ||
      providerId
    const rawModels = modelList.filter(
      (model) =>
        model &&
        model.providerID === providerId &&
        model.enabled !== false &&
        (!model.type || model.type === "chat"),
    )
    if (rawModels.length === 0) {
      skipped.push({ id: providerId, reason: "no enabled chat models" })
      continue
    }
    const descriptors = []
    const modelReasons = []
    for (const model of rawModels) {
      // OpenCode's server refuses its free models unless OpenCode itself runs the task.
      const protocolInfo =
        providerId === "opencode" && isFreeTierConsoleModel(model)
          ? { protocol: "unsupported", reason: "OpenCode only lets its free models run in OpenCode; use /use in Antigravity or opencode-delegate" }
          : detectProviderProtocol(providerId, providerConfig, configProvider, model)
      if (protocolInfo.protocol === "unsupported") {
        modelReasons.push(protocolInfo.reason)
        continue
      }
      const openCodeAcp = options.openCodeAcp === true && protocolInfo.protocol === "opencode-session"
      const route = openCodeAcp
        ? { protocol: "opencode-acp", baseURL: "", apiKey: "", authType: "none", headers: {}, body: {} }
        : resolveCatalogRoute({ providerId, protocolInfo, providerConfig, configProvider, model, activeCredentials })
      if (
        fallback &&
        !openCodeAcp &&
        (protocolInfo.protocol === "opencode-session" || route.protocol === "opencode-session")
      ) {
        modelReasons.push(
          fallback.modelErrors?.get(providerId) ||
            route.reason ||
            protocolInfo.reason ||
            "needs OpenCode service or configured credentials",
        )
        continue
      }
      const compatibility = mergeRawObject(
        configProvider.compatibility,
        providerConfig.compatibility,
        model.compatibility,
      )
      const gatewayId = `${providerId}/${model.id}`
      const antigravity = mapOpenCodeCatalogModel({
        providerId,
        providerLabel,
        model,
        gatewayId,
      })
      descriptors.push({
        id: gatewayId,
        upstreamId: openCodeAcp ? gatewayId : String(model.modelID || model.id),
        ...(openCodeAcp ? { opencodeAcpModelId: gatewayId } : {}),
        ...route,
        providerId,
        providerLabel,
        compatibility,
        limit: isObject(model.limit) ? model.limit : {},
        ...declaredInputs(model),
        ...(Array.isArray(model.capabilities?.reasoning?.effort) ? { efforts: model.capabilities.reasoning.effort } : {}),
        ...(typeof model?.experimental?.defaultVariant === "string" && model.experimental.defaultVariant.trim()
          ? { variant: model.experimental.defaultVariant.trim() }
          : {}),
        antigravity,
      })
    }
    if (descriptors.length === 0) {
      const reason =
        uniqueStrings(modelReasons).slice(0, 2).join("; ") ||
        fallback?.modelErrors?.get(providerId) ||
        "no compatible chat models"
      skipped.push({ id: providerId, reason })
      continue
    }
    const summary = {
      id: providerId,
      name: providerLabel,
      protocol: descriptors[0].protocol,
      compatible: descriptors.length,
      selected: 0,
      total: rawModels.length,
    }
    summaries.push(summary)
    providerGroups.push({ summary, descriptors })
    for (const descriptor of descriptors) allCandidates.push(descriptor)
  }

  if (options.provider === ALL_PROVIDERS) {
    const userExcludeSet = new Set(options.excludeProviders || [])
    for (const bridge of BRIDGED_PROVIDERS) {
      if (bridge.optIn && !options.includeAntigravity && !(includeSet && includeSet.has(bridge.id))) {
        continue
      }
      if (includeSet && !includeSet.has(bridge.id)) continue
      if (userExcludeSet.has(bridge.id)) {
        skipped.push({ id: bridge.id, reason: "excluded by --exclude-providers" })
        continue
      }
      if (disabledProviders.has(bridge.id)) {
        skipped.push({ id: bridge.id, reason: `disabled (enable with --enable-provider ${bridge.id})` })
        continue
      }
      try {
        const { descriptors, total, protocol, name } = await bridge.load(options)
        if (descriptors.length === 0) {
          skipped.push({ id: bridge.id, reason: `no visible ${bridge.label} models` })
          continue
        }
        const summary = {
          id: bridge.id,
          name: name || bridge.name,
          protocol: protocol || bridge.protocol,
          compatible: descriptors.length,
          selected: 0,
          total,
        }
        summaries.push(summary)
        providerGroups.push({ summary, descriptors })
        allCandidates.push(...descriptors)
      } catch (error) {
        skipped.push({
          id: bridge.id,
          reason: `${bridge.label} unavailable (${error instanceof Error ? error.message : String(error)})`,
        })
      }
    }
  }

  if (allCandidates.length === 0) {
    const details = skipped.map((item) => `${item.id}: ${item.reason}`).join("; ")
    const serviceNote = fallback?.serviceError ? ` OpenCode service is unavailable: ${fallback.serviceError}.` : ""
    throw new Error(`No compatible provider models were found${details ? ` (${details})` : ""}.${serviceNote}`)
  }

  let ordered
  if (options.modelsFilter.length > 0) {
    const matched = allCandidates
      .map((entry, index) => ({ entry, index, match: modelFilterIndex(entry, options.modelsFilter) }))
      .filter((item) => item.match >= 0)
    if (matched.length === 0) {
      throw new Error(
        `No OpenCode models matched --models ${options.modelsFilter.join(",")} (available: ${allCandidates
          .slice(0, 12)
          .map((entry) => entry.id)
          .join(", ")}${allCandidates.length > 12 ? ", ..." : ""})`,
      )
    }
    matched.sort((a, b) => a.match - b.match || a.index - b.index)
    ordered = matched.map((item) => item.entry)
  } else if (providerGroups.length > 1) {
    ordered = [false, true].flatMap((textOnly) =>
      roundRobinGroups(
        providerGroups
          .map((group) => group.descriptors.filter((entry) => isTextOnlyBridge(entry) === textOnly))
          .filter((descriptors) => descriptors.length > 0),
      ),
    )
  } else {
    ordered = [...allCandidates]
  }
  const selected = ordered.slice(0, options.maxModels)
  for (const entry of selected) {
    const summary = providerGroups.find((group) => group.summary.id === entry.providerId)?.summary
    if (summary) summary.selected += 1
  }
  return {
    service,
    catalog: selected.map(annotateCatalogEntry),
    totalMatches: ordered.length,
    summaries,
    skipped,
    ...(fallback
      ? {
          source: fallback.source,
          serviceError: fallback.serviceError,
          snapshotAgeMs: fallback.snapshotAgeMs,
          snapshotStale: fallback.snapshotStale,
          localConfigFile: fallback.localConfigFile,
          localConfigError: fallback.localConfigError,
        }
      : {}),
  }
}

// ---------------------------------------------------------------------------
// HTTP gateway
// ---------------------------------------------------------------------------

export {
  BRIDGED_PROVIDERS,
  BRIDGED_PROVIDER_IDS,
  discoverBridgedCatalog,
  modelFilterIndex,
  isTextOnlyBridge,
  roundRobinGroups,
  discoverOpenCodeCatalog,
}
