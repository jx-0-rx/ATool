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
import { atoolCodexModels, codexCliStateFile } from "../../app/scripts/atool-codex.mjs"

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

function open({ runTurn = async () => ({}), preferred, approve = () => "accept", ownDefaults = true, store = createTurnStore(path.join(work, "turns")), results: extra = {}, ...options } = {}) {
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
    ...extra,
  }
  const proxy = new CodexAntigravityProxy({
    models,
    ...options,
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
        proxy.fromServer(JSON.stringify({ id: message.id, result: results[message.method]?.(message.params) ?? {} }))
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

  // `atool codex`: Codex's own models stay first, and choosing an ATool model never reaches config.toml.
  const bridge = open({ nativeFirst: true, ownDefaults: false, preferred: {} })
  assert.deepEqual((await bridge.request("model/list")).result.data.map((model) => model.id), ["native", GEMINI])
  await bridge.request("config/batchWrite", {
    edits: [
      { keyPath: "model", value: GEMINI, mergeStrategy: "replace" },
      { keyPath: "model_reasoning_effort", value: "high", mergeStrategy: "replace" },
    ],
  })
  assert.ok(!bridge.toServer.some((message) => message.method === "config/batchWrite"))
  assert.deepEqual(bridge.chosen, [{ model: GEMINI, effort: "high" }])

  // The bridge only adds Antigravity and OpenCode's other providers; Codex's native models stay Codex's own.
  assert.deepEqual(
    atoolCodexModels(
      [{ id: "opencode/free", runner: "OpenCode" }, { id: "claude-agent/opus", runner: "OpenCode" }],
      [{ id: "antigravity/gemini", runner: "Antigravity" }],
    ).map((model) => [model.id, model.runner]),
    [["antigravity/gemini", "Antigravity"], ["opencode/free", "OpenCode"], ["claude-agent/opus", "OpenCode"]],
  )
  assert.equal(codexCliStateFile({ ATOOL_CODEX_CLI_STATE: path.join(work, "cli-state.json") }), path.join(work, "cli-state.json"))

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

  // The Codex app: its own models come first and the chosen one is its default.
  const app = open({
    inApp: true,
    ownDefaults: false,
    preferred: { model: GEMINI, effort: "low" },
    results: { "config/read": () => ({ config: { model: "native", model_reasoning_effort: "medium" } }) },
  })
  assert.deepEqual((await app.request("model/list")).result.data.map((model) => model.displayName), ["Native", "Gemini Test · Antigravity"])
  assert.deepEqual((await app.request("config/read")).result.config, { model: GEMINI, model_reasoning_effort: "low" })
  await app.request("config/value/write", { keyPath: "model", value: "native", mergeStrategy: "replace" })
  assert.equal((await app.request("config/read")).result.config.model, "native", "choosing a Codex model again removes ATool's default")
  assert.deepEqual(app.chosen, [{}])

  // A first list that is still loading does not leave the menu without models.
  let loaded
  const late = open({ inApp: true, modelsReady: new Promise((resolve) => { loaded = resolve }), models: [] })
  const listing = late.request("model/list")
  late.proxy.setModels(models)
  loaded()
  assert.equal((await listing).result.data.length, 2)

  // The app reads history in pages, and Codex does not have these turns.
  const pages = createTurnStore(path.join(work, "pages"))
  const native = [{ id: "n1", startedAt: 1, items: [{ type: "userMessage", content: [{ type: "text", text: "first" }] }, { type: "agentMessage", text: "from native" }] }]
  const paged = () => ({
    store: pages,
    inApp: true,
    results: {
      "thread/resume": () => ({ thread: { id: "t1", historyMode: "paginated", turns: [] }, model: "native", reasoningEffort: "medium", cwd: work, approvalPolicy: "on-request", sandbox: { type: "workspaceWrite" } }),
      "thread/fork": () => ({ thread: { id: "t2", historyMode: "paginated", turns: [] }, model: "native", cwd: work, approvalPolicy: "on-request", sandbox: { type: "workspaceWrite" } }),
      "thread/turns/list": () => ({ data: [...native].reverse(), nextCursor: null }),
      "thread/read": () => ({ thread: { id: "t1", turns: [] } }),
    },
  })
  const told = []
  const history = open({ ...paged(), runTurn: async (options) => { told.push({ key: options.sessionKey, messages: options.messages(false) }); options.onUpdate(say(`answer ${told.length}`)); return {} } })
  await history.request("thread/resume", { threadId: "t1" })
  const one = await history.turn("one", { model: GEMINI })
  const two = await history.turn("two")
  const texts = (messages) => messages.map((message) => message.content?.[0]?.text ?? message.content)
  assert.deepEqual(texts(told[0].messages), ["first", "from native", "one"], "a resumed thread knows what Codex's models said")
  const items = await history.request("thread/items/list", { threadId: "t1", turnId: one.done.id, sortDirection: "desc" })
  assert.deepEqual(items.result.data.map((entry) => [entry.turnId, entry.item.type]), [[one.done.id, "agentMessage"], [one.done.id, "userMessage"]])
  const read = await history.request("thread/items/read", { threadId: "t1", turnId: one.done.id, itemIds: [items.result.data[0].item.id] })
  assert.equal(read.result.data[0].item.text, "answer 1")
  assert.ok(!history.toServer.some((message) => message.method.startsWith("thread/items/")))

  // Branching from a turn takes only what came before it.
  await history.request("thread/fork", { threadId: "t1", lastTurnId: one.done.id })
  assert.deepEqual(pages.read("t2").turns.map((turn) => turn.id), [one.done.id])
  assert.ok(!JSON.stringify(history.toServer.find((message) => message.method === "thread/fork")).includes(one.done.id))

  // Codex does not save a temporary chat, so ATool must not either.
  const temporary = createTurnStore(path.join(work, "temporary"))
  const hidden = open({
    store: temporary,
    preferred: { model: GEMINI },
    results: { "thread/start": () => ({ thread: { id: "t1", ephemeral: true, turns: [] }, model: "native", cwd: work, approvalPolicy: "never", sandbox: { type: "readOnly" } }) },
  })
  await hidden.request("thread/start")
  await hidden.turn("secret")
  assert.equal(temporary.read("t1").turns.length, 1)
  assert.ok(!fs.existsSync(path.join(work, "temporary")))

  // Editing a message removes it and what followed, also for the agent.
  const reverted = await history.request("thread/revert", { threadId: "t1", beforeTurnId: two.done.id })
  assert.equal(reverted.result.thread.model, GEMINI)
  assert.ok(!history.toServer.some((message) => message.method === "thread/revert"), "Codex does not know that turn")
  await history.turn("two again")
  assert.deepEqual(texts(told[2].messages), ["first", "from native", "one", "answer 1", "two again"])
  assert.notEqual(told[2].key, told[1].key)

  // Messages sent during a turn wait for it, and stay after a stop.
  const waits = []
  const queued = open({
    preferred: { model: GEMINI },
    store: createTurnStore(path.join(work, "queue")),
    runTurn: ({ signal, messages, onUpdate }) => new Promise((resolve) => {
      const text = messages(true).at(-1).content[0].text
      waits.push({ text, finish: () => { onUpdate(say(text)); resolve({}) } })
      signal.addEventListener("abort", () => resolve(undefined))
    }),
  })
  const add = async (text) => (await queued.request("thread/queue/add", { threadId: "t1", input: queued.input(text), clientUserMessageId: text })).result.queuedSubmission.id
  const waiting2 = async () => (await queued.request("thread/queue/list", { threadId: "t1" })).result.data.map((item) => item.clientUserMessageId)
  const turnOf = async (count) => { while (waits.length < count) await new Promise((resolve) => setTimeout(resolve, 5)) }
  await queued.request("thread/start")
  await queued.request("turn/start", { threadId: "t1", input: queued.input("a") })
  await add("b")
  const c = await add("c")
  await add("d")
  assert.equal((await queued.request("thread/queue/delete", { threadId: "t1", queuedSubmissionId: c })).result.deleted, true)
  assert.deepEqual(await waiting2(), ["b", "d"])
  await turnOf(1)
  waits[0].finish()
  await turnOf(2)
  assert.deepEqual([waits[1].text, await waiting2()], ["b", ["d"]])
  const active2 = queued.events.findLast((event) => event.method === "turn/started").params.turn.id
  await queued.request("turn/interrupt", { threadId: "t1", turnId: active2 })
  await queued.until((event) => event.method === "turn/completed" && event.params.turn.status === "interrupted")
  assert.deepEqual(await waiting2(), ["d"])
  assert.equal((await queued.request("thread/queue/start", { threadId: "t1" })).result.turn.status, "inProgress")
  await turnOf(3)
  assert.equal(waits[2].text, "d")
  assert.ok(!queued.toServer.some((message) => message.method.startsWith("thread/queue/")))

  // OpenCode's calls: a tool is shown once its input is known, and a silent refusal is explained.
  const openCode = open({
    models: [{ id: "opencode/free", upstreamId: "opencode/free", name: "Free", group: "OpenCode API", runner: "OpenCode", variants: ["max", "odd"], defaultVariant: "max" }],
    preferred: { model: "opencode/free" },
    store: createTurnStore(path.join(work, "opencode")),
    async runTurn(options) {
      const update = (sessionUpdate, extra) => options.onUpdate({ sessionUpdate, toolCallId: "w", ...extra })
      update("tool_call", { status: "pending", kind: "edit", title: "write", rawInput: {} })
      update("tool_call_update", { status: "in_progress", kind: "edit", title: "write", rawInput: { path: "n.txt", content: "N" }, locations: [{ path: path.join(work, "n.txt") }] })
      const allowed = options.fullAccess || (await options.onPermission({ toolCall: { toolCallId: "w", kind: "edit", content: [{ type: "diff", path: path.join(work, "n.txt"), oldText: null, newText: "N" }] } }))
      update("tool_call_update", { status: allowed ? "completed" : "failed", content: [] })
      return { usage: { total_tokens: 90, prompt_tokens: 80, completion_tokens: 10 }, contextUsed: 30 }
    },
  })
  assert.deepEqual((await openCode.request("model/list")).result.data[0].supportedReasoningEfforts.map((level) => level.reasoningEffort), ["max"])
  await openCode.request("thread/start")
  const written = await openCode.turn("x")
  assert.deepEqual([openCode.asked[0].method, openCode.asked[0].params.reason.startsWith("OpenCode wants")], ["item/fileChange/requestApproval", true])
  assert.deepEqual([written.items[1].type, written.items[1].changes[0].diff, written.items[1].status], ["fileChange", "N", "completed"])
  assert.equal(openCode.events.find((event) => event.method === "thread/tokenUsage/updated").params.tokenUsage.last.totalTokens, 30)
  const silent = await openCode.turn("x", { approvalPolicy: "never" })
  assert.match(silent.items.at(-1).text, /outside Codex's sandbox/)
  const full2 = await openCode.turn("x", { approvalPolicy: "never", sandboxPolicy: { type: "dangerFullAccess" } })
  assert.deepEqual([full2.items[1].changes[0].diff, openCode.asked.length], ["N", 1])

  // A Codex server that stops answering does not block the session.
  const lost = []
  const quiet = new CodexAntigravityProxy({
    models,
    store: createTurnStore(path.join(work, "quiet")),
    runTurn: async () => ({}),
    sendClient: () => {},
    sendServer: (raw) => lost.push(JSON.parse(raw)),
    serverTimeoutMs: 40,
  })
  await assert.rejects(quiet.askServer("thread/read", {}), /Codex did not answer thread\/read/)
  assert.equal(quiet.own.size, 0)
  quiet.fromServer(JSON.stringify({ id: lost[0].id, result: {} }))
  // A question to the user waits, and ends when its turn is stopped.
  const stopped = new AbortController()
  const question = quiet.ask(quiet.toClient, "item/commandExecution/requestApproval", {}, stopped.signal)
  assert.equal(await Promise.race([question, new Promise((resolve) => setTimeout(resolve, 120, "waiting"))]), "waiting")
  stopped.abort(new Error("stopped"))
  await assert.rejects(question, /stopped/)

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
