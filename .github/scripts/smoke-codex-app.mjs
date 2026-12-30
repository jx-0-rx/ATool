// Offline tests for the Codex app: the real codex-app.mjs between a fake app and fakes of
// `codex app-server`, OpenCode's service and `opencode acp`. Everything runs in a temporary
// home folder and nothing changes the user's environment.
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import readline from "node:readline"
import { fileURLToPath } from "node:url"
import { isAtoolCodexLauncher, resolveCodexBinary } from "../../app/scripts/atool-apps.mjs"
import { atoolCodexModels } from "../../app/scripts/atool-codex.mjs"
import { isAppServer, prepareLauncher } from "../../app/scripts/codex-app.mjs"
import { readCachedCodexModels, resolveCodexBinary as resolveRuntimeCodexBinary, resolveCodexProfileModel } from "../../app/scripts/codex-runtime.mjs"
import { askingRules } from "../../app/scripts/opencode-acp.mjs"

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const home = fs.mkdtempSync(path.join(os.tmpdir(), "atool-codex-app-"))
const project = path.join(home, "my project")
fs.mkdirSync(project)
const dir = path.join(home, "atool-codex-app")
const MODEL = "opencode/deepseek-free"

/** A fake program: a Node.js script behind the launcher each system uses. */
function program(name, source) {
  const script = path.join(home, `${name}.mjs`)
  fs.writeFileSync(script, source)
  if (process.platform === "win32") {
    const file = path.join(home, `${name}.cmd`)
    fs.writeFileSync(file, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`)
    return file
  }
  const file = path.join(home, name)
  fs.writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 })
  return file
}

const codex = program("codex", `import readline from "node:readline"
import fs from "node:fs"
const args = process.argv.slice(2)
if (!args.includes("app-server")) { console.log("codex-cli 9.9.9 " + args.join(" ")); process.exit(7) }
const send = (message) => console.log(JSON.stringify(message))
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line)
  fs.appendFileSync(${JSON.stringify(path.join(home, "codex.jsonl"))}, line + "\\n")
  if (id === undefined) return
  const thread = { id: "t1", historyMode: "paginated", turns: [] }
  send({ id, result: {
    "model/list": { data: [{ id: "gpt", model: "gpt", displayName: "GPT", hidden: false, isDefault: true, supportedReasoningEfforts: [] }], nextCursor: null },
    "thread/start": { thread, model: "gpt", reasoningEffort: "medium", cwd: params?.cwd, approvalPolicy: params?.approvalPolicy, sandbox: { type: params?.sandbox } },
    "thread/turns/list": { data: [] },
  }[method] ?? {} })
}).on("close", () => process.exit(0))
`)

const acpLog = path.join(home, "acp.jsonl")
const openCode = program("opencode", `import readline from "node:readline"
import fs from "node:fs"
const log = (value) => fs.appendFileSync(${JSON.stringify(acpLog)}, JSON.stringify(value) + "\\n")
log({ start: process.argv.slice(2), pid: process.pid })
const send = (message) => console.log(JSON.stringify({ jsonrpc: "2.0", ...message }))
const options = (model) => [
  { id: "model", currentValue: model, options: [] },
  { id: "mode", category: "mode", currentValue: "build", options: [] },
  ...(model === "${MODEL}" ? [{ id: "effort", category: "thought_level", options: [{ value: "low" }, { value: "high" }] }] : []),
]
let answer
const reader = readline.createInterface({ input: process.stdin })
reader.on("line", async (line) => {
  const message = JSON.parse(line)
  log(message)
  if (!message.method) return answer(message.result)
  const { id, method, params } = message
  if (method === "initialize") send({ id, result: { agentCapabilities: { promptCapabilities: { image: true } } } })
  else if (method === "session/new") send({ id, result: { sessionId: "ses_1", configOptions: options("other") } })
  else if (method === "session/set_config_option") send({ id, result: { configOptions: options(params.configId === "model" ? params.value : "${MODEL}") } })
  else if (method === "session/prompt") {
    const update = (value) => send({ method: "session/update", params: { sessionId: "ses_1", update: value } })
    const text = params.prompt.at(-1).text
    if (text.includes("WAIT")) return setTimeout(() => {}, 60000)
    if (text.includes("COMMAND")) {
      const call = { toolCallId: "c", kind: "execute", title: "echo hi", rawInput: { command: "echo hi" } }
      update({ sessionUpdate: "tool_call", status: "pending", toolCallId: "c", kind: "execute", title: "shell", rawInput: { cwd: "x" } })
      update({ sessionUpdate: "tool_call_update", status: "in_progress", ...call })
      send({ id: "ask", method: "session/request_permission", params: { sessionId: "ses_1", toolCall: call, options: [{ optionId: "yes", kind: "allow_once" }, { optionId: "always", kind: "allow_always" }, { optionId: "no", kind: "reject_once" }] } })
      const { outcome } = await new Promise((resolve) => { answer = resolve })
      update({ sessionUpdate: "tool_call_update", status: "completed", toolCallId: "c", content: [{ type: "content", content: { type: "text", text: "hi" } }], rawOutput: { metadata: { exit: 3 } } })
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "chose " + outcome.optionId } })
    } else update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello from OpenCode" } })
    send({ id, result: { stopReason: "end_turn", usage: { inputTokens: 5, outputTokens: 2 } } })
  }
}).on("close", () => process.exit(0))
`)

const agentRules = [
  { action: "*", resource: "*", effect: "allow" },
  { action: "read", resource: "*.env", effect: "ask" },
  { action: "edit", resource: "secret/*", effect: "deny" },
  { action: "shell", resource: "git *", effect: "allow" },
]
const model = (providerID, id, name, extra = {}) => ({ providerID, id, name, type: "chat", enabled: true, limit: { context: 1000 }, capabilities: { input: ["text"] }, ...extra })
const rules = []
let agentRequests = 0
let agents = [{ id: "build", permissions: agentRules }, { id: "plan", permissions: [...agentRules, { action: "edit", resource: "*", effect: "deny" }] }]
const service = http.createServer(async (request, response) => {
  let body = ""
  for await (const chunk of request) body += chunk
  const { pathname } = new URL(request.url, "http://test")
  if (request.method === "PATCH") {
    rules.push(JSON.parse(body).permissions)
    response.statusCode = 204
    return response.end()
  }
  const data = {
    "/api/provider": [{ id: "opencode", name: "OpenCode API" }, { id: "claude-agent", name: "Claude Agent" }],
    "/api/model": [
      model("opencode", "deepseek-free", "DeepSeek Free", { variants: [{ id: "low" }, { id: "high" }] }),
      model("claude-agent", "opus", "Claude Opus"),
      model("opencode", "off", "Off", { enabled: false }),
      model("codex", "gpt", "GPT"),
      model("antigravity", "gemini", "Gemini"),
    ],
    // OpenCode answers with nothing while it still loads a folder.
    "/api/agent": agentRequests++ === 0 ? [] : agents,
  }[pathname]
  response.end(JSON.stringify({ data }))
})
await new Promise((resolve) => service.listen(0, "127.0.0.1", resolve))
const serviceFile = path.join(home, "service.json")
fs.writeFileSync(serviceFile, JSON.stringify({ url: `http://127.0.0.1:${service.address().port}`, password: "x" }))

const env = {
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  CODEX_HOME: path.join(home, ".codex"),
  ATOOL_CODEX_APP_DIR: dir,
  ATOOL_CODEX_REAL: codex,
  ATOOL_OPENCODE_BIN: openCode,
  ATOOL_OPENCODE_SERVICE_FILE: serviceFile,
  // Without agy there are no Antigravity models here.
  AGY_BIN: path.join(home, "missing-agy"),
}
for (const key of ["ATOOL_OPENCODE_GATEWAY_STATE", "ATOOL_CODEX_DEBUG_LOG", "OPENCODE_CONFIG_DIR", "ATOOL_ANTIGRAVITY_ACP_BIN"]) delete env[key]

const script = path.join(repo, "app", "scripts", "codex-app.mjs")
const lines = (file) => fs.readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line))
const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function openApp(decision = "accept") {
  const child = spawn(process.execPath, [script, "--serve", "-c", "a=1", "app-server"], { env, stdio: ["pipe", "pipe", "inherit"] })
  const replies = new Map()
  const events = []
  const asked = []
  let wake = () => {}
  let id = 0
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`)
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line)
    if (message.id !== undefined && message.method) {
      asked.push(message)
      send({ id: message.id, result: { decision } })
    } else if (message.id !== undefined) replies.get(message.id)(message.result ?? message.error)
    else events.push(message)
    wake()
  })
  const request = (method, params = {}) => new Promise((resolve) => {
    replies.set(++id, resolve)
    send({ id, method, params })
  })
  const until = async (test) => {
    for (;;) {
      const found = events.find(test)
      if (found) return found
      await new Promise((resolve) => { wake = resolve })
    }
  }
  const turn = async (text) => {
    events.length = 0
    await request("turn/start", { threadId: "t1", input: [{ type: "text", text }], effort: "low" })
    const done = await until((event) => event.method === "turn/completed")
    return { turn: done.params.turn, items: events.filter((event) => event.method === "item/completed").map((event) => event.params.item) }
  }
  const start = (approvalPolicy, sandbox) => request("thread/start", { cwd: project, model: MODEL, approvalPolicy, sandbox })
  const close = async () => {
    const ended = new Promise((resolve) => child.on("close", resolve))
    child.stdin.end()
    return ended
  }
  return { child, request, until, turn, start, close, asked }
}

const kill = setTimeout(() => {
  console.error("smoke-codex-app: timed out")
  process.exit(1)
}, 90_000)

try {
  // Only the server that talks to the app is changed.
  assert.ok(isAppServer(["-c", "a=1", "app-server", "--analytics-default-enabled"]))
  assert.ok(isAppServer(["app-server", "--listen", "stdio://"]))
  for (const args of [["--version"], ["exec", "app-server"], ["-c", "app-server", "exec"], ["app-server", "daemon", "version"], ["app-server", "--listen", "unix://"], ["app-server", "generate-ts"], ["app-server", "--help"]]) {
    assert.ok(!isAppServer(args), args.join(" "))
  }
  const other = spawnSync(process.execPath, [script, "--serve", "login", "status"], { env, encoding: "utf8" })
  assert.deepEqual([other.status, other.stdout.trim()], [7, "codex-cli 9.9.9 login status"], "other commands reach Codex unchanged")

  // What the user's agent allows has to be asked; what it denies stays denied.
  const strict = askingRules(agentRules)
  const effect = (action, resource = "x") =>
    strict.findLast((rule) => (rule.action === "*" || rule.action === action) && (rule.resource === "*" || rule.resource === resource)).effect
  assert.deepEqual([effect("shell"), effect("edit"), effect("some_mcp_tool"), effect("read")], ["ask", "ask", "ask", "allow"])
  assert.deepEqual([effect("shell", "git *"), effect("edit", "secret/*"), effect("read", "*.env")], ["ask", "deny", "ask"])
  assert.equal(askingRules([]).at(0).effect, "ask")

  // ATool never takes its own launcher for a Codex to run.
  const launcher = path.join(dir, "codex.exe")
  assert.ok(isAtoolCodexLauncher(launcher) && !isAtoolCodexLauncher(codex))
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(launcher, "")
  assert.notEqual(resolveCodexBinary({ ...env, CODEX_CLI_PATH: launcher, PATH: "", Path: "" }), launcher)
  assert.notEqual(resolveRuntimeCodexBinary({ ...env, CODEX_CLI_PATH: launcher, PATH: "", Path: "" }), launcher)
  fs.rmSync(launcher)

  // Synchronous Codex cache seeding reads visible models, efforts, modalities and context.
  const cacheHome = path.join(home, "codex-cache-test")
  fs.mkdirSync(cacheHome, { recursive: true })
  fs.writeFileSync(
    path.join(cacheHome, "models_cache.json"),
    JSON.stringify({
      models: [
        { slug: "hidden-model", display_name: "Hidden", visibility: "hide" },
        {
          slug: "gpt-6-luna",
          display_name: "GPT-6-Luna",
          visibility: "list",
          default_reasoning_level: "medium",
          supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }, { effort: "high" }],
          input_modalities: ["text", "image"],
          context_window: 272000,
        },
      ],
    }),
  )
  const seeded = readCachedCodexModels({ CODEX_HOME: cacheHome })
  assert.deepEqual(
    seeded.map((m) => [m.id, m.defaultReasoningEffort, m.supportedReasoningEfforts, m.contextWindow]),
    [["gpt-6-luna", "medium", ["low", "medium", "high"], 272000]],
  )

  // Codex profile model normalization: direct OpenCode Go strips prefix and rejects foreign providers.
  fs.writeFileSync(
    path.join(cacheHome, "atool-opencode.config.toml"),
    'model = "deepseek-v4.1-flash"\n[model_providers.atool-opencode]\nbase_url = "https://opencode.ai/inference/go/openai/v1"\n',
  )
  assert.deepEqual(resolveCodexProfileModel("atool-opencode", "opencode-go/deepseek-v4.1-flash", { CODEX_HOME: cacheHome }), {
    model: "deepseek-v4.1-flash",
  })
  const mismatch = resolveCodexProfileModel("atool-opencode", "claude-agent/sonnet", { CODEX_HOME: cacheHome })
  assert.match(mismatch.error || "", /points directly to opencode-go/)
  fs.writeFileSync(
    path.join(cacheHome, "gw.config.toml"),
    '[model_providers.atool-opencode]\nbase_url = "http://127.0.0.1:8788/v1"\n',
  )
  assert.deepEqual(resolveCodexProfileModel("gw", "claude-agent/sonnet", { CODEX_HOME: cacheHome }), {
    model: "claude-agent/sonnet",
  })

  // `atool codex` respects visibleModels.codex just like the Codex app does.
  const visState = path.join(home, "codex-vis-state.json")
  fs.writeFileSync(visState, JSON.stringify({ visibleModels: { codex: ["claude-agent/*"] } }))
  const filteredCli = atoolCodexModels(
    [
      { id: "claude-agent/opus", name: "Opus" },
      { id: "opencode-go/deepseek-v4.1-flash", name: "DeepSeek" },
    ],
    [{ id: "antigravity/gemini-4-neon", name: "Neon" }],
    { ATOOL_OPENCODE_GATEWAY_STATE: visState },
  )
  assert.deepEqual(filteredCli.map((m) => m.id), ["antigravity/gemini-4-neon", "claude-agent/opus"])
  fs.rmSync(visState)

  // The menu: Codex's models first, then OpenCode's by provider, already the first time.
  const app = openApp()
  const list = await app.request("model/list")
  assert.deepEqual(list.data.map((item) => item.displayName), ["GPT", "Claude Opus · Claude Agent", "DeepSeek Free · OpenCode API"])

  // A turn with a command: Codex's approval decides, and only once.
  const started = await app.start("on-request", "workspaceWrite")
  assert.equal(started.model, MODEL)
  const { turn, items } = await app.turn("COMMAND")
  assert.equal(turn.status, "completed")
  assert.deepEqual(items.map((item) => item.type), ["userMessage", "commandExecution", "agentMessage"])
  assert.deepEqual([items[1].command, items[1].exitCode, items[2].text], ["echo hi", 3, "chose yes"])
  assert.equal(app.asked[0].params.command, "echo hi")
  assert.equal(rules[0].find((rule) => rule.action === "*").effect, "ask")
  assert.deepEqual(rules[0].at(-1), { action: "subagent", resource: "*", effect: "deny" })
  const sent = lines(acpLog)
  assert.deepEqual(sent.filter((message) => message.method === "session/set_config_option").map((message) => message.params.value), [MODEL, "low"])
  assert.ok(!fs.readFileSync(path.join(home, "codex.jsonl"), "utf8").includes(MODEL), "Codex never receives another provider's model")
  assert.equal(await app.close(), 0)
  await new Promise((resolve) => setTimeout(resolve, 500))
  assert.ok(!alive(sent[0].pid), "OpenCode's process ends with the app")

  // With full access OpenCode's own rules apply.
  const free = openApp()
  assert.equal((await free.request("model/list")).data.length, 3)
  await free.start("never", "dangerFullAccess")
  const answer = await free.turn("Hi")
  assert.equal(answer.items.at(-1).text, "Hello from OpenCode")
  assert.deepEqual(rules.at(-1), [{ action: "subagent", resource: "*", effect: "deny" }])

  // The models that were chosen for Codex in ATool's panel are the only ones.
  await free.close()
  const state = path.join(home, ".config", "opencode", "atool-opencode-gateway.json")
  fs.mkdirSync(path.dirname(state), { recursive: true })
  fs.writeFileSync(state, JSON.stringify({ visibleModels: { codex: ["claude-agent/*"] } }))
  const fewer = openApp()
  assert.deepEqual((await fewer.request("model/list")).data.map((item) => item.id), ["gpt", "claude-agent/opus"])
  await fewer.close()
  fs.rmSync(state)

  // If its permissions cannot be limited, OpenCode does not start working.
  agents = [{ id: "other", permissions: [] }]
  fs.rmSync(acpLog)
  const unsafe = openApp()
  await unsafe.request("model/list")
  await unsafe.start("on-request", "workspaceWrite")
  const refused = await unsafe.turn("COMMAND")
  assert.equal(refused.turn.status, "failed")
  assert.match(refused.turn.error.message, /permissions cannot be limited/)
  assert.ok(!lines(acpLog).some((message) => message.method === "session/prompt"))
  await unsafe.close()
  agents = [{ id: "build", permissions: agentRules }]

  // Closing the app during a turn stops OpenCode too.
  fs.rmSync(acpLog)
  const busy = openApp()
  await busy.request("model/list")
  await busy.start("never", "dangerFullAccess")
  await busy.request("turn/start", { threadId: "t1", input: [{ type: "text", text: "WAIT" }] })
  while (!fs.existsSync(acpLog) || !fs.readFileSync(acpLog, "utf8").includes("session/prompt")) await new Promise((resolve) => setTimeout(resolve, 20))
  await busy.close()
  await new Promise((resolve) => setTimeout(resolve, 500))
  const stopped = lines(acpLog)
  assert.ok(stopped.some((message) => message.method === "session/cancel"))
  assert.ok(!alive(stopped[0].pid))

  if (process.platform === "win32") {
    // The real launcher, compiled here. It gives everything to Codex if ATool is gone.
    const real = path.join(home, "real.exe")
    fs.copyFileSync(process.execPath, real)
    const prepared = prepareLauncher({ ...env, ATOOL_CODEX_APP_BIN: real })
    assert.equal(prepared.version, process.version)
    const run = (...args) => spawnSync(prepared.launcher, args, { env, encoding: "utf8" })
    assert.deepEqual([run("--serve-me", "a b").status, run("--serve-me", "a b").stdout.trim()], [7, "codex-cli 9.9.9 --serve-me a b"])
    fs.writeFileSync(path.join(dir, "launcher.txt"), `${path.join(home, "gone.exe")}\n${script}\n${real}`)
    const alone = spawnSync(prepared.launcher, ["-p", "'x' + process.argv.length"], { env: { ...env, ATOOL_CODEX_REAL: "" }, encoding: "utf8" })
    assert.equal(alone.stdout.trim(), "x1")
  } else {
    assert.throws(() => prepareLauncher(env), /Windows only/)
  }
  console.log(`OK Other models in the Codex app (${process.platform})`)
} finally {
  clearTimeout(kill)
  service.close()
  service.closeAllConnections()
  for (let tries = 0; tries < 20; tries += 1) {
    try {
      fs.rmSync(home, { recursive: true, force: true })
      break
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
}
