// Isolated lab shared by smoke-formats.mjs and smoke-stress.mjs: the real gateway
// running against a fake HOME, a fake OpenCode service, fake upstream providers and
// fake `codex` and `agy` programs. No accounts, no windows and no outside network.
import { spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const GATEWAY = path.join(ROOT, "app", "scripts", "opencode-gateway.mjs")

// One gateway model per kind of backend.
export const MODELS = {
  chat: "lmstudio/omni",
  chatImages: "lmstudio/images",
  chatText: "lmstudio/text",
  anthropic: "anthropic/claude-lab",
  gemini: "google/gemini-lab",
  responses: "responses/resp-lab",
  opencode: "claude-agent/opus",
  codex: "codex/gpt-lab",
  antigravity: "antigravity/gemini-lab",
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    req.on("data", (chunk) => chunks.push(chunk))
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    req.on("error", () => resolve(""))
  })
}

function json(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json" })
  res.end(JSON.stringify(payload))
}

/** The last `MODE:name` found in a request picks how the fake backend behaves. */
function modeOf(raw) {
  return [...String(raw).matchAll(/MODE:([a-z-]+)/g)].at(-1)?.[1] || "ok"
}

async function pump(res, frame, bytes) {
  let sent = 0
  while (sent < bytes && !res.destroyed) {
    sent += frame.length
    if (!res.write(frame)) {
      await new Promise((resolve) => {
        const done = () => {
          res.off("drain", done)
          res.off("close", done)
          resolve()
        }
        res.once("drain", done)
        res.once("close", done)
      })
    }
  }
  return sent
}

const FAKE_CODEX = `
const fs = require("node:fs")
const readline = require("node:readline")
const log = process.env.LAB_CODEX_LOG
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n")
let turn = 0
let waiting = null
let tools = []
const finish = (status = "completed", error) => write({ method: "turn/completed", params: { turn: { id: "t" + turn, status, error } } })
if (process.argv.includes("--version")) { console.log("codex-cli 9.9.9"); process.exit(0) }
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  let message
  try { message = JSON.parse(line) } catch { return }
  if (message.method !== "model/list") fs.appendFileSync(log, line + "\\n")
  if (message.method === "initialize") return write({ id: message.id, result: {} })
  if (message.method === "model/list") return write({ id: message.id, result: { data: [{ id: "gpt-lab", model: "gpt-lab", displayName: "GPT Lab", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }], defaultReasoningEffort: "low", inputModalities: ["text", "image"] }] } })
  if (message.method === "thread/start") tools = (message.params.dynamicTools || []).map((tool) => tool.name)
  const reserved = tools.find((name) => name.startsWith("mcp__") || name === "exec_command")
  if (message.method === "thread/start" && reserved) return write({ id: message.id, error: { code: -32600, message: "dynamic tool name is reserved: " + reserved } })
  if (message.method === "thread/start") return write({ id: message.id, result: { thread: { id: "thread-" + process.pid } } })
  if (message.method === "turn/start") {
    turn += 1
    write({ id: message.id, result: { turn: { id: "t" + turn } } })
    const mode = [...line.matchAll(/MODE:([a-z-]+)/g)].at(-1)?.[1] || "ok"
    if (mode === "crash") process.exit(7)
    if (mode === "hang") return
    if (mode === "error") return finish("failed", { message: "lab codex failure" })
    if (mode === "garbage") process.stdout.write("this is not json\\n{\\"broken\\n")
    write({ method: "item/reasoning/summaryTextDelta", params: { delta: "LAB_THOUGHT" } })
    if (mode === "tools") {
      waiting = new Set()
      for (const id of ["call_a_" + turn, "call_b_" + turn]) {
        waiting.add(9000 + turn * 10 + waiting.size)
        write({ method: "rawResponseItem/completed", params: { item: { type: "function_call" } } })
        write({ id: [...waiting].at(-1), method: "item/tool/call", params: { callId: id, tool: tools[0] || "read_file", arguments: { path: id } } })
      }
      return write({ method: "rawResponse/completed", params: {} })
    }
    const answer = () => {
    write({ method: "item/agentMessage/delta", params: { delta: "LAB_OK pid=" + process.pid + " turn=" + turn } })
    write({ method: "thread/tokenUsage/updated", params: { tokenUsage: { last: { inputTokens: 11, outputTokens: 5, cachedInputTokens: 3, reasoningOutputTokens: 2, totalTokens: 16 } } } })
    finish()
    }
    return mode === "slow" ? setTimeout(answer, 700) : answer()
  }
  if (message.id !== undefined && waiting?.has(message.id)) {
    waiting.delete(message.id)
    if (waiting.size > 0) return
    waiting = null
    write({ method: "item/agentMessage/delta", params: { delta: "LAB_TOOLS_DONE" } })
    finish()
  }
})
`

const FAKE_AGY = `
const fs = require("node:fs")
const readline = require("node:readline")
const log = process.env.LAB_AGY_LOG
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n")
let seq = 0
const running = new Map()
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  let message
  try { message = JSON.parse(line) } catch { return }
  fs.appendFileSync(log, line + "\\n")
  const id = message.id
  if (message.method === "initialize") return write({ id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true, audio: true, embeddedContext: true } } } })
  if (message.method === "session/new") return write({ id, result: { sessionId: "acp_" + process.pid + "_" + ++seq, configOptions: [] } })
  if (message.method === "session/cancel") {
    const pending = running.get(message.params.sessionId)
    if (pending !== undefined) write({ id: pending, result: { stopReason: "cancelled" } })
    return running.delete(message.params.sessionId)
  }
  if (message.method === "session/prompt") {
    const sessionId = message.params.sessionId
    const update = (sessionUpdate, text) => write({ method: "session/update", params: { sessionId, update: { sessionUpdate, content: { type: "text", text } } } })
    const mode = [...line.matchAll(/MODE:([a-z-]+)/g)].at(-1)?.[1] || "ok"
    if (mode === "crash") process.exit(7)
    if (mode === "hang") return running.set(sessionId, id)
    if (mode === "error") return write({ id, error: { code: -32000, message: "lab agy failure" } })
    if (mode === "garbage") process.stdout.write("not json\\n[1,2\\nnull\\n")
    update("agent_thought_chunk", "LAB_THOUGHT")
    update("agent_message_chunk", "LAB_OK")
    return write({ id, result: { stopReason: "end_turn", usage: { inputTokens: 8, outputTokens: 5, cachedReadTokens: 3, thoughtTokens: 2 } } })
  }
  if (id !== undefined) write({ id, result: {} })
})
`

// Lets the test read the gateway's own memory and handles after a forced GC.
const PROBE = `
process.on("message", async (message) => {
  if (message !== "stats") return
  for (let i = 0; i < 4; i++) { globalThis.gc?.(); await new Promise((resolve) => setImmediate(resolve)) }
  const memory = process.memoryUsage()
  const handles = {}
  for (const name of process.getActiveResourcesInfo()) handles[name] = (handles[name] || 0) + 1
  process.send({ heap: memory.heapUsed, buffers: memory.arrayBuffers, rss: memory.rss, handles })
})
process.channel?.unref()
`

export async function startLab({ gatewayArgs = [], env: envOverrides = {} } = {}) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "atool-lab-"))
  const home = path.join(work, "home")
  fs.mkdirSync(home)
  const received = []
  const contexts = []
  const sessions = new Map()
  const eventClients = new Set()
  let sessionCounter = 0
  let base = ""

  const note = (kind, raw) => {
    received.push({ kind, raw })
    if (received.length > 200) received.shift()
  }

  const model = (providerID, id, pkg, input, baseURL) => ({
    id, modelID: id, providerID, type: "chat", package: pkg, name: id, enabled: true,
    limit: { context: 200000, output: 32000 },
    capabilities: { tools: true, input, output: ["text"], reasoning: { supported: true } },
    settings: baseURL ? { baseURL } : {}, headers: {}, cost: [],
  })
  const provider = (id, pkg, settings, integrationID) => ({
    id, name: id, activation: "enabled", package: pkg, settings, headers: {}, ...(integrationID ? { integrationID } : {}),
  })
  const compatible = "@opencode/ai/providers/openai-compatible"

  async function service(req, res, url) {
    const parts = url.pathname.split("/").filter(Boolean)
    if (url.pathname === "/api/provider") {
      return json(res, 200, { data: [
        provider("lmstudio", compatible, { apiKey: "", baseURL: `${base}/chat/v1` }),
        provider("anthropic", "@opencode/ai/providers/anthropic", { baseURL: `${base}/anthropic` }, "anthropic"),
        provider("google", "@opencode/ai/providers/google", { baseURL: `${base}/google/v1beta` }, "google"),
        provider("responses", "@opencode/ai/providers/openai/responses", { baseURL: `${base}/responses/v1` }),
        provider("claude-agent", "aisdk:@opencode/claude-agent", {}),
      ] })
    }
    if (url.pathname === "/api/model") {
      return json(res, 200, { data: [
        model("lmstudio", "omni", compatible, ["text", "image", "pdf", "audio", "video"], `${base}/chat/v1`),
        model("lmstudio", "images", compatible, ["text", "image"], `${base}/chat/v1`),
        model("lmstudio", "text", compatible, ["text"], `${base}/chat/v1`),
        model("anthropic", "claude-lab", "@opencode/ai/providers/anthropic", ["text", "image", "pdf"]),
        model("google", "gemini-lab", "@opencode/ai/providers/google", ["text", "image", "pdf", "audio", "video"]),
        model("responses", "resp-lab", "@opencode/ai/providers/openai/responses", ["text", "image", "pdf", "audio"], `${base}/responses/v1`),
        model("claude-agent", "opus", "aisdk:@opencode/claude-agent", ["text", "image", "pdf"]),
      ] })
    }
    if (url.pathname === "/api/config") return json(res, 200, { data: [] })
    if (url.pathname === "/api/credential") {
      return json(res, 200, { data: [
        { integrationID: "anthropic", active: true, value: { type: "key", key: "lab" } },
        { integrationID: "google", active: true, value: { type: "key", key: "lab" } },
      ] })
    }
    if (url.pathname === "/api/event") {
      res.writeHead(200, { "content-type": "text/event-stream" })
      eventClients.add(res)
      res.on("close", () => eventClients.delete(res))
      res.write(`data: ${JSON.stringify({ type: "server.connected" })}\n\n`)
      return
    }
    if (parts[1] === "rpc") {
      const body = JSON.parse((await readBody(req)) || "{}")
      if (parts[3] === "gatewaySetContext") {
        note("opencode", JSON.stringify(body.input))
        contexts.push(body.input)
        if (contexts.length > 50) contexts.shift()
        sessions.get(body.input.sessionID).raw = JSON.stringify(body.input.messages.at(-1))
      }
      return json(res, 200, { data: {} })
    }
    if (url.pathname === "/api/session" && req.method === "POST") {
      await readBody(req)
      const id = `ses_lab_${++sessionCounter}`
      sessions.set(id, { raw: "" })
      return json(res, 200, { data: { id } })
    }
    if (parts[1] === "session") {
      const id = parts[2]
      if (req.method === "DELETE") {
        sessions.delete(id)
        res.writeHead(204)
        return res.end()
      }
      await readBody(req)
      if (parts[3] === "message") return json(res, 200, { data: [] })
      json(res, 200, { data: {} })
      if (parts[3] !== "prompt") return
      const mode = modeOf(sessions.get(id)?.raw)
      const emit = (type, data) => {
        for (const client of eventClients) client.write(`data: ${JSON.stringify({ type, data: { sessionID: id, ...data } })}\n\n`)
      }
      if (mode === "hang") return
      if (mode === "crash") return [...eventClients].forEach((client) => client.destroy())
      if (mode === "truncated") {
        emit("session.text.delta", { delta: "PARTIAL" })
        return [...eventClients].forEach((client) => client.end())
      }
      if (mode === "error") return emit("session.step.failed", { error: { message: "lab opencode failure" } })
      emit("session.reasoning.delta", { delta: "LAB_THOUGHT" })
      emit("session.text.delta", { delta: "LAB_OK" })
      return emit("session.step.ended", { finish: "stop", tokens: { input: 8, output: 3, reasoning: 2, cache: { read: 3, write: 0 } } })
    }
    json(res, 404, { error: "not found" })
  }

  async function upstream(req, res, kind) {
    const raw = await readBody(req)
    const body = JSON.parse(raw)
    note(kind, raw)
    const stream = kind === "gemini" ? req.url.includes("streamGenerateContent") : body.stream === true
    const mode = modeOf(raw)
    if (mode === "hang") return
    if (mode === "crash") return req.socket.destroy()
    if (mode === "html") {
      res.writeHead(503, { "content-type": "text/html" })
      return res.end("<html>lab gateway down</html>")
    }
    if (mode === "badjson") {
      res.writeHead(200, { "content-type": "application/json" })
      return res.end('{"choices":[')
    }
    if (mode === "error") return json(res, 429, { error: { type: "rate_limit_error", message: "lab rate limit" } })
    if (raw.includes("LAB_NATIVE_GEMINI_REJECT") && body.safetySettings !== undefined) {
      return json(res, 400, { error: { code: 400, message: "lab native Gemini rejected", status: "INVALID_ARGUMENT" } })
    }
    const sse = (payload, event) => `${event ? `event: ${event}\n` : ""}data: ${JSON.stringify(payload)}\n\n`
    const start = () => res.writeHead(200, { "content-type": "text/event-stream" })

    if (kind === "chat") {
      const chunk = (delta, extra = {}) => sse({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: null }], ...extra })
      const usage = { prompt_tokens: 11, completion_tokens: 5, total_tokens: 16, prompt_tokens_details: { cached_tokens: 3 } }
      if (!stream) {
        const finish = { length: "length", filter: "content_filter" }[mode] || "stop"
        const message = mode === "tools"
          ? { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "read_file", arguments: '{"path":"a"}' } }] }
          : { role: "assistant", content: "LAB_OK", reasoning_content: "LAB_THOUGHT" }
        return json(res, 200, { id: "c", object: "chat.completion", choices: [{ index: 0, message, finish_reason: mode === "tools" ? "tool_calls" : finish }], usage })
      }
      start()
      if (mode === "firehose") {
        await pump(res, chunk({ content: "x".repeat(16384) }), 48 * 1024 * 1024)
        return res.end("data: [DONE]\n\n")
      }
      if (mode === "garbage") res.write("data: {nope\n\ndata: null\n\ndata: [1]\n\n: comment\n\ndata: {\"choices\":[null,{\"delta\":null}]}\n\n")
      res.write(chunk({ role: "assistant", reasoning_content: "LAB_THOUGHT" }))
      res.write(chunk({ content: "LAB_OK" }))
      if (mode === "truncated") return res.end()
      if (mode === "reset") return setTimeout(() => req.socket.destroy(), 30)
      if (mode === "search") res.write(chunk({ tool_calls: [{ index: 0, id: "call_s", type: "function", function: { name: "tool_search", arguments: '{"query":"pictures"}' } }] }))
      if (mode === "tools") {
        for (const index of [0, 1]) res.write(chunk({ tool_calls: [{ index, id: `call_${index}`, type: "function", function: { name: "read_file", arguments: '{"path":' } }] }))
        for (const index of [0, 1]) res.write(chunk({ tool_calls: [{ index, function: { arguments: `"${index}"}` } }] }))
      }
      const finish = { length: "length", filter: "content_filter", tools: "tool_calls", search: "tool_calls" }[mode] || "stop"
      res.write(sse({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: finish }] }))
      res.write(sse({ id: "c", object: "chat.completion.chunk", choices: [], usage }))
      return res.end("data: [DONE]\n\n")
    }

    if (kind === "anthropic") {
      const usage = { input_tokens: 8, cache_read_input_tokens: 3, output_tokens: 5 }
      const reason = { length: "max_tokens", filter: "refusal", tools: "tool_use" }[mode] || "end_turn"
      const thought = { type: "thinking", thinking: "LAB_THOUGHT", signature: "LAB_SIGNATURE" }
      const tool = { type: "tool_use", id: "toolu_1", name: "read_file", input: { path: "a" } }
      const native = raw.includes("LAB_NATIVE_ANTHROPIC") ? { nativePassthrough: "yes" } : {}
      if (!stream) {
        return json(res, 200, { id: "m", type: "message", role: "assistant", ...native, content: [thought, mode === "tools" ? tool : { type: "text", text: "LAB_OK" }], stop_reason: reason, usage })
      }
      start()
      const send = (payload) => res.write(sse(payload, payload.type))
      send({ type: "message_start", message: { id: "m", ...native, usage: { ...usage, output_tokens: 0 } } })
      if (mode === "firehose") {
        await pump(res, sse({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "x".repeat(16384) } }), 48 * 1024 * 1024)
      }
      if (mode === "garbage") res.write("data: {nope\n\ndata: null\n\nevent: ping\ndata: {\"type\":\"ping\"}\n\ndata: {\"type\":\"content_block_delta\"}\n\n")
      send({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } })
      send({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "LAB_THOUGHT" } })
      send({ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "LAB_SIGNATURE" } })
      send({ type: "content_block_stop", index: 0 })
      if (mode === "tools") {
        send({ type: "content_block_start", index: 1, content_block: { ...tool, input: {} } })
        send({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"path":"a"}' } })
      } else {
        send({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } })
        send({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "LAB_OK" } })
      }
      if (mode === "truncated") return res.end()
      if (mode === "reset") return setTimeout(() => req.socket.destroy(), 30)
      send({ type: "content_block_stop", index: 1 })
      send({ type: "message_delta", delta: { stop_reason: reason }, usage: { output_tokens: 5 } })
      send({ type: "message_stop" })
      return res.end()
    }

    if (kind === "responses") {
      const usage = { input_tokens: 11, output_tokens: 5, total_tokens: 16, input_tokens_details: { cached_tokens: 3 }, output_tokens_details: { reasoning_tokens: 2 } }
      const status = mode === "length" ? "incomplete" : "completed"
      const incomplete = mode === "length" ? { incomplete_details: { reason: "max_output_tokens" } } : mode === "filter" ? { incomplete_details: { reason: "content_filter" } } : {}
      const native = raw.includes("LAB_NATIVE_RESPONSES") ? { nativePassthrough: "yes" } : {}
      const baseResponse = { id: "resp_lab", object: "response", model: body.model, status, ...incomplete, ...native, usage }
      const sse = (type, payload) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`)
      if (body.metadata?.lab === "LAB_NATIVE_RESPONSES_REJECT") {
        return json(res, 400, { error: { type: "invalid_request_error", message: "lab native Responses rejected" } })
      }
      if (!stream) {
        if (mode === "error") return json(res, 429, { error: { type: "rate_limit_error", message: "lab rate limit" } })
        const output = []
        if (mode === "tools") {
          output.push({ id: "fc_lab", type: "function_call", status: "completed", call_id: "call_lab", name: "read_file", arguments: '{"path":"a"}' })
        } else {
          output.push({ id: "rs_lab", type: "reasoning", summary: [{ type: "summary_text", text: "RESP_THOUGHT" }] })
          output.push({ id: "msg_lab", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: mode === "length" ? "RESP_PARTIAL" : "RESP_OK", annotations: [] }] })
        }
        return json(res, 200, { ...baseResponse, output })
      }
      start()
      if (mode === "truncated") {
        sse("response.output_text.delta", { item_id: "msg_lab", output_index: 0, content_index: 0, delta: "RESP_PARTIAL" })
        return res.end()
      }
      if (mode === "error") {
        sse("response.failed", { response: { ...baseResponse, status: "failed", error: { message: "lab responses failure", code: "server_error" }, output: [] } })
        return res.end()
      }
      sse("response.created", { response: { ...baseResponse, status: "in_progress", output: [] } })
      if (mode === "tools") {
        sse("response.output_item.added", { output_index: 0, item: { id: "fc_lab", type: "function_call", status: "in_progress", call_id: "call_lab", name: "read_file", arguments: "" } })
        sse("response.function_call_arguments.delta", { item_id: "fc_lab", output_index: 0, delta: '{"path":"a"}' })
        sse("response.function_call_arguments.done", { item_id: "fc_lab", output_index: 0, name: "read_file", arguments: '{"path":"a"}' })
        sse("response.output_item.done", { output_index: 0, item: { id: "fc_lab", type: "function_call", status: "completed", call_id: "call_lab", name: "read_file", arguments: '{"path":"a"}' } })
      } else {
        sse("response.output_item.added", { output_index: 0, item: { id: "rs_lab", type: "reasoning", summary: [] } })
        sse("response.reasoning_summary_text.delta", { item_id: "rs_lab", output_index: 0, summary_index: 0, delta: "RESP_THOUGHT" })
        sse("response.output_item.done", { output_index: 0, item: { id: "rs_lab", type: "reasoning", summary: [{ type: "summary_text", text: "RESP_THOUGHT" }] } })
        sse("response.output_item.added", { output_index: 1, item: { id: "msg_lab", type: "message", role: "assistant", status: "in_progress", content: [] } })
        sse("response.output_text.delta", { item_id: "msg_lab", output_index: 1, content_index: 0, delta: mode === "length" ? "RESP_PARTIAL" : "RESP_OK" })
        sse("response.output_item.done", { output_index: 1, item: { id: "msg_lab", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: mode === "length" ? "RESP_PARTIAL" : "RESP_OK", annotations: [] }] } })
      }
      sse(`response.${status === "incomplete" ? "incomplete" : "completed"}`, { response: { ...baseResponse } })
      return res.end()
    }

    const usageMetadata = { promptTokenCount: 11, cachedContentTokenCount: 3, candidatesTokenCount: 3, thoughtsTokenCount: 2, totalTokenCount: 16 }
    const finishReason = { length: "MAX_TOKENS", filter: "SAFETY" }[mode] || "STOP"
    const parts = [{ text: "LAB_THOUGHT", thought: true }]
    const native = raw.includes("LAB_NATIVE_GEMINI") ? { nativePassthrough: "yes" } : {}
    if (mode === "tools") parts.push({ functionCall: { name: "read_file", args: { path: "a" } }, thoughtSignature: "LAB_SIGNATURE" })
    else if (mode === "picture") parts.push({ inlineData: { mimeType: "image/png", data: "TEFCX1BJQ1RVUkU=" } })
    else parts.push({ text: "LAB_OK" })
    const blocked = { promptFeedback: { blockReason: "PROHIBITED_CONTENT" }, usageMetadata, ...native }
    if (!stream) return json(res, 200, mode === "blocked" ? blocked : { candidates: [{ content: { role: "model", parts }, finishReason }], usageMetadata, ...native })
    start()
    if (mode === "blocked") return res.end(sse(blocked))
    if (mode === "firehose") await pump(res, sse({ candidates: [{ content: { parts: [{ text: "x".repeat(16384) }] } }] }), 48 * 1024 * 1024)
    if (mode === "garbage") res.write("data: {nope\n\ndata: null\n\ndata: {\"candidates\":[null]}\n\n")
    res.write(sse({ candidates: [{ content: { role: "model", parts } }], ...native }))
    if (mode === "truncated") return res.end()
    if (mode === "reset") return setTimeout(() => req.socket.destroy(), 30)
    res.write(sse({ candidates: [{ content: { role: "model", parts: [] }, finishReason }], usageMetadata, ...native }))
    res.end()
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1")
    const kind = url.pathname.startsWith("/chat/")
      ? "chat"
      : url.pathname.startsWith("/anthropic/")
        ? "anthropic"
        : url.pathname.startsWith("/google/")
          ? "gemini"
          : url.pathname.startsWith("/responses/")
            ? "responses"
            : ""
    res.on("error", () => {})
    Promise.resolve(kind ? upstream(req, res, kind) : service(req, res, url)).catch((error) => {
      console.error("lab backend error", error)
      if (!res.headersSent) json(res, 500, { error: String(error) })
    })
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  base = `http://127.0.0.1:${server.address().port}`

  const codexScript = path.join(work, "fake-codex.cjs")
  const agyScript = path.join(work, "fake-agy.cjs")
  const probe = path.join(work, "probe.mjs")
  fs.writeFileSync(codexScript, FAKE_CODEX)
  fs.writeFileSync(agyScript, FAKE_AGY)
  fs.writeFileSync(probe, PROBE)
  let codexBin = path.join(work, "fake-codex")
  if (process.platform === "win32") {
    codexBin += ".cmd"
    fs.writeFileSync(codexBin, `@echo off\r\n"${process.execPath}" "${codexScript}" %*\r\n`)
  } else {
    fs.writeFileSync(codexBin, `#!/bin/sh\nexec "${process.execPath}" "${codexScript}" "$@"\n`, { mode: 0o755 })
  }
  const files = {
    service: path.join(work, "service.json"),
    catalog: path.join(work, "catalog.json"),
    state: path.join(work, "gateway-state.json"),
    codexLog: path.join(work, "codex.jsonl"),
    agyLog: path.join(work, "agy.jsonl"),
  }
  fs.writeFileSync(files.service, JSON.stringify({ url: base, password: "lab" }))
  fs.writeFileSync(files.catalog, JSON.stringify({ models: [{ id: "gemini-lab", name: "Gemini Lab", family: "gemini", variants: ["low", "high"], inputModalities: ["text", "image", "pdf", "audio"] }] }))
  fs.writeFileSync(files.codexLog, "")
  fs.writeFileSync(files.agyLog, "")

  const env = {
    PATH: process.env.PATH,
    ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT } : {}),
    TEMP: work, TMP: work, TMPDIR: work,
    HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, XDG_CONFIG_HOME: home, OPENCODE_CONFIG_DIR: home,
    CODEX_HOME: path.join(home, ".codex"),
    ATOOL_OPENCODE_SERVICE_FILE: files.service,
    ATOOL_OPENCODE_GATEWAY_STATE: files.state,
    ATOOL_ANTIGRAVITY_CONFIG: path.join(work, "antigravity.json"),
    ATOOL_ANTIGRAVITY_MODEL_CATALOG: files.catalog,
    ATOOL_ANTIGRAVITY_ACP_BIN: process.execPath,
    ATOOL_ANTIGRAVITY_ACP_LAUNCHER_ARGS: JSON.stringify([agyScript]),
    ATOOL_CODEX_BIN: codexBin,
    ATOOL_CHATGPT_CREDENTIALS: path.join(work, "no-chatgpt.json"),
    LAB_CODEX_LOG: files.codexLog,
    LAB_AGY_LOG: files.agyLog,
    ...envOverrides,
  }
  const gateway = spawn(
    process.execPath,
    ["--expose-gc", "--import", pathToFileURL(probe).href, GATEWAY, "--provider", "all", "--include-antigravity", "--port", "0", "--host", "127.0.0.1", ...gatewayArgs],
    { cwd: work, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe", "ipc"] },
  )
  let output = ""
  let exited
  gateway.stdout.on("data", (chunk) => (output = (output + chunk).slice(-20000)))
  gateway.stderr.on("data", (chunk) => (output = (output + chunk).slice(-20000)))
  gateway.on("exit", (code, signal) => (exited = { code, signal }))
  const deadline = Date.now() + 30_000
  let url
  while (!(url = output.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1])) {
    if (exited || Date.now() > deadline) throw new Error(`The gateway did not start: ${JSON.stringify(exited)}\n${output}`)
    await sleep(50)
  }
  const token = JSON.parse(fs.readFileSync(files.state, "utf8")).token

  const lines = (file) => fs.readFileSync(file, "utf8").split("\n").filter(Boolean)
  return {
    work, url, token, files, contexts, sessions, eventClients, env,
    get exited() { return exited },
    get output() { return output },
    pid: gateway.pid,
    clearReceived() {
      received.length = 0
      fs.writeFileSync(files.codexLog, "")
      fs.writeFileSync(files.agyLog, "")
    },
    /** Everything a backend was sent since clearReceived(), as raw text. */
    receivedBy(kind) {
      if (kind === "codex") return lines(files.codexLog).join("\n")
      if (kind === "antigravity") return lines(files.agyLog).join("\n")
      const upstreamKind = kind.startsWith("chat") ? "chat" : kind
      return received.filter((item) => item.kind === upstreamKind).map((item) => item.raw).join("\n")
    },
    request(route, body, { headers = {}, signal } = {}) {
      return fetch(`${url}${route}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers },
        body: typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body),
        signal,
      })
    },
    stats() {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("The gateway stopped answering the memory probe")), 20_000)
        gateway.once("message", (message) => {
          clearTimeout(timer)
          resolve(message)
        })
        gateway.send("stats", (error) => error && reject(error))
      })
    },
    async stop() {
      if (!exited) {
        gateway.kill()
        for (let i = 0; i < 100 && !exited; i++) await sleep(50)
        if (!exited) gateway.kill("SIGKILL")
      }
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
      for (let i = 0; i < 20; i++) {
        try {
          fs.rmSync(work, { recursive: true, force: true })
          return
        } catch {
          await sleep(250)
        }
      }
    },
  }
}

/** Splits a finished SSE answer into its events. */
export function sseEvents(text) {
  return text.split("\n\n").flatMap((frame) => {
    const data = frame.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("\n")
    if (!data) return []
    if (data === "[DONE]") return ["[DONE]"]
    return [JSON.parse(data)]
  })
}
