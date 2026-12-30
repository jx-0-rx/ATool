#!/usr/bin/env node
// Offline test: OpenCode must keep Google's Antigravity models, conversations
// and quota while the Antigravity app uses ATool's OpenCode gateway, and must
// follow later changes without a restart. Uses a fake `agy` that, like the real
// one, reads config.json from its Gemini directory on startup.
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const work = fs.mkdtempSync(path.join(os.tmpdir(), "atool-antigravity-models-smoke-"))
const home = path.join(work, "home")
const gemini = path.join(home, ".gemini")
const configFile = path.join(gemini, "config", "config.json")
const stateFile = path.join(work, "gateway-state.json")
const googleDir = path.join(work, "google")
const fakeAgy = path.join(work, "fake-agy.mjs")
const startsFile = path.join(work, "starts.log")

for (const key of Object.keys(process.env)) if (key.startsWith("AGY_LLM_GATEWAY_")) delete process.env[key]
Object.assign(process.env, {
  HOME: home,
  USERPROFILE: home,
  ATOOL_ANTIGRAVITY_CONFIG: configFile,
  ATOOL_OPENCODE_GATEWAY_STATE: stateFile,
  ATOOL_ANTIGRAVITY_GOOGLE_DIR: googleDir,
  ANTIGRAVITY_MODEL_CATALOG_FILE: path.join(work, "catalog.json"),
  ANTIGRAVITY_PROVIDER_STATS_FILE: path.join(work, "stats.json"),
  FAKE_AGY_DEFAULT_DIR: gemini,
  FAKE_AGY_STARTS: startsFile,
})
fs.mkdirSync(path.join(gemini, "config", "plugins", "mine"), { recursive: true })
fs.mkdirSync(path.join(gemini, "antigravity-cli", "conversations"), { recursive: true })
fs.writeFileSync(path.join(gemini, "antigravity-cli", "settings.json"), '{"permissions":{"deny":["x"]}}')
fs.writeFileSync(path.join(gemini, "oauth_creds.json"), "secret")

fs.writeFileSync(
  fakeAgy,
  `import fs from "node:fs"
import path from "node:path"
import readline from "node:readline"
const args = process.argv.slice(2)
const at = args.indexOf("--gemini_dir")
const dir = at >= 0 ? args[at + 1] : process.env.FAKE_AGY_DEFAULT_DIR
const config = JSON.parse(fs.readFileSync(path.join(dir, "config", "config.json"), "utf8"))
const gateway = config.gateway?.enabled === true
if (args.includes("usage")) {
  if (gateway) { console.error("Error: usage is not available with an Enterprise LLM Gateway"); process.exit(2) }
  console.log(JSON.stringify({ command: { data: { groups: [{ name: "Gemini Models", buckets: [{ id: "weekly", remaining_fraction: 0.6 }] }] } } }))
  process.exit(0)
}
fs.appendFileSync(process.env.FAKE_AGY_STARTS, (gateway ? "gateway" : "google") + "\\n")
const ids = gateway ? config.models.list.map((m) => m.modelId) : ["gemini-4-neon", "claude-opus-5-5"]
const conversations = path.join(dir, "antigravity-cli", "conversations")
const session = (sessionId) => ({ sessionId, configOptions: [{ id: "model", type: "select", currentValue: ids[0], options: ids.map((value) => ({ value, name: value })) }] })
let count = 0
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) return
  const reply = (result) => console.log(JSON.stringify({ jsonrpc: "2.0", id, result }))
  const fail = (message) => console.log(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message } }))
  if (method === "initialize") return reply({ protocolVersion: 1, agentCapabilities: {}, authMethods: [{ id: "oauth-personal" }] })
  if (method === "authenticate") return reply({ _meta: { antigravity: { tier: { name: "Test" } } } })
  if (method === "session/new") {
    const sessionId = "conv-" + process.pid + "-" + ++count
    fs.writeFileSync(path.join(conversations, sessionId), "")
    return reply(session(sessionId))
  }
  if (method === "session/resume" || method === "session/load") {
    return fs.existsSync(path.join(conversations, params.sessionId)) ? reply(session(params.sessionId)) : fail("unknown session")
  }
  if (method === "session/set_config_option") return ids.includes(params.value) || params.configId !== "model" ? reply({}) : fail("unknown model " + params.value)
  if (method === "session/prompt") {
    console.log(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: params.sessionId } } } }))
    return reply({ stopReason: "end_turn" })
  }
  reply({})
})
`,
)

const writeConfig = (extra = {}) =>
  fs.writeFileSync(configFile, JSON.stringify({ userSettings: { keep: true }, ...extra }, null, 2))
const gatewayConfig = (url, ids, apiKey = "gateway-key") => ({
  gateway: { enabled: true, url, apiKey, wireProtocol: "openai" },
  models: { defaultModelId: ids[0], list: ids.map((modelId) => ({ modelId, displayName: modelId })) },
})
const openCode = gatewayConfig("https://opencode.ai/inference/go/openai", ["glm-5.4", "kimi-k3"])
const company = gatewayConfig("https://llm.example.com/v1", ["company-model"])
const google = ["claude-opus-5-5", "gemini-4-neon"]

const { AntigravityBridge } = await import("../../app/src/bridge.ts")
const { runAgyUsage } = await import("../../app/src/usage.ts")
const { buildAgyEnv } = await import("../../app/src/acp.ts")
const { chosenVariant } = await import("../../app/src/model-meta.ts")
const { googleGeminiDir, withoutAtoolGatewayEnv } = await import("../../app/scripts/agy-google-dir.mjs")

const storage = new Map()
let changes = 0
const bridge = new AntigravityBridge({
  ctx: {
    location: { directory: work },
    storage: { get: async (key) => storage.get(key), set: async (key, value) => void storage.set(key, value) },
  },
  options: { command: process.execPath, launcherArgs: [fakeAgy] },
  onCatalogChanged: () => changes++,
  isDirectEnabled: () => false,
})
const ids = () => bridge.getModels().map((model) => model.id).sort()
const storedIds = () => [...storage].find(([key]) => key.includes(":catalog:"))[1].models.map((model) => model.id).sort()
const ask = async () => {
  const model = bridge.createLanguageModel("gemini-4-neon")
  const result = await model.doGenerate({
    prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    headers: { "x-antigravity-session-id": "ses_test" },
  })
  return result.content.map((part) => part.text).join("")
}
const until = async (check, label) => {
  const end = Date.now() + 20_000
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out: ${label}; models=${ids()}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

try {
  // No reasoning level chosen: `default` must never reach Google as a level.
  assert.deepEqual(["default", "Default", undefined, "high"].map(chosenVariant), ["", "", "", "high"])

  writeConfig()
  assert.equal(googleGeminiDir(), undefined, "Google sign-in uses agy's normal directory")
  await bridge.refreshCatalog()
  assert.deepEqual(ids(), google)
  const conversation = await ask()
  assert.match(conversation, /^conv-/)

  // ATool's OpenCode gateway: OpenCode stays on Google.
  writeConfig(openCode)
  const before = fs.readFileSync(configFile, "utf8")
  await bridge.refreshCatalog()
  assert.deepEqual(ids(), google, "gateway models must not appear as Antigravity models")
  assert.deepEqual(storedIds(), google, "gateway models must not be cached")
  assert.equal(await ask(), conversation, "the conversation continues after the mode change")
  assert.ok(!fs.readFileSync(startsFile, "utf8").includes("gateway"), "no agy process may start on the gateway")
  assert.equal(fs.readFileSync(configFile, "utf8"), before, "the app's config.json is untouched")

  const linkedConfig = JSON.parse(fs.readFileSync(path.join(googleDir, "config", "config.json"), "utf8"))
  assert.deepEqual(linkedConfig, { userSettings: { keep: true } }, "only gateway and models are removed")
  assert.ok(fs.existsSync(path.join(googleDir, "config", "plugins", "mine")), "plugins are shared")
  assert.ok(fs.existsSync(path.join(googleDir, "antigravity-cli", "settings.json")), "permissions are shared")
  assert.ok(!fs.existsSync(path.join(googleDir, "oauth_creds.json")), "credentials are not copied")

  // Quota works in gateway mode. The usage reader runs a binary without
  // launcher arguments, so it needs an executable wrapper.
  if (process.platform !== "win32") {
    const wrapper = path.join(work, "agy")
    fs.writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${fakeAgy}" "$@"\n`, { mode: 0o755 })
    const groups = await runAgyUsage(wrapper, { env: process.env, forceRefresh: true })
    assert.ok(groups.length > 0, "quota is available in gateway mode")
  }

  // An inherited OpenCode session environment must not reach agy either.
  const cleaned = buildAgyEnv({ AGY_LLM_GATEWAY_URL: "https://opencode.ai/x", AGY_LLM_GATEWAY_API_KEY: "k", KEEP: "1" })
  assert.deepEqual(cleaned, { KEEP: "1" })
  // WSL's variables make agy for Windows miss the saved Google session.
  const fromWsl = { WSL_DISTRO_NAME: "Ubuntu", WSL_INTEROP: "/run/x", WSLENV: "A", KEEP: "1" }
  assert.deepEqual(withoutAtoolGatewayEnv(fromWsl, "win32"), { WSLENV: "A", KEEP: "1" })
  assert.deepEqual(withoutAtoolGatewayEnv(fromWsl, "linux"), fromWsl)
  const own = { AGY_LLM_GATEWAY_URL: "https://llm.example.com/v1", AGY_LLM_GATEWAY_API_KEY: "k" }
  assert.deepEqual(buildAgyEnv(own), own, "a gateway ATool did not set is respected")

  // A gateway ATool did not configure is respected, and changes are followed
  // without reloading the plugin.
  const seen = changes
  writeConfig(company)
  await until(() => ids().join() === "company-model", "follow another gateway")
  assert.ok(changes > seen, "OpenCode is told to reload the models")
  writeConfig()
  await until(() => ids().join() === google.join(), "return to Google")

  // AcpGatewayRuntime (used by Codex app, Claude Code and gateway) must respawn
  // `agy acp` with `--gemini_dir` if Antigravity switches to ATool's gateway while alive.
  const { AcpGatewayRuntime, runAcpTurn } = await import("../../app/scripts/antigravity-harness.mjs")
  const harnessRt = new AcpGatewayRuntime({
    ...process.env,
    ATOOL_ANTIGRAVITY_ACP_BIN: process.execPath,
    ATOOL_ANTIGRAVITY_ACP_LAUNCHER_ARGS: JSON.stringify([fakeAgy]),
  })
  try {
    writeConfig()
    let seen1 = ""
    await runAcpTurn(harnessRt, {
      entry: { id: "antigravity/gemini-4-neon", upstreamId: "gemini-4-neon" },
      cwd: work,
      sessionKey: "switch-1",
      mode: "accept-edits",
      messages: [{ role: "user", content: "hi" }],
      onUpdate: (u) => { if (u?.content?.text) seen1 += u.content.text },
    })
    assert.ok(seen1.length > 0, "AcpGatewayRuntime answers in Google mode")
    writeConfig(openCode)
    let seen2 = ""
    await runAcpTurn(harnessRt, {
      entry: { id: "antigravity/gemini-4-neon", upstreamId: "gemini-4-neon" },
      cwd: work,
      sessionKey: "switch-2",
      mode: "accept-edits",
      messages: [{ role: "user", content: "hi again" }],
      onUpdate: (u) => { if (u?.content?.text) seen2 += u.content.text },
    })
    assert.ok(seen2.length > 0, "AcpGatewayRuntime respawns with --gemini_dir and stays on Google")
    assert.equal(harnessRt.configSignature, googleDir)
    writeConfig()
  } finally {
    harnessRt.dispose()
  }

  // Removing the links must never remove the user's data.
  fs.rmSync(googleDir, { recursive: true, force: true })
  assert.ok(fs.existsSync(path.join(gemini, "antigravity-cli", "settings.json")))
  assert.ok(fs.existsSync(path.join(gemini, "config", "plugins", "mine")))
  console.log("OK Antigravity models stay on Google and follow mode changes")
} finally {
  await bridge.dispose()
  // Process-tree kills are asynchronous on Windows; give child processes a
  // moment to release the temporary home before deleting it.
  await new Promise((resolve) => setTimeout(resolve, 750))
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
}
