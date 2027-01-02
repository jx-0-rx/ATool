#!/usr/bin/env node
// Offline smoke test for Hermes Agent / OpenClaw / Pi connectors and the
// background gateway: real gateway process, fake HOME/OpenCode/upstreams from
// harness-lab, temporary app config files. No accounts, windows or outside network.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { sseEvents, startLab } from "./harness-lab.mjs"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const GATEWAY = path.join(ROOT, "app", "scripts", "opencode-gateway.mjs")
const ATOOL_CLI = path.join(ROOT, "app", "scripts", "atool.mjs")
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "atool-agent-connectors-smoke-"))

function runScript(script, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      cwd: ROOT,
      env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    })
    let stdout = ""
    let stderr = ""
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {}
      reject(new Error(`Gateway ${args.join(" ")} timed out.\nstdout:\n${stdout}\nstderr:\n${stderr}`))
    }, 30_000)
    child.stdout.on("data", (chunk) => (stdout += chunk.toString("utf8")))
    child.stderr.on("data", (chunk) => (stderr += chunk.toString("utf8")))
    child.once("error", reject)
    child.once("close", (status) => {
      clearTimeout(timer)
      resolve({ status, stdout, stderr })
    })
  })
}

const runGateway = (args, env) => runScript(GATEWAY, args, env)
const runCli = (args, env) => runScript(ATOOL_CLI, args, env)

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function health(url, timeoutMs = 2000) {
  try {
    const response = await fetch(`${url}/health`, { signal: AbortSignal.timeout(timeoutMs) })
    return await response.json()
  } catch {
    return undefined
  }
}

const lab = await startLab()
let backgroundPid = 0
const directRequests = []
const directModels = [
  {
    id: "deepseek-v4.1-flash",
    object: "model",
    type: "chat",
    name: "DeepSeek V4.1 Flash 1214",
    modalities: { input: ["text", "image/png"], output: ["text"] },
    capabilities: { tools: { supported: true }, reasoning: { supported: true, effort: ["low", "high", "max"] } },
    limit: { context: 1000000, output: 384000 },
    cost: {
      text: {
        input: { price: 0.15, cache: { read: 0.003 } },
        output: { price: 0.6 },
      },
    },
  },
  {
    id: "claude-haiku-5-5",
    object: "model",
    type: "chat",
    name: "Claude Haiku 5.5",
    modalities: { input: ["text", "application/pdf"], output: ["text"] },
    capabilities: { tools: { supported: true }, reasoning: { supported: false } },
    limit: { context: 432000, output: 128000 },
    cost: { text: { input: { price: 0.1 }, output: { price: 0.5 } } },
  },
]
const directServer = http.createServer((req, res) => {
  directRequests.push({ method: req.method, url: req.url, headers: req.headers })
  if (req.method === "GET" && req.url === "/v1/models") {
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ object: "list", data: directModels }))
    return
  }
  res.writeHead(404, { "content-type": "application/json" })
  res.end(JSON.stringify({ error: "not found" }))
})
await new Promise((resolve) => directServer.listen(0, "127.0.0.1", resolve))
const directBase = `http://127.0.0.1:${directServer.address().port}/v1`
try {
  const hermesFile = path.join(lab.work, "hermes", "config.yaml")
  const openclawFile = path.join(lab.work, "openclaw", "openclaw.json")
  const piDir = path.join(lab.work, "pi", "agent")
  const piModels = path.join(piDir, "models.json")
  const piSettings = path.join(piDir, "settings.json")
  const piMcp = path.join(piDir, "mcp.json")
  const env = {
    ...lab.env,
    ATOOL_HERMES_CONFIG: hermesFile,
    ATOOL_OPENCLAW_CONFIG: openclawFile,
    ATOOL_PI_AGENT_DIR: piDir,
  }

  const hermesOriginal = [
    "# Hermes Agent test config",
    "model:",
    '  default: "anthropic/claude-opus-4.6"',
    '  provider: "auto"',
    '  base_url: "https://openrouter.ai/api/v1"',
    "",
    "providers:",
    "  other:",
    '    api: "http://127.0.0.1:9999/v1"',
    '    key_env: "OTHER_KEY"',
    "",
    "mcp_servers:",
    "  other-mcp:",
    '    command: "node"',
    "    args:",
    '      - "other.js"',
    "",
    "terminal:",
    "  backend: local",
    "",
  ].join("\n")
  const openclawOriginalObject = {
    models: {
      providers: {
        other: { baseUrl: "http://127.0.0.1:9999/v1", api: "openai-completions" },
      },
    },
    mcp: {
      servers: {
        "other-mcp": { command: "node", args: ["other.js"] },
      },
    },
    agents: { defaults: { model: { primary: "other/foo", fallback: "other/bar" } } },
    gateway: { port: 19001 },
  }
  // Windows OpenClaw files often use CRLF and no trailing newline; restore must keep both.
  const openclawOriginal = JSON.stringify(openclawOriginalObject, null, 2).replace(/\n/g, "\r\n")
  const piModelsOriginalObject = {
    $schema: "https://pi.dev/schemas/models.schema.json",
    providers: {
      other: { baseUrl: "http://127.0.0.1:9999/v1", api: "openai-completions", models: [{ id: "foo" }] },
    },
  }
  const piSettingsOriginalObject = { defaultProvider: "other", defaultModel: "foo", theme: "dark" }
  const piMcpOriginalObject = {
    mcpServers: {
      "other-mcp": { command: "node", args: ["other.js"], exposure: "direct", timeout: 60 },
    },
  }
  const piModelsOriginal = `${JSON.stringify(piModelsOriginalObject, null, 2)}\n`
  const piSettingsOriginal = `${JSON.stringify(piSettingsOriginalObject, null, 2)}\n`
  const piMcpOriginal = `${JSON.stringify(piMcpOriginalObject, null, 2)}\n`
  fs.mkdirSync(path.dirname(hermesFile), { recursive: true })
  fs.mkdirSync(path.dirname(openclawFile), { recursive: true })
  fs.mkdirSync(piDir, { recursive: true })
  fs.writeFileSync(hermesFile, hermesOriginal)
  fs.writeFileSync(openclawFile, openclawOriginal)
  fs.writeFileSync(piModels, piModelsOriginal)
  fs.writeFileSync(piSettings, piSettingsOriginal)
  fs.writeFileSync(piMcp, piMcpOriginal)

  const gatewayBase = `${lab.url}/v1`

  // ---- configure Hermes ----
  let result = await runGateway(["--configure-hermes", "--agent-model", "lmstudio/omni"], env)
  assert.equal(result.status, 0, `configure-hermes failed:\n${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /Hermes Agent configured/)
  assert.match(result.stdout, /default=lmstudio\/omni/)
  const hermesWritten = fs.readFileSync(hermesFile, "utf8")
  assert.match(hermesWritten, /# Hermes Agent test config/)
  assert.match(hermesWritten, /^ {2}provider: "custom:atool"$/m)
  assert.match(hermesWritten, /^ {2}default: "lmstudio\/omni"$/m)
  assert.match(hermesWritten, /^ {2}other:\n {4}api: "http:\/\/127\.0\.0\.1:9999\/v1"/m)
  assert.match(hermesWritten, /^ {2}backend: local$/m)
  assert.match(hermesWritten, /^ {2}atool:\n {4}name: "ATool"/m)
  assert.ok(hermesWritten.includes(`api: "${gatewayBase}"`), hermesWritten)
  assert.ok(hermesWritten.includes(`api_key: "${lab.token}"`), "Hermes config should hold the local gateway token")
  assert.match(hermesWritten, /"antigravity\/gemini-lab":/)
  assert.match(hermesWritten, /"codex\/gpt-lab":/)
  assert.match(hermesWritten, /supports_vision: true|supports_reasoning: true/)
  assert.ok(fs.readdirSync(path.dirname(hermesFile)).some((name) => name.startsWith("config.yaml.atool-") && name.endsWith(".bak")))
  const hermesState = JSON.parse(fs.readFileSync(lab.files.state, "utf8")).hermesProvider
  assert.equal(hermesState.model, "lmstudio/omni")
  assert.equal(hermesState.harnesses["lmstudio/omni"].owner, "host")
  assert.equal(hermesState.harnesses["lmstudio/omni"].mode, "gateway-proxy")
  assert.equal(hermesState.harnesses["lmstudio/omni"].toolsPreserved, true)
  assert.equal(hermesState.harnesses["antigravity/gemini-lab"].owner, "antigravity")
  assert.equal(hermesState.harnesses["antigravity/gemini-lab"].toolsPreserved, false)

  // The generated provider values must work against the running gateway.
  const atoolBlock = hermesWritten.slice(hermesWritten.indexOf("  atool:\n"))
  const providerBase = atoolBlock.match(/^ {4}api: "([^"]+)"/m)[1]
  const providerToken = atoolBlock.match(/^ {4}api_key: "([^"]+)"/m)[1]
  assert.equal(providerBase, gatewayBase)
  assert.equal(providerToken, lab.token)
  lab.clearReceived()
  result = await runGateway(["--configure-hermes", "--agent-model", "lmstudio/omni"], env)
  assert.equal(result.status, 0, "second configure-hermes should be idempotent")
  const hermesBackups = fs.readdirSync(path.dirname(hermesFile)).filter((name) => name.startsWith("config.yaml.atool-"))
  assert.equal(hermesBackups.length, 1, "reconfiguring must not create a second backup")

  // Chat Completions through the gateway: developer role normalized, tools and usage preserved.
  const streamResponse = await fetch(`${providerBase}/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${providerToken}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: "lmstudio/omni",
      stream: true,
      stream_options: { include_usage: true },
      messages: [
        { role: "developer", content: "You are Hermes." },
        { role: "user", content: "hello" },
      ],
      tools: [{ type: "function", function: { name: "read_file", parameters: { type: "object", properties: {} } } }],
    }),
  })
  assert.equal(streamResponse.status, 200, await streamResponse.clone().text())
  const events = sseEvents(await streamResponse.text())
  assert.ok(events.some((event) => event !== "[DONE]" && event.choices?.some((choice) => choice.delta?.content === "LAB_OK")))
  const usageChunk = events.find((event) => event !== "[DONE]" && event.usage)
  assert.equal(usageChunk?.usage?.prompt_tokens, 11, "usage chunk should reach Hermes/OpenClaw/Pi streaming")
  const chatReceived = lab.receivedBy("chat")
  assert.match(chatReceived, /"role":"system"/)
  assert.doesNotMatch(chatReceived, /"role":"developer"/)
  assert.match(chatReceived, /read_file/)

  // ---- configure OpenClaw ----
  result = await runGateway(["--configure-openclaw", "--agent-model", "lmstudio/omni"], env)
  assert.equal(result.status, 0, `configure-openclaw failed:\n${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /OpenClaw configured/)
  const openclawWritten = JSON.parse(fs.readFileSync(openclawFile, "utf8"))
  assert.equal(openclawWritten.gateway.port, 19001)
  assert.equal(openclawWritten.models.providers.other.baseUrl, "http://127.0.0.1:9999/v1")
  const openclawProvider = openclawWritten.models.providers.atool
  assert.equal(openclawProvider.baseUrl, gatewayBase)
  assert.equal(openclawProvider.api, "openai-completions")
  assert.equal(openclawProvider.apiKey, lab.token)
  assert.ok(Array.isArray(openclawProvider.models) && openclawProvider.models.length >= 7)
  const omni = openclawProvider.models.find((model) => model.id === "lmstudio/omni")
  assert.ok(omni, "OpenClaw model catalog should include lmstudio/omni")
  assert.equal(omni.input[0], "text")
  assert.ok(omni.input.includes("image"))
  assert.equal(omni.contextWindow, 200000)
  assert.equal(omni.maxTokens, 32000)
  assert.equal(omni.compat.supportsDeveloperRole, false)
  assert.equal(omni.compat.supportsUsageInStreaming, true)
  assert.equal(openclawWritten.agents.defaults.model.primary, "atool/lmstudio/omni")
  assert.equal(openclawWritten.agents.defaults.model.fallback, "other/bar")
  const openclawState = JSON.parse(fs.readFileSync(lab.files.state, "utf8")).openclawProvider
  assert.equal(openclawState.harnesses["antigravity/gemini-lab"].owner, "antigravity")
  assert.equal(openclawState.harnesses["lmstudio/omni"].owner, "host")
  assert.ok(fs.readdirSync(path.dirname(openclawFile)).some((name) => name.endsWith(".bak")))
  result = await runGateway(["--configure-openclaw", "--agent-model", "lmstudio/omni"], env)
  assert.equal(result.status, 0)
  assert.equal(
    fs.readdirSync(path.dirname(openclawFile)).filter((name) => name.startsWith("openclaw.json.atool-")).length,
    1,
    "reconfiguring OpenClaw must not create a second backup",
  )

  // ---- configure Pi ----
  result = await runGateway(["--configure-pi", "--agent-model", "lmstudio/omni"], env)
  assert.equal(result.status, 0, `configure-pi failed:\n${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /Pi configured/)
  const piModelsWritten = JSON.parse(fs.readFileSync(piModels, "utf8"))
  const piSettingsWritten = JSON.parse(fs.readFileSync(piSettings, "utf8"))
  assert.equal(piSettingsWritten.defaultProvider, "atool")
  assert.equal(piSettingsWritten.defaultModel, "lmstudio/omni")
  assert.equal(piSettingsWritten.theme, "dark")
  const piStateHarn = JSON.parse(fs.readFileSync(lab.files.state, "utf8")).piProvider
  assert.equal(piStateHarn.harnesses["antigravity/gemini-lab"].owner, "antigravity")
  assert.equal(piStateHarn.harnesses["antigravity/gemini-lab"].promptPreserved, false)
  assert.equal(piStateHarn.harnesses["lmstudio/omni"].owner, "host")
  assert.equal(piModelsWritten.providers.other.baseUrl, "http://127.0.0.1:9999/v1")
  const piProvider = piModelsWritten.providers.atool
  assert.equal(piProvider.baseUrl, gatewayBase)
  assert.equal(piProvider.api, "openai-completions")
  assert.equal(piProvider.apiKey, lab.token)
  assert.equal(piProvider.compat.supportsDeveloperRole, false)
  const piOmni = piProvider.models.find((model) => model.id === "lmstudio/omni")
  assert.ok(piOmni)
  assert.equal(piOmni.reasoning, true)
  assert.deepEqual(piOmni.input, ["text", "image"])
  assert.equal(piOmni.contextWindow, 200000)
  assert.equal(piOmni.maxTokens, 32000)
  assert.ok(fs.readdirSync(piDir).some((name) => name.startsWith("models.json.atool-")))
  assert.ok(fs.readdirSync(piDir).some((name) => name.startsWith("settings.json.atool-")))
  result = await runGateway(["--configure-pi", "--agent-model", "lmstudio/omni"], env)
  assert.equal(result.status, 0)
  assert.equal(fs.readdirSync(piDir).filter((name) => name.startsWith("models.json.atool-")).length, 1)

  // ---- invalid model fails cleanly ----
  result = await runGateway(["--configure-pi", "--agent-model", "nope/nope"], env)
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /not exposed by this (?:gateway|provider)/)

  // ---- remove and restore previous configurations ----
  result = await runGateway(["--remove-pi"], env)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(fs.readFileSync(piModels, "utf8"), piModelsOriginal)
  assert.equal(fs.readFileSync(piSettings, "utf8"), piSettingsOriginal)
  result = await runGateway(["--remove-openclaw"], env)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(fs.readFileSync(openclawFile, "utf8"), openclawOriginal)
  result = await runGateway(["--remove-hermes"], env)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(fs.readFileSync(hermesFile, "utf8"), hermesOriginal)
  result = await runGateway(["--remove-hermes"], env)
  assert.equal(result.status, 0)
  assert.match(result.stdout, /No ATool Hermes Agent configuration was recorded/)
  const stateAfterRemove = JSON.parse(fs.readFileSync(lab.files.state, "utf8"))
  assert.equal(stateAfterRemove.hermesProvider, undefined)
  assert.equal(stateAfterRemove.openclawProvider, undefined)
  assert.equal(stateAfterRemove.piProvider, undefined)

  // ---- fresh files: create, default model selection, then remove deletes files ----
  const freshHermes = path.join(lab.work, "fresh-hermes", "config.yaml")
  result = await runGateway(["--configure-hermes"], { ...env, ATOOL_HERMES_CONFIG: freshHermes })
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  const freshText = fs.readFileSync(freshHermes, "utf8")
  assert.match(freshText, /^providers:\n {2}atool:/m)
  assert.match(freshText, /^model:\n {2}provider: "custom:atool"\n {2}default: "/m)
  result = await runGateway(["--remove-hermes"], { ...env, ATOOL_HERMES_CONFIG: freshHermes })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(fs.existsSync(freshHermes), false, "a Hermes config created by ATool should be removed cleanly")

  const freshPi = path.join(lab.work, "fresh-pi")
  result = await runGateway(["--configure-pi"], { ...env, ATOOL_PI_AGENT_DIR: freshPi })
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.ok(fs.existsSync(path.join(freshPi, "models.json")))
  assert.ok(fs.existsSync(path.join(freshPi, "settings.json")))
  result = await runGateway(["--remove-pi"], { ...env, ATOOL_PI_AGENT_DIR: freshPi })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(fs.existsSync(path.join(freshPi, "models.json")), false)
  assert.equal(fs.existsSync(path.join(freshPi, "settings.json")), false)

  // ---- direct HTTPS mode (no localhost gateway): OpenCode Go/Console ----
  const directEnv = {
    ...env,
    OPENCODE_GO_BASE_URL: directBase,
    OPENCODE_GO_API_KEY: "direct-test-token",
    OPENCODE_ORG_ID: "org-direct-test",
    ATOOL_DIRECT_NO_USER_ENV: "1",
  }
  directRequests.length = 0
  result = await runGateway(["--direct-hermes", "--agent-model", "deepseek-v4.1-flash"], directEnv)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /no localhost/)
  assert.match(result.stdout, /No ATool server or port is used/)
  assert.match(result.stdout, new RegExp(`Endpoint: ${directBase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`))
  assert.match(result.stdout, /default=deepseek-v4\.1-flash/)
  assert.ok(directRequests.some((request) => request.method === "GET" && request.url === "/v1/models"))
  const directHermes = fs.readFileSync(hermesFile, "utf8")
  assert.ok(directHermes.includes(`api: "${directBase}"`))
  assert.match(directHermes, /key_env: "ATOOL_OPENCODE_GO_API_KEY"/)
  assert.equal(directHermes.includes("direct-test-token"), false, "the API key must not be written into Hermes config")
  assert.match(directHermes, /default_model: "deepseek-v4\.1-flash"/)
  assert.match(directHermes, /^ {4}extra_headers:\n {6}"x-opencode-org-id": "org-direct-test"\n {6}"x-opencode-session": "ses_atool_hermes_[a-z0-9]+"/m)
  assert.match(
    directHermes,
    /^ {6}"deepseek-v4\.1-flash":\n {8}context_length: 1000000\n {8}supports_vision: true\n {8}supports_reasoning: true\n {8}reasoning_efforts: \["low", "high", "max"\]$/m,
  )
  assert.doesNotMatch(directHermes.slice(directHermes.indexOf("  atool:\n")), /"opencode-go\//)
  let directState = JSON.parse(fs.readFileSync(lab.files.state, "utf8"))
  assert.equal(directState.hermesProvider.direct, true)
  assert.equal(directState.hermesProvider.provider, "opencode-go")
  assert.equal(directState.hermesProvider.apiKeyEnv, "ATOOL_OPENCODE_GO_API_KEY")
  assert.match(directState.hermesProvider.keyHash, /^[a-f0-9]{16}$/)
  assert.match(directState.hermesProvider.baseURL, /^http:\/\/127\.0\.0\.1:\d+\/v1$/)
  assert.equal(directState.directApiKeyEnvs.ATOOL_OPENCODE_GO_API_KEY !== undefined, true)
  const directKeyHash = directState.hermesProvider.keyHash
  result = await runGateway(["--refresh-hermes"], { ...directEnv, OPENCODE_GO_API_KEY: "direct-test-token-2" })
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /Hermes Agent: updated/)
  assert.match(result.stdout, /API key updated in user environment variable ATOOL_OPENCODE_GO_API_KEY/)
  const refreshedState = JSON.parse(fs.readFileSync(lab.files.state, "utf8"))
  assert.notEqual(refreshedState.hermesProvider.keyHash, directKeyHash)
  assert.equal(fs.readFileSync(hermesFile, "utf8"), directHermes, "only the key env changes; config stays the same")
  result = await runGateway(["--refresh-hermes"], { ...directEnv, OPENCODE_GO_API_KEY: "direct-test-token-2" })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Hermes Agent: up to date/)

  result = await runGateway(["--direct-openclaw"], directEnv)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /no localhost/)
  assert.match(result.stdout, /OpenClaw ref atool\/deepseek-v4\.1-flash/)
  const directOpenclawConfig = JSON.parse(fs.readFileSync(openclawFile, "utf8"))
  const directOpenclaw = directOpenclawConfig.models.providers.atool
  assert.equal(directOpenclaw.baseUrl, directBase)
  assert.equal(directOpenclaw.apiKey, "${ATOOL_OPENCODE_GO_API_KEY}")
  assert.equal(JSON.stringify(directOpenclawConfig).includes("direct-test-token"), false)
  assert.equal(directOpenclaw.headers["x-opencode-org-id"], "org-direct-test")
  assert.match(directOpenclaw.headers["x-opencode-session"], /^ses_atool_openclaw_/)
  assert.deepEqual(
    directOpenclaw.models.map((model) => model.id),
    ["deepseek-v4.1-flash", "claude-haiku-5-5"],
  )
  const directOmni = directOpenclaw.models.find((model) => model.id === "deepseek-v4.1-flash")
  assert.equal(directOmni.contextWindow, 1000000)
  assert.equal(directOmni.maxTokens, 384000)
  assert.equal(directOmni.reasoning, true)
  assert.deepEqual(directOmni.input, ["text", "image"])
  assert.deepEqual(directOmni.cost, { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0 })
  assert.deepEqual(directOmni.compat.supportedReasoningEfforts, ["low", "high", "max"])
  assert.equal(JSON.parse(fs.readFileSync(openclawFile, "utf8")).agents.defaults.model.primary, "atool/deepseek-v4.1-flash")

  result = await runGateway(["--refresh-openclaw"], directEnv)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /OpenClaw: up to date/)
  directModels[0].name = "DeepSeek V4.1 Flash Updated"
  result = await runGateway(["--refresh-openclaw"], directEnv)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /OpenClaw: updated/)
  assert.match(fs.readFileSync(openclawFile, "utf8"), /DeepSeek V4\.1 Flash Updated/)
  directModels[0].name = "DeepSeek V4.1 Flash 1214"

  result = await runGateway(["--direct-pi"], directEnv)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /default=deepseek-v4\.1-flash/)
  const directPi = JSON.parse(fs.readFileSync(piModels, "utf8")).providers.atool
  assert.equal(directPi.baseUrl, directBase)
  assert.equal(directPi.apiKey, "${ATOOL_OPENCODE_GO_API_KEY}")
  assert.equal(fs.readFileSync(piModels, "utf8").includes("direct-test-token"), false)
  assert.equal(directPi.headers["x-opencode-org-id"], "org-direct-test")
  assert.match(directPi.headers["x-opencode-session"], /^ses_atool_pi_/)
  assert.deepEqual(
    directPi.models.map((model) => model.id),
    ["deepseek-v4.1-flash", "claude-haiku-5-5"],
  )
  assert.deepEqual(directPi.models[0].thinkingLevelMap, {
    minimal: null,
    low: "low",
    medium: null,
    high: "high",
    xhigh: null,
    max: "max",
  })
  assert.deepEqual(JSON.parse(fs.readFileSync(piSettings, "utf8")), {
    defaultProvider: "atool",
    defaultModel: "deepseek-v4.1-flash",
    theme: "dark",
  })
  directState = JSON.parse(fs.readFileSync(lab.files.state, "utf8"))
  assert.equal(directState.piProvider.direct, true)
  assert.equal(
    directState.directAgentSessions.hermes.startsWith("ses_atool_hermes_"),
    true,
    "the direct session id should persist across reconfigure",
  )
  result = await runGateway(["--direct-hermes"], directEnv)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(
    JSON.parse(fs.readFileSync(lab.files.state, "utf8")).directAgentSessions.hermes,
    directState.directAgentSessions.hermes,
  )
  // Model metadata changes are picked up by refresh.
  directModels[0].name = "DeepSeek V4.1 Flash Updated"
  result = await runGateway(["--refresh-pi"], directEnv)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /Pi: updated/)
  assert.match(fs.readFileSync(piModels, "utf8"), /DeepSeek V4\.1 Flash Updated/)
  directModels[0].name = "DeepSeek V4.1 Flash 1214"
  for (const flag of ["--remove-pi", "--remove-openclaw", "--remove-hermes"]) {
    result = await runGateway([flag], directEnv)
    assert.equal(result.status, 0, `${flag} failed: ${result.stderr}`)
  }
  assert.equal(fs.readFileSync(hermesFile, "utf8"), hermesOriginal)
  assert.equal(fs.readFileSync(openclawFile, "utf8"), openclawOriginal)
  assert.equal(fs.readFileSync(piModels, "utf8"), piModelsOriginal)
  assert.equal(fs.readFileSync(piSettings, "utf8"), piSettingsOriginal)
  assert.equal(fs.readFileSync(piMcp, "utf8"), piMcpOriginal)
  directState = JSON.parse(fs.readFileSync(lab.files.state, "utf8"))
  assert.equal(directState.directApiKeyEnvs, undefined, "the direct key env record is cleaned on disconnect")

  // ---- hybrid mode: direct HTTPS provider + local gateway provider ----
  result = await runGateway(["--hybrid-hermes", "--agent-model", "deepseek-v4.1-flash"], directEnv)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /configured in hybrid mode/)
  const hybridHermes = fs.readFileSync(hermesFile, "utf8")
  const hDirectAt = hybridHermes.indexOf("  atool:\n")
  const hGatewayAt = hybridHermes.indexOf("  atool-gateway:\n")
  assert.ok(hDirectAt >= 0 && hGatewayAt > hDirectAt)
  const hDirectBlock = hybridHermes.slice(hDirectAt, hGatewayAt)
  const hGatewayBlock = hybridHermes.slice(hGatewayAt)
  assert.ok(hDirectBlock.includes(`api: "${directBase}"`))
  assert.match(hDirectBlock, /key_env: "ATOOL_OPENCODE_GO_API_KEY"/)
  assert.ok(hDirectBlock.includes('"deepseek-v4.1-flash":'))
  assert.equal(hDirectBlock.includes("direct-test-token"), false)
  assert.ok(hGatewayBlock.includes(`api: "${lab.url}/v1"`))
  assert.ok(hGatewayBlock.includes(`api_key: "${lab.token}"`))
  assert.ok(hGatewayBlock.includes('"lmstudio/omni":'))
  assert.match(hybridHermes, /^ {2}provider: "custom:atool"$/m)
  assert.match(hybridHermes, /^ {2}default: "deepseek-v4\.1-flash"$/m)
  let hybridState = JSON.parse(fs.readFileSync(lab.files.state, "utf8"))
  assert.equal(hybridState.hermesProvider.hybrid, true)
  assert.equal(hybridState.hermesProvider.direct, true)
  assert.deepEqual(hybridState.hermesProvider.models, ["deepseek-v4.1-flash", "claude-haiku-5-5"])
  assert.ok(hybridState.hermesProvider.gateway.models.includes("lmstudio/omni"))
  assert.equal(hybridState.hermesProvider.gateway.baseURL, `${lab.url}/v1`)

  result = await runGateway(["--hybrid-openclaw"], directEnv)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  const hybridOpenclaw = JSON.parse(fs.readFileSync(openclawFile, "utf8"))
  assert.equal(hybridOpenclaw.models.providers.atool.baseUrl, directBase)
  assert.equal(hybridOpenclaw.models.providers.atool.apiKey, "${ATOOL_OPENCODE_GO_API_KEY}")
  assert.equal(hybridOpenclaw.models.providers["atool-gateway"].baseUrl, `${lab.url}/v1`)
  assert.equal(hybridOpenclaw.models.providers["atool-gateway"].apiKey, lab.token)
  assert.ok(hybridOpenclaw.models.providers["atool-gateway"].models.some((model) => model.id === "lmstudio/omni"))
  assert.equal(hybridOpenclaw.agents.defaults.model.primary, "atool/deepseek-v4.1-flash")

  result = await runGateway(["--hybrid-pi"], directEnv)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  const hybridPiModels = JSON.parse(fs.readFileSync(piModels, "utf8"))
  assert.equal(hybridPiModels.providers.atool.baseUrl, directBase)
  assert.equal(hybridPiModels.providers.atool.apiKey, "${ATOOL_OPENCODE_GO_API_KEY}")
  assert.equal(hybridPiModels.providers["atool-gateway"].baseUrl, `${lab.url}/v1`)
  assert.equal(hybridPiModels.providers["atool-gateway"].apiKey, lab.token)
  assert.ok(hybridPiModels.providers["atool-gateway"].models.some((model) => model.id === "lmstudio/omni"))
  assert.equal(JSON.parse(fs.readFileSync(piSettings, "utf8")).defaultProvider, "atool")
  assert.equal(JSON.parse(fs.readFileSync(piSettings, "utf8")).defaultModel, "deepseek-v4.1-flash")
  hybridState = JSON.parse(fs.readFileSync(lab.files.state, "utf8"))
  assert.equal(hybridState.piProvider.hybrid, true)
  assert.ok(hybridState.piProvider.gateway.models.includes("lmstudio/omni"))
  for (const flag of ["--remove-pi", "--remove-openclaw", "--remove-hermes"]) {
    result = await runGateway([flag], directEnv)
    assert.equal(result.status, 0, `${flag} failed: ${result.stderr}`)
  }
  assert.equal(fs.readFileSync(hermesFile, "utf8"), hermesOriginal)
  assert.equal(fs.readFileSync(openclawFile, "utf8"), openclawOriginal)
  assert.equal(fs.readFileSync(piModels, "utf8"), piModelsOriginal)
  assert.equal(fs.readFileSync(piSettings, "utf8"), piSettingsOriginal)
  assert.equal(fs.readFileSync(piMcp, "utf8"), piMcpOriginal)

  // ---- generic OpenAI-compatible provider (not OpenCode Go/Console) direct mode ----
  const genericHermesFile = path.join(lab.work, "generic-direct-hermes", "config.yaml")
  const genericDirectEnv = {
    ...env,
    ATOOL_HERMES_CONFIG: genericHermesFile,
    ATOOL_DIRECT_NO_USER_ENV: "1",
  }
  result = await runGateway(["--direct-hermes", "--provider", "lmstudio", "--agent-model", "omni"], genericDirectEnv)
  assert.equal(result.status, 0, `generic direct-hermes failed:\n${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /configured directly for lmstudio/)
  assert.match(result.stdout, /ATOOL_LMSTUDIO_API_KEY/)
  const genericHermes = fs.readFileSync(genericHermesFile, "utf8")
  assert.ok(genericHermes.includes("/chat/v1"), "generic direct endpoint keeps the provider's OpenAI-compatible base URL")
  assert.match(genericHermes, /key_env: "ATOOL_LMSTUDIO_API_KEY"/)
  assert.match(genericHermes, /default_model: "omni"/)
  result = await runGateway(["--remove-hermes"], genericDirectEnv)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(fs.existsSync(genericHermesFile), false, "generic direct connector removes its fresh config on disconnect")
  const wrongGenericPi = await runGateway(["--direct-pi", "--provider", "anthropic"], {
    ...env,
    ATOOL_DIRECT_NO_USER_ENV: "1",
  })
  assert.equal(wrongGenericPi.status, 1)
  assert.match(wrongGenericPi.stderr, /cannot be used directly by Pi|local gateway/)

  // ---- generic provider + local config fallback with OpenCode service closed ----
  const fallbackConfig = path.join(lab.work, "fallback-opencode.json")
  const fallbackState = path.join(lab.work, "fallback-state.json")
  const fallbackHermes = path.join(lab.work, "fallback-hermes", "config.yaml")
  const fallbackOpenclaw = path.join(lab.work, "fallback-openclaw", "openclaw.json")
  const fallbackPiDir = path.join(lab.work, "fallback-pi")
  fs.writeFileSync(
    fallbackConfig,
    JSON.stringify(
      {
        providers: {
          acme: {
            name: "Acme Local",
            package: "@opencode/ai/providers/openai-compatible",
            env: ["ACME_API_KEY"],
            settings: { baseURL: directBase, apiKey: "{env:ACME_API_KEY}" },
            headers: { "X-Acme": "local", "X-Team-Key": "{env:ACME_TEAM_KEY}", "X-Odd": "!echo $HOME" },
            models: {
              coder: {
                modelID: "acme-coder",
                name: "Acme Coder",
                limit: { context: 100000, output: 8000 },
                capabilities: {
                  tools: true,
                  input: ["text", "image"],
                  output: ["text"],
                  reasoning: { supported: true, effort: ["low", "high"] },
                },
              },
              // Answers on another protocol, which these apps cannot use directly.
              writer: { name: "Acme Writer", package: "@opencode/ai/providers/anthropic" },
            },
          },
        },
      },
      null,
      2,
    ),
    "utf8",
  )
  const fallbackEnv = {
    ...env,
    ATOOL_HERMES_CONFIG: fallbackHermes,
    ATOOL_OPENCLAW_CONFIG: fallbackOpenclaw,
    ATOOL_PI_AGENT_DIR: fallbackPiDir,
    ATOOL_OPENCODE_SERVICE_FILE: path.join(lab.work, "missing-opencode-service.json"),
    ATOOL_OPENCODE_CONFIG: fallbackConfig,
    ATOOL_OPENCODE_GATEWAY_CATALOG: path.join(lab.work, "missing-catalog.json"),
    ATOOL_OPENCODE_GATEWAY_STATE: fallbackState,
    ATOOL_ANTIGRAVITY_CONFIG: path.join(lab.work, "fallback-antigravity.json"),
    ATOOL_DIRECT_NO_USER_ENV: "1",
    ACME_TEAM_KEY: "team-secret-value",
    ACME_API_KEY: "acme-key",
  }
  result = await runGateway(["--configure-hermes", "--agent-model", "acme/coder"], fallbackEnv)
  assert.equal(result.status, 0, `local-config gateway connect failed:\n${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /Hermes Agent configured for the ATool gateway/)
  assert.match(fs.readFileSync(fallbackHermes, "utf8"), /"acme\/coder"/)

  result = await runGateway(["--direct-hermes", "--provider", "acme"], fallbackEnv)
  assert.equal(result.status, 0, `generic direct-hermes failed:\n${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /configured directly for Acme Local \(acme\)/)
  assert.match(result.stdout, /default=acme-coder/)
  const fallbackHermesText = fs.readFileSync(fallbackHermes, "utf8")
  assert.ok(fallbackHermesText.includes(`api: "${directBase}"`))
  assert.match(fallbackHermesText, /key_env: "ATOOL_ACME_API_KEY"/)
  assert.match(fallbackHermesText, /"X-Team-Key": "\$\{ATOOL_ACME_HEADER_X_TEAM_KEY\}"/)
  assert.ok(!fallbackHermesText.includes("team-secret-value"), "a header kept in a variable is not copied as text")
  assert.match(fallbackHermesText, /default_model: "acme-coder"/)
  assert.match(fallbackHermesText, /"acme-coder":/)
  assert.doesNotMatch(fallbackHermesText.slice(fallbackHermesText.indexOf("  atool:\n")), /"acme\/coder":/)

  result = await runGateway(["--direct-openclaw", "--provider", "acme"], fallbackEnv)
  assert.equal(result.status, 0, `generic direct-openclaw failed:\n${result.stdout}\n${result.stderr}`)
  const fallbackOpenclawConfig = JSON.parse(fs.readFileSync(fallbackOpenclaw, "utf8"))
  assert.equal(fallbackOpenclawConfig.models.providers.atool.baseUrl, directBase)
  assert.equal(fallbackOpenclawConfig.models.providers.atool.apiKey, "${ATOOL_ACME_API_KEY}")
  assert.equal(fallbackOpenclawConfig.models.providers.atool.headers["X-Acme"], "local")
  assert.equal(fallbackOpenclawConfig.models.providers.atool.headers["X-Team-Key"], "${ATOOL_ACME_HEADER_X_TEAM_KEY}")
  assert.equal(fallbackOpenclawConfig.models.providers.atool.headers["X-Odd"], "!echo $HOME")
  assert.deepEqual(fallbackOpenclawConfig.models.providers.atool.models.map((model) => model.id), ["acme-coder"])
  assert.equal(fallbackOpenclawConfig.agents.defaults.model.primary, "atool/acme-coder")

  result = await runGateway(["--direct-pi", "--provider", "acme"], fallbackEnv)
  assert.equal(result.status, 0, `generic direct-pi failed:\n${result.stdout}\n${result.stderr}`)
  const fallbackPiModels = JSON.parse(fs.readFileSync(path.join(fallbackPiDir, "models.json"), "utf8"))
  assert.equal(fallbackPiModels.providers.atool.baseUrl, directBase)
  assert.equal(fallbackPiModels.providers.atool.apiKey, "${ATOOL_ACME_API_KEY}")
  assert.deepEqual(fallbackPiModels.providers.atool.models.map((model) => model.id), ["acme-coder"])
  assert.equal(fallbackPiModels.providers.atool.headers["X-Team-Key"], "${ATOOL_ACME_HEADER_X_TEAM_KEY}")
  assert.equal(fallbackPiModels.providers.atool.headers["X-Odd"], "$!echo $$HOME", "Pi must not run a header as a command")
  const headerState = JSON.parse(fs.readFileSync(fallbackState, "utf8"))
  assert.ok(headerState.directApiKeyEnvs.ATOOL_ACME_HEADER_X_TEAM_KEY, "the variable is recorded, so disconnecting removes it")
  assert.ok(!JSON.stringify(headerState).includes("team-secret-value"))

  result = await runGateway(["--hybrid-pi", "--provider", "acme"], fallbackEnv)
  assert.equal(result.status, 0, `hybrid-pi failed:\n${result.stdout}\n${result.stderr}`)
  const hybridAcme = JSON.parse(fs.readFileSync(path.join(fallbackPiDir, "models.json"), "utf8")).providers
  assert.deepEqual(hybridAcme.atool.models.map((model) => model.id), ["acme-coder"])
  const throughGateway = hybridAcme["atool-gateway"].models.map((model) => model.id)
  assert.ok(throughGateway.includes("acme/writer"), "the direct provider's other models go through the gateway")
  assert.ok(!throughGateway.includes("acme/coder"), "the direct ones are not listed twice")
  result = await runGateway(["--direct-pi", "--provider", "acme"], fallbackEnv)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(fs.readFileSync(path.join(fallbackPiDir, "settings.json"), "utf8")).defaultModel, "acme-coder")

  const fallbackStatus = await runCli(["status", "--json"], fallbackEnv)
  assert.equal(fallbackStatus.status, 0, fallbackStatus.stderr)
  const fallbackStatusJson = JSON.parse(fallbackStatus.stdout)
  for (const app of ["hermes", "openclaw", "pi"]) {
    const info = fallbackStatusJson.connectors[app]
    assert.equal(info.configured, true, `${app} status configured`)
    assert.equal(info.configPresent, true, `${app} status sees its config file`)
    assert.equal(info.mode, "direct")
    assert.equal(info.provider, "acme")
    assert.equal(info.apiKeyEnv, "ATOOL_ACME_API_KEY")
    assert.equal(info.models, 1)
    assert.deepEqual(info.harnessOwners, ["host"])
    assert.deepEqual(info.delegatedModels, [])
    assert.equal(info.harnesses["acme-coder"].owner, "host")
    assert.equal(info.harnesses["acme-coder"].mode, "direct-native")
    assert.equal(info.harnesses["acme-coder"].toolsPreserved, true)
  }
  const fallbackStatusText = await runCli(["status"], fallbackEnv)
  assert.equal(fallbackStatusText.status, 0, fallbackStatusText.stderr)
  assert.match(fallbackStatusText.stdout, /Hermes yes \(direct, 1 models\) \[harness: host \(host tools preserved\)\]/)
  assert.match(fallbackStatusText.stdout, /OpenClaw yes \(direct, 1 models\)/)
  assert.match(fallbackStatusText.stdout, /Pi yes \(direct, 1 models\)/)
  const fallbackDoctor = await runGateway(["--doctor", "--json"], fallbackEnv)
  assert.equal(fallbackDoctor.status, 0, fallbackDoctor.stderr)
  const fallbackDoctorJson = JSON.parse(fallbackDoctor.stdout)
  assert.equal(fallbackDoctorJson.agentConnectors.hermes.mode, "direct")
  assert.equal(fallbackDoctorJson.agentConnectors.hermes.provider, "acme")
  assert.deepEqual(fallbackDoctorJson.agentConnectors.hermes.harnessOwners, ["host"])
  assert.equal(fallbackDoctorJson.agentConnectors.hermes.harnesses["acme-coder"].mode, "direct-native")
  assert.equal(fallbackDoctorJson.agentConnectors.openclaw.model, "acme-coder")
  assert.equal(fallbackDoctorJson.agentConnectors.openclaw.apiKeyEnv, "ATOOL_ACME_API_KEY")
  assert.equal(fallbackDoctorJson.agentConnectors.pi.models, 1)
  assert.equal(fallbackDoctorJson.agentConnectors.pi.delegated, false)
  const fallbackDoctorText = await runGateway(["--doctor"], fallbackEnv)
  assert.equal(fallbackDoctorText.status, 0, fallbackDoctorText.stderr)
  assert.match(fallbackDoctorText.stdout, /Agent connectors:\n {2}hermes: mode=direct provider=acme model=acme-coder/)
  assert.match(fallbackDoctorText.stdout, /harnessOwners=host/)

  // CLI all-app flow: connect all --direct --delegate, refresh all, undelegate all, disconnect all.
  const cliAllState = path.join(lab.work, "cli-all-state.json")
  const cliAllEnv = {
    ...fallbackEnv,
    ATOOL_OPENCODE_GATEWAY_STATE: cliAllState,
    ATOOL_HERMES_CONFIG: path.join(lab.work, "cli-all-hermes", "config.yaml"),
    ATOOL_OPENCLAW_CONFIG: path.join(lab.work, "cli-all-openclaw", "openclaw.json"),
    ATOOL_PI_AGENT_DIR: path.join(lab.work, "cli-all-pi"),
  }
  result = await runCli(
    ["connect", "all", "--direct", "--provider", "acme", "--agent-model", "acme-coder", "--delegate"],
    cliAllEnv,
  )
  assert.equal(result.status, 0, `connect all --direct failed:\n${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /Hermes Agent configured directly for Acme Local/)
  assert.match(result.stdout, /OpenClaw configured directly for Acme Local/)
  assert.match(result.stdout, /Pi configured directly for Acme Local/)
  const cliAllStateJson = JSON.parse(fs.readFileSync(cliAllState, "utf8"))
  assert.equal(cliAllStateJson.hermesProvider.direct, true)
  assert.equal(cliAllStateJson.openclawProvider.direct, true)
  assert.equal(cliAllStateJson.piProvider.direct, true)
  assert.equal(cliAllStateJson.hermesProvider.delegated, true)
  assert.equal(cliAllStateJson.openclawProvider.delegated, true)
  assert.equal(cliAllStateJson.piProvider.delegated, true)
  assert.match(fs.readFileSync(cliAllEnv.ATOOL_HERMES_CONFIG, "utf8"), /atool-mcp\.mjs/)
  assert.equal(
    JSON.parse(fs.readFileSync(cliAllEnv.ATOOL_OPENCLAW_CONFIG, "utf8")).mcp.servers.atool.env.ATOOL_MCP_CLIENT,
    "openclaw",
  )
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(cliAllEnv.ATOOL_PI_AGENT_DIR, "mcp.json"), "utf8")).mcpServers.atool.env
      .ATOOL_MCP_CLIENT,
    "pi",
  )
  result = await runCli(["refresh", "all"], cliAllEnv)
  assert.equal(result.status, 0, `refresh all failed:\n${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /Hermes Agent: up to date/)
  assert.match(result.stdout, /OpenClaw: up to date/)
  assert.match(result.stdout, /Pi: up to date/)
  result = await runCli(["undelegate", "all"], cliAllEnv)
  assert.equal(result.status, 0, `undelegate all failed:\n${result.stdout}\n${result.stderr}`)
  assert.doesNotMatch(fs.readFileSync(cliAllEnv.ATOOL_HERMES_CONFIG, "utf8"), /atool-mcp\.mjs/)
  assert.equal(JSON.parse(fs.readFileSync(cliAllEnv.ATOOL_OPENCLAW_CONFIG, "utf8")).mcp?.servers?.atool?.command, undefined)
  const cliAllPiMcp = path.join(cliAllEnv.ATOOL_PI_AGENT_DIR, "mcp.json")
  assert.ok(
    !fs.existsSync(cliAllPiMcp) || !JSON.parse(fs.readFileSync(cliAllPiMcp, "utf8")).mcpServers?.atool,
    "undelegate all removes ATool's MCP entry from Pi (and deletes a file ATool created)",
  )
  // If the user deletes a configured file, status flags it instead of pretending it is active.
  fs.rmSync(cliAllEnv.ATOOL_OPENCLAW_CONFIG)
  const missingConfigStatus = await runCli(["status", "--json"], cliAllEnv)
  assert.equal(JSON.parse(missingConfigStatus.stdout).connectors.openclaw.configPresent, false)
  result = await runCli(["disconnect", "all"], cliAllEnv)
  assert.equal(result.status, 0, `disconnect all failed:\n${result.stdout}\n${result.stderr}`)
  assert.equal(fs.existsSync(cliAllEnv.ATOOL_HERMES_CONFIG), false)
  assert.equal(fs.existsSync(cliAllEnv.ATOOL_PI_AGENT_DIR + path.sep + "models.json"), false)
  const cliAllStateAfter = JSON.parse(fs.readFileSync(cliAllState, "utf8"))
  assert.equal(cliAllStateAfter.hermesProvider, undefined)
  assert.equal(cliAllStateAfter.openclawProvider, undefined)
  assert.equal(cliAllStateAfter.piProvider, undefined)
  for (const flag of ["--remove-hermes", "--remove-openclaw", "--remove-pi"]) {
    result = await runGateway([flag], fallbackEnv)
    assert.equal(result.status, 0, result.stderr)
  }

  // ---- tolerant config formats (OpenClaw JSONC/JSON5, Hermes flow mapping) ----
  {
    const jsoncOpenclaw = path.join(lab.work, "jsonc-openclaw", "openclaw.json")
    fs.mkdirSync(path.dirname(jsoncOpenclaw), { recursive: true })
    const originalSemantic = {
      keep: true,
      models: { providers: { other: { baseUrl: "http://127.0.0.1:9999/v1", api: "openai-completions" } } },
      agents: { defaults: { model: { primary: "other/foo" } } },
    }
    fs.writeFileSync(
      jsoncOpenclaw,
      `{
  // OpenClaw config with comments, single quotes and unquoted keys
  keep: true,
  models: {
    providers: {
      other: { baseUrl: 'http://127.0.0.1:9999/v1', api: 'openai-completions', },
    },
  },
  agents: { defaults: { model: { primary: 'other/foo' } } },
}
`,
      "utf8",
    )
    const jsoncEnv = {
      ...directEnv,
      ATOOL_OPENCLAW_CONFIG: jsoncOpenclaw,
      ATOOL_OPENCODE_GATEWAY_STATE: path.join(lab.work, "jsonc-openclaw-state.json"),
    }
    result = await runGateway(["--direct-openclaw", "--agent-model", "deepseek-v4.1-flash"], jsoncEnv)
    assert.equal(result.status, 0, `JSONC OpenClaw config failed:\n${result.stdout}\n${result.stderr}`)
    const jsoncWritten = JSON.parse(fs.readFileSync(jsoncOpenclaw, "utf8"))
    assert.equal(jsoncWritten.keep, true)
    assert.equal(jsoncWritten.models.providers.atool.baseUrl, directBase)
    assert.equal(jsoncWritten.agents.defaults.model.primary, "atool/deepseek-v4.1-flash")
    result = await runGateway(["--remove-openclaw"], jsoncEnv)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(fs.readFileSync(jsoncOpenclaw, "utf8")), originalSemantic, "JSONC config semantic content restored")

    const flowHermes = path.join(lab.work, "flow-hermes", "config.yaml")
    fs.mkdirSync(path.dirname(flowHermes), { recursive: true })
    fs.writeFileSync(
      flowHermes,
      'model: { provider: "auto", default: "old-model" }\nproviders: {}\nterminal:\n  backend: local\n',
      "utf8",
    )
    const flowEnv = {
      ...directEnv,
      ATOOL_HERMES_CONFIG: flowHermes,
      ATOOL_OPENCODE_GATEWAY_STATE: path.join(lab.work, "flow-hermes-state.json"),
    }
    result = await runGateway(["--direct-hermes", "--agent-model", "deepseek-v4.1-flash"], flowEnv)
    assert.equal(result.status, 0, `flow-map Hermes config failed:\n${result.stdout}\n${result.stderr}`)
    const flowWritten = fs.readFileSync(flowHermes, "utf8")
    assert.match(flowWritten, /^model:\n {2}provider: "custom:atool"\n {2}default: "deepseek-v4\.1-flash"$/m)
    assert.match(flowWritten, /^providers:\n {2}atool:/m)
    assert.match(flowWritten, /^ {2}backend: local$/m)
    result = await runGateway(["--remove-hermes"], flowEnv)
    assert.equal(result.status, 0, result.stderr)
    const flowRestored = fs.readFileSync(flowHermes, "utf8")
    assert.match(flowRestored, /^ {2}provider: "auto"$/m)
    assert.match(flowRestored, /^ {2}default: "old-model"$/m)
    assert.match(flowRestored, /^ {2}backend: local$/m)
    assert.doesNotMatch(flowRestored, /custom:atool/)

    // A 4-space indented Hermes config must keep that indent for generated blocks,
    // and a quoted " #" inside a flow value must not be treated as a comment.
    const indentHermes = path.join(lab.work, "indent-hermes", "config.yaml")
    fs.mkdirSync(path.dirname(indentHermes), { recursive: true })
    fs.writeFileSync(
      indentHermes,
      [
        "model:",
        '    default: "old-model"',
        '    provider: "auto #1"',
        "providers:",
        "    other:",
        '        api: "http://127.0.0.1:9999/v1"',
        "",
      ].join("\n"),
      "utf8",
    )
    const indentEnv = {
      ...directEnv,
      ATOOL_HERMES_CONFIG: indentHermes,
      ATOOL_OPENCODE_GATEWAY_STATE: path.join(lab.work, "indent-hermes-state.json"),
    }
    result = await runGateway(["--direct-hermes", "--agent-model", "deepseek-v4.1-flash"], indentEnv)
    assert.equal(result.status, 0, `4-space Hermes config failed:\n${result.stdout}\n${result.stderr}`)
    const indentWritten = fs.readFileSync(indentHermes, "utf8")
    assert.match(indentWritten, /^ {4}atool:\n {6}name: "ATool"$/m, indentWritten)
    assert.match(indentWritten, /^ {4}other:\n {8}api:/m)
    result = await runGateway(["--remove-hermes"], indentEnv)
    assert.equal(result.status, 0, result.stderr)
    const indentRestored = fs.readFileSync(indentHermes, "utf8")
    assert.doesNotMatch(indentRestored, /\n {4}atool:/)
    assert.match(indentRestored, /^ {4}other:\n {8}api:/m)
  }

  // ---- MCP delegation roots option ----
  {
    const roots = [path.join(lab.work, "mcp-root-a"), path.join(lab.work, "mcp-root-b")].join(path.delimiter)
    const rootsHermes = path.join(lab.work, "roots-hermes", "config.yaml")
    const rootsState = path.join(lab.work, "roots-state.json")
    const rootsEnv = {
      ...directEnv,
      ATOOL_HERMES_CONFIG: rootsHermes,
      ATOOL_OPENCODE_GATEWAY_STATE: rootsState,
    }
    result = await runCli(
      ["connect", "hermes", "--direct", "--delegate", "--mcp-roots", roots],
      rootsEnv,
    )
    assert.equal(result.status, 0, `--mcp-roots via CLI failed:\n${result.stdout}\n${result.stderr}`)
    const rootsText = fs.readFileSync(rootsHermes, "utf8")
    assert.ok(rootsText.includes(`"ATOOL_MCP_ROOTS": ${JSON.stringify(roots)}`), rootsText)
    result = await runCli(["disconnect", "hermes"], rootsEnv)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(fs.existsSync(rootsHermes), false)

    const rootsPiDir = path.join(lab.work, "roots-pi")
    result = await runGateway(
      ["--direct-pi", "--delegate", "--mcp-roots", roots],
      {
        ...directEnv,
        ATOOL_PI_AGENT_DIR: rootsPiDir,
        ATOOL_OPENCODE_GATEWAY_STATE: path.join(lab.work, "roots-pi-state.json"),
      },
    )
    assert.equal(result.status, 0, `--mcp-roots via gateway failed:\n${result.stdout}\n${result.stderr}`)
    const rootsPiMcp = JSON.parse(fs.readFileSync(path.join(rootsPiDir, "mcp.json"), "utf8"))
    assert.equal(rootsPiMcp.mcpServers.atool.env.ATOOL_MCP_ROOTS, roots)
    assert.equal(rootsPiMcp.mcpServers.atool.env.ATOOL_MCP_CLIENT, "pi")
  }

  // ---- delegation: ATool MCP server in Hermes, OpenClaw, Pi ----
  const mcpScript = path.join(ROOT, "app", "scripts", "atool-mcp.mjs")
  result = await runGateway(["--direct-hermes", "--agent-model", "deepseek-v4.1-flash", "--delegate"], directEnv)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /Delegation: ATool MCP server added/)
  let delegatedHermes = fs.readFileSync(hermesFile, "utf8")
  assert.ok(delegatedHermes.includes(`  atool:\n    command: ${JSON.stringify(process.execPath)}`))
  assert.ok(delegatedHermes.includes(`      - ${JSON.stringify(mcpScript)}`))
  assert.ok(delegatedHermes.includes('    env:\n      "ATOOL_MCP_CLIENT": "hermes"'))
  assert.ok(delegatedHermes.includes("  other-mcp:"))
  let delegatedState = JSON.parse(fs.readFileSync(lab.files.state, "utf8"))
  assert.equal(delegatedState.hermesProvider.delegated, true)
  assert.ok(delegatedState.hermesProvider.snapshot.mcp)
  result = await runGateway(["--undelegate-hermes"], directEnv)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /Removed ATool delegation/)
  const afterUndelegateHermes = fs.readFileSync(hermesFile, "utf8")
  assert.equal(afterUndelegateHermes.includes("atool-mcp.mjs"), false)
  assert.ok(afterUndelegateHermes.includes("  other-mcp:"))
  assert.ok(afterUndelegateHermes.includes('  atool:\n    name: "ATool"'))
  assert.equal(JSON.parse(fs.readFileSync(lab.files.state, "utf8")).hermesProvider.delegated, false)
  // --no-delegate removes the delegation MCP server while keeping the provider.
  result = await runGateway(["--direct-hermes", "--agent-model", "deepseek-v4.1-flash", "--delegate"], directEnv)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.ok(fs.readFileSync(hermesFile, "utf8").includes("atool-mcp.mjs"))
  result = await runGateway(["--direct-hermes", "--agent-model", "deepseek-v4.1-flash", "--no-delegate"], directEnv)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  const noDelegateHermes = fs.readFileSync(hermesFile, "utf8")
  assert.equal(noDelegateHermes.includes("atool-mcp.mjs"), false)
  assert.ok(noDelegateHermes.includes("  other-mcp:"))
  assert.ok(noDelegateHermes.includes('  atool:\n    name: "ATool"'))
  assert.equal(JSON.parse(fs.readFileSync(lab.files.state, "utf8")).hermesProvider.delegated, false)
  // Direct remove restores the original config when delegation is still installed.
  result = await runGateway(["--direct-hermes", "--agent-model", "deepseek-v4.1-flash", "--delegate"], directEnv)
  assert.equal(result.status, 0, result.stderr)
  result = await runGateway(["--remove-hermes"], directEnv)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(fs.readFileSync(hermesFile, "utf8"), hermesOriginal)

  result = await runGateway(["--direct-openclaw", "--delegate"], directEnv)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  const delegatedOpenclaw = JSON.parse(fs.readFileSync(openclawFile, "utf8"))
  assert.equal(delegatedOpenclaw.mcp.servers.atool.command, process.execPath)
  assert.deepEqual(delegatedOpenclaw.mcp.servers.atool.args, [mcpScript])
  assert.equal(delegatedOpenclaw.mcp.servers.atool.env.ATOOL_MCP_CLIENT, "openclaw")
  assert.equal(delegatedOpenclaw.mcp.servers.atool.timeout, 900)
  assert.ok(delegatedOpenclaw.mcp.servers["other-mcp"])
  assert.equal(JSON.parse(fs.readFileSync(lab.files.state, "utf8")).openclawProvider.delegated, true)
  result = await runGateway(["--undelegate-openclaw"], directEnv)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /Removed ATool delegation MCP server from OpenClaw/)
  const undelegatedOpenclaw = JSON.parse(fs.readFileSync(openclawFile, "utf8"))
  assert.equal(undelegatedOpenclaw.mcp.servers.atool, undefined)
  assert.ok(undelegatedOpenclaw.mcp.servers["other-mcp"])
  assert.ok(undelegatedOpenclaw.models.providers.atool)
  assert.equal(JSON.parse(fs.readFileSync(lab.files.state, "utf8")).openclawProvider.delegated, false)
  result = await runGateway(["--remove-openclaw"], directEnv)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(fs.readFileSync(openclawFile, "utf8"), openclawOriginal)

  result = await runGateway(["--direct-pi", "--delegate"], directEnv)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  const delegatedPiMcp = JSON.parse(fs.readFileSync(piMcp, "utf8"))
  assert.equal(delegatedPiMcp.mcpServers.atool.command, process.execPath)
  assert.deepEqual(delegatedPiMcp.mcpServers.atool.args, [mcpScript])
  assert.equal(delegatedPiMcp.mcpServers.atool.env.ATOOL_MCP_CLIENT, "pi")
  assert.equal(delegatedPiMcp.mcpServers.atool.exposure, "direct")
  assert.equal(delegatedPiMcp.mcpServers.atool.timeout, 900)
  assert.ok(delegatedPiMcp.mcpServers["other-mcp"])
  assert.equal(JSON.parse(fs.readFileSync(lab.files.state, "utf8")).piProvider.delegated, true)
  result = await runGateway(["--undelegate-pi"], directEnv)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.equal(fs.readFileSync(piMcp, "utf8"), piMcpOriginal)
  assert.ok(JSON.parse(fs.readFileSync(piModels, "utf8")).providers.atool)
  result = await runGateway(["--remove-pi"], directEnv)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(fs.readFileSync(piModels, "utf8"), piModelsOriginal)
  assert.equal(fs.readFileSync(piSettings, "utf8"), piSettingsOriginal)
  result = await runGateway(["--direct-pi", "--delegate"], directEnv)
  assert.equal(result.status, 0, result.stderr)
  result = await runGateway(["--remove-pi"], directEnv)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(fs.readFileSync(piMcp, "utf8"), piMcpOriginal)

  // ---- ATool delegation MCP server (stdio JSON-RPC) ----
  const fakeTools = path.join(lab.work, "fake-mcp-tools")
  fs.mkdirSync(fakeTools, { recursive: true })
  fs.copyFileSync(mcpScript, path.join(fakeTools, "atool-mcp.mjs"))
  const fakeMcpScript = path.join(fakeTools, "atool-mcp.mjs")
  fs.writeFileSync(
    path.join(fakeTools, "opencode-delegate.mjs"),
    [
      'import fs from "node:fs"',
      "const args = process.argv.slice(2)",
      'const i = args.indexOf("--prompt-file")',
      'const prompt = fs.readFileSync(args[i + 1], "utf8")',
      'const depth = args[args.indexOf("--depth") + 1]',
      'const model = args.includes("--model") ? args[args.indexOf("--model") + 1] : "none"',
      'process.stdout.write("FAKE_DELEGATE:" + prompt + ":depth=" + depth + ":model=" + model)',
      "",
    ].join("\n"),
  )
  fs.writeFileSync(
    path.join(fakeTools, "claude-code-delegate.mjs"),
    [
      'import fs from "node:fs"',
      "const args = process.argv.slice(2)",
      'const i = args.indexOf("--prompt-file")',
      'const prompt = fs.readFileSync(args[i + 1], "utf8")',
      'process.stdout.write("FAKE_CLAUDE:" + prompt + ":ARGS=" + args.filter((a) => a.startsWith("--")).join(","))',
      "",
    ].join("\n"),
  )
  const mcpMessages = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "opencode_delegate", arguments: { prompt: "hello from mcp", model: "test-model" } } },
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "opencode_delegate", arguments: {} } },
    {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "claude_code_delegate",
        arguments: {
          prompt: "check permissions",
          allowCommands: true,
          permissionMode: "auto",
          addDir: ["C:\\"],
          depth: 1,
        },
      },
    },
  ]
  const mcpResult = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fakeMcpScript], {
      env: { ...process.env, ATOOL_MCP_CLIENT: "smoke" },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    })
    const responses = []
    let buffer = ""
    let stderr = ""
    const expected = mcpMessages.filter((message) => message.id !== undefined).length
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {}
      reject(new Error(`MCP server timed out. stderr: ${stderr}`))
    }, 15_000)
    child.stderr.on("data", (chunk) => (stderr += chunk.toString("utf8")))
    child.stdout.on("data", (chunk) => {
      buffer += chunk.toString("utf8")
      let index
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        if (!line) continue
        try {
          responses.push(JSON.parse(line))
        } catch (error) {
          clearTimeout(timer)
          child.kill()
          reject(new Error(`MCP server wrote non-JSON stdout: ${line}`))
          return
        }
        if (responses.length >= expected) {
          clearTimeout(timer)
          child.kill()
          resolve({ responses, stderr })
        }
      }
    })
    child.once("error", reject)
    for (const message of mcpMessages) child.stdin.write(`${JSON.stringify(message)}\n`)
  })
  const byId = new Map(mcpResult.responses.map((response) => [response.id, response]))
  assert.equal(byId.get(1).result.serverInfo.name, "atool")
  assert.equal(byId.get(2).result.tools.length, 4)
  assert.deepEqual(
    byId.get(2).result.tools.map((tool) => tool.name).sort(),
    ["antigravity_delegate", "claude_code_delegate", "codex_delegate", "opencode_delegate"],
  )
  assert.equal(byId.get(3).result.content[0].text, "FAKE_DELEGATE:hello from mcp:depth=1:model=test-model")
  assert.equal(byId.get(4).result.isError, true)
  assert.match(byId.get(4).result.content[0].text, /prompt is required/)
  for (const tool of byId.get(2).result.tools) {
    const props = tool.inputSchema.properties || {}
    for (const forbidden of ["allowCommands", "depth", "addDir", "profile", "agent"]) {
      assert.equal(forbidden in props, false, `${tool.name} must not expose ${forbidden}`)
    }
  }
  const claudeTool = byId.get(2).result.tools.find((tool) => tool.name === "claude_code_delegate")
  assert.deepEqual(claudeTool.inputSchema.properties.permissionMode.enum, ["acceptEdits", "plan", "default"])
  const codexTool = byId.get(2).result.tools.find((tool) => tool.name === "codex_delegate")
  assert.deepEqual(codexTool.inputSchema.properties.sandbox.enum, ["read-only", "workspace-write"])
  const antigravityTool = byId.get(2).result.tools.find((tool) => tool.name === "antigravity_delegate")
  assert.deepEqual(antigravityTool.inputSchema.properties.mode.enum, ["accept-edits", "plan"])
  const claudeCall = byId.get(5).result.content[0].text
  assert.match(claudeCall, /^FAKE_CLAUDE:check permissions:ARGS=/)
  assert.doesNotMatch(claudeCall, /--allow-commands/)
  assert.doesNotMatch(claudeCall, /--add-dir/)
  assert.doesNotMatch(claudeCall, /--permission-mode/)
  assert.match(claudeCall, /--depth/)
  // The model cannot reset delegation depth to loop around the 4-hop cap.
  const depthResult = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fakeMcpScript], {
      env: { ...process.env, ATOOL_DELEGATION_DEPTH: "4" },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    })
    const responses = []
    let buffer = ""
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {}
      reject(new Error("depth-limit MCP test timed out"))
    }, 15_000)
    child.stdout.on("data", (chunk) => {
      buffer += chunk.toString("utf8")
      let index
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        if (!line) continue
        responses.push(JSON.parse(line))
        if (responses.length >= 2) {
          clearTimeout(timer)
          child.kill()
          resolve(responses)
        }
      }
    })
    child.once("error", reject)
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })}\n`,
    )
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "opencode_delegate", arguments: { prompt: "loop", depth: 1 } } })}\n`,
    )
  })
  const depthCall = depthResult.find((response) => response.id === 2)
  assert.equal(depthCall.result.isError, true)
  assert.match(depthCall.result.content[0].text, /depth limit reached/i)
  // workdir cannot escape the MCP server's working directory unless ATOOL_MCP_ROOTS allows it.
  const junctionPath = path.join(lab.work, "escape-junction")
  fs.symlinkSync(path.dirname(lab.work), junctionPath, "junction")
  const workdirResult = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fakeMcpScript], {
      cwd: lab.work,
      env: { ...process.env, ATOOL_MCP_ROOTS: lab.work },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    })
    const responses = []
    let buffer = ""
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {}
      reject(new Error("workdir MCP test timed out"))
    }, 15_000)
    child.stdout.on("data", (chunk) => {
      buffer += chunk.toString("utf8")
      let index
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        if (!line) continue
        responses.push(JSON.parse(line))
        if (responses.length >= 4) {
          clearTimeout(timer)
          child.kill()
          resolve(responses)
        }
      }
    })
    child.once("error", reject)
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })}\n`)
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "opencode_delegate", arguments: { prompt: "escape", workdir: path.dirname(lab.work) } } })}\n`,
    )
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "opencode_delegate", arguments: { prompt: "stay", workdir: lab.work } } })}\n`,
    )
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "opencode_delegate", arguments: { prompt: "junction", workdir: junctionPath } } })}\n`,
    )
  })
  assert.match(workdirResult.find((response) => response.id === 2).result.content[0].text, /allowed folders/)
  assert.equal(workdirResult.find((response) => response.id === 2).result.isError, true)
  assert.equal(workdirResult.find((response) => response.id === 3).result.isError, undefined)
  assert.match(workdirResult.find((response) => response.id === 4).result.content[0].text, /allowed folders/)
  assert.equal(workdirResult.find((response) => response.id === 4).result.isError, true)

  // Omitting workdir while the server cwd is outside ATOOL_MCP_ROOTS is also refused.
  const omittedWorkdirResult = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fakeMcpScript], {
      cwd: path.dirname(lab.work),
      env: { ...process.env, ATOOL_MCP_ROOTS: lab.work },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    })
    const responses = []
    let buffer = ""
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {}
      reject(new Error("omitted-workdir MCP test timed out"))
    }, 15_000)
    child.stdout.on("data", (chunk) => {
      buffer += chunk.toString("utf8")
      let index
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        if (!line) continue
        responses.push(JSON.parse(line))
        if (responses.length >= 2) {
          clearTimeout(timer)
          child.kill()
          resolve(responses)
        }
      }
    })
    child.once("error", reject)
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })}\n`)
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "opencode_delegate", arguments: { prompt: "no workdir" } } })}\n`,
    )
  })
  assert.match(omittedWorkdirResult.find((response) => response.id === 2).result.content[0].text, /allowed folders/)

  // ---- background gateway start / status / stop ----
  const bgState = path.join(lab.work, "bg-state", "gateway.json")
  const bgToken = "bg-test-token"
  const bgPort = await freePort()
  fs.mkdirSync(path.dirname(bgState), { recursive: true })
  fs.writeFileSync(bgState, JSON.stringify({ token: bgToken, port: bgPort, host: "127.0.0.1" }))
  const bgEnv = { ...env, ATOOL_OPENCODE_GATEWAY_STATE: bgState }
  result = await runGateway(["--serve-background"], bgEnv)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /running in the background/)
  const bgUrl = `http://127.0.0.1:${bgPort}`
  const bgStateWritten = JSON.parse(fs.readFileSync(bgState, "utf8"))
  backgroundPid = Number(bgStateWritten.backgroundPid)
  assert.ok(backgroundPid > 0)
  assert.equal((await health(bgUrl))?.service, "atool-opencode-gateway")
  const bgLog = bgStateWritten.backgroundLog
  assert.ok(bgLog && fs.existsSync(bgLog))
  assert.doesNotMatch(fs.readFileSync(bgLog, "utf8"), new RegExp(bgToken), "background log must not contain the gateway token")
  result = await runGateway(["--background-status"], bgEnv)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /running on/)
  result = await runGateway(["--serve-background"], bgEnv)
  assert.equal(result.status, 0)
  assert.match(result.stdout, /already running/)
  result = await runGateway(["--stop-background"], bgEnv)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /stopped/)
  backgroundPid = 0
  await sleep(300)
  assert.equal(await health(bgUrl, 500), undefined)
  result = await runGateway(["--background-status"], bgEnv)
  assert.notEqual(result.status, 0)
  assert.match(result.stdout, /not running/)

  // ---- atool CLI connect / disconnect / gateway status mapping ----
  const cliHermes = path.join(lab.work, "cli-hermes", "config.yaml")
  const cliEnv = { ...env, ATOOL_HERMES_CONFIG: cliHermes }
  result = await runCli(["connect", "hermes", "--no-start", "--agent-model", "lmstudio/omni"], cliEnv)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /Gateway not started \(--no-start\)/)
  assert.match(fs.readFileSync(cliHermes, "utf8"), /provider: "custom:atool"/)
  result = await runCli(["gateway", "status"], cliEnv)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /ATool gateway is running on/)
  result = await runCli(["disconnect", "hermes"], cliEnv)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.equal(fs.existsSync(cliHermes), false)
  const cliDirectHermes = path.join(lab.work, "cli-direct-hermes", "config.yaml")
  result = await runCli(["connect", "hermes", "--direct", "--agent-model", "deepseek-v4.1-flash"], {
    ...directEnv,
    ATOOL_HERMES_CONFIG: cliDirectHermes,
  })
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /no localhost/)
  const cliDirectHermesText = fs.readFileSync(cliDirectHermes, "utf8")
  assert.match(cliDirectHermesText, new RegExp(`api: "${directBase}"`))
  assert.match(cliDirectHermesText, /key_env: "ATOOL_OPENCODE_GO_API_KEY"/)
  result = await runCli(["refresh", "hermes"], { ...directEnv, ATOOL_HERMES_CONFIG: cliDirectHermes })
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /Hermes Agent: up to date/)
  result = await runCli(["disconnect", "hermes"], { ...directEnv, ATOOL_HERMES_CONFIG: cliDirectHermes })
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.equal(fs.existsSync(cliDirectHermes), false)

  const cliOpenclaw = path.join(lab.work, "cli-openclaw", "openclaw.json")
  const cliHybridEnv = { ...directEnv, ATOOL_OPENCLAW_CONFIG: cliOpenclaw }
  result = await runCli(
    ["connect", "openclaw", "--hybrid", "--no-start", "--agent-model", "deepseek-v4.1-flash"],
    cliHybridEnv,
  )
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /configured in hybrid mode/)
  const cliHybridConfig = JSON.parse(fs.readFileSync(cliOpenclaw, "utf8"))
  assert.ok(cliHybridConfig.models.providers.atool)
  assert.ok(cliHybridConfig.models.providers["atool-gateway"])
  result = await runCli(["disconnect", "openclaw"], cliHybridEnv)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.equal(fs.existsSync(cliOpenclaw), false)

  const cliDelegateHermes = path.join(lab.work, "cli-delegate-hermes", "config.yaml")
  const cliDelegateEnv = { ...directEnv, ATOOL_HERMES_CONFIG: cliDelegateHermes }
  result = await runCli(["connect", "hermes", "--direct", "--delegate"], cliDelegateEnv)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(fs.readFileSync(cliDelegateHermes, "utf8"), /atool-mcp\.mjs/)
  result = await runCli(["undelegate", "hermes"], cliDelegateEnv)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.doesNotMatch(fs.readFileSync(cliDelegateHermes, "utf8"), /atool-mcp\.mjs/)
  result = await runCli(["disconnect", "hermes"], cliDelegateEnv)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.equal(fs.existsSync(cliDelegateHermes), false)

  console.log("OK agent connectors")
} finally {
  if (backgroundPid) {
    try {
      process.kill(backgroundPid)
    } catch {}
  }
  await lab.stop()
  await new Promise((resolve) => directServer.close(resolve))
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      fs.rmSync(WORK, { recursive: true, force: true })
      break
    } catch {
      await sleep(200)
    }
  }
}
