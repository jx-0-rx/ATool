// Offline tests for /use in Antigravity: the real hook against a fake OpenCode.
// Everything runs in a temporary home folder.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const home = fs.mkdtempSync(path.join(os.tmpdir(), "atool-use-"))
const project = path.join(home, "my project")
fs.mkdirSync(project)
const hook = path.join(repo, "app", "antigravity-plugin", "hooks", "conversations-hook.mjs")
const script = path.join(repo, "app", "scripts", "antigravity-use.mjs")
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ---- a fake OpenCode: its service and `opencode run`
const model = (providerID, id, name, extra = {}) => ({ providerID, id, name, type: "chat", enabled: true, ...extra })
const models = [
  model("opencode", "deepseek-flash-free", "DeepSeek Flash Free"),
  model("codex", "gpt-luna", "GPT Luna"),
  model("claude-agent", "haiku", "Claude Haiku"),
  model("claude-agent", "opus", "Claude Opus"),
  model("claude-agent", "off", "Disabled", { enabled: false }),
  model("antigravity", "gemini-pro", "Gemini Pro"),
  model("opencode", "painter", "Painter", { type: "image" }),
]
const sessions = new Set()
const interrupted = []
const server = http.createServer(async (request, response) => {
  let body = ""
  for await (const chunk of request) body += chunk
  const send = (value, status = 200) => {
    response.statusCode = status
    response.end(JSON.stringify(value))
  }
  const url = new URL(request.url, "http://test")
  if (url.pathname === "/api/model") return send({ data: models })
  if (url.pathname === "/api/provider") return send({ data: [{ id: "opencode", name: "OpenCode API" }, { id: "claude-agent", name: "Claude Agent" }] })
  if (url.pathname === "/api/session" && request.method === "POST") {
    const id = `ses_${sessions.size + 1}`
    sessions.add(id)
    return send({ data: { id, input: JSON.parse(body) } })
  }
  const [, id, action] = /^\/api\/session\/([^/]+)\/?(.*)$/.exec(url.pathname) || []
  if (!sessions.has(id)) return send({ message: "Session not found" }, 404)
  if (action === "interrupt") interrupted.push(id)
  send({ data: { id } })
})
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
const service = path.join(home, "service.json")
fs.writeFileSync(service, JSON.stringify({ url: `http://127.0.0.1:${server.address().port}`, password: "x" }))

const runs = path.join(home, "runs.jsonl")
const fake = path.join(home, "opencode.mjs")
fs.writeFileSync(fake, `import fs from "node:fs"
const args = process.argv.slice(2)
const prompt = fs.readFileSync(0, "utf8")
fs.appendFileSync(${JSON.stringify(runs)}, JSON.stringify({ args, prompt, cwd: process.cwd(), pid: process.pid }) + "\\n")
const emit = (type, part) => console.log(JSON.stringify({ type, sessionID: "s", part }))
if (prompt.includes("WAIT")) await new Promise((resolve) => setTimeout(resolve, 60000))
if (prompt.includes("BREAK")) {
  console.log(JSON.stringify({ type: "error", error: { data: { message: "Plan is empty" } } }))
  process.exit(1)
}
emit("text", { messageID: "a", text: "Looking" })
emit("tool_use", { tool: "read", state: { input: { path: "a.txt" } } })
emit("text", { messageID: "b", text: "Answer from " + args[args.indexOf("--model") + 1] })
`)
let binary = path.join(home, "opencode")
if (process.platform === "win32") {
  binary += ".cmd"
  fs.writeFileSync(binary, `@echo off\r\n"${process.execPath}" "${fake}" %*\r\n`)
} else fs.writeFileSync(binary, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`, { mode: 0o755 })

const env = { ...process.env, HOME: home, USERPROFILE: home, ATOOL_OPENCODE_SERVICE_FILE: service, ATOOL_OPENCODE_BIN: binary }
for (const key of ["ATOOL_CONVERSATIONS_DIR", "ATOOL_GEMINI_DIR", "XDG_STATE_HOME"]) delete env[key]

// ---- a conversation in Antigravity
const id = "33333333-3333-4333-8333-333333333333"
const dir = path.join(home, ".gemini", "antigravity")
const transcript = path.join(dir, "brain", id, ".system_generated", "logs", "transcript_full.jsonl")
fs.mkdirSync(path.join(dir, "conversations"), { recursive: true })
fs.writeFileSync(path.join(dir, "conversations", `${id}.db`), "")
fs.mkdirSync(path.dirname(transcript), { recursive: true })
let steps = 0
const record = (type, content) => fs.appendFileSync(transcript, `${JSON.stringify({ step_index: steps++, type, status: "DONE", created_at: "2026-01-01T00:00:00Z", content })}\n`)
const user = (text) => record("USER_INPUT", `<USER_REQUEST>\n${text}\n</USER_REQUEST>`)

function start(text, extra = {}) {
  const input = { conversationId: id, rootConversationId: id, invocationNum: 0, lastUserInput: text, cwd: project, workspacePaths: [project], ...extra }
  // Antigravity starts hooks through a shell, and its Stop button ends only that.
  const child = spawn(`node "${hook}" "${script}"`, { env, shell: true, windowsHide: true, detached: process.platform !== "win32", stdio: ["pipe", "pipe", "inherit"] })
  child.stdin.end(JSON.stringify(input))
  let output = ""
  child.stdout.on("data", (chunk) => { output += chunk })
  return { child, answer: new Promise((resolve) => child.on("close", () => resolve(output ? JSON.parse(output) : undefined))) }
}
async function say(text, extra) {
  user(text)
  const output = await start(text, extra).answer
  const step = output.injectSteps?.[0]
  if (step?.systemMessage) record("SYSTEM_MESSAGE", `<SYSTEM_MESSAGE>\n${step.systemMessage.systemMessage}\n</SYSTEM_MESSAGE>`)
  return { output, ends: output.terminationBehavior === "terminate", shown: step?.systemMessage?.metadata.user_markdown || "", error: step?.errorMessage?.userMessage || "" }
}
const lastRun = () => JSON.parse(fs.readFileSync(runs, "utf8").trim().split("\n").at(-1))
const runCount = () => (fs.existsSync(runs) ? fs.readFileSync(runs, "utf8").trim().split("\n").length : 0)

let failed = 0
let count = 0
async function test(name, task) {
  count += 1
  try {
    await task()
    console.log(`ok - ${name}`)
  } catch (error) {
    failed += 1
    console.error(`FAILED - ${name}\n${error?.stack || error}`)
  }
}

await test("a conversation without /use is left to Antigravity", async () => {
  user("Google question")
  assert.deepEqual(await start("Google question").answer, {})
  record("PLANNER_RESPONSE", "Google answer")
  assert.equal(runCount(), 0)
})

await test("/use gives a short list that fits on a phone", async () => {
  const { shortList } = await import("../../app/scripts/antigravity-use.mjs")
  const many = ["a", "b", "c"].flatMap((provider) => Array.from({ length: provider === "b" ? 2 : 20 }, (_, index) => ({ ref: `${provider}/${index}`, provider })))
  const short = shortList(many, ["c/19", "gone/1"])
  assert.equal(short.length, 12)
  assert.ok(short.some((item) => item.ref === "c/19"), "the last one used is there")
  assert.deepEqual([...new Set(short.map((item) => item.provider))], ["a", "b", "c"], "each provider stays together")
  assert.equal(shortList(many.slice(0, 12)).length, 12)
})

await test("/use lists the models that Antigravity does not have", async () => {
  const { ends, shown } = await say("/use")
  assert.ok(ends)
  for (const name of ["DeepSeek Flash Free", "GPT Luna", "Claude Haiku", "**OpenCode API**"]) assert.ok(shown.includes(name), name)
  for (const name of ["Gemini Pro", "Disabled", "Painter"]) assert.ok(!shown.includes(name), name)
  assert.equal(runCount(), 0)
})

await test("a number of the list chooses that model and runs the task in the project", async () => {
  const { ends, shown } = await say("/use 1 Fix the bug")
  assert.ok(ends, "Google is not called")
  assert.match(shown, /^\*\*DeepSeek Flash Free\*\*\n\nAnswer from opencode\/deepseek-flash-free\n\nTools used:\n- read: a\.txt$/)
  const run = lastRun()
  assert.equal(fs.realpathSync(run.cwd), fs.realpathSync(project))
  assert.ok(!run.args.includes("--auto"), "OpenCode's own permissions apply")
  assert.match(run.prompt, /Google question[\s\S]*Google answer[\s\S]*Fix the bug$/, "it knows what was said before")
})

await test("the model stays, in the same OpenCode session, without repeating the past", async () => {
  const session = lastRun().args.at(-1)
  const { shown } = await say("And the tests?")
  assert.match(shown, /Answer from opencode\/deepseek-flash-free/)
  assert.equal(lastRun().args.at(-1), session)
  assert.equal(lastRun().prompt, "And the tests?")
})

await test("another model takes over the same session", async () => {
  const session = lastRun().args.at(-1)
  assert.match((await say("/use codex/gpt-luna#high Review it")).shown, /GPT Luna/)
  assert.deepEqual(lastRun().args.slice(-4), ["--model", "codex/gpt-luna#high", "--session", session])
})

await test("an unclear name asks instead of guessing", async () => {
  const before = runCount()
  const { shown } = await say("/use claude Do it")
  assert.match(shown, /Several models match/)
  assert.ok(shown.includes("`2` Claude Opus") && !shown.includes("GPT Luna"))
  assert.match((await say("/use 2")).shown, /Claude Opus\*\* answers from now on/)
  assert.match((await say("/use nothing-like-this")).shown, /No model matches/)
  assert.equal(runCount(), before)
})

await test("Antigravity waking up by itself does not repeat the task", async () => {
  await say("Once")
  const before = runCount()
  assert.deepEqual(await start("Once").answer, {})
  assert.deepEqual(await start("Once", { invocationNum: 1 }).answer, {})
  assert.deepEqual(await start("Sub", { conversationId: "44444444-4444-4444-8444-444444444444" }).answer, {}, "subagents keep their model")
  assert.equal(runCount(), before)
})

await test("a failure is shown and does not fall back to Google", async () => {
  const { ends, error } = await say("BREAK")
  assert.ok(ends)
  assert.match(error, /Claude Opus could not answer: Plan is empty/)
})

await test("Antigravity's Stop button also stops OpenCode", async () => {
  user("WAIT")
  const before = runCount()
  const { child, answer } = start("WAIT")
  for (let waited = 0; waited < 15_000 && runCount() === before; waited += 100) await sleep(100)
  const { pid, args } = lastRun()
  child.kill("SIGKILL")
  const alive = () => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  for (let waited = 0; waited < 10_000 && alive(); waited += 100) await sleep(100)
  assert.ok(!alive(), "opencode run ended")
  assert.deepEqual(interrupted, [args.at(-1)], "its session was interrupted")
  void answer
})

await test("/use google goes back, with or without a task", async () => {
  assert.match((await say("/use google")).shown, /Antigravity's own models/)
  assert.deepEqual((await say("Hello")).output, {})
  record("PLANNER_RESPONSE", "Hello from Google")
  await say("/use haiku")
  assert.deepEqual((await say("/use google Sum it up")).output, { injectSteps: [{ userMessage: "Sum it up" }] })
  user("Sum it up")
  record("PLANNER_RESPONSE", "Google summary")
  await say("/use haiku Go on")
  assert.match(lastRun().prompt, /Hello from Google[\s\S]*Google summary[\s\S]*Go on$/, "the other model learns what Google said")
})

await test("/atool-intro shows the overview and star link without a model call", async () => {
  const before = runCount()
  const { ends, shown, error } = await say("/atool-intro")
  assert.equal(ends, true)
  assert.equal(error, "")
  assert.match(shown, /Welcome to ATool/)
  assert.match(shown, /Star ATool on GitHub/)
  assert.match(shown, /Node\.js 18\+ is the only hard requirement/)
  assert.equal(runCount(), before, "no OpenCode model was started")
})

await test("OpenCode being closed is explained", async () => {
  server.close()
  server.closeAllConnections()
  assert.match((await say("/use")).error, /OpenCode is not running/)
})

fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
if (failed) process.exit(1)
console.log(`/use in Antigravity: ${count} checks passed`)
process.exit(0)
