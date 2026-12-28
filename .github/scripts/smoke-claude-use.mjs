// Offline tests for other providers' models in Claude Code: ATool's mod against a fake of
// Claude Code's mod API, wired to the real claude-use.mjs with fake agents behind it.
// Everything runs in a temporary home folder.
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const home = fs.mkdtempSync(path.join(os.tmpdir(), "atool-claude-use-"))
Object.assign(process.env, { HOME: home, USERPROFILE: home })
const { ClaudeTurns, claudeMessages, permissionFor, unseenMessages } = await import("../../app/scripts/claude-use.mjs")
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const catalog = [
  { id: "opencode/deepseek-free", upstreamId: "opencode/deepseek-free", name: "DeepSeek Free", group: "OpenCode API", runner: "OpenCode-fake" },
  { id: "go/kimi", upstreamId: "go/kimi", name: "Kimi", group: "OpenCode Go", runner: "OpenCode-fake" },
  { id: "go/kimi-pro", upstreamId: "go/kimi-pro", name: "Kimi Pro", group: "OpenCode Go", runner: "OpenCode-fake" },
  { id: "antigravity/gemini", upstreamId: "gemini", name: "Gemini", group: "Antigravity", runner: "Antigravity" },
]

// ---- the pieces on their own
const rows = [
  { role: "user", text: "<command-name>/use</command-name>\n<command-args>kimi</command-args>", toolUses: [] },
  { role: "user", text: "First", toolUses: [] },
  { role: "assistant", text: "One", toolUses: [{ tool: "Bash", input: { command: "ls" }, text: "a.txt" }] },
  { role: "user", text: "Second", toolUses: [] },
]
const messages = claudeMessages(rows)
assert.deepEqual(messages.map((message) => message.role), ["user", "assistant", "user"], "Claude Code's own commands are left out")
assert.match(messages[1].content, /^One\n\[Used Bash: ls\]\na\.txt$/)
assert.deepEqual(unseenMessages(messages, "First").map((message) => message.content), ["Second"])
assert.equal(unseenMessages(messages, "Compacted away").length, 3)
assert.equal(unseenMessages([...messages.slice(0, 2), { role: "user", content: "First" }], "First").length, 1, "the same words again are a new message")
assert.equal(permissionFor("default", { kind: "edit" }), "ask")
assert.equal(permissionFor("acceptEdits", { kind: "edit" }), "allow")
assert.equal(permissionFor("acceptEdits", { kind: "execute" }), "ask")
assert.equal(permissionFor("plan", { kind: "execute" }), "deny")
assert.equal(permissionFor("dontAsk", { kind: "edit" }), "deny")
assert.equal(permissionFor("bypassPermissions", { kind: "execute" }), "allow")

// ---- the mod, as the installer leaves it
const source = path.join(repo, "app", "claude-code-plugin", "hooks")
assert.deepEqual(JSON.parse(fs.readFileSync(path.join(source, "hooks.json"), "utf8")).modules, ["./models.js"])
const modFile = path.join(home, "models.mjs")
fs.writeFileSync(modFile, fs.readFileSync(path.join(source, "models.js"), "utf8").replace("{{CLAUDE_USE_SCRIPT}}", "claude-use.mjs"))
const { register } = await import(pathToFileURL(modFile).href)

const hooks = {}
register((event, matcher, hook) => {
  const entry = { matcher: hook ? matcher : {}, hook: hook ?? matcher }
  if (!hooks[event]) hooks[event] = []
  hooks[event].push(entry)
  return { catch: (handler) => (entry.caught = handler) }
})
const hookFor = (event, command) => {
  const entries = hooks[event] || []
  const entry = command ? entries.find((item) => item.matcher && item.matcher.command === command) : entries[0]
  if (!entry) throw new Error("missing hook " + event + (command ? " " + command : ""))
  return entry.hook
}
const caughtFor = (event) => (hooks[event] || [])[0]?.caught

const turnsRun = []
let behave = async () => {}
let opened = 0
let closed = 0
let output = []
let wake = () => {}
let turns
const push = (piece) => {
  output.push(piece)
  wake()
}
const store = {}
const questions = []
let answers = []
let transcript = []
const $ = {
  process: {
    run: async (argv) => {
      if (argv[2] === "--intro") {
        assert.deepEqual(argv, ["node", "claude-use.mjs", "--intro"])
        return { stdout: "Welcome to ATool\n★ Star ATool on GitHub: https://github.com/jx-0-rx/ATool\n" }
      }
      assert.deepEqual(argv, ["node", "claude-use.mjs", "--list"])
      return { stdout: JSON.stringify(catalog.map(({ id, name, group }) => ({ ref: id, id: id.split("/")[1], name, group }))) }
    },
    open: async ({ argv }) => {
      assert.equal(argv.at(-1), "--serve")
      opened += 1
      output = []
      turns = new ClaudeTurns({
        models: async () => catalog,
        runTurn: async (turn) => {
          turnsRun.push(turn)
          await behave(turn)
        },
        // Output arrives in pieces that do not follow the lines.
        send: (value) => {
          const line = `${JSON.stringify(value)}\n`
          push({ stream: "stdout", text: line.slice(0, 7) })
          push({ stream: "stderr", text: "noise" })
          push({ stream: "stdout", text: line.slice(7) })
        },
      })
      return { token: { child: opened } }
    },
    send: async ({ text }) => turns.receive(JSON.parse(text)),
    read: async () => {
      while (output.length === 0) await new Promise((resolve) => (wake = resolve))
      return output.shift()
    },
    close: async () => void (closed += 1),
  },
  session: { id: async () => "session-1", cwd: async () => home, messages: async () => transcript },
  store: { get: async (key) => store[key], set: async (key, value) => void (store[key] = structuredClone(value)) },
  command: { register: async (spec) => void ($.commands = [...($.commands || []), spec]) },
  ui: {
    invalidate: () => {},
    resolve: () => ({ Select: (props) => ({ type: "Select", ...props }), Text: (props) => ({ type: "Text", ...props }) }),
    ask: async (question, options) => {
      questions.push({ question, options })
      const answer = answers.shift()
      if (answer === undefined) throw new Error("dismissed")
      return answer
    },
  },
}

const use = async (args) => (await hookFor("command.run", "use")($, { command: "use", args })).text
const intro = async () => (await hookFor("command.run", "atool-intro")($, { command: "atool-intro", args: "" })).text
const draw = (surface) => hookFor("ui.render")($, { component: "AbovePrompt", surface }, () => "nothing")
async function say(text, { mode = "default", attachments, agentId, hook = hookFor("turn.step"), next = {} } = {}) {
  await hookFor("classic.UserPromptSubmit")($, { prompt: text, permission_mode: mode, attachments }, async () => {})
  transcript.push({ role: "user", text, toolUses: [] })
  const claude = async function* () {
    yield { kind: "text", index: 0, text: "from Claude" }
    return { answer: "from Claude" }
  }
  const stream = hook($, { turnId: "t", index: 0, model: "claude", agentId }, Object.assign(claude, next))
  const chunks = []
  let step
  while (!(step = await stream.next()).done) chunks.push(step.value)
  transcript.push({ role: "assistant", text: step.value.answer, toolUses: [] })
  return { chunks, answer: step.value.answer, result: step.value }
}
const complete = (isAborted = false) => hookFor("turn.complete")($, { isAborted }, async () => {})
const update = (kind, text) => ({ sessionUpdate: kind, content: { type: "text", text } })

try {
  await hookFor("session.start")($, {}, async () => {})
  await sleep(10)
  assert.deepEqual($.commands.map((command) => command.name), ["use", "atool-intro"])
  assert.match(await intro(), /Welcome to ATool[\s\S]*Star ATool on GitHub/)

  // Claude keeps answering until the user chooses.
  assert.equal((await say("Hello")).answer, "from Claude")
  assert.equal(opened, 0, "nothing starts while Claude answers")
  assert.equal(await draw("terminal"), "nothing")
  let menu = await draw("desktop")
  assert.equal(menu.value, "claude")
  assert.equal(menu.options.length, 5)

  // /use asks, and lists where nobody can be asked.
  answers = ["DeepSeek Free · OpenCode API"]
  assert.match(await use(""), /DeepSeek Free \(OpenCode API\) answers from now on/)
  assert.ok(questions[0].options.options.length <= 4, "the dialog takes four options")
  assert.equal(questions[0].options.options.at(-1), "See all models")
  assert.equal(store.choices["session-1"].ref, "opencode/deepseek-free")
  assert.match(await use(""), /DeepSeek Free answers in this conversation[\s\S]*4\. Gemini/)
  assert.match(await use("kimi"), /Kimi \(OpenCode Go\) answers/, "an exact name wins")
  assert.match(await use("kim"), /Several models match "kim"[\s\S]*2\. Kimi\n\s+3\. Kimi Pro/)
  assert.match(await use("nope"), /No model matches "nope"/)
  assert.match(await use("0"), /No model matches/)
  assert.match(await use("1"), /DeepSeek Free \(OpenCode API\) answers/)

  // The chosen model answers with what was said before, and Claude is not asked.
  behave = async ({ onUpdate }) => {
    onUpdate(update("agent_thought_chunk", "hmm"))
    onUpdate({ sessionUpdate: "tool_call", toolCallId: "a", status: "pending", rawInput: {} })
    onUpdate({ sessionUpdate: "tool_call_update", toolCallId: "a", kind: "execute", rawInput: { command: "ls" } })
    onUpdate(update("agent_message_chunk", "Hi "))
    onUpdate(update("agent_message_chunk", "there"))
  }
  let turn = await say("Second message")
  assert.equal(turn.answer, "Hi there")
  assert.equal(turn.result.usage, null)
  assert.deepEqual(turn.chunks.map((chunk) => [chunk.kind, chunk.index]), [["thinking", 0], ["thinking", 0], ["text", 1], ["text", 1], ["stop", undefined]])
  assert.match(turn.chunks[1].text, /Command: ls/)
  assert.deepEqual(turnsRun[0].messages(false).map((message) => message.content), ["Hello", "from Claude", "Second message"])
  assert.equal(turnsRun[0].cwd, home)
  await complete()

  // Later turns only get what is new, and images come along.
  const image = path.join(home, "red.png")
  fs.writeFileSync(image, "PNG")
  await say("Look", { attachments: [{ type: "image", media_type: "image/png", file_path: image }, { type: "document" }] })
  const [look] = turnsRun[1].messages(true)
  assert.equal(turnsRun[1].messages(true).length, 1)
  assert.equal(look.content[1].source.data, Buffer.from("PNG").toString("base64"))
  assert.match(look.content[2].text, /document that Claude Code does not pass on/)
  await complete()
  await say("No image now")
  assert.equal(typeof turnsRun[2].messages(true)[0].content, "string")
  assert.equal(opened, 1, "one program serves the whole session")

  // Subagents stay with Claude.
  assert.equal((await say("Subtask", { agentId: "agent-1" })).answer, "from Claude")

  // Permissions: the person decides, and a refusal is told.
  let allowed
  behave = async ({ onPermission, onUpdate }) => {
    allowed = await onPermission({ toolCall: { toolCallId: "p", kind: "execute", rawInput: { command: "rm x" } } })
    if (allowed) onUpdate(update("agent_message_chunk", "Done"))
  }
  answers = ["Allow"]
  assert.equal((await say("Delete x")).answer, "Done")
  assert.match(questions.at(-1).question, /DeepSeek Free .* wants to run: rm x/)
  assert.match((await say("Delete x")).answer, /could not finish: an action was not allowed/)
  assert.equal(allowed, false, "a closed question is a no")
  const asked = questions.length
  assert.match((await say("Delete x", { mode: "plan" })).answer, /not allowed/)
  assert.equal(turnsRun.at(-1).mode, "plan")
  assert.equal((await say("Delete x", { mode: "bypassPermissions" })).answer, "Done")
  assert.equal(turnsRun.at(-1).fullAccess, true)
  assert.equal(questions.length, asked)

  // Stopping reaches the agent, and what it still says does not leak into the next turn.
  let stopped = false
  behave = ({ signal, onUpdate }) => new Promise((resolve) => signal.addEventListener("abort", () => {
    stopped = true
    onUpdate(update("agent_message_chunk", "late"))
    setTimeout(resolve, 20)
  }))
  void say("Long task").catch(() => {})
  await sleep(20)
  await complete(true)
  assert.equal(stopped, true)
  wake = () => {}
  behave = async ({ onUpdate }) => onUpdate(update("agent_message_chunk", "fresh"))
  output = []
  await sleep(40)

  // The choice returns when the session is opened again; the menu changes it.
  await hookFor("session.start")($, {}, async () => {})
  assert.equal((await draw("desktop")).value, "opencode/deepseek-free")
  assert.match((await draw("terminal")).children[0], /DeepSeek Free answers/)
  menu = await draw("desktop")
  menu.onSelect("antigravity/gemini")
  await sleep(10)
  assert.equal(store.choices["session-1"].ref, "antigravity/gemini")

  // A failure never falls through to Claude.
  behave = async () => {
    throw new Error("Quota is empty.")
  }
  assert.match((await say("Fail")).answer, /Gemini could not finish: Quota is empty\. Write \/use/)
  turn = await say("Break", { hook: caughtFor("turn.step"), next: { error: new Error("boom") } })
  assert.match(turn.answer, /could not use Gemini: boom/)
  assert.equal(closed, 1)

  assert.match(await use("claude"), /Claude answers again/)
  assert.equal(store.choices["session-1"], undefined)
  assert.equal((await say("Back")).answer, "from Claude")
  console.log("OK: other providers' models in Claude Code")
} finally {
  fs.rmSync(home, { recursive: true, force: true })
}
process.exit(0)
