// Offline checks for `--launch-codex`: Antigravity models inside Codex's own
// screen. A fake app-server and a fake agy turn stand in for the real programs.

import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  CodexAntigravityProxy,
  createTurnStore,
  profileOverrides,
  unifiedDiff,
} from "../../app/scripts/codex-launch.mjs"

const work = fs.mkdtempSync(path.join(os.tmpdir(), "atool-codex-launch-"))
const GEMINI = "antigravity/gemini-test"
const models = [
  { id: GEMINI, upstreamId: "gemini-test", name: "Gemini Test", context: 1000, variants: ["low", "high"], defaultVariant: "high", supportsImages: true },
]
const nativeModel = { id: "native", model: "native", hidden: false, isDefault: true, displayName: "Native", supportedReasoningEfforts: [] }
const settings = {
  model: "native",
  effort: "medium",
  cwd: work,
  approvalPolicy: "on-request",
  sandboxPolicy: { type: "workspaceWrite" },
  collaborationMode: { mode: "default", settings: { model: "native", reasoning_effort: "medium", developer_instructions: null } },
}

function open({ runTurn = async () => ({}), preferred, approve = () => "accept", ownDefaults = true, store = createTurnStore(path.join(work, "turns")) } = {}) {
  const toServer = []
  const events = []
  const asked = []
  const chosen = []
  const replies = new Map()
  let wake = () => {}
  const results = {
    "model/list": () => ({ data: [nativeModel], nextCursor: null }),
    "thread/start": () => ({ thread: { id: "t1", preview: "", name: null, turns: [] }, model: "native", reasoningEffort: "medium", cwd: work, approvalPolicy: "on-request", sandbox: { type: "workspaceWrite" } }),
    "thread/resume": () => results["thread/start"](),
  }
  const proxy = new CodexAntigravityProxy({
    models,
    store,
    preferred,
    ownDefaults,
    runTurn,
    onChosen: (choice) => chosen.push(choice),
    configFile: "config.toml",
    sendServer(raw) {
      const message = JSON.parse(raw)
      toServer.push(message)
      if (message.id === undefined) return
      queueMicrotask(() => {
        if (message.method === "thread/settings/update") {
          proxy.fromServer(JSON.stringify({ method: "thread/settings/updated", params: { threadId: "t1", threadSettings: settings } }))
        }
        proxy.fromServer(JSON.stringify({ id: message.id, result: results[message.method]?.() ?? {} }))
      })
    },
    sendClient(raw) {
      const message = JSON.parse(raw)
      if (message.id !== undefined && message.method) {
        asked.push(message)
        queueMicrotask(() => proxy.fromClient(JSON.stringify({ id: message.id, result: { decision: approve(message) } })))
      } else if (message.id !== undefined) replies.get(message.id)(message)
      else events.push(message)
      wake()
    },
  })
  let id = 0
  const request = (method, params = {}) =>
    new Promise((resolve) => {
      id += 1
      replies.set(id, resolve)
      proxy.fromClient(JSON.stringify({ id, method, params }))
    })
  const until = async (test) => {
    for (;;) {
      const found = events.find(test)
      if (found) return found
      await new Promise((resolve) => {
        wake = resolve
      })
    }
  }
  const input = (text) => [{ type: "text", text, text_elements: [] }]
  const turn = async (text, extra = {}) => {
    events.length = 0
    const started = await request("turn/start", { threadId: "t1", input: input(text), ...extra })
    const done = await until((event) => event.method === "turn/completed")
    return { started, done: done.params.turn, items: events.filter((event) => event.method === "item/completed").map((event) => event.params.item) }
  }
  return { proxy, request, until, turn, input, toServer, events, asked, chosen }
}

const say = (text) => ({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } })

try {
  // Models are added to Codex's list, and native ones stay.
  const list = open()
  const { result } = await list.request("model/list")
  assert.deepEqual(result.data.map((model) => model.id), [GEMINI, "native"])
  assert.equal(result.data[0].defaultReasoningEffort, "high")
  assert.equal(result.data[0].isDefault, false)

  // Choosing one never reaches the app-server or the user's config.toml.
  await list.request("thread/start")
  await list.request("thread/settings/update", {
    threadId: "t1",
    model: GEMINI,
    collaborationMode: { mode: "default", settings: { model: GEMINI, reasoning_effort: "low", developer_instructions: null } },
  })
  const update = list.toServer.find((message) => message.method === "thread/settings/update").params
  assert.equal(update.model, null)
  assert.equal(update.collaborationMode.settings.model, "native")
  assert.equal(list.events.at(-1).params.threadSettings.model, GEMINI)
  const saved = await list.request("config/batchWrite", {
    edits: [
      { keyPath: "model", value: GEMINI, mergeStrategy: "replace" },
      { keyPath: "model_reasoning_effort", value: "low", mergeStrategy: "replace" },
    ],
  })
  assert.equal(saved.result.status, "ok")
  assert.ok(!list.toServer.some((message) => message.method === "config/batchWrite"))
  assert.deepEqual(list.chosen, [{ model: GEMINI, effort: "low" }])
  await list.request("config/batchWrite", { edits: [{ keyPath: "tui.theme", value: "x", mergeStrategy: "replace" }] })
  assert.ok(list.toServer.some((message) => message.method === "config/batchWrite"), "other settings still reach Codex")

  // With Codex's own provider, its own models keep saving normally.
  const plain = open({ ownDefaults: false })
  await plain.request("config/value/write", { keyPath: "model", value: "native", mergeStrategy: "replace" })
  assert.ok(plain.toServer.some((message) => message.method === "config/value/write"))

  // A full turn: text, an edit, an approved command and shared history.
  const seen = []
  const full = open({
    preferred: { model: GEMINI, effort: "low" },
    async runTurn(options) {
      seen.push({ mode: options.mode, effort: options.effort, messages: options.messages(seen.length > 0) })
      options.onUpdate(say("Working"))
      const edit = { toolCallId: "e1", kind: "edit", title: "File a.txt" }
      options.onUpdate({ sessionUpdate: "tool_call", status: "in_progress", ...edit })
      options.onUpdate({ sessionUpdate: "tool_call_update", status: "completed", ...edit, content: [{ type: "diff", path: path.join(work, "a.txt"), oldText: "one\ntwo\n", newText: "one\nTWO\n" }] })
      const command = { toolCallId: "c1", kind: "execute", title: "echo hi", rawInput: { CommandLine: "echo hi" } }
      options.onUpdate({ sessionUpdate: "tool_call", status: "in_progress", ...command })
      const allowed = await options.onPermission({ toolCall: command })
      options.onUpdate({ sessionUpdate: "tool_call_update", status: allowed ? "completed" : "failed", ...command, rawOutput: { exit_code: 0 }, content: [{ type: "content", content: { type: "text", text: "Command exited with code 0.\n\nCommand output:\nhi\n" } }] })
      options.onUpdate(say("Done"))
      return { usage: { total_tokens: 12, prompt_tokens: 10, completion_tokens: 2 } }
    },
  })
  const started = await full.request("thread/start")
  assert.equal(started.result.model, GEMINI, "the last chosen model opens again")
  const first = await full.turn("Do it")
  assert.equal(first.done.status, "completed")
  assert.deepEqual(first.items.map((item) => item.type), ["userMessage", "agentMessage", "fileChange", "commandExecution", "agentMessage"])
  assert.deepEqual([first.items[1].phase, first.items[4].phase], ["commentary", "final_answer"])
  assert.match(first.items[2].changes[0].diff, /^@@ -1,2 \+1,2 @@\n one\n-two\n\+TWO\n$/)
  assert.equal(first.items[3].aggregatedOutput, "hi\n")
  assert.equal(full.asked[0].method, "item/commandExecution/requestApproval")
  assert.equal(full.asked[0].params.command, "echo hi")
  assert.ok(!full.toServer.some((message) => message.method === "turn/start"), "the turn does not use Codex's provider")
  const shared = full.toServer.find((message) => message.method === "thread/inject_items").params.items
  assert.deepEqual(shared.map((item) => item.content[0].text), ["Do it", "Working", "Done"])
  assert.deepEqual([seen[0].mode, seen[0].effort], ["default", "low"])

  // What another model said meanwhile reaches Antigravity once.
  full.proxy.fromServer(JSON.stringify({ method: "item/completed", params: { threadId: "t1", item: { type: "agentMessage", text: "From native" } } }))
  await full.turn("Next")
  assert.deepEqual(seen[1].messages.map((message) => message.content?.[0]?.text ?? message.content), ["From native", "Next"])

  // Resuming shows those turns again and stays on the same model.
  const resumed = open()
  const again = await resumed.request("thread/resume", { threadId: "t1" })
  assert.equal(again.result.model, GEMINI)
  assert.deepEqual(again.result.thread.turns.map((item) => item.items[0].content[0].text), ["Do it", "Next"])

  // Permissions: declined, read-only and "never ask" do not let agy act.
  const permission = async (extra, approve) => {
    let answer
    let mode
    const session = open({
      preferred: { model: GEMINI },
      approve,
      store: createTurnStore(path.join(work, "permissions")),
      async runTurn(options) {
        mode = options.mode
        answer = await options.onPermission({ toolCall: { toolCallId: "c", kind: "execute", rawInput: { CommandLine: "x" } } })
        return {}
      },
    })
    await session.request("thread/start")
    const { done } = await session.turn("x", extra)
    return { answer, mode, status: done.status, asked: session.asked.length }
  }
  assert.equal((await permission({}, () => "decline")).answer, false)
  assert.equal((await permission({}, () => "cancel")).status, "interrupted")
  assert.deepEqual(await permission({ approvalPolicy: "never" }), { answer: false, mode: "default", status: "completed", asked: 0 })
  assert.deepEqual(await permission({ approvalPolicy: "never", sandboxPolicy: { type: "readOnly" } }), { answer: false, mode: "plan", status: "completed", asked: 0 })
  assert.equal((await permission({ approvalPolicy: "never", sandboxPolicy: { type: "dangerFullAccess" } })).answer, true)

  // Interrupting, steering and errors end the turn properly.
  const control = open({
    preferred: { model: GEMINI },
    store: createTurnStore(path.join(work, "control")),
    runTurn: ({ signal, messages, onUpdate }) =>
      new Promise((resolve, reject) => {
        const text = messages(true).at(-1).content[0].text
        if (text === "fail") reject(new Error("quota reached"))
        else if (text === "wait") signal.addEventListener("abort", () => resolve(undefined))
        else setTimeout(() => resolve(onUpdate(say(text))), 20)
      }),
  })
  await control.request("thread/start")
  const waiting = control.turn("wait")
  const running = await control.until((event) => event.method === "turn/started")
  await control.request("turn/interrupt", { threadId: "t1", turnId: running.params.turn.id })
  assert.equal((await waiting).done.status, "interrupted")
  const steering = control.turn("one")
  const active = await control.until((event) => event.method === "turn/started")
  await control.request("turn/steer", { threadId: "t1", expectedTurnId: active.params.turn.id, input: control.input("two") })
  assert.deepEqual((await steering).items.filter((item) => item.type === "agentMessage").map((item) => item.text), ["one", "two"])
  const failed = await control.turn("fail")
  assert.deepEqual([failed.done.status, failed.done.error.message], ["failed", "quota reached"])

  // The provider key never appears in the command line.
  const overrides = profileOverrides({
    model: "deepseek",
    model_provider: "atool-opencode",
    model_providers: { "atool-opencode": { name: "OpenCode Go", experimental_bearer_token: "secret-key", http_headers: { "x-a": "b" } } },
  })
  assert.ok(!overrides.args.join(" ").includes("secret-key"))
  assert.equal(overrides.env.ATOOL_CODEX_PROVIDER_KEY, "secret-key")
  assert.ok(overrides.args.includes('model_providers.atool-opencode={"name"="OpenCode Go","http_headers"={"x-a"="b"},"env_key"="ATOOL_CODEX_PROVIDER_KEY"}'))

  assert.equal(unifiedDiff("a\nb\nc\nd\ne\nf\n", "a\nb\nc\nd\nX\ne\nf\n"), "@@ -2,5 +2,6 @@\n b\n c\n d\n+X\n e\n f\n")
  console.log(`OK Antigravity models inside Codex (${process.platform})`)
} finally {
  fs.rmSync(work, { recursive: true, force: true })
}
