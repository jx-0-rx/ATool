// Provider descriptors and harness-ownership metadata. Every connection in the
// catalog can declare which protocol it speaks, whether a direct native config
// is possible, and who runs the prompt/tools (host harness vs another app).
import {
  CODEX_PROVIDER_ID,
  GENERIC_PROVIDER_DEFAULTS,
  KNOWN_PROVIDER_ENV,
  PROVIDER_DEFAULTS,
} from "./constants.mjs"
import {
  CONNECTION_MODES,
  HARNESS_OWNERS,
  createCapabilities,
} from "../provider-runtime/contract.mjs"

export const TRANSPORT_TARGETS = Object.freeze(["antigravity", "claude", "codex", "hermes", "openclaw", "pi"])

const TARGET_PROTOCOLS = Object.freeze({
  antigravity: "openai-chat",
  claude: "anthropic-messages",
  codex: "responses",
  hermes: "openai-chat",
  openclaw: "openai-chat",
  pi: "openai-chat",
})

const HARNESS_BY_PROTOCOL = Object.freeze({
  "openai-chat": {
    owner: "host",
    mode: "gateway-proxy",
    promptPreserved: true,
    toolsPreserved: true,
    permissions: "host",
  },
  "anthropic-messages": {
    owner: "host",
    mode: "gateway-proxy",
    promptPreserved: true,
    toolsPreserved: true,
    permissions: "host",
  },
  responses: {
    owner: "host",
    mode: "gateway-proxy",
    promptPreserved: true,
    toolsPreserved: true,
    permissions: "host",
  },
  "google-gemini": {
    owner: "host",
    mode: "gateway-proxy",
    promptPreserved: true,
    toolsPreserved: true,
    permissions: "host",
  },
  "codex-app-server": {
    owner: "host",
    mode: "model-only-bridge",
    promptPreserved: true,
    toolsPreserved: true,
    permissions: "host",
    reason: "Codex app-server runs with isolatedDynamicTools: strict model-only bridge, host prompt/tools only",
  },
  "chatgpt-responses": {
    owner: "host",
    mode: "model-only-bridge",
    promptPreserved: true,
    toolsPreserved: true,
    permissions: "host",
  },
  "opencode-session": {
    owner: "host",
    mode: "model-only-bridge",
    promptPreserved: true,
    toolsPreserved: true,
    permissions: "host",
  },
  "antigravity-direct": {
    owner: "host",
    mode: "model-only-bridge",
    promptPreserved: true,
    toolsPreserved: true,
    permissions: "host",
  },
  "antigravity-acp": {
    owner: "antigravity",
    mode: "delegated-harness",
    promptPreserved: false,
    toolsPreserved: false,
    permissions: "provider-mode",
    reason: "Antigravity's agy acp runs its own agent loop, prompt and native tools",
  },
  "opencode-acp": {
    owner: "opencode",
    mode: "delegated-harness",
    promptPreserved: false,
    toolsPreserved: false,
    permissions: "bridged",
    reason: "OpenCode runs the whole turn with its own prompt and tools",
  },
})

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

function assertKnownOwner(owner) {
  if (!HARNESS_OWNERS.includes(owner)) throw new Error(`unknown harness owner '${owner}'`)
}

function assertKnownMode(mode) {
  if (!CONNECTION_MODES.includes(mode)) throw new Error(`unknown connection mode '${mode}'`)
}

export function createHarnessInfo({ owner, mode, promptPreserved = false, toolsPreserved = false, permissions = "host", reason } = {}) {
  assertKnownOwner(owner)
  assertKnownMode(mode)
  return {
    owner,
    mode,
    promptPreserved: Boolean(promptPreserved),
    toolsPreserved: Boolean(toolsPreserved),
    permissions,
    ...(typeof reason === "string" && reason ? { reason } : {}),
  }
}

/** Who runs prompt/tools for a gateway catalog protocol. */
export function harnessForProtocol(protocol, options = {}) {
  const base = HARNESS_BY_PROTOCOL[protocol]
  if (!base) {
    return createHarnessInfo({
      owner: "host",
      mode: "gateway-proxy",
      promptPreserved: true,
      toolsPreserved: options.textOnly !== true,
      permissions: "host",
      reason: `unclassified protocol '${protocol}'`,
    })
  }
  const result = createHarnessInfo({
    ...base,
    toolsPreserved: options.textOnly === true ? false : base.toolsPreserved,
  })
  return result
}

function capabilitiesForEntry(entry) {
  const inputs = new Set(Array.isArray(entry?.inputs) ? entry.inputs.map(String) : [])
  for (const modality of Array.isArray(entry?.modelInfo?.inputModalities) ? entry.modelInfo.inputModalities : []) {
    inputs.add(String(modality))
  }
  if (entry?.antigravity?.supportsImages) inputs.add("image")
  if (entry?.antigravity?.supportsPdf) inputs.add("pdf")
  if (entry?.antigravity?.supportsVideo) inputs.add("video")
  const supportsTools = entry?.textOnly !== true
  const supportsReasoning = Boolean(
    entry?.antigravity?.supportsThinking ||
      entry?.modelInfo?.supportsThinking ||
      (Array.isArray(entry?.efforts) && entry.efforts.length > 0) ||
      (Array.isArray(entry?.modelInfo?.variants) && entry.modelInfo.variants.length > 0),
  )
  return createCapabilities({
    tools: supportsTools,
    parallelTools: supportsTools,
    images: inputs.has("image"),
    pdf: inputs.has("pdf"),
    audio: inputs.has("audio"),
    video: inputs.has("video"),
    reasoning: supportsReasoning,
  })
}

/** Adds harness ownership and capability metadata without changing gateway payloads. */
export function annotateCatalogEntry(entry) {
  if (!entry || typeof entry !== "object") return entry
  const base = harnessForProtocol(entry.protocol, { textOnly: entry.textOnly === true })
  const harness = entry.harness ? { ...base, ...entry.harness } : base
  return {
    ...entry,
    harness,
    capabilities: entry.capabilities ? createCapabilities({ ...capabilitiesForEntry(entry), ...entry.capabilities }) : capabilitiesForEntry(entry),
  }
}

function directEndpoint(protocol, baseURL, extra = {}) {
  return { protocol, baseURL, ...extra }
}

function openCodeHostDescriptor(providerId) {
  const definition = PROVIDER_DEFAULTS[providerId]
  const isGo = providerId === "opencode-go"
  const openAiBase = isGo ? "https://opencode.ai/inference/go/openai/v1" : "https://opencode.ai/inference/openai/v1"
  const anthropicBase = isGo ? "https://opencode.ai/inference/go/anthropic" : "https://opencode.ai/inference/anthropic"
  return {
    id: providerId,
    label: definition.label,
    source: "opencode-service-or-env",
    protocols: ["openai-chat", "anthropic-messages", "responses"],
    direct: {
      antigravity: directEndpoint("openai-chat", openAiBase, { auth: "bearer", sessionHeaders: true }),
      hermes: directEndpoint("openai-chat", openAiBase, { auth: "bearer", sessionHeaders: true }),
      openclaw: directEndpoint("openai-chat", openAiBase, { auth: "bearer", sessionHeaders: true }),
      pi: directEndpoint("openai-chat", openAiBase, { auth: "bearer", sessionHeaders: true }),
      claude: directEndpoint("anthropic-messages", anthropicBase, { auth: "anthropic-key", sessionHeaders: true }),
      codex: directEndpoint("responses", openAiBase, { auth: "bearer", sessionHeaders: true }),
    },
    auth: {
      kind: "api-key-or-opencode",
      envNames: isGo ? ["OPENCODE_GO_API_KEY", "OPENCODE_API_KEY"] : ["OPENCODE_API_KEY"],
      requiresOpenCodeService: false,
    },
    modelsSource: "opencode-catalog",
    harness: harnessForProtocol("openai-chat"),
    capabilities: createCapabilities({
      tools: true,
      parallelTools: true,
      images: true,
      pdf: true,
      reasoning: true,
      caching: true,
      streaming: true,
    }),
  }
}

function antigravityDescriptor() {
  return {
    id: "antigravity",
    label: "Antigravity",
    source: "agy",
    protocols: ["antigravity-acp", "antigravity-direct"],
    direct: {},
    transports: {
      "antigravity-acp": {
        available: true,
        protocol: "antigravity-acp",
        harness: harnessForProtocol("antigravity-acp"),
      },
      "antigravity-direct": {
        available: true,
        protocol: "antigravity-direct",
        harness: harnessForProtocol("antigravity-direct"),
        reason: "Cloud Code model-only runtime keeps the calling harness prompt and tools",
      },
    },
    auth: { kind: "agy-oauth", envNames: [], requiresOpenCodeService: false },
    modelsSource: "antigravity-catalog",
    harness: harnessForProtocol("antigravity-acp"),
    capabilities: createCapabilities({
      tools: true,
      parallelTools: true,
      images: true,
      pdf: true,
      reasoning: true,
      streaming: true,
    }),
  }
}

function builtinBridgeDescriptor(providerId) {
  if (providerId === "claude-agent") {
    return {
      id: "claude-agent",
      label: "Claude Agent",
      source: "opencode-service",
      protocols: ["opencode-session"],
      direct: {},
      auth: { kind: "opencode-service", envNames: [], requiresOpenCodeService: true },
      modelsSource: "claude-agent-provider",
      harness: harnessForProtocol("opencode-session"),
      capabilities: createCapabilities({
        tools: true,
        parallelTools: true,
        images: true,
        pdf: true,
        reasoning: true,
        streaming: true,
      }),
    }
  }
  if (providerId === CODEX_PROVIDER_ID) {
    return {
      id: CODEX_PROVIDER_ID,
      label: "Codex (ChatGPT)",
      source: "codex-login",
      protocols: ["codex-app-server"],
      direct: {},
      transports: {
        "codex-app-server": {
          available: true,
          protocol: "codex-app-server",
          harness: harnessForProtocol("codex-app-server"),
          reason: "isolatedDynamicTools model-only bridge keeps the calling harness prompt and tools",
        },
      },
      auth: { kind: "codex-login", envNames: [], requiresOpenCodeService: false },
      modelsSource: "codex-app-server",
      harness: harnessForProtocol("codex-app-server"),
      capabilities: createCapabilities({
        tools: true,
        parallelTools: true,
        images: true,
        reasoning: true,
        streaming: true,
      }),
    }
  }
  if (providerId === "chatgpt") {
    return {
      id: "chatgpt",
      label: "ChatGPT plan",
      source: "chatgpt-plan",
      protocols: ["chatgpt-responses"],
      direct: {},
      auth: { kind: "chatgpt-own-login", envNames: [], requiresOpenCodeService: false },
      modelsSource: "chatgpt-responses",
      harness: harnessForProtocol("chatgpt-responses"),
      capabilities: createCapabilities({
        tools: true,
        parallelTools: true,
        images: true,
        reasoning: true,
        streaming: true,
      }),
    }
  }
  return null
}

/**
 * Descriptor for an OpenCode provider or built-in ATool bridge. Optional
 * options.protocol/baseURL refine generic providers discovered at runtime.
 */
export function describeProvider(providerId, options = {}) {
  const id = String(providerId ?? "").trim()
  const lower = id.toLowerCase()
  if (lower === "opencode-go" || lower === "opencode") return openCodeHostDescriptor(lower)
  if (lower === "antigravity") return antigravityDescriptor()
  const builtin = builtinBridgeDescriptor(lower)
  if (builtin) return builtin

  const generic = GENERIC_PROVIDER_DEFAULTS[id] || GENERIC_PROVIDER_DEFAULTS[lower] || {}
  const protocol =
    options.protocol ||
    (lower === "anthropic" ? "anthropic-messages" : lower === "google" || lower === "google-ai-plan" ? "google-gemini" : "openai-chat")
  const baseURL = String(options.baseURL || generic.baseURL || "").replace(/\/+$/, "")
  const supportsResponses = options.responses === true || lower === "openai" || protocol === "responses"
  const protocols = [protocol]
  if (supportsResponses && protocol === "openai-chat") protocols.push("responses")
  const direct = {}
  if (baseURL && protocol === "openai-chat") {
    for (const target of ["antigravity", "hermes", "openclaw", "pi"]) {
      direct[target] = directEndpoint("openai-chat", baseURL, { auth: "bearer" })
    }
    if (supportsResponses) direct.codex = directEndpoint("responses", baseURL, { auth: "bearer" })
  }
  if (baseURL && protocol === "responses") {
    direct.codex = directEndpoint("responses", baseURL, { auth: "bearer" })
  }
  if (baseURL && protocol === "anthropic-messages") {
    direct.claude = directEndpoint("anthropic-messages", baseURL, { auth: "anthropic-key" })
  }
  const envNames = KNOWN_PROVIDER_ENV[id] || KNOWN_PROVIDER_ENV[lower] || []
  const local = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(baseURL)
  return {
    id,
    label: generic.label || id,
    source: options.requiresOpenCodeService ? "opencode-service" : envNames.length > 0 ? "env-or-opencode" : "opencode-service",
    protocols,
    direct,
    auth: {
      kind: options.requiresOpenCodeService ? "opencode-service" : envNames.length > 0 ? "api-key-or-opencode" : local ? "local-none" : "opencode-service",
      envNames,
      requiresOpenCodeService: options.requiresOpenCodeService === true,
    },
    modelsSource: "opencode-catalog",
    harness: harnessForProtocol(protocol),
    capabilities: createCapabilities({
      tools: true,
      parallelTools: true,
      images: true,
      pdf: true,
      reasoning: true,
      streaming: true,
    }),
  }
}

/**
 * Picks the most complete transport for one provider and destination app:
 * direct native config first, then model-only bridges, then the gateway, and
 * finally the provider's own delegated harness.
 */
export function chooseTransport(descriptorOrId, target, options = {}) {
  if (!TRANSPORT_TARGETS.includes(target)) throw new Error(`unknown transport target '${target}'`)
  const descriptor =
    typeof descriptorOrId === "string" ? describeProvider(descriptorOrId, options.providerOptions || {}) : descriptorOrId
  if (!descriptor || typeof descriptor !== "object") throw new Error("chooseTransport requires a descriptor or provider id")

  const endpoint = descriptor.direct?.[target]
  if (endpoint) {
    const needsRefresh = descriptor.auth?.requiresOpenCodeService === true && descriptor.auth?.kind === "opencode-service"
    if (!needsRefresh) {
      return {
        target,
        transport: "direct-native",
        protocol: endpoint.protocol,
        baseURL: endpoint.baseURL,
        auth: endpoint.auth,
        harness: createHarnessInfo({
          owner: "host",
          mode: "direct-native",
          promptPreserved: true,
          toolsPreserved: true,
          permissions: "host",
        }),
        capabilities: descriptor.capabilities,
        reason: "direct native endpoint available",
      }
    }
  }

  if (descriptor.transports && typeof descriptor.transports === "object") {
    const preferred = options.modelOnly === true ? "antigravity-direct" : null
    const ordered = preferred && descriptor.transports[preferred]
      ? [descriptor.transports[preferred], ...Object.values(descriptor.transports).filter((item) => item !== descriptor.transports[preferred])]
      : Object.values(descriptor.transports)
    const picked = ordered.find((item) => item && item.available === true)
    if (picked) {
      const mode = picked.harness.mode
      return {
        target,
        transport: mode,
        protocol: picked.protocol,
        harness: picked.harness,
        capabilities: descriptor.capabilities,
        reason: picked.reason || (mode === "delegated-harness" ? "no model-only transport available" : "transport available"),
      }
    }
  }

  for (const bridgeProtocol of ["codex-app-server", "chatgpt-responses", "opencode-session"]) {
    if (descriptor.protocols.includes(bridgeProtocol)) {
      return {
        target,
        transport: "model-only-bridge",
        protocol: bridgeProtocol,
        harness: harnessForProtocol(bridgeProtocol),
        capabilities: descriptor.capabilities,
        reason:
          bridgeProtocol === "codex-app-server"
            ? "Codex login is reached through codex app-server"
            : bridgeProtocol === "chatgpt-responses"
              ? "ChatGPT plan is reached through ATool's Responses client"
              : "OpenCode service supplies credentials or model access",
      }
    }
  }

  const required = TARGET_PROTOCOLS[target]
  const hostProtocol = descriptor.protocols.includes(required)
    ? required
    : descriptor.protocols.find((protocol) => ["openai-chat", "anthropic-messages", "google-gemini"].includes(protocol))
  if (hostProtocol) {
    return {
      target,
      transport: "gateway-proxy",
      protocol: hostProtocol,
      harness: harnessForProtocol(hostProtocol),
      capabilities: descriptor.capabilities,
      reason:
        descriptor.protocols.includes(required)
          ? "gateway proxy keeps the calling harness"
          : `gateway translates ${hostProtocol} for ${target}`,
    }
  }

  return {
    target,
    transport: "gateway-proxy",
    protocol: descriptor.protocols[0] || "openai-chat",
    harness: harnessForProtocol(descriptor.protocols[0] || "openai-chat"),
    capabilities: descriptor.capabilities,
    reason: "no direct endpoint or known bridge; gateway is the default",
  }
}

export function describeEntryProvider(entry) {
  if (!entry || typeof entry !== "object") return null
  return describeProvider(entry.providerId, {
    protocol: entry.protocol,
    baseURL: entry.baseURL,
    requiresOpenCodeService: entry.protocol === "opencode-session",
  })
}

export const __internal = { TARGET_PROTOCOLS, HARNESS_BY_PROTOCOL, clone }
