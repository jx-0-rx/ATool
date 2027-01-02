// Offline tests for conversations: readers, copies, sync, messages and hooks.
// Everything runs in a temporary home folder with a fake OpenCode service.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const home = fs.mkdtempSync(path.join(os.tmpdir(), "atool-conversations-"))
const project = path.join(home, "project")
fs.mkdirSync(project)
for (const key of ["CODEX_HOME", "CLAUDE_CONFIG_DIR", "ATOOL_CONVERSATIONS_DIR", "XDG_STATE_HOME", "ATOOL_OPENCODE_SERVICE_FILE", "ATOOL_GEMINI_DIR"]) delete process.env[key]
process.env.HOME = home
process.env.USERPROFILE = home
// Codex finds the real home by itself, so it needs its own folder set.
process.env.CODEX_HOME = path.join(home, ".codex")
const state = path.join(home, ".config", "opencode", "atool-conversations")

const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === "string" ? value : value.map((entry) => JSON.stringify(entry)).join("\n") + "\n")
  return file
}

// ---- a fake OpenCode service with one session per ID
const sessions = new Map()
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://test")
  let body = ""
  for await (const chunk of request) body += chunk
  const input = body ? JSON.parse(body) : {}
  const send = (value, status = 200) => {
    response.statusCode = status
    response.end(JSON.stringify(value))
  }
  assert.match(request.headers.authorization, /^Basic /)
  if (url.pathname === "/api/experimental/session/import") {
    sessions.set(input.info.id, { info: input.info, messages: input.messages, inbox: [] })
    return send({ data: input.info })
  }
  if (url.pathname === "/api/session") return send({ data: [...sessions.values()].map((entry) => entry.info), cursor: {} })
  const [, id, rest] = /^\/api\/session\/([^/]+)\/?(.*)$/.exec(url.pathname)
  const session = sessions.get(id)
  if (!session) return send({ message: "Session not found" }, 404)
  if (rest === "message") {
    // Pages of 2 messages, in the order asked for.
    const [order, start] = (url.searchParams.get("cursor") || `${url.searchParams.get("order")}:0`).split(":")
    const list = order === "desc" ? [...session.messages].reverse() : session.messages
    const next = Number(start) + 2
    return send({ data: list.slice(Number(start), next), cursor: next < list.length ? { next: `${order}:${next}` } : {} })
  }
  if (rest === "inbox") return send({ data: session.inbox })
  if (rest === "synthetic") {
    assert.equal(input.resume, false, "copied turns must not start a model")
    session.inbox.push({ id: `msg_${session.inbox.length}`, type: "synthetic", time: { created: Date.now() }, payload: input })
    session.info.time.updated += 1
    return send({ data: {} })
  }
  return send({ data: session.info })
})
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
write(path.join(home, ".local", "state", "opencode", "service.json"), JSON.stringify({ url: `http://127.0.0.1:${server.address().port}`, password: "test" }))

const load = (name) => import(new URL(`../../app/scripts/conversations/${name}`, import.meta.url))
const { goneError, splitCopiedReply, copiedReplyHeader, withoutEnvelope, parseReference } = await load("common.mjs")
const { listConversations, readConversation, readers } = await load("readers.mjs")
const { writers, codexIsOpen } = await load("writers.mjs")
const { copyTitle, setSyncAll, startSync, stopSync, syncOnce, copyConversation, readLinks } = await load("links.mjs")
const { admitMessage, envelope } = await load("messages.mjs")
const { exportFile, importFile, parseExport } = await load("files.mjs")

const tests = []
const test = (name, run) => tests.push([name, run])

// ---- fixtures
const claudeId = "11111111-1111-4111-8111-111111111111"
const claudeFile = path.join(home, ".claude", "projects", "p", `${claudeId}.jsonl`)
const claudeEntry = (uuid, parentUuid, type, content, extra = {}) => ({
  uuid, parentUuid, type, isSidechain: false, cwd: project, sessionId: claudeId, entrypoint: "cli", timestamp: "2026-01-01T00:00:00.000Z",
  message: { role: type, content, ...(type === "assistant" ? { model: "claude-test", stop_reason: "end_turn" } : {}) }, ...extra,
})
write(claudeFile, [
  { type: "ai-title", aiTitle: "Claude title" },
  claudeEntry("a", null, "user", "First question"),
  claudeEntry("b", "a", "assistant", [{ type: "thinking", thinking: "secret" }, { type: "tool_use", name: "Read", input: { file_path: "a.txt" } }], { message: { role: "assistant", model: "claude-test", stop_reason: "tool_use", content: [{ type: "thinking", thinking: "secret" }, { type: "tool_use", name: "Read", input: { file_path: "a.txt" } }] } }),
  claudeEntry("c", "b", "user", [{ type: "tool_result", content: "file text" }]),
  claudeEntry("d", "c", "assistant", [{ type: "text", text: "First answer" }]),
  claudeEntry("x", "d", "user", "Abandoned branch"),
  claudeEntry("e", "d", "user", [{ type: "text", text: "Second question <system-reminder>hidden</system-reminder>" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } }]),
  claudeEntry("m", "e", "user", "<local-command-stdout>x</local-command-stdout>"),
  claudeEntry("f", "m", "assistant", [{ type: "text", text: "Second answer" }]),
])

const codexId = "22222222-2222-4222-8222-222222222222"
const codexFile = path.join(home, ".codex", "sessions", "2026", "01", "01", `rollout-2026-01-01T00-00-00-${codexId}.jsonl`)
const item = (payload, type = "response_item") => ({ timestamp: "2026-01-01T00:00:00.000Z", type, payload })
const message = (role, text) => item({ type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] })
write(codexFile, [
  item({ id: codexId, cwd: project, source: "cli", timestamp: "2026-01-01T00:00:00.000Z" }, "session_meta"),
  message("developer", "system text"),
  message("user", "<environment_context>\n<cwd>x</cwd>\n</environment_context>"),
  item({ model: "gpt-test" }, "turn_context"),
  message("user", "Codex question"),
  item({ type: "reasoning", summary: [], encrypted_content: "secret" }),
  item({ type: "function_call", name: "shell", arguments: '{"command":["ls","-la"]}' }),
  message("assistant", "Codex answer"),
  item({ type: "task_complete" }, "event_msg"),
  message("user", "Still running"),
])

const agyId = "33333333-3333-4333-8333-333333333333"
const step = (step_index, type, content, extra = {}) => ({ step_index, type, status: "DONE", created_at: "2026-01-01T00:00:00Z", content, ...extra })
write(path.join(home, ".gemini", "antigravity-cli", "brain", agyId, ".system_generated", "logs", "transcript_full.jsonl"), [
  step(0, "USER_INPUT", "<USER_REQUEST>\nAntigravity question\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nnoise\n</ADDITIONAL_METADATA>"),
  step(1, "PLANNER_RESPONSE", "", { thinking: "secret", tool_calls: [{ name: "run_command", args: { CommandLine: "ls" } }], model: "gemini-test" }),
  step(2, "PLANNER_RESPONSE", "Antigravity answer", { model: "gemini-test" }),
  step(3, "USER_INPUT", "<USER_REQUEST>\nCopied question\n</USER_REQUEST>"),
  step(4, "SYSTEM_MESSAGE", `The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\nThe following system message was injected by a PreInvocation hook:\n${copiedReplyHeader("codex")}\nCopied answer\n</SYSTEM_MESSAGE>`),
])

const agyConversations = path.join(home, ".gemini", "antigravity-cli", "conversations")
write(path.join(agyConversations, `${agyId}.db`), "")
const deletedId = "55555555-5555-4555-8555-555555555555"
write(path.join(home, ".gemini", "antigravity-cli", "brain", deletedId, ".system_generated", "logs", "transcript_full.jsonl"), [step(0, "USER_INPUT", "Deleted question")])

// ---- tests
test("reads the current branch of a Claude Code conversation without hidden text", async () => {
  const before = fs.readFileSync(claudeFile)
  const conversation = await readConversation({ harness: "claude", id: claudeId })
  assert.equal(conversation.title, "Claude title")
  assert.deepEqual(conversation.turns.map((turn) => [turn.user, turn.reply, turn.done]), [["First question", "First answer", true], ["Second question", "Second answer", true]])
  assert.deepEqual(conversation.turns[0].tools, [{ name: "Read", detail: "a.txt" }])
  assert.equal(conversation.turns[1].images.length, 1)
  assert.ok(!JSON.stringify(conversation).includes("secret") && !JSON.stringify(conversation).includes("hidden"))
  assert.deepEqual(fs.readFileSync(claudeFile), before)
})

test("reads Codex and Antigravity conversations", async () => {
  const codex = await readConversation({ harness: "codex", id: codexId })
  assert.equal(codex.title, "Codex question")
  assert.equal(codex.model, "gpt-test")
  assert.deepEqual(codex.turns.map((turn) => [turn.user, turn.reply, turn.done]), [["Codex question", "Codex answer", true], ["Still running", "", false]])
  assert.deepEqual(codex.turns[0].tools, [{ name: "shell", detail: "ls -la" }])
  const antigravity = await readConversation({ harness: "antigravity", id: agyId })
  assert.deepEqual(antigravity.turns.map((turn) => [turn.user, turn.reply, turn.done, turn.from]), [["Antigravity question", "Antigravity answer", true, undefined], ["Copied question", "Copied answer", true, "codex"]])
  assert.ok(!JSON.stringify([codex, antigravity]).includes("secret"))
})

test("lists every app, filters, and reports the one that fails", async () => {
  const { conversations, errors } = await listConversations()
  assert.deepEqual(new Set(conversations.map((entry) => entry.harness)), new Set(["claude", "codex", "antigravity"]))
  assert.deepEqual(errors, {})
  assert.ok(!conversations.some((entry) => entry.id === deletedId), "deleted conversations are not listed")
  await assert.rejects(async () => readers.antigravity.revision(deletedId), { code: "GONE" })
  assert.equal((await listConversations({ query: "claude TITLE" })).conversations.length, 1)
  assert.equal((await listConversations({ directory: project })).conversations.length, 2)
  process.env.ATOOL_OPENCODE_SERVICE_FILE = path.join(home, "missing.json")
  const failed = await listConversations()
  delete process.env.ATOOL_OPENCODE_SERVICE_FILE
  assert.match(failed.errors.opencode, /not running/)
  assert.equal(failed.conversations.length, 3)
})

test("reads only the latest turns of a long OpenCode conversation", async () => {
  const messages = Array.from({ length: 10 }, (_, index) => [{ id: `u${index}`, type: "user", text: `Q${index}`, time: { created: index } }, { id: `a${index}`, type: "assistant", content: [{ type: "text", text: `A${index}` }], finish: "stop", time: { created: index, completed: index } }]).flat()
  sessions.set("ses_long", { info: { id: "ses_long", title: "Long", time: {} }, messages, inbox: [] })
  const latest = await readConversation({ harness: "opencode", id: "ses_long" }, { last: 3 })
  const all = await readConversation({ harness: "opencode", id: "ses_long" })
  sessions.delete("ses_long")
  assert.deepEqual([latest.turns.map((turn) => turn.user + turn.reply), latest.more], [["Q7A7", "Q8A8", "Q9A9"], true])
  assert.deepEqual([all.turns.length, all.turns[0].user, all.more], [10, "Q0", false])
})

test("rejects references that are not app:ID", async () => {
  assert.deepEqual(parseReference("codex:abc-1"), { harness: "codex", id: "abc-1" })
  for (const wrong of ["codex", "other:1", "codex:../x", "codex:.", "codex:..", "codex:a..b", "codex:a b", "codex:a&calc"]) {
    assert.throws(() => parseReference(wrong))
  }
  const { openConversation } = await load("open.mjs")
  await assert.rejects(() => openConversation({ harness: "antigravity", id: ".." }), /Invalid conversation reference/)
})

test("syncs new turns both ways, once, and never bounces a copy back", async () => {
  const claudeCopy = await copyConversation({ harness: "codex", id: codexId }, "claude")
  const openCodeCopy = await copyConversation({ harness: "codex", id: codexId }, "opencode")
  assert.equal((await copyConversation({ harness: "codex", id: codexId }, "claude")).created, false)
  const ids = { codex: codexId, claude: claudeCopy.id, opencode: openCodeCopy.id }
  const users = async (harness) => (await readConversation({ harness, id: ids[harness] })).turns.map((turn) => turn.user)
  assert.deepEqual(await users("claude"), ["Codex question"])
  assert.deepEqual(await users("opencode"), ["Codex question"])
  await startSync({ harness: "codex", id: codexId }, ["claude", "opencode"])

  // Codex finishes its turn and Claude Code gets a new one at the same time.
  fs.appendFileSync(codexFile, [message("assistant", "Now done"), item({ type: "task_complete" }, "event_msg")].map((entry) => JSON.stringify(entry)).join("\n") + "\n")
  await writers.claude.append(ids.claude, [{ at: Date.now(), user: "From Claude", reply: "Yes", tools: [], images: [] }])
  while (await syncOnce());
  for (const harness of Object.keys(ids)) assert.deepEqual((await users(harness)).sort(), ["Codex question", "From Claude", "Still running"], harness)
  const sizes = () => Object.keys(ids).map((harness) => (harness === "opencode" ? sessions.get(ids.opencode).inbox.length : fs.statSync(harness === "codex" ? codexFile : fs.globSync?.(path.join(home, ".claude", "projects", "*", `${ids.claude}.jsonl`))[0] ?? codexFile).size))
  const settled = sizes()
  for (let pass = 0; pass < 3; pass += 1) assert.equal(await syncOnce(), 0)
  assert.deepEqual(sizes(), settled)

  // A copy the user deleted leaves the sync and is not made again.
  sessions.delete(ids.opencode)
  for (let pass = 0; pass < 4; pass += 1) await syncOnce()
  assert.deepEqual(Object.keys(readLinks().links[0].members).sort(), ["claude", "codex"])
  assert.equal((await stopSync({ harness: "codex", id: codexId })).stopped, true)
  assert.equal(readLinks().links[0].sync, false)
})

test("sync all is off by default and only takes conversations used after it is on", async () => {
  assert.equal(readLinks().syncAll, false)
  const linked = readLinks().links.length
  await setSyncAll(true)
  const id = await writers.claude.create({ title: "New one", directory: project, turns: [{ at: Date.now(), user: "New question", reply: "New answer", tools: [], images: [] }] })
  await syncOnce()
  const added = readLinks().links.slice(linked)
  assert.deepEqual(added.map((link) => [link.members.claude.id, link.sync]), [[id, true]], "old conversations are left alone")
  assert.equal(sessions.get(added[0].members.opencode.id).info.title, "New one (from Claude Code)")
  assert.equal(copyTitle({ title: "New one (from Claude Code)", harness: "opencode" }), "New one (from OpenCode)")
  await setSyncAll(false)
})

test("numbers the lines it adds to Codex conversations that number theirs", async () => {
  const id = "33333333-3333-4333-8333-333333333333"
  const file = path.join(path.dirname(codexFile), `rollout-2026-01-01T00-00-01-${id}.jsonl`)
  const numbered = [item({ id, cwd: project, source: "cli", history_mode: "paginated" }, "session_meta"), message("user", "First"), message("assistant", "One"), item({ type: "task_complete" }, "event_msg")]
  write(file, numbered.map((entry, ordinal) => ({ ...entry, ordinal })))
  const lines = () => fs.readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line))
  const turns = ["Second", "Third"].map((user) => ({ at: Date.now(), user, reply: `${user} answer`, tools: [], images: [], from: "opencode" }))
  assert.equal(await writers.codex.append(id, turns), true)
  assert.deepEqual(lines().map((line) => line.ordinal), lines().map((_, index) => index))
  const items = lines().filter((line) => line.payload.type === "item_completed").map((line) => line.payload)
  assert.deepEqual(items.map(({ item }) => [item.type, item.content[0].text, item.phase]), [["UserMessage", "Second", undefined], ["AgentMessage", "Second answer", "final_answer"], ["UserMessage", "Third", undefined], ["AgentMessage", "Third answer", "final_answer"]])
  assert.ok(items.every((entry) => entry.thread_id === id))
  assert.deepEqual((await readConversation({ harness: "codex", id })).turns.map((turn) => [turn.user, turn.reply]), [["First", "One"], ["Second", "Second answer"], ["Third", "Third answer"]])

  // A conversation with a last line that has no number is left as it is.
  fs.appendFileSync(file, `${JSON.stringify(message("user", "Unnumbered"))}\n`)
  const before = fs.readFileSync(file, "utf8")
  await assert.rejects(writers.codex.append(id, turns), /nothing was added/)
  assert.equal(fs.readFileSync(file, "utf8"), before)
  fs.rmSync(file)
})

test("does not write to a conversation that is open in Claude Code without the hook", async () => {
  const { id } = await copyConversation({ harness: "antigravity", id: agyId }, "claude")
  const sessionFile = write(path.join(home, ".claude", "sessions", `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: id }))
  const turn = { at: Date.now(), user: "Synced question", reply: "Synced answer", tools: [], images: [], from: "codex" }
  assert.equal(await writers.claude.append(id, [turn]), false)

  const hook = path.join(repo, "app", "claude-code-plugin", "hooks", "conversations-hook.mjs")
  const run = (action, input = {}) => spawnSync(process.execPath, [hook, action], { input: JSON.stringify({ session_id: id, ...input }), encoding: "utf8" })
  assert.ok(JSON.parse(run("start").stdout).hookSpecificOutput.watchPaths.length === 2)
  assert.equal(await writers.claude.append(id, [turn]), true)
  const synced = path.join(state, "claude", "synced", `${id}.json`)
  assert.match(JSON.parse(run("notice", { file_path: synced }).stdout).systemMessage, /added a turn from Codex: Synced question/)
  assert.match(JSON.parse(run("prompt").stdout).hookSpecificOutput.additionalContext, /Synced answer/)
  assert.equal(run("prompt").stdout, "", "turns are given once")

  const waiting = write(path.join(state, "claude", "messages", `${id}.json`), JSON.stringify({ text: "Hello" }))
  const woke = run("message", { file_path: waiting })
  assert.deepEqual([woke.status, woke.stderr], [2, "Hello"])
  assert.equal(run("message", { file_path: waiting }).status, 0)

  // Turns still waiting when it closes become normal messages.
  await writers.claude.append(id, [turn])
  fs.rmSync(sessionFile)
  await writers.claude.append(id, [])
  assert.equal((await readConversation({ harness: "claude", id })).turns.at(-1).user, "Synced question")
  assert.ok(!fs.existsSync(synced))
})

test("the Antigravity hook only answers the message it was prepared for", () => {
  const hook = path.join(repo, "app", "antigravity-plugin", "hooks", "conversations-hook.mjs")
  const file = path.join(state, "antigravity", "steps", "conv-1.json")
  const prepare = (expires) => write(file, JSON.stringify({ match: "Copied question", injectSteps: [{ userMessage: "x" }], terminationBehavior: "terminate", expires }))
  const run = (input) => JSON.parse(spawnSync(process.execPath, [hook], { input: JSON.stringify({ conversationId: "conv-1", invocationNum: 0, ...input }), encoding: "utf8" }).stdout)
  prepare(Date.now() + 60_000)
  assert.deepEqual(run({ lastUserInput: "The user's own message" }), {})
  assert.deepEqual(run({ lastUserInput: "Copied question", invocationNum: 1 }), {})
  assert.deepEqual(run({ lastUserInput: "Copied question" }), { injectSteps: [{ userMessage: "x" }], terminationBehavior: "terminate" })
  assert.deepEqual(run({ lastUserInput: "Copied question" }), {}, "used once")
  prepare(Date.now() - 1)
  assert.deepEqual(run({ lastUserInput: "Copied question" }), {})
  assert.deepEqual(run({ conversationId: "../../x" }), {})
})

test("limits messages between agents", () => {
  const at = (harness, id) => ({ harness, id })
  const ledger = []
  const send = (from, to) => {
    const entry = admitMessage(ledger, { from, to })
    ledger.push(entry)
    return entry
  }
  assert.throws(() => send(at("codex", "1"), at("codex", "1")), /itself/)
  assert.equal(send(at("codex", "1"), at("claude", "1")).hop, 1)
  assert.throws(() => send(at("claude", "1"), at("codex", "1")), /already waiting/)
  assert.equal(send(at("claude", "1"), at("opencode", "1")).hop, 2)
  assert.equal(send(at("opencode", "1"), at("antigravity", "1")).hop, 3)
  assert.equal(send(at("antigravity", "1"), at("codex", "2")).hop, 4)
  assert.throws(() => send(at("codex", "2"), at("claude", "9")), /4 agents/)
  for (const entry of ledger) entry.open = false
  ledger.length = 0
  for (let turn = 0; turn < 8; turn += 1) send(...(turn % 2 ? [at("codex", "1"), at("claude", "1")] : [at("claude", "1"), at("codex", "1")])).open = false
  assert.throws(() => send(at("claude", "1"), at("codex", "1")), /Ask the user/)
  const note = envelope({ from: at("codex", "1"), hop: 1, tag: "ab12" }, "Hi")
  assert.match(note, /^\[Message from Codex through ATool, hop 1 of 4, #ab12\]/)
  assert.equal(withoutEnvelope(note), "[Message from the Codex agent]\n\nHi")
})

test("exports and imports files, and refuses other files", async () => {
  const markdown = fs.readFileSync(await exportFile({ harness: "claude", id: claudeId }, { out: path.join(home, "out.md") }), "utf8")
  assert.match(markdown, /^# Claude title/)
  assert.match(markdown, /## User\n\nFirst question\n\n## Claude Code\n\nFirst answer/)
  const file = await exportFile({ harness: "claude", id: claudeId }, { format: "json", out: path.join(home, "out.json") })
  const id = await importFile(file, "claude", { directory: project })
  const copy = await readConversation({ harness: "claude", id })
  assert.deepEqual(copy.turns.map((turn) => turn.user), ["First question", "Second question"])
  assert.equal(copy.turns[1].images[0].data, "AAAA")
  for (const wrong of ["no", "{}", '{"format":"atool-conversation","turns":[]}']) assert.throws(() => parseExport(wrong))
})

test("recognizes copied replies and missing conversations", async () => {
  assert.deepEqual(splitCopiedReply(`${copiedReplyHeader("claude")}\nHi`), { from: "claude", text: "Hi" })
  assert.deepEqual(splitCopiedReply(`${copiedReplyHeader()}\nHi`), { from: undefined, text: "Hi" })
  assert.equal(splitCopiedReply("Hi"), undefined)
  assert.equal(codexIsOpen("missing"), false)
  for (const harness of ["opencode", "claude", "codex", "antigravity"]) {
    await assert.rejects(async () => readers[harness].revision("44444444-4444-4444-8444-444444444444"), { code: "GONE", message: goneError(harness).message })
  }
})

let failed = 0
for (const [name, run] of tests) {
  try {
    await run()
    console.log(`ok - ${name}`)
  } catch (error) {
    failed += 1
    console.error(`FAILED - ${name}\n${error?.stack || error}`)
  }
}
server.close()
fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
if (failed) process.exit(1)
console.log(`Conversations: ${tests.length} checks passed`)
process.exit(0)
