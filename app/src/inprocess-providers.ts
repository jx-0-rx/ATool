import { createInProcessChatLanguageModel } from "./inprocess-chat-model.ts"
import { discoverCodexModels, readCachedCodexModels } from "../scripts/codex-runtime.mjs"
import { closeAllCodexHarnessSessions, handleCodexHarnessChat } from "../scripts/codex-harness.mjs"
import { chatGptStatus, discoverChatGptModels, handleChatGptChat, readCachedChatGptModels } from "../scripts/chatgpt-plan.mjs"

export const CODEX_INPROCESS_PROVIDER_ID = "codex"
export const CODEX_INPROCESS_PACKAGE = "aisdk:atool-codex-local"
export const CHATGPT_INPROCESS_PROVIDER_ID = "chatgpt"
export const CHATGPT_INPROCESS_PACKAGE = "aisdk:atool-chatgpt-local"

interface DiscoveredEntry {
  readonly id: string
  readonly name: string
  readonly family: string
  readonly context: number
  readonly output: number
  readonly reasoning: boolean
  readonly supportsImages: boolean
  readonly inputs?: readonly string[]
  readonly variants: readonly string[]
  readonly defaultVariant?: string
}

function buildOpenCodeModels(args: {
  readonly providerID: string
  readonly pkg: string
  readonly entries: readonly DiscoveredEntry[]
}): any[] {
  const { providerID, pkg, entries } = args
  return entries.map((entry) => ({
    id: entry.id,
    modelID: entry.id,
    providerID,
    canonical: "openai",
    type: "chat",
    family: entry.family || entry.id,
    name: entry.name,
    package: pkg,
    settings: {},
    capabilities: {
      tools: true,
      input: entry.supportsImages ? ["text", "image"] : ["text"],
      output: ["text"],
    },
    ...(entry.defaultVariant ? { experimental: { defaultVariant: entry.defaultVariant } } : {}),
    variants: entry.variants.map((variant) => ({ id: variant, settings: { reasoningEffort: variant } })),
    time: { released: 0 },
    cost: [],
    status: "active",
    enabled: true,
    limit: {
      context: entry.context,
      output: entry.output,
    },
  }))
}

function normalizeCodexEntries(raw: readonly any[]): DiscoveredEntry[] {
  const out: DiscoveredEntry[] = []
  for (const model of Array.isArray(raw) ? raw : []) {
    const id = String(model?.id ?? "").trim()
    if (!id) continue
    const name = typeof model?.name === "string" && model.name.trim() ? model.name.trim() : id
    const modalities = Array.isArray(model?.inputModalities) ? model.inputModalities : ["text"]
    const efforts = Array.isArray(model?.supportedReasoningEfforts)
      ? model.supportedReasoningEfforts
          .map((item: any) => String(typeof item === "string" ? item : item?.effort ?? item?.value ?? "").trim().toLowerCase())
          .filter(Boolean)
      : []
    const defaultVariant =
      typeof model?.defaultReasoningEffort === "string" && model.defaultReasoningEffort.trim()
        ? model.defaultReasoningEffort.trim().toLowerCase()
        : efforts.includes("medium")
          ? "medium"
          : efforts[0]
    out.push({
      id,
      name,
      family: id,
      context: Number(model?.contextWindow ?? model?.context) || 272000,
      output: Number(model?.maxOutputTokens ?? model?.output) || 32768,
      reasoning: efforts.length > 0,
      supportsImages: modalities.includes("image"),
      inputs: modalities,
      variants: efforts,
      ...(defaultVariant ? { defaultVariant } : {}),
    })
  }
  return out
}

function normalizeChatGptEntries(raw: readonly any[]): DiscoveredEntry[] {
  const out: DiscoveredEntry[] = []
  for (const model of Array.isArray(raw) ? raw : []) {
    const id = String(model?.id ?? "").trim()
    if (!id) continue
    const name = typeof model?.name === "string" && model.name.trim() ? model.name.trim() : id
    const modalities = Array.isArray(model?.inputModalities) ? model.inputModalities : ["text"]
    const efforts = Array.isArray(model?.reasoningEfforts)
      ? model.reasoningEfforts.map((e: any) => String(e).trim().toLowerCase()).filter(Boolean)
      : model?.reasoning
        ? ["low", "medium", "high"]
        : []
    const defaultVariant = efforts.includes("medium") ? "medium" : efforts[0]
    out.push({
      id,
      name,
      family: id,
      context: Number(model?.context) || 272000,
      output: 32768,
      reasoning: Boolean(model?.reasoning),
      supportsImages: modalities.includes("image"),
      variants: efforts,
      ...(defaultVariant ? { defaultVariant } : {}),
    })
  }
  return out
}

export interface InProcessProvidersHandle {
  readonly getCodexModels: () => readonly DiscoveredEntry[]
  readonly getChatGptModels: () => readonly DiscoveredEntry[]
  readonly dispose: () => Promise<void>
}

// Shared across per-directory plugin boots in the same OpenCode process so new
// workspaces (`opencode run`, Antigravity `/use`, `opencode acp`) have models immediately.
let sharedCodexEntries: DiscoveredEntry[] = []
let sharedChatGptEntries: DiscoveredEntry[] = []
let activeInProcessProviders = 0

function pushDisposer(list: Array<() => Promise<void> | void>, handle: any): void {
  if (typeof handle === "function") list.push(handle)
  else if (handle && typeof handle.dispose === "function") list.push(() => handle.dispose())
}

function entriesSignature(entries: readonly DiscoveredEntry[]): string {
  return JSON.stringify(
    entries.map((entry) => ({
      id: entry.id,
      name: entry.name,
      context: entry.context,
      output: entry.output,
      supportsImages: entry.supportsImages,
      variants: entry.variants,
      defaultVariant: entry.defaultVariant ?? "",
    })),
  )
}

/**
 * Registers `codex/*` (in-process `codex app-server --stdio`) and `chatgpt/*`
 * (in-process direct HTTPS to OpenAI Responses API) inside OpenCode without
 * starting any localhost server or opening any TCP port.
 */
export async function setupInProcessProviders(ctx: any): Promise<InProcessProvidersHandle> {
  let codexEntries: DiscoveredEntry[] =
    process.env.ATOOL_DISABLE_INPROCESS_CODEX === "1"
      ? []
      : sharedCodexEntries.length > 0
        ? [...sharedCodexEntries]
        : normalizeCodexEntries(readCachedCodexModels(process.env))
  let chatGptEntries: DiscoveredEntry[] =
    process.env.ATOOL_DISABLE_INPROCESS_CHATGPT === "1"
      ? []
      : chatGptStatus()?.connected
        ? sharedChatGptEntries.length > 0
          ? [...sharedChatGptEntries]
          : normalizeChatGptEntries(readCachedChatGptModels())
        : []
  let disposed = false
  activeInProcessProviders += 1

  const createCodexModel = (model: any) => {
    const modelID = String(model?.modelID ?? model?.id ?? "")
    const settings = model?.settings && typeof model.settings === "object" ? model.settings : {}
    const variant =
      typeof settings.reasoningEffort === "string" && settings.reasoningEffort ? settings.reasoningEffort : undefined
    return createInProcessChatLanguageModel({
      providerID: CODEX_INPROCESS_PROVIDER_ID,
      modelID,
      ...(variant ? { variant } : {}),
      entry: {
        id: `${CODEX_INPROCESS_PROVIDER_ID}/${modelID}`,
        upstreamId: modelID,
        providerId: CODEX_INPROCESS_PROVIDER_ID,
        protocol: "codex-app-server",
      },
      handler: async ({ entry, body, res, sessionId, signal }) => {
        const inputs = codexEntries.find((item) => item.id === modelID)?.inputs ?? []
        await handleCodexHarnessChat({ entry: { ...entry, inputs }, body, res, sessionId, signal })
      },
    })
  }

  const createChatGptModel = (model: any) => {
    const modelID = String(model?.modelID ?? model?.id ?? "")
    const settings = model?.settings && typeof model.settings === "object" ? model.settings : {}
    const variant =
      typeof settings.reasoningEffort === "string" && settings.reasoningEffort ? settings.reasoningEffort : undefined
    return createInProcessChatLanguageModel({
      providerID: CHATGPT_INPROCESS_PROVIDER_ID,
      modelID,
      ...(variant ? { variant } : {}),
      entry: {
        id: `${CHATGPT_INPROCESS_PROVIDER_ID}/${modelID}`,
        upstreamId: modelID,
        providerId: CHATGPT_INPROCESS_PROVIDER_ID,
        protocol: "chatgpt-responses",
      },
      handler: async ({ entry, body, res, signal }) => {
        await handleChatGptChat({ entry, body, res, signal })
      },
    })
  }

  // Only intercept providers this plugin actually registered: an explicit user provider
  // with the same id (for example their own loopback server) must keep working untouched.
  let codexActive = false
  let chatGptActive = false
  const oldAtoolGatewayProvider = (existing: any, discoveryPath: string) =>
    existing?.package === "@opencode/ai/providers/openai-compatible" &&
    /^http:\/\/(127\.0\.0\.1|localhost):\d+/i.test(String(existing?.settings?.baseURL ?? "")) &&
    existing?.discovery?.path === discoveryPath

  const disposeProviderTransform = await ctx.provider.transform((editor: any) => {
    if (codexEntries.length > 0) {
      const existing = typeof editor.get === "function" ? editor.get(CODEX_INPROCESS_PROVIDER_ID) : undefined
      // Respect an explicit user-configured provider, while replacing ATool's own older
      // localhost-gateway Codex provider (identified by its discovery path) with in-process stdio.
      if (
        !existing ||
        existing.package === CODEX_INPROCESS_PACKAGE ||
        oldAtoolGatewayProvider(existing, "/v1/codex-models")
      ) {
        editor.remove(CODEX_INPROCESS_PROVIDER_ID)
        editor.add({
          info: {
            id: CODEX_INPROCESS_PROVIDER_ID,
            name: "Codex (ChatGPT)",
            activation: "enabled",
            package: CODEX_INPROCESS_PACKAGE,
          },
          models: buildOpenCodeModels({
            providerID: CODEX_INPROCESS_PROVIDER_ID,
            pkg: CODEX_INPROCESS_PACKAGE,
            entries: codexEntries,
          }),
        })
        codexActive = true
      } else {
        codexActive = false
      }
    }
    if (chatGptEntries.length > 0) {
      const existing = typeof editor.get === "function" ? editor.get(CHATGPT_INPROCESS_PROVIDER_ID) : undefined
      if (
        !existing ||
        existing.package === CHATGPT_INPROCESS_PACKAGE ||
        oldAtoolGatewayProvider(existing, "/v1/chatgpt-models")
      ) {
        editor.remove(CHATGPT_INPROCESS_PROVIDER_ID)
        editor.add({
          info: {
            id: CHATGPT_INPROCESS_PROVIDER_ID,
            name: "ChatGPT plan",
            activation: "enabled",
            package: CHATGPT_INPROCESS_PACKAGE,
          },
          models: buildOpenCodeModels({
            providerID: CHATGPT_INPROCESS_PROVIDER_ID,
            pkg: CHATGPT_INPROCESS_PACKAGE,
            entries: chatGptEntries,
          }),
        })
        chatGptActive = true
      } else {
        chatGptActive = false
      }
    }
  })

  const disposeHooks: Array<() => Promise<void> | void> = []
  pushDisposer(disposeHooks, disposeProviderTransform)

  const registerHooks = async (providerID: string, factory: (model: any) => any, isActive: () => boolean) => {
    const d1 = await ctx.aisdk.hook(
      "sdk",
      (input: any) => {
        if (!isActive()) return
        input.sdk = {
          languageModel: (id: string) => factory({ ...(input.model as any), id, modelID: id }),
        }
      },
      { providerID },
    )
    const d2 = await ctx.aisdk.hook(
      "language",
      (input: any) => {
        if (!isActive()) return
        input.language = factory(input.model)
      },
      { providerID },
    )
    pushDisposer(disposeHooks, d1)
    pushDisposer(disposeHooks, d2)
  }

  await registerHooks(CODEX_INPROCESS_PROVIDER_ID, createCodexModel, () => codexActive)
  await registerHooks(CHATGPT_INPROCESS_PROVIDER_ID, createChatGptModel, () => chatGptActive)

  // Background discovery: refreshes the synchronously seeded cache with live
  // model metadata without slowing down OpenCode startup or opening any port.
  void (async () => {
    let changed = false
    if (process.env.ATOOL_DISABLE_INPROCESS_CODEX !== "1") {
      try {
        const models = await discoverCodexModels({ env: process.env, timeoutMs: 10_000 })
        const normalized = normalizeCodexEntries(models)
        if (!disposed && normalized.length > 0) {
          sharedCodexEntries = normalized
          if (entriesSignature(normalized) !== entriesSignature(codexEntries)) {
            codexEntries = normalized
            changed = true
          }
        }
      } catch {
        // Codex CLI not installed or not signed in — silently skip.
      }
    }
    if (process.env.ATOOL_DISABLE_INPROCESS_CHATGPT !== "1") {
      try {
        const status = chatGptStatus()
        if (status?.connected) {
          const models = await discoverChatGptModels()
          const normalized = normalizeChatGptEntries(models)
          if (!disposed && normalized.length > 0) {
            sharedChatGptEntries = normalized
            if (entriesSignature(normalized) !== entriesSignature(chatGptEntries)) {
              chatGptEntries = normalized
              changed = true
            }
          }
        } else if (sharedChatGptEntries.length > 0 || chatGptEntries.length > 0) {
          sharedChatGptEntries = []
          chatGptEntries = []
          changed = true
        }
      } catch {
        // ChatGPT plan not connected — silently skip.
      }
    }
    if (!disposed && changed) {
      console.log(
        `[antigravity] in-process providers loaded (codex=${codexEntries.length}, chatgpt=${chatGptEntries.length}, 0 ports)`,
      )
      void ctx.provider.reload().catch(() => {})
    }
  })()

  return {
    getCodexModels: () => codexEntries,
    getChatGptModels: () => chatGptEntries,
    dispose: async () => {
      if (disposed) return
      disposed = true
      activeInProcessProviders = Math.max(0, activeInProcessProviders - 1)
      if (activeInProcessProviders === 0) {
        try {
          await Promise.resolve(closeAllCodexHarnessSessions()).catch(() => {})
        } catch {}
      }
      for (const fn of disposeHooks.splice(0)) {
        try {
          await fn()
        } catch {}
      }
    },
  }
}
