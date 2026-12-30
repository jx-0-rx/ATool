// OpenCode's models for another app's conversations, through the official `opencode acp`.
//
// OpenCode runs the whole turn with its own prompt and tools, so every provider and its
// free models work and nothing listens on a port. The calling app keeps the last word on
// permissions: unless it allows everything, OpenCode has to ask before it acts.

import path from "node:path"
import { AcpGatewayRuntime, handleAcpChat, runAcpTurn } from "./antigravity-harness.mjs"
import { withOpenCode } from "./antigravity-use.mjs"
import { resolveOpenCodeBinary } from "./atool-apps.mjs"
import { callerDirectory } from "./opencode-harness.mjs"
import { homeDir, sleep } from "./conversations/common.mjs"
import { openCodeRequest } from "./conversations/readers.mjs"
import { spawnPortable } from "./windows-shim.mjs"

// Actions that cannot change anything.
const HARMLESS = [
  "read",
  "glob",
  "grep",
  "list",
  "question",
  "skill",
  "todowrite",
  "websearch",
  "execute",
  "opencode_list_mcp_resources",
  "opencode_read_mcp_resource",
]

/** The agent's own rules, where everything it allowed has to be asked. What it denies stays denied. */
export function askingRules(rules) {
  const asking = [{ action: "*", resource: "*", effect: "ask" }, ...HARMLESS.map((action) => ({ action, resource: "*", effect: "allow" }))]
  const strict = (Array.isArray(rules) ? rules : []).flatMap((rule) => {
    if (rule.effect !== "allow" || HARMLESS.includes(rule.action)) return [rule]
    if (rule.action === "*" && rule.resource === "*") return asking
    return [{ ...rule, effect: "ask" }]
  })
  return strict[0]?.action === "*" && strict[0].resource === "*" ? strict : [...asking, ...strict]
}

/** OpenCode answers before it has finished loading a folder, first with nothing at all. */
async function loadedList(kind, directory) {
  let previous = 0
  for (let tries = 0; ; tries += 1) {
    const items = (await openCodeRequest("GET", `/api/${kind}?location[directory]=${encodeURIComponent(directory)}`))?.data || []
    if ((items.length > 0 && items.length === previous) || tries >= 20) return items
    previous = items.length
    await sleep(300)
  }
}

// Subagents work in the background and answer after the turn, when nobody here is listening.
const NO_SUBAGENTS = { action: "subagent", resource: "*", effect: "deny" }

const OPENCODE_AGENT = {
  name: "opencode acp",
  needsLogin: false,
  start(cwd, env) {
    const binary = resolveOpenCodeBinary(env)
    if (!binary) throw new Error("OpenCode is not installed on this computer.")
    return spawnPortable(binary, ["acp"], { cwd, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] })
  },
  notFound: () => "OpenCode is not installed on this computer.",
  async prepare(runtime, session, { mode, fullAccess, cwd }) {
    const option = session.configOptions.find((item) => item?.id === "mode")
    session.defaultAgent ??= option?.currentValue || "build"
    const agent = mode === "plan" ? "plan" : session.defaultAgent
    if ((session.lastMode || session.defaultAgent) !== agent) {
      await runtime.request("session/set_config_option", { sessionId: session.acpSessionId, configId: "mode", value: agent }, { timeoutMs: 10_000 })
    }
    session.lastMode = agent
    const access = `${agent}:${fullAccess}`
    if (session.access === access) return
    await withOpenCode(() => openCodeRequest("GET", "/api/provider"))
    let permissions = []
    if (!fullAccess) {
      const found = (await loadedList("agent", cwd)).find((item) => item.id === agent)
      if (!found) throw new Error(`OpenCode has no "${agent}" agent, so its permissions cannot be limited.`)
      permissions = askingRules(found.permissions)
    }
    // Without these rules OpenCode could act without asking, so a failure must end the turn.
    await openCodeRequest("PATCH", `/api/session/${encodeURIComponent(session.acpSessionId)}`, { permissions: [...permissions, NO_SUBAGENTS] })
    session.access = access
  },
}

let runtime

export function runOpenCodeTurn(turn) {
  runtime ??= new AcpGatewayRuntime(process.env, OPENCODE_AGENT)
  return runAcpTurn(runtime, turn)
}

export function disposeOpenCodeAcpRuntime() {
  runtime?.dispose()
  runtime = undefined
}

/**
 * OpenAI Chat Completions handler for `--opencode-acp`: serves OpenCode session
 * models through official `opencode acp` (delegated harness, no ATool plugin).
 */
export async function handleOpenCodeAcpChat({ entry, body, res, sessionId, signal, debug, env = process.env }) {
  return handleAcpChat({
    entry,
    body,
    res,
    sessionId,
    signal,
    debug,
    env,
    runTurn: runOpenCodeTurn,
    modeFor: (item) => (item?.acpMode === "plan" ? "plan" : "build"),
    cwdFor: (messages) => {
      const configured = env.ATOOL_OPENCODE_GATEWAY_WORKDIR?.trim()
      if (configured && path.isAbsolute(configured)) return configured
      return callerDirectory(messages) || path.resolve(process.cwd())
    },
    label: "opencode-acp",
  })
}

// These are already in the app that asks, or run in agy.
const ELSEWHERE = /^(antigravity.*|codex|chatgpt)$/

/** Every chat model of OpenCode's providers, in the shape of `discoverAntigravityModels()`. */
export async function listOpenCodeModels(elsewhere = ELSEWHERE) {
  const [models, providers] = await Promise.all([loadedList("model", homeDir()), loadedList("provider", homeDir())])
  const names = new Map(providers.map((provider) => [provider.id, provider.name || provider.id]))
  return models
    .filter((model) => model.enabled !== false && (!model.type || model.type === "chat") && !elsewhere.test(model.providerID))
    .map((model) => {
      const variants = (model.variants || []).map((variant) => String(variant.id))
      return {
        id: `${model.providerID}/${model.id}`,
        upstreamId: `${model.providerID}/${model.id}`,
        name: model.name || model.id,
        group: names.get(model.providerID) || model.providerID,
        runner: "OpenCode",
        context: Number(model.limit?.context) || 0,
        supportsImages: Boolean(model.capabilities?.input?.includes("image")),
        variants,
        defaultVariant: ["medium", "high"].find((id) => variants.includes(id)) || variants[0] || "",
      }
    })
    // One provider after another; each keeps OpenCode's own order.
    .sort((a, b) => a.group.localeCompare(b.group))
}
