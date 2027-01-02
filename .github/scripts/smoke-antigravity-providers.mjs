// Every OpenCode provider in Antigravity: which route each one takes, choosing models,
// and the gateway that ATool's plugin opens and closes together with Antigravity.
// Isolated: a fake HOME, a fake OpenCode service and no accounts or outside network.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { callerDirectory } from "../../app/scripts/opencode-harness.mjs"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const script = path.join(root, "app", "scripts", "opencode-gateway.mjs")
const work = fs.mkdtempSync(path.join(os.tmpdir(), "atool-providers-"))
const project = path.join(work, "my project")
fs.mkdirSync(project)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const json = (res, status, value) => {
  res.writeHead(status, { "content-type": "application/json" })
  res.end(JSON.stringify(value))
}

// ---------------------------------------------------------------- fake OpenCode

const compatible = "@opencode/ai/providers/openai-compatible"
const providers = [
  { id: "plain", package: compatible, settings: { baseURL: "BASE/plain/v1", apiKey: "k" } },
  { id: "amazon-bedrock", package: "@opencode/ai/providers/bedrock" },
  { id: "google-vertex", package: "@opencode/ai/providers/google-vertex" },
  { id: "github-copilot", package: "@opencode/ai/providers/copilot" },
  { id: "cohere", package: "aisdk:@ai-sdk/cohere" },
  { id: "openai", package: "@opencode/ai/providers/openai", settings: { baseURL: "BASE/openai/v1" }, integrationID: "openai" },
  { id: "nobase", package: compatible },
  { id: "antigravity", package: "aisdk:antigravity-local" },
]
const sessions = new Map()
const listeners = new Set()
const connected = []
let extraModels = 0
let pluginLoadsAfter = 0
let answer = "finish"
let base = ""

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1")
  let raw = ""
  for await (const chunk of req) raw += chunk
  const body = raw ? JSON.parse(raw) : undefined
  const parts = url.pathname.split("/").filter(Boolean)
  if (url.pathname === "/plain/v1/chat/completions") {
    return json(res, 429, { error: { type: "GoUsageLimitError", message: "Usage limit reached (weekly)" } })
  }
  if (url.pathname === "/api/provider") {
    return json(res, 200, { data: providers.map((item) => JSON.parse(JSON.stringify({ name: item.id, activation: "enabled", ...item }).replaceAll("BASE", base))) })
  }
  if (url.pathname === "/api/model") {
    const models = providers.map((item) => ({ id: "m1", providerID: item.id, package: item.package }))
    for (let i = 0; i < extraModels; i++) models.push({ id: `extra${i}`, providerID: "plain", package: compatible })
    return json(res, 200, { data: models.map((item) => ({ ...item, modelID: item.id, name: item.id, type: "chat", enabled: true })) })
  }
  if (url.pathname === "/api/credential") {
    return json(res, 200, { data: [{ integrationID: "openai", active: true, value: { type: "oauth", access: "expires-soon" } }] })
  }
  if (url.pathname === "/api/config") return json(res, 200, { data: [] })
  if (url.pathname === "/api/integration") {
    return json(res, 200, { data: [
      { id: "acme", name: "Acme", connections: [], methods: [{ type: "key" }, { type: "env", names: ["ACME_API_KEY"] }] },
      { id: "github-copilot", name: "GitHub Copilot", connections: [{ id: "c1" }], methods: [{ id: "device", type: "oauth", label: "Login" }] },
    ] })
  }
  if (parts[1] === "integration" && parts[4] === "key") {
    connected.push([parts[2], body])
    res.writeHead(204)
    return res.end()
  }
  if (parts[1] === "integration" && parts[4] === "oauth") {
    if (req.method === "GET") return json(res, 200, { data: { status: "complete" } })
    return json(res, 200, { data: { attemptID: "at1", url: "https://example.com/device", instructions: "Code 123", mode: "auto" } })
  }
  if (parts[1] === "rpc") {
    if (pluginLoadsAfter-- > 0) return json(res, 400, { type: "rpc.unavailable" })
    return json(res, 200, { output: {} })
  }
  if (url.pathname === "/api/session") {
    const id = `ses_${sessions.size + 1}`
    sessions.set(id, body)
    return json(res, 200, { data: { id } })
  }
  if (url.pathname === "/api/event") {
    res.writeHead(200, { "content-type": "text/event-stream" })
    listeners.add(res)
    res.on("close", () => listeners.delete(res))
    return res.write('data: {"type":"server.connected"}\n\n')
  }
  if (parts[1] === "session") {
    json(res, 200, { data: {} })
    if (parts[3] !== "prompt") return
    const emit = (type, data) => listeners.forEach((item) => item.write(`data: ${JSON.stringify({ type, data: { sessionID: parts[2], ...data } })}\n\n`))
    if (answer === "limit") return emit("session.step.failed", { error: { message: "Free usage limit reached." } })
    emit("session.text.delta", { delta: "THROUGH_OPENCODE" })
    return emit("session.step.ended", { finish: "stop", tokens: {} })
  }
  json(res, 404, { error: "not found" })
})
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
base = `http://127.0.0.1:${server.address().port}`

const files = { service: path.join(work, "service.json"), state: path.join(work, "state.json"), config: path.join(work, "config.json") }
fs.writeFileSync(files.service, JSON.stringify({ url: base, password: "pw" }))
// A fake `agy acp` that answers with the folder and the --gemini_dir it was given.
const fakeAgy = path.join(work, "agy.mjs")
fs.writeFileSync(fakeAgy, `
import fs from "node:fs"
import readline from "node:readline"
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n")
let cwd = ""
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line)
  if (method === "session/new") cwd = params.cwd
  if (method === "session/prompt") {
    const dir = process.argv[process.argv.indexOf("--gemini_dir") + 1]
    const text = JSON.stringify({ cwd, gateway: "gateway" in JSON.parse(fs.readFileSync(dir + "/config/config.json", "utf8")) })
    write({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } })
  }
  if (id !== undefined) write({ id, result: method === "session/new" ? { sessionId: "s1" } : { stopReason: "end_turn" } })
})
`)
fs.writeFileSync(path.join(work, "agy-models.json"), JSON.stringify({ models: [{ id: "gemini-lab", name: "Gemini Lab" }] }))
// Antigravity's real layout, so `agy` can be kept on Google beside it.
files.config = path.join(work, ".gemini", "config", "config.json")
fs.mkdirSync(path.dirname(files.config), { recursive: true })
const env = {
  ATOOL_ANTIGRAVITY_MODEL_CATALOG: path.join(work, "agy-models.json"),
  ATOOL_ANTIGRAVITY_ACP_BIN: process.execPath,
  ATOOL_ANTIGRAVITY_ACP_LAUNCHER_ARGS: JSON.stringify([fakeAgy]),
  PATH: process.env.PATH,
  ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT } : {}),
  HOME: work, USERPROFILE: work, APPDATA: work, LOCALAPPDATA: work, TEMP: work, TMP: work, TMPDIR: work,
  ATOOL_OPENCODE_SERVICE_FILE: files.service,
  ATOOL_OPENCODE_GATEWAY_STATE: files.state,
  ATOOL_ANTIGRAVITY_CONFIG: files.config,
  ATOOL_CHATGPT_CREDENTIALS: path.join(work, "none.json"),
  ATOOL_CODEX_BIN: path.join(work, "no-codex"),
}
const run = (...args) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], { cwd: work, env, windowsHide: true })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk) => (stdout += chunk))
    child.stderr.on("data", (chunk) => (stderr += chunk))
    child.on("close", (code) => resolve({ code, stdout, stderr }))
  })
const config = () => JSON.parse(fs.readFileSync(files.config, "utf8"))
const state = () => JSON.parse(fs.readFileSync(files.state, "utf8"))

/** The plugin's MCP server, driven like Antigravity does. */
function startKeeper() {
  const child = spawn(process.execPath, [script, "--serve-antigravity"], { cwd: work, env, windowsHide: true })
  const keeper = { child, lines: [], stderr: "", exited: false }
  let buffer = ""
  child.stdout.on("data", (chunk) => {
    buffer += chunk
    const complete = buffer.split("\n")
    buffer = complete.pop()
    keeper.lines.push(...complete.filter(Boolean))
  })
  child.stderr.on("data", (chunk) => (keeper.stderr += chunk))
  child.on("exit", () => (keeper.exited = true))
  keeper.ask = async (id, method, params) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`)
    return until(() => keeper.lines.map((line) => JSON.parse(line)).find((message) => message.id === id), `answer to ${method}`)
  }
  return keeper
}
async function until(check, what) {
  for (let i = 0; i < 300; i++) {
    const value = await check()
    if (value) return value
    await sleep(50)
  }
  throw new Error(`Timed out waiting for ${what}`)
}
const isUp = async () => {
  try {
    return (await fetch(`${config().gateway.url}/health`, { signal: AbortSignal.timeout(1000) })).ok
  } catch {
    return false
  }
}
const chat = (model, extra = {}, headers = {}) =>
  fetch(`${config().gateway.url}/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${state().token}`, "content-type": "application/json", ...headers },
    body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }], ...extra }),
  })

let passed = 0
async function test(name, task) {
  await task()
  passed += 1
  console.log(`ok - ${name}`)
}
const keepers = []

try {
  await test("no working OpenCode provider is left out", async () => {
    const { stdout, code, stderr } = await run("--visible-models", "--json")
    assert.equal(code, 0, stderr)
    const report = JSON.parse(stdout)
    const routes = Object.fromEntries(report.providers.map((item) => [item.id, item.models[0].protocol]))
    delete routes.codex // Only there when this computer has Codex.
    assert.deepEqual(routes, {
      plain: "openai-chat",
      "amazon-bedrock": "opencode-session",
      "google-vertex": "opencode-session",
      "github-copilot": "opencode-session",
      cohere: "opencode-session",
      openai: "opencode-session", // Signed in with OAuth: OpenCode renews the token.
      nobase: "opencode-session",
      antigravity: "antigravity-acp",
    })
    env.ATOOL_ANTIGRAVITY_ACP_BIN = path.join(work, "no-agy")
    const without = JSON.parse((await run("--visible-models", "--json")).stdout)
    env.ATOOL_ANTIGRAVITY_ACP_BIN = process.execPath
    assert.ok(!without.providers.some((item) => item.id === "antigravity"))
    assert.match(without.skipped.find((item) => item.id === "antigravity").reason, /agy\) is not installed/)
  })

  await test("choosing models checks them before touching Antigravity", async () => {
    extraModels = 40
    const unknown = await run("--connect-antigravity", "--models", "plain/m1,plain/nope")
    assert.equal(unknown.code, 1)
    assert.match(unknown.stderr, /Unknown model\(s\): plain\/nope/)
    const many = await run("--connect-antigravity", "--models", Array.from({ length: 33 }, (_, i) => `plain/extra${i}`).join(","))
    assert.equal(many.code, 1)
    assert.match(many.stderr, /up to 32 models and 33/)
    assert.equal(fs.existsSync(files.config), false)
    extraModels = 0
  })

  await test("the plugin is silent and opens nothing while Antigravity uses Google", async () => {
    const keeper = startKeeper()
    keepers.push(keeper)
    const hello = await keeper.ask(1, "initialize", { protocolVersion: "2025-06-18" })
    assert.equal(hello.result.protocolVersion, "2025-06-18")
    keeper.child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\nnot json\n')
    assert.deepEqual((await keeper.ask(2, "tools/list")).result, { tools: [] })
    assert.equal((await keeper.ask(3, "resources/list")).error.code, -32601)
    assert.equal(fs.existsSync(path.join(work, "atool-gateway")), false)
  })

  await test("choosing models opens the gateway by itself", async () => {
    // Another program already uses the preferred port.
    const other = http.createServer((req, res) => res.end("other"))
    await new Promise((resolve) => other.listen(0, "127.0.0.1", resolve))
    const taken = other.address().port
    fs.writeFileSync(files.config, JSON.stringify({ userSettings: { keep: true } }))
    const result = await run("--connect-antigravity", "--port", String(taken), "--models", "plain/m1,cohere/m1,amazon-bedrock/m1,antigravity/gemini-lab")
    assert.equal(result.code, 0, result.stderr)
    assert.deepEqual(config().models.list.map((model) => model.modelId).sort(), ["amazon-bedrock/m1", "antigravity/gemini-lab", "cohere/m1", "plain/m1"])
    assert.equal(config().models.list.find((model) => model.modelId === "antigravity/gemini-lab").displayName, "Google \u00b7 Gemini Lab")
    assert.equal(config().userSettings.keep, true)
    assert.notEqual(new URL(config().gateway.url).port, String(taken))
    assert.equal(new URL(config().gateway.url).hostname, "127.0.0.1")
    await until(isUp, "the gateway")
    other.close()
    const denied = await fetch(`${config().gateway.url}/v1/models`)
    assert.equal(denied.status, 401)
  })

  await test("a provider only OpenCode can reach answers, in the caller's folder", async () => {
    pluginLoadsAfter = 3 // OpenCode loads plugins a moment after it first sees a folder.
    const response = await chat("cohere/m1", {
      messages: [{ role: "system", content: `<user_information>\nActive Workspaces:\n- x\nCommand Working Directory: ${project}\n` }, { role: "user", content: "hi" }],
    })
    const body = await response.json()
    assert.equal(body.choices?.[0].message.content, "THROUGH_OPENCODE", JSON.stringify(body))
    const session = [...sessions.values()].at(-1)
    assert.equal(session.location.directory, project)
    assert.deepEqual(session.model, { id: "m1", providerID: "cohere" })
  })

  await test("Google models run beside them in agy, on the Google account", async () => {
    const response = await chat("antigravity/gemini-lab", {
      messages: [{ role: "system", content: `Command Working Directory: ${project}` }, { role: "user", content: "hi" }],
    })
    const body = await response.json()
    assert.deepEqual(JSON.parse(body.choices?.[0].message.content ?? JSON.stringify(body)), { cwd: project, gateway: false })
    assert.ok(config().gateway, "the app keeps its own setup")
  })

  await test("a spent plan is reported at once instead of being retried", async () => {
    const direct = await chat("plain/m1")
    assert.equal(direct.status, 402)
    assert.match(await direct.text(), /Usage limit reached/)
    answer = "limit"
    const through = await chat("cohere/m1")
    assert.equal(through.status, 402)
    assert.match(await through.text(), /Free usage limit reached/)
    answer = "finish"
  })

  await test("a provider connected later works without restarting", async () => {
    providers.push({ id: "newcomer", package: "aisdk:@ai-sdk/newcomer" })
    const body = await (await chat("newcomer/m1")).json()
    assert.equal(body.choices?.[0].message.content, "THROUGH_OPENCODE", JSON.stringify(body))
    assert.equal((await chat("plain/unknown")).status, 404)
  })

  await test("a second window takes over when the first one closes", async () => {
    const second = startKeeper()
    keepers.push(second)
    await second.ask(1, "initialize", {})
    await sleep(2500)
    keepers[0].child.stdin.end()
    await until(() => keepers[0].exited, "the first window to close")
    await until(isUp, "the second window's gateway")
    assert.equal(second.stderr, "", "a busy port is normal, not an error")
  })

  await test("going back to Google closes the gateway", async () => {
    const { url } = config().gateway
    const removed = await run("--remove-antigravity-config")
    assert.equal(removed.code, 0, removed.stderr)
    assert.equal(config().gateway, undefined)
    assert.equal(config().userSettings.keep, true)
    await until(() => fetch(`${url}/health`).then(() => false, () => true), "the port to close")
    assert.equal(keepers[1].exited, false)
    keepers[1].child.stdin.end()
    await until(() => keepers[1].exited, "the plugin to close with Antigravity")
  })

  await test("providers can be connected from the panel", async () => {
    process.env.ATOOL_OPENCODE_SERVICE_FILE = files.service
    const { listIntegrations, connectWithKey, startSignIn, signInStatus } = await import("../../app/scripts/opencode-integrations.mjs")
    const list = await listIntegrations()
    assert.deepEqual(list.map((item) => [item.id, item.connected, item.methods.map((method) => method.type)]), [
      ["acme", false, ["key"]],
      ["github-copilot", true, ["oauth"]],
    ])
    await connectWithKey({ id: "acme", key: " secret ", answer: { region: "eu" } })
    assert.deepEqual(connected, [["acme", { key: "secret", answer: { region: "eu" } }]])
    await assert.rejects(connectWithKey({ id: "acme", key: " " }), /Type the API key/)
    const started = await startSignIn({ id: "github-copilot", methodID: "device" })
    assert.equal(started.url, "https://example.com/device")
    assert.equal((await signInStatus({ id: "github-copilot", attemptID: started.attemptID })).status, "complete")
  })

  await test("the caller's folder is read from each app's prompt", async () => {
    const system = (content) => [{ role: "system", content }]
    assert.equal(callerDirectory(system(`Primary working directory: ${project}\nOther`)), project)
    assert.equal(callerDirectory(system(`<environment_context><cwd>${project}</cwd></environment_context>`)), project)
    assert.equal(callerDirectory(system([{ type: "text", text: ` - Working directory: \`${project}\`` }])), project)
    assert.equal(callerDirectory(system("Working directory: relative/path")), undefined)
    assert.equal(callerDirectory(system(`Working directory: ${path.join(project, "missing")}`)), undefined)
    assert.equal(callerDirectory([{ role: "tool", content: `Working directory: ${project}` }]), undefined)
    assert.equal(callerDirectory([{ role: "user" }]), undefined)
    // Codex sends its folder in a user message, and again when it changes.
    const codex = (folder) => ({ role: "user", content: `<environment_context><cwd>${folder}</cwd></environment_context>` })
    assert.equal(callerDirectory([codex(path.dirname(project)), { role: "user", content: "hi" }, codex(project)]), project)
    // A folder in what someone writes, pastes or a model answers is not the caller's.
    const elsewhere = path.dirname(project)
    assert.equal(callerDirectory([{ role: "user", content: `The log says Working directory: ${elsewhere}` }]), undefined)
    assert.equal(callerDirectory([...system(`Primary working directory: ${project}`), codex(elsewhere)]), project)
    assert.equal(callerDirectory([{ role: "assistant", content: `Working directory: ${elsewhere}` }, codex(project)]), project)
  })

  await test("the providers panel offers Google and All providers only", async () => {
    const dir = path.join(root, "app", "antigravity-plugin", "sidecars", "atool_providers")
    const html = fs.readFileSync(path.join(dir, "index.html"), "utf8")
    const main = fs.readFileSync(path.join(dir, "main.mjs"), "utf8")
    assert.deepEqual([...html.matchAll(/data-source="([^"]+)"/g)].map((match) => match[1]), ["google", "all"])
    assert.ok(!html.includes("/api/open-cli") && !main.includes("/api/open-cli"))
    assert.ok(!main.includes("--direct-models") && !main.includes("--direct-antigravity"))
    assert.ok(main.includes("--connect-antigravity") && main.includes("--remove-antigravity-config"))
  })

  console.log(`Antigravity providers: ${passed} checks passed`)
} finally {
  for (const keeper of keepers) if (!keeper.exited) keeper.child.kill()
  server.closeAllConnections()
  server.close()
  await sleep(300)
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
