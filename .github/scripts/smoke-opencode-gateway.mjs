#!/usr/bin/env node
// Offline smoke test for app/scripts/opencode-gateway.mjs using temporary
// files and a local mock OpenCode service/upstream. No live credentials or
// network calls are used.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const GATEWAY = path.join(ROOT, "app", "scripts", "opencode-gateway.mjs")
const CODEX_RUNTIME = path.join(ROOT, "app", "scripts", "codex-runtime.mjs")
const work = fs.mkdtempSync(path.join(os.tmpdir(), "atool-opencode-gateway-smoke-"))
const emptyCodexHome = path.join(work, "empty-codex-home")
fs.mkdirSync(emptyCodexHome, { recursive: true })
let fakeCodexUnavailable = ""

const servicePassword = "service-test-password"
const upstreamToken = "upstream-test-token"
const orgId = "org-smoke-test"
const requests = []
const adapterRequests = []
const claudeSessions = new Map()
let claudeSessionCounter = 0
const claudeEvents = new Set()
let pluginLoadsAfter = 2
let rpcCallCount = 0
// The gateway deletes its session just after the answer ends.
async function sessionsDeleted(message) {
  for (let i = 0; i < 100 && claudeSessions.size > 0; i++) await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(claudeSessions.size, 0, message)
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    req.on("data", (chunk) => chunks.push(chunk))
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
  })
}

function json(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json" })
  res.end(JSON.stringify(payload))
}

const mockModels = [
  {
    id: "deepseek-v4.1-flash",
    type: "chat",
    name: "DeepSeek V4.1 Flash",
    description: "Fast coding model",
    limit: { context: 1000000, output: 384000 },
    capabilities: { reasoning: { supported: true, effort: ["low", "high"] } },
    modalities: { input: ["text", "image/png"], output: ["text"] },
  },
  {
    id: "claude-haiku-5-5",
    type: "chat",
    name: "Claude Haiku 5.5",
    description: "Small Claude model",
    limit: { context: 1000000, output: 128000 },
    capabilities: { reasoning: { supported: false } },
    modalities: { input: ["text", "application/pdf"], output: ["text"] },
  },
  {
    id: "deepseek-v4.1-flash-free",
    type: "chat",
    name: "Free model",
    cost: { text: { input: { price: 0 }, output: { price: 0 } } },
    limit: { context: 200000, output: 32000 },
    modalities: { input: ["text"], output: ["text"] },
  },
  {
    id: "big-pickle",
    type: "chat",
    name: "Big Pickle",
    cost: { text: { input: { price: 0 }, output: { price: 0 } } },
    limit: { context: 200000, output: 32000 },
    modalities: { input: ["text"], output: ["text"] },
  },
  {
    id: "text-embedding-3-small",
    type: "embedding",
    name: "Embedding",
    modalities: { input: ["text"], output: [] },
  },
]

function catalogModelList() {
  return [
    {
      id: "deepseek-v4.1-flash",
      modelID: "deepseek-v4.1-flash",
      providerID: "opencode-go",
      type: "chat",
      package: "@opencode/ai/providers/openai/responses",
      name: "DeepSeek V4.1 Flash",
      family: "deepseek-flash",
      enabled: true,
      limit: { context: 1000000, output: 384000 },
      capabilities: { tools: true, input: ["text", "image"], output: ["text"], reasoning: { supported: true, effort: ["low", "high"] } },
      settings: { baseURL: `${mockBase}/openai/v1` },
      headers: { "x-opencode-org-id": orgId },
      cost: [{ input: 0.12, output: 0.48 }],
    },
    {
      id: "claude-haiku-5-5",
      modelID: "claude-haiku-5-5",
      providerID: "opencode-go",
      type: "chat",
      package: "@opencode/ai/providers/anthropic",
      name: "Claude Haiku 5.5",
      family: "claude-haiku",
      enabled: true,
      limit: { context: 1000000, output: 128000 },
      capabilities: { tools: true, input: ["text", "pdf"], output: ["text"], reasoning: { supported: false } },
      settings: { baseURL: `${mockBase}/go-anthropic/v1` },
      headers: { "x-opencode-org-id": orgId },
      cost: [{ input: 0.1, output: 0.5 }],
    },
    {
      id: "local-model",
      modelID: "upstream-local-model",
      providerID: "lmstudio",
      type: "chat",
      package: "@opencode/ai/providers/openai-compatible",
      name: "Local Model",
      enabled: true,
      limit: { context: 64000, output: 8000 },
      capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
      settings: { apiKey: "", baseURL: `${mockBase}/lm/v1`, provider: "lmstudio" },
      headers: {},
      cost: [],
    },
    {
      id: "deepseek-v4.1-flash-free",
      modelID: "deepseek-v4.1-flash-free",
      providerID: "opencode",
      type: "chat",
      package: "@opencode/ai/providers/openai-compatible",
      name: "DeepSeek Free",
      enabled: true,
      limit: { context: 200000, output: 32000 },
      capabilities: { tools: true, input: ["text"], output: ["text"] },
      settings: { baseURL: `${mockBase}/openai/v1` },
      headers: { "x-opencode-org-id": orgId },
      cost: [{ input: 0, output: 0 }],
    },
    {
      id: "claude-test",
      modelID: "claude-upstream",
      providerID: "anthropic",
      type: "chat",
      package: "@opencode/ai/providers/anthropic",
      name: "Claude Test",
      family: "claude",
      enabled: true,
      limit: { context: 200000, output: 64000 },
      capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
      settings: {},
      headers: {},
      cost: [],
    },
    {
      id: "gemini-test",
      modelID: "gemini-upstream",
      providerID: "google",
      type: "chat",
      package: "@opencode/ai/providers/google/interactions",
      name: "Gemini Test",
      family: "gemini",
      enabled: true,
      limit: { context: 1000000, output: 65536 },
      capabilities: { tools: true, input: ["text", "image", "pdf"], output: ["text"], reasoning: { supported: true } },
      settings: {},
      headers: {},
      cost: [],
    },
    {
      id: "coder",
      modelID: "upstream-coder",
      providerID: "acme",
      type: "chat",
      package: "@opencode/ai/providers/openai-compatible",
      name: "Acme Coder",
      enabled: true,
      limit: { context: 50000, output: 4000 },
      capabilities: { tools: true, input: ["text"], output: ["text"] },
      settings: {},
      headers: {},
      cost: [],
    },
    {
      id: "hidden-model",
      modelID: "hidden-upstream",
      providerID: "acme",
      type: "chat",
      package: "@opencode/ai/providers/openai-compatible",
      name: "Hidden Model",
      enabled: false,
      limit: { context: 10000, output: 1000 },
      capabilities: { tools: false, input: ["text"], output: ["text"] },
      settings: {},
      headers: {},
      cost: [],
    },
    {
      id: "opus",
      modelID: "opus",
      providerID: "claude-agent",
      type: "chat",
      package: "aisdk:@opencode/claude-agent",
      name: "Claude Opus 5.6",
      enabled: true,
      limit: { context: 432000, output: 0 },
      capabilities: { tools: true, input: ["text", "image", "pdf"], output: ["text"] },
      settings: {},
      headers: {},
      cost: [],
    },
    {
      id: "gemini-4-neon",
      modelID: "gemini-4-neon",
      providerID: "antigravity",
      type: "chat",
      package: "aisdk:antigravity-local",
      name: "Gemini Neon",
      enabled: true,
      limit: { context: 1048576, output: 262144 },
      capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
      settings: {},
      headers: {},
      cost: [],
    },
  ]
}

function catalogProviderList() {
  return [
    {
      id: "opencode-go",
      integrationID: "opencode",
      name: "OpenCode Go",
      activation: "enabled",
      package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: `${mockBase}/openai/v1` },
      headers: { "x-opencode-org-id": orgId },
    },
    {
      id: "lmstudio",
      name: "LM Studio",
      activation: "enabled",
      package: "@opencode/ai/providers/openai-compatible",
      settings: { apiKey: "", baseURL: `${mockBase}/lm/v1`, provider: "lmstudio" },
      headers: {},
    },
    {
      id: "opencode",
      integrationID: "opencode",
      name: "OpenCode API",
      activation: "enabled",
      package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: `${mockBase}/openai/v1` },
      headers: { "x-opencode-org-id": orgId },
    },
    {
      id: "anthropic",
      integrationID: "anthropic",
      name: "Anthropic",
      activation: "enabled",
      package: "@opencode/ai/providers/anthropic",
      settings: { baseURL: `${mockBase}/anthropic` },
      headers: {},
    },
    {
      id: "google",
      integrationID: "google",
      name: "Google Gemini",
      activation: "enabled",
      package: "@opencode/ai/providers/google",
      settings: { baseURL: `${mockBase}/google/v1beta` },
      headers: {},
    },
    {
      id: "acme",
      name: "Acme",
      activation: "enabled",
      package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: `${mockBase}/acme/v1`, apiKey: "{env:ACME_API_KEY}" },
      headers: { "X-Acme": "yes" },
      body: { metadata: { source: "acme-test" } },
    },
    { id: "claude-agent", name: "Claude Agent", activation: "auto", package: "aisdk:@opencode/claude-agent", settings: {}, headers: {} },
    { id: "antigravity", name: "Antigravity", activation: "enabled", package: "aisdk:antigravity-local", settings: {}, headers: {} },
  ]
}

function catalogConfigDocs() {
  return [
    {
      type: "document",
      info: {
        providers: {
          acme: {
            env: ["ACME_API_KEY"],
            package: "@opencode/ai/providers/openai-compatible",
            settings: { baseURL: `${mockBase}/acme/v1`, apiKey: "{env:ACME_API_KEY}" },
            headers: { "X-Acme": "yes" },
            body: { metadata: { source: "acme-test" } },
          },
        },
      },
    },
  ]
}

const mockServer = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1")
  const basic = `Basic ${Buffer.from(`opencode:${servicePassword}`).toString("base64")}`
  if (url.pathname.startsWith("/api/")) {
    if (req.headers.authorization !== basic) {
      json(res, 401, { error: "service auth required" })
      return
    }
    if (url.pathname === "/api/provider") {
      json(res, 200, { data: catalogProviderList() })
      return
    }
    if (url.pathname === "/api/model") {
      json(res, 200, { data: catalogModelList() })
      return
    }
    if (url.pathname === "/api/config") {
      json(res, 200, { data: catalogConfigDocs() })
      return
    }
    if (url.pathname === "/api/agent" && req.method === "GET") {
      json(res, 200, { data: [{ id: "build", permissions: [{ action: "*", resource: "*", effect: "allow" }] }] })
      return
    }
    if (url.pathname === "/api/session" && req.method === "POST") {
      const body = JSON.parse(await readBody(req))
      const id = `ses_claude_mock_${++claudeSessionCounter}`
      claudeSessions.set(id, { model: body.model, prompt: "", created: Date.now() })
      json(res, 200, { data: { id, model: body.model, location: body.location } })
      return
    }
    if (url.pathname.startsWith("/api/session/")) {
      const parts = url.pathname.split("/").filter(Boolean)
      const id = parts[2]
      const tail = parts[3]
      const method = req.method ?? "GET"
      if (parts[1] === "session" && tail === "prompt" && method === "POST") {
        const body = JSON.parse(await readBody(req))
        const session = claudeSessions.get(id)
        if (!session) {
          json(res, 404, { message: "session not found" })
          return
        }
        json(res, 200, { data: { id: "msg_claude_user", sessionID: id, type: "user" } })
        const emit = (type, data) => {
          for (const client of claudeEvents) client.write(`data: ${JSON.stringify({ type, data: { sessionID: id, ...data } })}\n\n`)
        }
        emit("session.text.delta", { delta: "CLAUDE_AGENT_GATEWAY_OK" })
        emit("session.step.ended", { finish: "stop", tokens: { input: 4, output: 3 } })
        return
      }
      if (parts[1] === "session" && tail === "message" && method === "GET") {
        const session = claudeSessions.get(id)
        if (!session) {
          json(res, 404, { message: "session not found" })
          return
        }
        json(res, 200, {
          data: [
            { id: "msg_claude_user", type: "user", text: session.prompt },
            {
              id: "msg_claude_assistant",
              type: "assistant",
              content: [{ type: "text", text: "CLAUDE_AGENT_GATEWAY_OK" }],
              tokens: { input: 4, output: 3 },
              finish: "stop",
            },
            { id: "msg_claude_idle", type: "idle", outcome: "succeeded" },
          ],
        })
        return
      }
      if (parts[1] === "session" && !tail && method === "PATCH") {
        json(res, 200, { data: { id } })
        return
      }
      if (parts[1] === "session" && !tail && method === "DELETE") {
        claudeSessions.delete(id)
        res.writeHead(204)
        res.end()
        return
      }
    }
    if (url.pathname.startsWith("/api/rpc/antigravity-local/")) {
      rpcCallCount += 1
      const { input } = JSON.parse(await readBody(req))
      // OpenCode loads the plugin a moment after it sees a folder for the first time.
      if (pluginLoadsAfter-- > 0) return json(res, 400, { _tag: "RpcError", type: "rpc.unavailable", message: "RPC is unavailable: antigravity-local" })
      if (url.pathname.endsWith("gatewaySetContext")) claudeSessions.get(input.sessionID).prompt = JSON.stringify(input.messages)
      return json(res, 200, { output: { ok: true } })
    }
    if (url.pathname === "/api/event") {
      res.writeHead(200, { "content-type": "text/event-stream" })
      claudeEvents.add(res)
      res.on("close", () => claudeEvents.delete(res))
      res.write(`data: ${JSON.stringify({ type: "server.connected" })}\n\n`)
      return
    }
    if (url.pathname === "/api/provider/opencode-go" || url.pathname === "/api/provider/opencode") {
      const providerId = url.pathname.split("/").pop()
      json(res, 200, {
        data: {
          id: providerId,
          integrationID: "opencode",
          settings: { baseURL: `${mockBase}/openai/v1` },
          headers: { "x-opencode-org-id": orgId },
        },
      })
      return
    }
    if (url.pathname === "/api/credential") {
      json(res, 200, {
        data: [
          { integrationID: "opencode", active: false, value: { type: "oauth", access: "inactive-token" } },
          { integrationID: "opencode", active: true, value: { type: "key", key: upstreamToken } },
          { integrationID: "anthropic", active: true, value: { type: "key", key: "anthropic-secret" } },
          { integrationID: "google", active: true, value: { type: "key", key: "google-secret" } },
          { integrationID: "claude-agent", active: true, value: { type: "external", methodID: "claude-login" } },
        ],
      })
      return
    }
    json(res, 404, { error: "not found" })
    return
  }
  if (url.pathname === "/openai/v1/models" && req.method === "GET") {
    if (req.headers.authorization !== `Bearer ${upstreamToken}` || req.headers["x-opencode-org-id"] !== orgId) {
      json(res, 401, { error: "upstream auth/org required" })
      return
    }
    json(res, 200, { object: "list", data: mockModels })
    return
  }
  if (url.pathname === "/openai/v1/chat/completions" && req.method === "POST") {
    if (req.headers.authorization !== `Bearer ${upstreamToken}` || req.headers["x-opencode-org-id"] !== orgId) {
      json(res, 401, { error: "upstream auth/org required" })
      return
    }
    const body = JSON.parse(await readBody(req))
    const entry = {
      body,
      session: req.headers["x-opencode-session"],
      stream: body.stream === true,
    }
    requests.push(entry)
    if (JSON.stringify(body.messages.at(-1)).includes("CALL_EXEC")) {
      const call = { index: 0, id: "call_exec", type: "function", function: { name: "exec", arguments: '{"input":"text(1)"}' } }
      if (body.stream !== true) {
        json(res, 200, { choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [call] }, finish_reason: "tool_calls" }] })
        return
      }
      res.writeHead(200, { "content-type": "text/event-stream" })
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [call] }, finish_reason: "tool_calls" }] })}\n\n`)
      res.end("data: [DONE]\n\n")
      return
    }
    if (body.stream === true) {
      res.writeHead(200, { "content-type": "text/event-stream" })
      res.write(
        `data: ${JSON.stringify({
          id: "chatcmpl-stream",
          object: "chat.completion.chunk",
          model: body.model,
          choices: [{ index: 0, delta: { role: "assistant", content: "STREAM_OK" }, finish_reason: null }],
        })}\n\n`,
      )
      res.write(
        `data: ${JSON.stringify({
          id: "chatcmpl-stream",
          object: "chat.completion.chunk",
          model: body.model,
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4, prompt_tokens_details: { cached_tokens: 2 } },
        })}\n\n`,
      )
      res.end("data: [DONE]\n\n")
      return
    }
    json(res, 200, {
      id: "chatcmpl-test",
      object: "chat.completion",
      model: body.model,
      choices: [{ index: 0, message: { role: "assistant", content: "NONSTREAM_OK" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
    })
    return
  }
  if (url.pathname === "/lm/v1/chat/completions" && req.method === "POST") {
    const body = JSON.parse(await readBody(req))
    adapterRequests.push({ kind: "lmstudio", headers: req.headers, body })
    if (body.model !== "upstream-local-model") {
      json(res, 400, { error: { message: `unexpected LM Studio model ${body.model}` } })
      return
    }
    json(res, 200, {
      id: "chatcmpl-lm",
      object: "chat.completion",
      created: 1,
      model: body.model,
      choices: [{ index: 0, message: { role: "assistant", content: "LM_OK" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    })
    return
  }
  if (url.pathname === "/acme/v1/chat/completions" && req.method === "POST") {
    const body = JSON.parse(await readBody(req))
    adapterRequests.push({ kind: "acme", headers: req.headers, body })
    if (
      req.headers.authorization !== "Bearer acme-secret" ||
      req.headers["x-acme"] !== "yes" ||
      body.model !== "upstream-coder" ||
      body.metadata?.source !== "acme-test"
    ) {
      json(res, 400, { error: { message: "acme auth/header/model/body mismatch" } })
      return
    }
    json(res, 200, {
      id: "chatcmpl-acme",
      object: "chat.completion",
      created: 1,
      model: body.model,
      choices: [{ index: 0, message: { role: "assistant", content: "ACME_OK" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    })
    return
  }
  if (url.pathname === "/go-anthropic/v1/messages" && req.method === "POST") {
    // OpenCode Go serves Claude models here, not on its OpenAI route.
    const body = JSON.parse(await readBody(req))
    adapterRequests.push({ kind: "go-anthropic", headers: req.headers, body })
    json(res, 200, {
      type: "message",
      role: "assistant",
      model: body.model,
      content: [{ type: "text", text: "GO_ANTHROPIC_OK" }],
      stop_reason: "end_turn",
      usage: { input_tokens: 1, output_tokens: 1 },
    })
    return
  }
  if (url.pathname === "/anthropic/v1/messages" && req.method === "POST") {
    if (req.headers["x-api-key"] !== "anthropic-secret" || req.headers["anthropic-version"] !== "2023-06-01") {
      json(res, 401, { type: "error", error: { type: "authentication_error", message: "anthropic auth required" } })
      return
    }
    const body = JSON.parse(await readBody(req))
    adapterRequests.push({ kind: "anthropic", headers: req.headers, body })
    if (body.model !== "claude-upstream") {
      json(res, 400, { type: "error", error: { type: "invalid_request_error", message: `unexpected model ${body.model}` } })
      return
    }
    if (body.stream === true) {
      res.writeHead(200, { "content-type": "text/event-stream" })
      const send = (event, payload) => res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)
      send("message_start", {
        type: "message_start",
        message: { id: "msg_stream", type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, usage: { input_tokens: 7, output_tokens: 0 } },
      })
      send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })
      send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ANTHROPIC_STREAM" } })
      send("content_block_stop", { type: "content_block_stop", index: 0 })
      if (Array.isArray(body.tools) && body.tools.length > 0) {
        send("content_block_start", {
          type: "content_block_start",
          index: 1,
          content_block: { type: "tool_use", id: "toolu_stream", name: "read_file", input: {} },
        })
        send("content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"path":"a.txt"}' } })
        send("content_block_stop", { type: "content_block_stop", index: 1 })
        send("message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 4 } })
      } else {
        send("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } })
      }
      send("message_stop", { type: "message_stop" })
      res.end()
      return
    }
    json(res, 200, {
      id: "msg_test",
      type: "message",
      role: "assistant",
      model: body.model,
      content: [
        { type: "text", text: "ANTHROPIC_OK" },
        { type: "tool_use", id: "toolu_1", name: "read_file", input: { path: "x.txt" } },
      ],
      stop_reason: "tool_use",
      usage: { input_tokens: 10, cache_read_input_tokens: 2, output_tokens: 5 },
    })
    return
  }
  if (
    (url.pathname === "/google/v1beta/models/gemini-upstream:generateContent" ||
      url.pathname === "/google/v1beta/models/gemini-upstream:streamGenerateContent") &&
    req.method === "POST"
  ) {
    if (req.headers["x-goog-api-key"] !== "google-secret") {
      json(res, 401, { error: { code: 401, message: "google key required", status: "UNAUTHENTICATED" } })
      return
    }
    const body = JSON.parse(await readBody(req))
    adapterRequests.push({ kind: "google", headers: req.headers, body, pathname: url.pathname, query: url.search })
    if (url.pathname.endsWith(":streamGenerateContent")) {
      if (url.searchParams.get("alt") !== "sse") {
        json(res, 400, { error: { code: 400, message: "alt=sse required" } })
        return
      }
      res.writeHead(200, { "content-type": "text/event-stream" })
      const send = (payload) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
      if (Array.isArray(body.tools) && body.tools.length > 0) {
        send({
          candidates: [{ content: { role: "model", parts: [{ text: "GEMINI_STREAM" }] }, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 2, totalTokenCount: 11 },
        })
        send({
          candidates: [{ content: { role: "model", parts: [{ functionCall: { name: "read_file", args: { path: "g.txt" } } }] }, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 5, totalTokenCount: 14 },
        })
      } else {
        send({
          candidates: [{ content: { role: "model", parts: [{ text: "GEMINI_STREAM" }] }, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 5, totalTokenCount: 14 },
        })
      }
      res.end()
      return
    }
    json(res, 200, {
      candidates: [{ content: { role: "model", parts: [{ text: "GEMINI_OK" }] }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 4, totalTokenCount: 12 },
    })
    return
  }
  json(res, 404, { error: "not found" })
})

let mockBase = ""
function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject)
      resolve(server.address().port)
    })
  })
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port
      server.close(() => resolve(port))
    })
  })
}

function makeFakeBinary(name, scriptPath) {
  if (process.platform === "win32") {
    const wrapper = path.join(work, `${name}.cmd`)
    fs.writeFileSync(wrapper, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`, "utf8")
    return wrapper
  }
  const wrapper = path.join(work, name)
  fs.writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, "utf8")
  fs.chmodSync(wrapper, 0o755)
  return wrapper
}

function gatewayEnv(overrides = {}) {
  const serviceFile = path.join(work, "service.json")
  fs.writeFileSync(serviceFile, JSON.stringify({ url: mockBase, password: servicePassword }), "utf8")
  const baseEnv = { ...process.env }
  for (const key of Object.keys(baseEnv)) {
    if (
      /^(ATOOL_OPENCODE_(?:GO_)?API_KEY(?:_\d+)?|OPENCODE_(?:GO_)?API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|GOOGLE_API_KEY|OPENROUTER_API_KEY|GROQ_API_KEY|XAI_API_KEY|DEEPSEEK_API_KEY|MISTRAL_API_KEY)$/i.test(
        key,
      )
    ) {
      delete baseEnv[key]
    }
  }
  return {
    ...baseEnv,
    ATOOL_OPENCODE_SERVICE_FILE: serviceFile,
    ATOOL_OPENCODE_GATEWAY_STATE: path.join(work, "gateway-state.json"),
    ATOOL_ANTIGRAVITY_CONFIG: path.join(work, "antigravity-config.json"),
    ATOOL_CODEX_BIN: fakeCodexUnavailable,
    CODEX_HOME: emptyCodexHome,
    ATOOL_CHATGPT_CREDENTIALS: path.join(work, "no-chatgpt.json"),
    ACME_API_KEY: "acme-secret",
    ...overrides,
  }
}

function runGateway(args, env = gatewayEnv()) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [GATEWAY, ...args], {
      cwd: ROOT,
      windowsHide: true,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    })
    let stdout = ""
    let stderr = ""
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        child.kill()
      } catch {}
      reject(new Error(`Gateway ${args.join(" ")} timed out.\nstdout:\n${stdout}\nstderr:\n${stderr}`))
    }, 30_000)
    child.stdout.on("data", (chunk) => (stdout += chunk.toString("utf8")))
    child.stderr.on("data", (chunk) => (stderr += chunk.toString("utf8")))
    child.once("error", (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    })
    child.once("close", (status) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ status, stdout, stderr })
    })
  })
}

function waitForOutput(child, pattern, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    let stdout = ""
    let stderr = ""
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error(`Timed out waiting for gateway output.\nstdout:\n${stdout}\nstderr:\n${stderr}`))
    }, timeoutMs)
    const onStdout = (chunk) => {
      stdout += chunk.toString("utf8")
      const match = stdout.match(pattern)
      if (match) {
        cleanup()
        resolve({ match, stdout, stderr })
      }
    }
    const onStderr = (chunk) => {
      stderr += chunk.toString("utf8")
    }
    const onExit = (code) => {
      cleanup()
      reject(new Error(`Gateway exited early (${code}).\nstdout:\n${stdout}\nstderr:\n${stderr}`))
    }
    const cleanup = () => {
      clearTimeout(timer)
      child.off("exit", onExit)
      child.stdout.off("data", onStdout)
      child.stderr.off("data", onStderr)
    }
    child.stdout.on("data", onStdout)
    child.stderr.on("data", onStderr)
    child.on("exit", onExit)
  })
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL")
      } catch {}
      resolve()
    }, 5000)
    child.once("exit", () => {
      clearTimeout(timer)
      resolve()
    })
    try {
      child.kill()
    } catch {
      clearTimeout(timer)
      resolve()
    }
  })
}

try {
  const mockPort = await listen(mockServer)
  mockBase = `http://127.0.0.1:${mockPort}`

  // Codex fakes: unavailable by default so existing --provider all assertions do
  // not depend on a developer's installed Codex CLI, plus a working fake for
  // native Codex/ChatGPT model tests (app-server catalog + exec JSONL turns).
  const fakeCodexUnavailableScript = path.join(work, "fake-codex-unavailable.cjs")
  fs.writeFileSync(fakeCodexUnavailableScript, "process.exit(1)\n", "utf8")
  fakeCodexUnavailable = makeFakeBinary("fake-codex-unavailable", fakeCodexUnavailableScript)
  const fakeCodexScript = path.join(work, "fake-codex.cjs")
  fs.writeFileSync(
    fakeCodexScript,
    `const fs = require("node:fs")
const readline = require("node:readline")
const args = process.argv.slice(2)
const logPath = process.env.FAKE_CODEX_LOG
function log(entry) {
  if (logPath) fs.appendFileSync(logPath, JSON.stringify(entry) + "\\n")
}
if (args[0] === "debug") {
  const entry = { slug: "gpt-x", visibility: "list", tool_mode: "code_mode_only", use_responses_lite: true, base_instructions: "You are Codex, an agent based on GPT-6. Work." }
  process.stdout.write(JSON.stringify({ models: [entry] }))
  process.exit(0)
}
if (args[0] === "app-server") {
  log({ mode: "app-server", args })
  const rl = readline.createInterface({ input: process.stdin })
  let threadModel = "gpt-6-luna"
  let threadTools = []
  let threadBase = ""
  let pendingCall = null
  const write = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n")
  rl.on("line", (line) => {
    let msg
    try { msg = JSON.parse(line) } catch { return }
    if (msg.method === "initialize") {
      write({ jsonrpc: "2.0", id: msg.id, result: { userAgent: "fake-codex" } })
      return
    }
    if (msg.method === "model/list") {
      write({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          data: [
            { model: "gpt-6-luna", displayName: "GPT-6-Luna", description: "Fast model", defaultReasoningEffort: "low", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }], inputModalities: ["text", "image"] },
            { model: "gpt-5.6-luna", displayName: "GPT-5.6-Luna", description: "Legacy model", supportedReasoningEfforts: [], inputModalities: ["text"] },
            { model: "hidden-model", displayName: "Hidden", hidden: true },
          ],
          nextCursor: null,
        },
      })
      setTimeout(() => process.exit(0), 20)
      return
    }
    if (msg.method === "thread/start") {
      const p = msg.params || {}
      log({ mode: "app-server-thread", isolated: p.isolatedDynamicTools, model: p.model, tools: (p.dynamicTools || []).map((t) => t.name), base: p.baseInstructions })
      if (process.env.FAKE_CODEX_REJECT_ISOLATED === "1") {
        write({ jsonrpc: "2.0", id: msg.id, error: { code: -32600, message: "isolatedDynamicTools is not supported by this Codex build" } })
        return
      }
      if (p.isolatedDynamicTools !== true || !Array.isArray(p.environments) || p.environments.length !== 0) {
        write({ jsonrpc: "2.0", id: msg.id, error: { code: -32600, message: "isolated dynamic tools require explicit isolation" } })
        return
      }
      threadModel = p.model || "gpt-6-luna"
      threadTools = Array.isArray(p.dynamicTools) ? p.dynamicTools : []
      threadBase = p.baseInstructions || ""
      write({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "thr_fake_isolated" } } })
      return
    }
    if (msg.method === "turn/start") {
      const p = msg.params || {}
      const inputText = (p.input || []).map((i) => i.text || "").join("\\n")
      log({ mode: "app-server-turn", model: threadModel, effort: p.effort || "", inputText })
      write({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: "turn_1" } } })
      if (inputText.includes("FAIL_CODEX")) {
        write({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: p.threadId, turn: { id: "turn_1", status: "failed", error: { message: "fake codex failure" } } } })
        return
      }
      if (threadTools.length > 0 && inputText.includes("CALL_TOOL")) {
        const toolName = threadTools[0].name
        pendingCall = { id: 0, callId: "call_fake_codex_1", threadId: p.threadId }
        write({ jsonrpc: "2.0", method: "rawResponseItem/completed", params: { item: { type: "function_call", name: toolName } } })
        write({ jsonrpc: "2.0", id: 0, method: "item/tool/call", params: { threadId: p.threadId, turnId: "turn_1", callId: "call_fake_codex_1", namespace: null, tool: toolName, arguments: { key: "from_codex" } } })
        write({ jsonrpc: "2.0", method: "rawResponse/completed", params: { response: { status: "completed" } } })
        return
      }
      const text = threadModel === "gpt-5.6-luna" ? "CODEX_GPT56_OK" : "CODEX_GATEWAY_OK"
      write({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { delta: text } })
      write({ jsonrpc: "2.0", method: "thread/tokenUsage/updated", params: { tokenUsage: { last: { inputTokens: 12, outputTokens: 7, totalTokens: 19, cachedInputTokens: 0, reasoningOutputTokens: 0 } } } })
      write({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: p.threadId, turn: { id: "turn_1", status: "completed" } } })
      return
    }
    if (msg.method === undefined && pendingCall && msg.id === pendingCall.id) {
      const items = msg.result?.contentItems || []
      const replyText = items.map((i) => i.text || "").filter(Boolean).join(" ") || "EMPTY_TOOL_RESULT"
      log({ mode: "app-server-tool-result", replyText, images: items.filter((i) => i.type === "inputImage").length })
      const tid = pendingCall.threadId
      pendingCall = null
      write({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { delta: "RESUMED:" + replyText } })
      write({ jsonrpc: "2.0", method: "thread/tokenUsage/updated", params: { tokenUsage: { last: { inputTokens: 20, outputTokens: 9, totalTokens: 29, cachedInputTokens: 5, reasoningOutputTokens: 2 } } } })
      write({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: tid, turn: { id: "turn_1", status: "completed" } } })
    }
  })
  return
}
if (args[0] === "exec") {
  let input = ""
  process.stdin.setEncoding("utf8")
  process.stdin.on("data", (chunk) => (input += chunk))
  process.stdin.on("end", () => {
    log({ mode: "exec", args, stdin: input })
    const modelIndex = args.indexOf("-m")
    const model = modelIndex >= 0 ? args[modelIndex + 1] : ""
    if (input.includes("FAIL_CODEX")) {
      process.stdout.write(JSON.stringify({ type: "turn.failed", error: { message: "fake codex failure" } }) + "\\n")
      process.exit(1)
    }
    const text = model === "gpt-5.6-luna" ? "CODEX_GPT56_OK" : "CODEX_GATEWAY_OK"
    process.stdout.write(JSON.stringify({ type: "thread.started", thread_id: "thread-fake" }) + "\\n")
    process.stdout.write(JSON.stringify({ type: "item.completed", item: { id: "item-1", type: "agent_message", text } }) + "\\n")
    process.stdout.write(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 12, output_tokens: 7, total_tokens: 19 } }) + "\\n")
  })
  return
}
process.exit(1)
`,
    "utf8",
  )
  const fakeCodexBinary = makeFakeBinary("fake-codex", fakeCodexScript)
  const codexLog = path.join(work, "codex-log.jsonl")
  const codexTestEnv = (overrides = {}) =>
    gatewayEnv({ ATOOL_CODEX_BIN: fakeCodexBinary, FAKE_CODEX_LOG: codexLog, ...overrides })
  const readCodexLog = () =>
    fs.existsSync(codexLog)
      ? fs
          .readFileSync(codexLog, "utf8")
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : []

  const help = await runGateway(["--help"])
  assert.equal(help.status, 0, `gateway --help failed: ${help.stderr}`)
  assert.match(help.stdout, /--configure-antigravity/)
  assert.match(help.stdout, /--launch-agy/)
  assert.match(help.stdout, /--configure-opencode-codex/)
  assert.match(help.stdout, /--remove-opencode-codex/)

  const listing = await runGateway(["--list-models"])
  assert.equal(listing.status, 0, `--list-models failed: ${listing.stderr}`)
  assert.match(listing.stdout, /opencode-go\/deepseek-v4\.1-flash/)
  assert.match(listing.stdout, /opencode-go\/claude-haiku-5-5/)
  assert.doesNotMatch(listing.stdout, /text-embedding-3-small/, "embeddings are filtered out")

  const consoleListing = await runGateway(["--provider", "opencode", "--list-models"])
  assert.equal(consoleListing.status, 0, `Console --list-models failed: ${consoleListing.stderr}`)
  assert.match(consoleListing.stdout, /opencode\/deepseek-v4\.1-flash/)
  assert.doesNotMatch(consoleListing.stdout, /deepseek-v4\.1-flash-free/, "free Console models are filtered out")
  assert.doesNotMatch(consoleListing.stdout, /big-pickle/, "free Console models are filtered out")
  assert.match(consoleListing.stdout, /opencode\/claude-haiku-5-5/)

  const filteredListing = await runGateway(["--models", "deepseek-v4.1-flash", "--list-models"])
  assert.equal(filteredListing.status, 0, `filtered --list-models failed: ${filteredListing.stderr}`)
  assert.match(filteredListing.stdout, /opencode-go\/deepseek-v4\.1-flash/)
  assert.doesNotMatch(filteredListing.stdout, /claude-haiku-5-5/)

  const badProvider = await runGateway(["--provider", "unknown", "--list-models"])
  assert.equal(badProvider.status, 1)
  assert.match(badProvider.stderr, /unknown provider/)

  // Configure Antigravity's user config while preserving existing keys.
  const configFile = path.join(work, "antigravity-config.json")
  const stateFile = path.join(work, "gateway-state.json")
  const originalConfig = {
    plugins: { swarm: { enabled: true } },
    userSettings: { theme: "dark" },
  }
  fs.writeFileSync(configFile, `${JSON.stringify(originalConfig, null, 2)}\n`, "utf8")
  const configuredPort = await freePort()
  const configure = await runGateway(["--configure-only", "--port", String(configuredPort)])
  assert.equal(configure.status, 0, `--configure-only failed: ${configure.stderr}`)
  assert.match(configure.stdout, /Antigravity gateway config written/)
  const writtenConfig = JSON.parse(fs.readFileSync(configFile, "utf8"))
  assert.deepEqual(writtenConfig.plugins, originalConfig.plugins, "existing config keys preserved")
  assert.deepEqual(writtenConfig.userSettings, originalConfig.userSettings, "existing user settings preserved")
  assert.equal(writtenConfig.gateway.enabled, true)
  assert.equal(writtenConfig.gateway.url, `http://127.0.0.1:${configuredPort}`, "gateway URL has no /v1 suffix")
  assert.equal(writtenConfig.gateway.wireProtocol, "openai")
  assert.match(writtenConfig.gateway.apiKey, /^atool-oc-/)
  assert.equal(writtenConfig.models.defaultModelId, "opencode-go/deepseek-v4.1-flash")
  assert.equal(writtenConfig.models.list.length, 4)
  const deepseek = writtenConfig.models.list[0]
  assert.equal(deepseek.modelId, "opencode-go/deepseek-v4.1-flash")
  assert.match(deepseek.displayName, /OpenCode Go/)
  assert.equal(deepseek.provider, "openai")
  assert.equal(deepseek.maxTokens, 1000000)
  assert.equal(deepseek.maxOutputTokens, 384000)
  assert.equal(deepseek.supportsThinking, true)
  assert.equal(deepseek.thinkingBudget, -1)
  assert.equal(deepseek.supportsThoughtCirculation, true)
  assert.equal(deepseek.supportsImages, true)
  const haiku = writtenConfig.models.list[1]
  assert.equal(haiku.modelId, "opencode-go/claude-haiku-5-5")
  assert.equal(haiku.provider, "anthropic")
  assert.equal(haiku.supportsThinking, false)
  assert.equal(haiku.supportsPdf, true)
  const state = JSON.parse(fs.readFileSync(stateFile, "utf8"))
  assert.equal(state.port, configuredPort)
  assert.equal(state.token, writtenConfig.gateway.apiKey)
  assert.equal(state.provider, "opencode-go")
  assert.ok(
    fs.readdirSync(work).some((name) => name.startsWith("antigravity-config.json.atool-") && name.endsWith(".bak")),
    "timestamped Antigravity config backup created",
  )

  const reconfigure = await runGateway(["--configure-only"])
  assert.equal(reconfigure.status, 0, `second --configure-only failed: ${reconfigure.stderr}`)
  const reconfigured = JSON.parse(fs.readFileSync(configFile, "utf8"))
  assert.equal(reconfigured.gateway.url, `http://127.0.0.1:${configuredPort}`, "saved port reused")
  assert.equal(reconfigured.gateway.apiKey, writtenConfig.gateway.apiKey, "saved token reused")

  const removed = await runGateway(["--remove-antigravity-config"])
  assert.equal(removed.status, 0, `--remove-antigravity-config failed: ${removed.stderr}`)
  const cleaned = JSON.parse(fs.readFileSync(configFile, "utf8"))
  assert.equal(cleaned.gateway, undefined)
  assert.equal(cleaned.models, undefined)
  assert.deepEqual(cleaned.plugins, originalConfig.plugins)
  assert.deepEqual(cleaned.userSettings, originalConfig.userSettings)

  // Refuse to overwrite or remove a foreign gateway config.
  const foreignFile = path.join(work, "foreign-config.json")
  const foreignConfig = {
    gateway: { enabled: true, url: "https://gateway.example.com", apiKey: "foreign", wireProtocol: "genai" },
    models: { defaultModelId: "gemini-hex", list: [{ modelId: "gemini-hex" }] },
  }
  fs.writeFileSync(foreignFile, `${JSON.stringify(foreignConfig, null, 2)}\n`, "utf8")
  const foreignEnv = gatewayEnv({ ATOOL_ANTIGRAVITY_CONFIG: foreignFile })
  const foreignConfigure = await runGateway(["--configure-only"], foreignEnv)
  assert.equal(foreignConfigure.status, 1)
  assert.match(foreignConfigure.stderr, /already has a different gateway/)
  assert.deepEqual(JSON.parse(fs.readFileSync(foreignFile, "utf8")), foreignConfig)
  const foreignRemove = await runGateway(["--remove-antigravity-config"], foreignEnv)
  assert.equal(foreignRemove.status, 1)
  assert.match(foreignRemove.stderr, /Refusing to remove a different Antigravity gateway/)
  assert.deepEqual(JSON.parse(fs.readFileSync(foreignFile, "utf8")), foreignConfig)
  const foreignLocalFile = path.join(work, "foreign-local-config.json")
  const foreignLocalConfig = {
    gateway: { enabled: true, url: "http://127.0.0.1:9999", apiKey: "another-local-token", wireProtocol: "openai" },
    models: { list: [{ modelId: "another/model" }] },
  }
  fs.writeFileSync(foreignLocalFile, `${JSON.stringify(foreignLocalConfig, null, 2)}\n`, "utf8")
  const foreignLocalConfigure = await runGateway(
    ["--configure-only", "--port", String(configuredPort)],
    gatewayEnv({
      ATOOL_ANTIGRAVITY_CONFIG: foreignLocalFile,
      ATOOL_OPENCODE_GATEWAY_STATE: path.join(work, "foreign-local-state.json"),
    }),
  )
  assert.equal(foreignLocalConfigure.status, 1)
  assert.match(foreignLocalConfigure.stderr, /already has a different gateway/)
  assert.deepEqual(JSON.parse(fs.readFileSync(foreignLocalFile, "utf8")), foreignLocalConfig)

  // Run the gateway on an ephemeral port and exercise HTTP endpoints.
  const serverEnv = gatewayEnv({
    ATOOL_OPENCODE_GATEWAY_STATE: path.join(work, "server-state.json"),
    ATOOL_ANTIGRAVITY_CONFIG: path.join(work, "unused-config.json"),
    ATOOL_OPENCODE_GATEWAY_DEBUG: "1",
  })
  const server = spawn(process.execPath, [GATEWAY, "--port", "0", "--host", "127.0.0.1"], {
    cwd: ROOT,
    env: serverEnv,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  })
  try {
    const started = await waitForOutput(server, /listening on (http:\/\/127\.0\.0\.1:(\d+))/)
    const baseUrl = started.match[1]
    const basePort = Number(started.match[2])
    const serverState = JSON.parse(fs.readFileSync(path.join(work, "server-state.json"), "utf8"))
    assert.equal(serverState.port, basePort)
    assert.match(serverState.token, /^atool-oc-/)

    const publicHealth = await fetch(`${baseUrl}/health`)
    assert.equal(publicHealth.status, 200)
    const publicHealthBody = await publicHealth.json()
    assert.deepEqual(publicHealthBody, { ok: true, service: "atool-opencode-gateway" })
    const health = await fetch(`${baseUrl}/health`, {
      headers: { Authorization: `Bearer ${serverState.token}` },
    })
    assert.equal(health.status, 200)
    const healthBody = await health.json()
    assert.equal(healthBody.ok, true)
    assert.equal(healthBody.models, 4)

    const unauthorized = await fetch(`${baseUrl}/v1/models`)
    assert.equal(unauthorized.status, 401)
    const modelsResponse = await fetch(`${baseUrl}/v1/models`, {
      headers: { Authorization: `Bearer ${serverState.token}` },
    })
    assert.equal(modelsResponse.status, 200)
    const modelsBody = await modelsResponse.json()
    assert.deepEqual(
      modelsBody.data.map((model) => model.id),
      [
        "opencode-go/deepseek-v4.1-flash",
        "opencode-go/claude-haiku-5-5",
        "opencode-go/deepseek-v4.1-flash-free",
        "opencode-go/big-pickle",
      ],
    )

    const chatResponse = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${serverState.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "opencode-go/deepseek-v4.1-flash",
        messages: [{ role: "user", content: "hello" }],
        tools: [{ type: "function", function: { name: "read_file", parameters: { type: "object" } } }],
        stream: false,
      }),
    })
    assert.equal(chatResponse.status, 200)
    const chatBody = await chatResponse.json()
    assert.equal(chatBody.choices[0].message.content, "NONSTREAM_OK")
    const firstUpstream = requests.at(-1)
    assert.equal(firstUpstream.body.model, "deepseek-v4.1-flash", "gateway prefix stripped before upstream")
    assert.equal(firstUpstream.body.tools.length, 1, "tools forwarded upstream")
    assert.match(firstUpstream.session, /^ses_/)
    assert.equal(firstUpstream.stream, false)

    const streamResponse = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${serverState.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "opencode-go/deepseek-v4.1-flash",
        messages: [{ role: "user", content: "hello" }],
        stream: true,
      }),
    })
    assert.equal(streamResponse.status, 200)
    assert.match(streamResponse.headers.get("content-type") ?? "", /text\/event-stream/)
    const streamText = await streamResponse.text()
    assert.match(streamText, /STREAM_OK/)
    assert.match(streamText, /data: \[DONE\]/)
    const secondUpstream = requests.at(-1)
    assert.equal(secondUpstream.stream, true)
    assert.equal(secondUpstream.session, firstUpstream.session, "session id stable across turns")
    assert.equal(secondUpstream.body.model, "deepseek-v4.1-flash")
  } finally {
    await stopChild(server)
  }

  // --provider all: aggregate compatible providers from /api/model.
  const allListing = await runGateway(["--provider", "all", "--list-models"])
  assert.equal(allListing.status, 0, `all --list-models failed: ${allListing.stderr}`)
  for (const id of [
    "opencode-go/deepseek-v4.1-flash",
    "opencode-go/claude-haiku-5-5",
    "lmstudio/local-model",
    "anthropic/claude-test",
    "google/gemini-test",
    "acme/coder",
  ]) {
    assert.match(allListing.stdout, new RegExp(id.replace(/[/.]/g, "\\$&")), `all listing includes ${id}`)
  }
  assert.match(allListing.stdout, /claude-agent\/opus/, "Claude Agent models are exposed through the OpenCode session bridge")
  assert.match(allListing.stdout, /Claude Agent \(claude-agent, 1\/1 models, opencode-session\)/)
  assert.doesNotMatch(allListing.stdout, /opencode\/deepseek-v4\.1-flash-free/, "OpenCode refuses its free models in other programs")
  assert.match(allListing.stdout, /Skipped opencode[\s\S]*only lets its free models run in OpenCode/)
  assert.doesNotMatch(allListing.stdout, /antigravity\/gemini-4-neon/, "Antigravity self provider is skipped")
  assert.doesNotMatch(allListing.stdout, /acme\/hidden-model/, "disabled models are skipped")
  assert.doesNotMatch(allListing.stdout, /Skipped claude-agent/)

  assert.match(allListing.stdout, /Skipped antigravity:/)

  const allProviderFilter = await runGateway([
    "--provider",
    "all",
    "--providers",
    "lmstudio,acme",
    "--list-models",
  ])
  assert.equal(allProviderFilter.status, 0, `all --providers failed: ${allProviderFilter.stderr}`)
  assert.match(allProviderFilter.stdout, /lmstudio\/local-model/)
  assert.match(allProviderFilter.stdout, /acme\/coder/)
  assert.doesNotMatch(allProviderFilter.stdout, /anthropic\/claude-test/)
  assert.doesNotMatch(allProviderFilter.stdout, /opencode-go\//)
  assert.doesNotMatch(allProviderFilter.stdout, /Skipped claude-agent/)

  const allModelFilter = await runGateway([
    "--provider",
    "all",
    "--models",
    "lmstudio/*,anthropic/claude-test",
    "--list-models",
  ])
  assert.equal(allModelFilter.status, 0, `all --models failed: ${allModelFilter.stderr}`)
  const filteredLines = allModelFilter.stdout
    .split(/\r?\n/)
    .filter((line) => line.includes("\t") && !line.startsWith("Providers:"))
  assert.deepEqual(
    filteredLines.map((line) => line.split("\t")[0]),
    ["lmstudio/local-model", "anthropic/claude-test"],
    "model filters preserve requested order",
  )

  const allExcludeFilter = await runGateway([
    "--provider",
    "all",
    "--exclude-providers",
    "lmstudio,anthropic",
    "--list-models",
  ])
  assert.equal(allExcludeFilter.status, 0, `all --exclude-providers failed: ${allExcludeFilter.stderr}`)
  assert.match(allExcludeFilter.stdout, /acme\/coder/)
  assert.match(allExcludeFilter.stdout, /opencode-go\/deepseek-v4\.1-flash/)
  assert.doesNotMatch(allExcludeFilter.stdout, /lmstudio\/local-model/)
  assert.doesNotMatch(allExcludeFilter.stdout, /anthropic\/claude-test/)

  const limitedListing = await runGateway(["--provider", "all", "--max-models", "2", "--list-models"])
  assert.equal(limitedListing.status, 0, `all --max-models failed: ${limitedListing.stderr}`)
  const limitedRows = limitedListing.stdout
    .split(/\r?\n/)
    .filter((line) => line.includes("\t") && !line.startsWith("Providers:"))
  assert.equal(limitedRows.length, 2, "--max-models limits the exposed catalog")
  assert.match(limitedListing.stdout, /raise --max-models to include them/)

  const singleGeneric = await runGateway(["--provider", "lmstudio", "--list-models"])
  assert.equal(singleGeneric.status, 0, `single generic provider failed: ${singleGeneric.stderr}`)
  assert.match(singleGeneric.stdout, /lmstudio\/local-model/)
  assert.doesNotMatch(singleGeneric.stdout, /opencode-go\//)

  const allConfigFile = path.join(work, "all-config.json")
  const allStateFile = path.join(work, "all-state.json")
  fs.writeFileSync(allConfigFile, `${JSON.stringify(originalConfig, null, 2)}\n`, "utf8")
  const allConfigureEnv = gatewayEnv({
    ATOOL_ANTIGRAVITY_CONFIG: allConfigFile,
    ATOOL_OPENCODE_GATEWAY_STATE: allStateFile,
  })
  const allConfigure = await runGateway(
    ["--provider", "all", "--configure-only", "--port", String(configuredPort)],
    allConfigureEnv,
  )
  assert.equal(allConfigure.status, 0, `all --configure-only failed: ${allConfigure.stderr}`)
  const allWritten = JSON.parse(fs.readFileSync(allConfigFile, "utf8"))
  assert.equal(allWritten.models.defaultModelId, "opencode-go/deepseek-v4.1-flash")
  assert.equal(allWritten.models.list.length, 7)
  assert.deepEqual(
    allWritten.models.list.map((model) => model.modelId).sort(),
    [
      "acme/coder",
      "anthropic/claude-test",
      "claude-agent/opus",
      "google/gemini-test",
      "lmstudio/local-model",
      "opencode-go/claude-haiku-5-5",
      "opencode-go/deepseek-v4.1-flash",
    ],
  )
  const allAnthropic = allWritten.models.list.find((model) => model.modelId === "anthropic/claude-test")
  assert.equal(allAnthropic.provider, "anthropic")
  const allGemini = allWritten.models.list.find((model) => model.modelId === "google/gemini-test")
  assert.equal(allGemini.provider, "google")
  assert.equal(allGemini.supportsPdf, true)
  const allState = JSON.parse(fs.readFileSync(allStateFile, "utf8"))
  assert.equal(allState.provider, "all")
  assert.deepEqual(
    [...allState.providers].sort(),
    ["acme", "anthropic", "claude-agent", "google", "lmstudio", "opencode-go"],
  )
  // ATOOL_OPENCODE_GATEWAY_DEFAULT_MODEL selects the preferred default model.
  const defaultConfigFile = path.join(work, "default-model-config.json")
  fs.writeFileSync(defaultConfigFile, `${JSON.stringify(originalConfig, null, 2)}\n`, "utf8")
  const defaultConfigure = await runGateway(
    ["--provider", "all", "--configure-only", "--port", String(configuredPort)],
    gatewayEnv({
      ATOOL_ANTIGRAVITY_CONFIG: defaultConfigFile,
      ATOOL_OPENCODE_GATEWAY_STATE: path.join(work, "default-model-state.json"),
      ATOOL_OPENCODE_GATEWAY_DEFAULT_MODEL: "lmstudio/local-model",
    }),
  )
  assert.equal(defaultConfigure.status, 0, `default model env configure failed: ${defaultConfigure.stderr}`)
  assert.equal(JSON.parse(fs.readFileSync(defaultConfigFile, "utf8")).models.defaultModelId, "lmstudio/local-model")

  const allRemoved = await runGateway(["--remove-antigravity-config"], allConfigureEnv)
  assert.equal(allRemoved.status, 0, `all remove config failed: ${allRemoved.stderr}`)

  // Persistent provider toggles: disable/enable, status and config refresh.
  const toggleStateFile = path.join(work, "toggle-state.json")
  const toggleConfigFile = path.join(work, "toggle-config.json")
  const toggleEnv = gatewayEnv({
    ATOOL_OPENCODE_GATEWAY_STATE: toggleStateFile,
    ATOOL_ANTIGRAVITY_CONFIG: toggleConfigFile,
  })
  const disableLm = await runGateway(["--disable-provider", "lmstudio"], toggleEnv)
  assert.equal(disableLm.status, 0, `--disable-provider failed: ${disableLm.stderr}`)
  assert.match(disableLm.stdout, /Disabled providers: lmstudio/)
  let toggleState = JSON.parse(fs.readFileSync(toggleStateFile, "utf8"))
  assert.deepEqual(toggleState.disabledProviders, ["lmstudio"])

  const disabledListing = await runGateway(["--provider", "all", "--list-models"], toggleEnv)
  assert.equal(disabledListing.status, 0, `disabled listing failed: ${disabledListing.stderr}`)
  assert.doesNotMatch(disabledListing.stdout, /lmstudio\/local-model/)
  assert.match(disabledListing.stdout, /Skipped lmstudio: disabled \(enable with --enable-provider lmstudio\)/)

  const statusAfterDisable = await runGateway(["--providers-status"], toggleEnv)
  assert.equal(statusAfterDisable.status, 0, `--providers-status failed: ${statusAfterDisable.stderr}`)
  assert.match(statusAfterDisable.stdout, /\[disabled\] LM Studio \(lmstudio\): 1 compatible model/)
  assert.match(statusAfterDisable.stdout, /\[enabled\] OpenCode Go \(opencode-go\): 2 compatible model/)

  const badToggle = await runGateway(["--disable-provider", "nope"], toggleEnv)
  assert.equal(badToggle.status, 1)
  assert.match(badToggle.stderr, /unknown provider\(s\): nope/)

  fs.writeFileSync(toggleConfigFile, `${JSON.stringify(originalConfig, null, 2)}\n`, "utf8")
  const configureDisabled = await runGateway(
    ["--provider", "all", "--configure-only", "--port", String(configuredPort)],
    toggleEnv,
  )
  assert.equal(configureDisabled.status, 0, `configure disabled failed: ${configureDisabled.stderr}`)
  const disabledConfig = JSON.parse(fs.readFileSync(toggleConfigFile, "utf8"))
  assert.equal(disabledConfig.models.list.length, 6)
  assert.equal(
    disabledConfig.models.list.some((model) => model.modelId === "lmstudio/local-model"),
    false,
  )
  toggleState = JSON.parse(fs.readFileSync(toggleStateFile, "utf8"))
  assert.deepEqual(toggleState.disabledProviders, ["lmstudio"], "configure-only preserves provider toggles")

  const enableLm = await runGateway(["--enable-provider", "lmstudio"], toggleEnv)
  assert.equal(enableLm.status, 0, `--enable-provider failed: ${enableLm.stderr}`)
  assert.match(enableLm.stdout, /All configured providers are enabled/)
  assert.match(enableLm.stdout, /Antigravity config updated:/)
  assert.match(enableLm.stdout, /Models exposed: 7/)
  const enabledConfig = JSON.parse(fs.readFileSync(toggleConfigFile, "utf8"))
  assert.equal(enabledConfig.models.list.length, 7)
  assert.ok(enabledConfig.models.list.some((model) => model.modelId === "lmstudio/local-model"))
  toggleState = JSON.parse(fs.readFileSync(toggleStateFile, "utf8"))
  assert.deepEqual(toggleState.disabledProviders, [])
  const statusAfterEnable = await runGateway(["--providers-status"], toggleEnv)
  assert.match(statusAfterEnable.stdout, /\[enabled\] LM Studio \(lmstudio\): 1 compatible model/)
  assert.match(statusAfterEnable.stdout, /harness=host/, "providers-status reports harness ownership")

  // Run --provider all on an ephemeral port and exercise every adapter.
  const allServerEnv = gatewayEnv({
    ATOOL_OPENCODE_GATEWAY_STATE: path.join(work, "all-server-state.json"),
    ATOOL_ANTIGRAVITY_CONFIG: path.join(work, "all-unused-config.json"),
    ATOOL_OPENCODE_GATEWAY_DEBUG: "1",
  })
  const allServer = spawn(
    process.execPath,
    [GATEWAY, "--provider", "all", "--port", "0", "--host", "127.0.0.1"],
    {
      cwd: ROOT,
      env: allServerEnv,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    },
  )
  try {
    const started = await waitForOutput(allServer, /listening on (http:\/\/127\.0\.0\.1:(\d+))/)
    const baseUrl = started.match[1]
    const allServerState = JSON.parse(
      fs.readFileSync(path.join(work, "all-server-state.json"), "utf8"),
    )
    const authHeaders = {
      Authorization: `Bearer ${allServerState.token}`,
      "Content-Type": "application/json",
    }
    const health = await fetch(`${baseUrl}/health`, { headers: { Authorization: authHeaders.Authorization } })
    assert.equal(health.status, 200)
    const healthBody = await health.json()
    assert.equal(healthBody.ok, true)
    assert.equal(healthBody.models, 7)
    assert.deepEqual(
      [...healthBody.providers].sort(),
      ["acme", "anthropic", "claude-agent", "google", "lmstudio", "opencode-go"],
    )
    assert.ok(healthBody.harnessOwners.includes("host"), "authenticated health reports harness owners")
    assert.ok(healthBody.connectionModes.includes("gateway-proxy"))
    assert.ok(healthBody.connectionModes.includes("model-only-bridge"))
    const modelsResponse = await fetch(`${baseUrl}/v1/models`, {
      headers: { Authorization: authHeaders.Authorization },
    })
    assert.equal(modelsResponse.status, 200)
    const modelsBody = await modelsResponse.json()
    assert.deepEqual(
      modelsBody.data.map((model) => model.id),
      [
        "opencode-go/deepseek-v4.1-flash",
        "lmstudio/local-model",
        "anthropic/claude-test",
        "google/gemini-test",
        "acme/coder",
        "claude-agent/opus",
        "opencode-go/claude-haiku-5-5",
      ],
    )
    assert.equal(modelsBody.has_more, false)
    assert.equal(modelsBody.first_id, "opencode-go/deepseek-v4.1-flash")
    const claudeAgentModel = modelsBody.data.find((model) => model.id === "claude-agent/opus")
    assert.equal(claudeAgentModel.display_name, "Claude Agent · Claude Opus 5.6")
    assert.equal(claudeAgentModel.atool_harness.owner, "host")
    assert.equal(claudeAgentModel.atool_harness.mode, "model-only-bridge")
    assert.equal(claudeAgentModel.atool_harness.toolsPreserved, true)
    assert.equal(claudeAgentModel.atool_capabilities.tools, true)
    const lmstudioModel = modelsBody.data.find((model) => model.id === "lmstudio/local-model")
    assert.equal(lmstudioModel.atool_harness.owner, "host")
    assert.equal(lmstudioModel.atool_harness.mode, "gateway-proxy")
    assert.equal(lmstudioModel.atool_capabilities.images, true)

    const claudeAgentResponse = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        model: "claude-agent/opus",
        messages: [{ role: "user", content: "hello claude agent" }],
        stream: false,
      }),
    })
    assert.equal(claudeAgentResponse.status, 200)
    const claudeAgentBody = await claudeAgentResponse.json()
    assert.equal(claudeAgentBody.choices[0].message.content, "CLAUDE_AGENT_GATEWAY_OK")
    await sessionsDeleted("Claude Agent gateway deletes its temporary OpenCode session")

    const claudeAgentStreamResponse = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        model: "claude-agent/opus",
        messages: [{ role: "user", content: "hello claude agent stream" }],
        stream: true,
      }),
    })
    assert.equal(claudeAgentStreamResponse.status, 200)
    assert.match(claudeAgentStreamResponse.headers.get("content-type") ?? "", /text\/event-stream/)
    const claudeAgentStreamText = await claudeAgentStreamResponse.text()
    assert.match(claudeAgentStreamText, /CLAUDE_AGENT_GATEWAY_OK/)
    assert.match(claudeAgentStreamText, /data: \[DONE\]/)

    const anthropicInbound = await fetch(`${baseUrl}/v1/messages`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        model: "claude-agent/opus",
        max_tokens: 64,
        messages: [{ role: "user", content: "hello anthropic bridge" }],
        stream: false,
      }),
    })
    assert.equal(anthropicInbound.status, 200)
    const anthropicInboundBody = await anthropicInbound.json()
    assert.equal(anthropicInboundBody.type, "message")
    assert.equal(anthropicInboundBody.content[0].text, "CLAUDE_AGENT_GATEWAY_OK")
    assert.equal(anthropicInboundBody.stop_reason, "end_turn")

    const anthropicInboundStream = await fetch(`${baseUrl}/v1/messages`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        model: "opencode-go/deepseek-v4.1-flash",
        max_tokens: 64,
        messages: [{ role: "user", content: "hello anthropic stream" }],
        stream: true,
      }),
    })
    assert.equal(anthropicInboundStream.status, 200)
    const anthropicInboundStreamText = await anthropicInboundStream.text()
    assert.match(anthropicInboundStreamText, /event: message_start/)
    assert.match(anthropicInboundStreamText, /STREAM_OK/)
    assert.match(anthropicInboundStreamText, /event: message_stop/)
    assert.match(
      anthropicInboundStreamText,
      /"usage":\{"input_tokens":1,"cache_read_input_tokens":2,"output_tokens":1\}/,
      "streamed responses report input and cached tokens",
    )
    assert.deepEqual(requests.at(-1).body.stream_options, { include_usage: true })

    // Images returned by tools: Claude Code (Anthropic) and Codex (Responses).
    const pixel = "iVBORw0KGgo="
    const pixelUrl = `data:image/png;base64,${pixel}`
    const anthropicToolImage = (model) =>
      fetch(`${baseUrl}/v1/messages`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          model,
          max_tokens: 64,
          messages: [
            {
              role: "assistant",
              content: [
                { type: "tool_use", id: "t1", name: "Read", input: {} },
                { type: "tool_use", id: "t2", name: "Read", input: {} },
              ],
            },
            {
              role: "user",
              content: [
                {
                  type: "tool_result",
                  tool_use_id: "t1",
                  content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: pixel } }],
                },
                { type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: "plain" }] },
                { type: "text", text: "reminder" },
              ],
            },
          ],
        }),
      })
    assert.equal((await anthropicToolImage("opencode-go/deepseek-v4.1-flash")).status, 200)
    const imageMessages = requests.at(-1).body.messages
    assert.deepEqual(imageMessages.map((message) => message.role), ["assistant", "tool", "tool", "user"])
    assert.equal(imageMessages[1].content.includes(pixel), false, "tool text carries no base64")
    assert.equal(imageMessages[2].content, "plain")
    assert.deepEqual(imageMessages[3].content.map((part) => part.type), ["text", "image_url", "text"])
    assert.equal(imageMessages[3].content[1].image_url.url, pixelUrl)
    assert.equal((await anthropicToolImage("opencode-go/claude-haiku-5-5")).status, 200)
    const goAnthropic = adapterRequests.at(-1)
    assert.equal(goAnthropic.kind, "go-anthropic")
    assert.ok(goAnthropic.headers["x-opencode-session"], "OpenCode Go gets a session ID on every route")
    const textOnlyMessages = goAnthropic.body.messages
    assert.match(JSON.stringify(textOnlyMessages), /does not accept images/)
    assert.equal(JSON.stringify(textOnlyMessages).includes(pixel), false)

    const responsesToolImage = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        model: "opencode-go/deepseek-v4.1-flash",
        input: [
          { type: "function_call", call_id: "c1", name: "view_image", arguments: "{}" },
          { type: "function_call_output", call_id: "c1", output: [{ type: "input_image", image_url: pixelUrl }] },
        ],
      }),
    })
    assert.equal(responsesToolImage.status, 200)
    const responsesImageMessages = requests.at(-1).body.messages
    assert.deepEqual(responsesImageMessages.map((message) => message.role), ["assistant", "tool", "user"])
    assert.equal(responsesImageMessages[2].content[1].image_url.url, pixelUrl)

    // Codex 0.180+ sends namespaced and free-form tools inside the input.
    const codexTools = {
      type: "additional_tools",
      role: "developer",
      tools: [
        {
          type: "namespace",
          name: "functions",
          tools: [
            { type: "custom", name: "exec", description: "Run code", format: { type: "grammar" } },
            { type: "function", name: "wait", parameters: { type: "object", properties: {} } },
          ],
        },
        { type: "namespace", name: "clock", tools: [{ type: "function", name: "wait" }] },
      ],
    }
    const codexTurn = (stream, input) =>
      fetch(`${baseUrl}/v1/responses`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ model: "opencode-go/deepseek-v4.1-flash", stream, input: [codexTools, ...input] }),
      })
    const codexUser = { type: "message", role: "user", content: [{ type: "input_text", text: "CALL_EXEC" }] }
    const codexCall = (await (await codexTurn(false, [codexUser])).json()).output[0]
    assert.deepEqual(requests.at(-1).body.tools.map((tool) => tool.function.name), ["exec", "wait", "clock__wait"])
    assert.equal(codexCall.type, "custom_tool_call")
    assert.equal(codexCall.namespace, "functions")
    assert.equal(codexCall.input, "text(1)")
    const codexStream = await (await codexTurn(true, [codexUser])).text()
    assert.match(codexStream, /event: response\.custom_tool_call_input\.done/)
    assert.match(codexStream, /"type":"custom_tool_call","status":"completed","call_id":"call_exec","name":"exec"/)
    const codexFollowUp = await codexTurn(false, [
      codexUser,
      codexCall,
      { type: "custom_tool_call_output", call_id: "call_exec", output: [{ type: "input_text", text: "done" }] },
      { type: "function_call", call_id: "c9", name: "wait", namespace: "clock", arguments: "{}" },
      { type: "function_call_output", call_id: "c9", output: "slept" },
    ])
    assert.equal(codexFollowUp.status, 200)
    const codexHistory = requests.at(-1).body.messages
    assert.deepEqual(codexHistory.map((message) => message.role), ["user", "assistant", "tool", "assistant", "tool"])
    assert.equal(codexHistory[1].tool_calls[0].function.arguments, '{"input":"text(1)"}')
    assert.equal(codexHistory[2].content, "done")
    assert.equal(codexHistory[3].tool_calls[0].function.name, "clock__wait")

    const countTokens = await fetch(`${baseUrl}/v1/messages/count_tokens`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        model: "opencode-go/deepseek-v4.1-flash",
        messages: [
          {
            role: "user",
            content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "A".repeat(400000) } }],
          },
        ],
      }),
    })
    assert.ok((await countTokens.json()).input_tokens < 2000, "image data is not counted as text")

    const responsesInbound = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        model: "opencode-go/deepseek-v4.1-flash",
        input: [
          {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "hello responses" }],
          },
        ],
        tools: [
          {
            type: "function",
            name: "exec_command",
            description: "Run a command",
            parameters: { type: "object", properties: { cmd: { type: "string" } } },
          },
        ],
        tool_choice: "auto",
        parallel_tool_calls: true,
        stream: false,
      }),
    })
    assert.equal(responsesInbound.status, 200)
    const responsesInboundBody = await responsesInbound.json()
    assert.equal(responsesInboundBody.object, "response")
    assert.equal(responsesInboundBody.status, "completed")
    assert.equal(responsesInboundBody.output[0].type, "message")
    assert.equal(responsesInboundBody.output[0].content[0].text, "NONSTREAM_OK")
    assert.equal(responsesInboundBody.usage.input_tokens, 3)
    assert.equal(responsesInboundBody.usage.output_tokens, 1)
    assert.match(responsesInboundBody.id, /^resp_/)
    const responsesUpstream = requests.at(-1)
    assert.equal(responsesUpstream.body.model, "deepseek-v4.1-flash")
    assert.equal(responsesUpstream.body.messages[0].role, "user")
    assert.equal(responsesUpstream.body.messages[0].content, "hello responses")
    assert.equal(responsesUpstream.body.tools[0].function.name, "exec_command")
    assert.equal(responsesUpstream.body.tool_choice, "auto")
    assert.equal(responsesUpstream.body.parallel_tool_calls, true)

    const responsesStream = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        model: "opencode-go/deepseek-v4.1-flash",
        input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "hello responses stream" }] }],
        stream: true,
      }),
    })
    assert.equal(responsesStream.status, 200)
    assert.match(responsesStream.headers.get("content-type") ?? "", /text\/event-stream/)
    const responsesStreamText = await responsesStream.text()
    assert.match(responsesStreamText, /event: response\.created/)
    assert.match(responsesStreamText, /event: response\.output_text\.delta/)
    assert.match(responsesStreamText, /"delta":"STREAM_OK"/)
    assert.match(responsesStreamText, /event: response\.completed/)
    assert.match(responsesStreamText, /"total_tokens":4/)

    const responsesAgentStream = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        model: "claude-agent/opus",
        input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "hello responses agent" }] }],
        stream: true,
      }),
    })
    assert.equal(responsesAgentStream.status, 200)
    const responsesAgentText = await responsesAgentStream.text()
    assert.match(responsesAgentText, /CLAUDE_AGENT_GATEWAY_OK/)
    assert.match(responsesAgentText, /event: response\.completed/)
    await sessionsDeleted("Claude Agent Responses requests delete temporary sessions")

    const lmResponse = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        model: "lmstudio/local-model",
        messages: [{ role: "user", content: "hello" }],
        stream: false,
      }),
    })
    assert.equal(lmResponse.status, 200)
    const lmBody = await lmResponse.json()
    assert.equal(lmBody.choices[0].message.content, "LM_OK")
    const lmRequest = adapterRequests.filter((entry) => entry.kind === "lmstudio").at(-1)
    assert.equal(lmRequest.body.model, "upstream-local-model", "model alias resolved before upstream")
    assert.equal(lmRequest.headers.authorization, undefined, "keyless local provider sends no auth header")

    const acmeResponse = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        model: "acme/coder",
        messages: [{ role: "user", content: "hello" }],
        stream: false,
      }),
    })
    assert.equal(acmeResponse.status, 200)
    const acmeBody = await acmeResponse.json()
    assert.equal(acmeBody.choices[0].message.content, "ACME_OK")
    const acmeRequest = adapterRequests.filter((entry) => entry.kind === "acme").at(-1)
    assert.equal(acmeRequest.headers.authorization, "Bearer acme-secret", "env apiKey template resolved")
    assert.equal(acmeRequest.headers["x-acme"], "yes", "provider header forwarded")
    assert.equal(acmeRequest.body.metadata.source, "acme-test", "provider body overlay merged")

    const anthropicResponse = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        model: "anthropic/claude-test",
        messages: [
          { role: "system", content: [{ type: "text", text: "sys prompt" }] },
          { role: "user", content: "hi" },
        ],
        tools: [
          {
            type: "function",
            function: {
              name: "read_file",
              description: "Read a file",
              parameters: {
                type: "object",
                properties: { path: { type: "string" } },
                required: ["path"],
              },
            },
          },
        ],
        tool_choice: "auto",
        max_completion_tokens: 100,
        stream: false,
      }),
    })
    assert.equal(anthropicResponse.status, 200)
    const anthropicBody = await anthropicResponse.json()
    assert.equal(anthropicBody.choices[0].message.content, "ANTHROPIC_OK")
    assert.equal(anthropicBody.choices[0].finish_reason, "tool_calls")
    assert.equal(anthropicBody.choices[0].message.tool_calls[0].id, "toolu_1")
    assert.equal(anthropicBody.choices[0].message.tool_calls[0].function.name, "read_file")
    assert.deepEqual(
      JSON.parse(anthropicBody.choices[0].message.tool_calls[0].function.arguments),
      { path: "x.txt" },
    )
    assert.deepEqual(anthropicBody.usage, {
      prompt_tokens: 12,
      completion_tokens: 5,
      total_tokens: 17,
      prompt_tokens_details: { cached_tokens: 2 },
    })
    const anthropicRequest = adapterRequests.filter((entry) => entry.kind === "anthropic").at(-1)
    assert.equal(anthropicRequest.headers["api-key"], undefined)
    assert.equal(anthropicRequest.body.model, "claude-upstream")
    assert.equal(anthropicRequest.body.max_tokens, 100)
    assert.equal(anthropicRequest.body.system, "sys prompt")
    assert.deepEqual(anthropicRequest.body.messages, [{ role: "user", content: [{ type: "text", text: "hi" }] }])
    assert.equal(anthropicRequest.body.tools[0].name, "read_file")
    assert.equal(anthropicRequest.body.tools[0].input_schema.properties.path.type, "string")
    assert.deepEqual(anthropicRequest.body.tool_choice, { type: "auto" })

    const anthropicStreamResponse = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        model: "anthropic/claude-test",
        messages: [{ role: "user", content: "hi" }],
        tools: [
          {
            type: "function",
            function: { name: "read_file", parameters: { type: "object", properties: { path: { type: "string" } } } },
          },
        ],
        stream: true,
      }),
    })
    assert.equal(anthropicStreamResponse.status, 200)
    assert.match(anthropicStreamResponse.headers.get("content-type") ?? "", /text\/event-stream/)
    const anthropicStreamText = await anthropicStreamResponse.text()
    assert.match(anthropicStreamText, /ANTHROPIC_STREAM/)
    assert.match(anthropicStreamText, /"id":"toolu_stream"/)
    assert.match(anthropicStreamText, /"name":"read_file"/)
    assert.match(anthropicStreamText, /a\.txt/)
    assert.match(anthropicStreamText, /"finish_reason":"tool_calls"/)
    assert.match(anthropicStreamText, /"prompt_tokens":7/)
    assert.match(anthropicStreamText, /"completion_tokens":4/)
    assert.match(anthropicStreamText, /data: \[DONE\]/)

    const anthropicTextStream = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        model: "anthropic/claude-test",
        messages: [{ role: "user", content: "hi" }],
        stream: true,
      }),
    })
    const anthropicTextStreamBody = await anthropicTextStream.text()
    assert.match(anthropicTextStreamBody, /"finish_reason":"stop"/)
    assert.match(anthropicTextStreamBody, /"completion_tokens":3/)
    assert.match(anthropicTextStreamBody, /data: \[DONE\]/)

    const geminiResponse = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        model: "google/gemini-test",
        messages: [
          { role: "system", content: "sys prompt" },
          { role: "user", content: "hi" },
        ],
        tools: [
          {
            type: "function",
            function: {
              name: "read_file",
              description: "Read a file",
              parameters: { type: "object", properties: { path: { type: "string" } }, additionalProperties: false },
            },
          },
        ],
        max_completion_tokens: 100,
        stream: false,
      }),
    })
    assert.equal(geminiResponse.status, 200)
    const geminiBody = await geminiResponse.json()
    assert.equal(geminiBody.choices[0].message.content, "GEMINI_OK")
    assert.equal(geminiBody.choices[0].finish_reason, "stop")
    assert.deepEqual(geminiBody.usage, { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 })
    const geminiRequest = adapterRequests.filter((entry) => entry.kind === "google").at(-1)
    assert.equal(geminiRequest.headers["x-goog-api-key"], "google-secret")
    assert.equal(geminiRequest.body.systemInstruction.parts[0].text, "sys prompt")
    assert.equal(geminiRequest.body.contents[0].role, "user")
    assert.equal(geminiRequest.body.contents[0].parts[0].text, "hi")
    assert.equal(geminiRequest.body.tools[0].functionDeclarations[0].name, "read_file")
    assert.equal(geminiRequest.body.tools[0].functionDeclarations[0].parameters.additionalProperties, undefined)
    assert.equal(geminiRequest.body.generationConfig.maxOutputTokens, 100)
    assert.match(geminiRequest.pathname, /:generateContent$/)

    const geminiStreamResponse = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        model: "google/gemini-test",
        messages: [{ role: "user", content: "hi" }],
        tools: [
          {
            type: "function",
            function: { name: "read_file", parameters: { type: "object", properties: { path: { type: "string" } } } },
          },
        ],
        stream: true,
      }),
    })
    assert.equal(geminiStreamResponse.status, 200)
    assert.match(geminiStreamResponse.headers.get("content-type") ?? "", /text\/event-stream/)
    const geminiStreamText = await geminiStreamResponse.text()
    assert.match(geminiStreamText, /GEMINI_STREAM/)
    assert.match(geminiStreamText, /"name":"read_file"/)
    assert.match(geminiStreamText, /g\.txt/)
    assert.match(geminiStreamText, /"finish_reason":"tool_calls"/)
    assert.match(geminiStreamText, /"prompt_tokens":9/)
    assert.match(geminiStreamText, /"completion_tokens":5/)
    assert.match(geminiStreamText, /data: \[DONE\]/)
    const geminiStreamRequest = adapterRequests.filter((entry) => entry.kind === "google").at(-1)
    assert.match(geminiStreamRequest.pathname, /:streamGenerateContent$/)
    assert.equal(geminiStreamRequest.query, "?alt=sse")

    const unknownResponse = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ model: "nope/missing", messages: [] }),
    })
    assert.equal(unknownResponse.status, 404)

    const disableAcme = await runGateway(["--disable-provider", "acme"], allServerEnv)
    assert.equal(disableAcme.status, 0, `runtime disable failed: ${disableAcme.stderr}`)
    const disabledResponse = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        model: "acme/coder",
        messages: [{ role: "user", content: "hello" }],
        stream: false,
      }),
    })
    assert.equal(disabledResponse.status, 403)
    const disabledBody = await disabledResponse.json()
    assert.equal(disabledBody.error.type, "provider_disabled")
  } finally {
    await stopChild(allServer)
  }

  // Launch mode sets Antigravity gateway env for the child only.
  const fakeAgy = path.join(work, "fake-agy.cjs")
  const fakeOutput = path.join(work, "fake-agy.json")
  fs.writeFileSync(
    fakeAgy,
    `const fs = require("node:fs")\n` +
      `fs.writeFileSync(process.env.FAKE_AGY_OUT, JSON.stringify({ args: process.argv.slice(2), env: { url: process.env.AGY_LLM_GATEWAY_URL, key: process.env.AGY_LLM_GATEWAY_API_KEY, protocol: process.env.AGY_LLM_GATEWAY_WIRE_PROTOCOL, models: process.env.AGY_LLM_GATEWAY_MODELS } }))\n`,
    "utf8",
  )
  let fakeBinary
  if (process.platform === "win32") {
    fakeBinary = path.join(work, "fake-agy.cmd")
    fs.writeFileSync(fakeBinary, `@echo off\r\n"${process.execPath}" "${fakeAgy}" %*\r\n`, "utf8")
  } else {
    fakeBinary = path.join(work, "fake-agy")
    fs.writeFileSync(fakeBinary, `#!/bin/sh\nexec "${process.execPath}" "${fakeAgy}" "$@"\n`, "utf8")
    fs.chmodSync(fakeBinary, 0o755)
  }
  const launch = await runGateway(["--launch-agy", "--", "--print=hello"], {
    ...gatewayEnv({ ATOOL_OPENCODE_GATEWAY_STATE: path.join(work, "launch-state.json") }),
    AGY_BIN: fakeBinary,
    FAKE_AGY_OUT: fakeOutput,
  })
  assert.equal(launch.status, 0, `--launch-agy failed: ${launch.stderr}`)
  assert.match(launch.stdout, /Gateway mode applies to this agy process only/)
  const launched = JSON.parse(fs.readFileSync(fakeOutput, "utf8"))
  assert.deepEqual(launched.args, ["--print=hello"])
  assert.match(launched.env.url, /^http:\/\/127\.0\.0\.1:\d+$/, "launch env URL has no /v1 suffix")
  assert.equal(launched.env.protocol, "openai")
  assert.match(launched.env.key, /^atool-oc-/)
  assert.equal(
    launched.env.models,
    "opencode-go/deepseek-v4.1-flash,opencode-go/claude-haiku-5-5,opencode-go/deepseek-v4.1-flash-free,opencode-go/big-pickle",
    "launch env exposes prefixed model IDs",
  )
  assert.ok(
    !fs.existsSync(path.join(work, "launch-state.json")),
    "launch mode does not persist gateway state",
  )

  // Direct Native Mode: native config only, no local gateway server/port.
  const directConfigFile = path.join(work, "direct-antigravity-config.json")
  const directStateFile = path.join(work, "direct-state.json")
  fs.writeFileSync(directConfigFile, `${JSON.stringify({ keep: "yes" }, null, 2)}\n`, "utf8")
  const directEnv = gatewayEnv({
    ATOOL_ANTIGRAVITY_CONFIG: directConfigFile,
    ATOOL_OPENCODE_GATEWAY_STATE: directStateFile,
    ATOOL_DIRECT_NO_USER_ENV: "1",
  })
  // Session-only direct mode: remote endpoint, no saved config, no gateway state.
  const sessionConfigBefore = fs.readFileSync(directConfigFile, "utf8")
  const session = await runGateway(["--direct-antigravity", "--models", "big-pickle", "--launch-agy", "--", "--print=hi"], {
    ...directEnv,
    AGY_BIN: fakeBinary,
    FAKE_AGY_OUT: fakeOutput,
  })
  assert.equal(session.status, 0, `session-only direct mode failed: ${session.stderr}`)
  const sessionLaunch = JSON.parse(fs.readFileSync(fakeOutput, "utf8"))
  assert.deepEqual(sessionLaunch.args, ["--print=hi"])
  assert.equal(sessionLaunch.env.url, `${mockBase}/openai`, "agy talks to the remote endpoint")
  assert.equal(sessionLaunch.env.key, upstreamToken)
  assert.equal(sessionLaunch.env.models, "big-pickle")
  assert.equal(fs.readFileSync(directConfigFile, "utf8"), sessionConfigBefore, "saved Antigravity config is unchanged")
  assert.ok(!fs.existsSync(directStateFile), "session-only mode saves no gateway state")
  const directAgy = await runGateway(["--direct-antigravity"], directEnv)
  assert.equal(directAgy.status, 0, `--direct-antigravity failed: ${directAgy.stderr}`)
  assert.match(directAgy.stdout, /No local server was started and no port was opened/)
  assert.match(directAgy.stdout, /Remote OpenAI endpoint: .*\/openai \(no ATool localhost\)/)
  const directConfig = JSON.parse(fs.readFileSync(directConfigFile, "utf8"))
  assert.equal(directConfig.keep, "yes")
  assert.equal(directConfig.gateway.url, `${mockBase}/openai`)
  assert.equal(directConfig.gateway.apiKey, upstreamToken)
  assert.equal(directConfig.gateway.wireProtocol, "openai")
  assert.match(directConfig.gateway.customHeaders?.["x-opencode-session"] || "", /^ses_atool_/, "direct Antigravity writes gateway.customHeaders directly in config.json")
  assert.equal(directConfig.models.defaultModelId, "deepseek-v4.1-flash")
  assert.deepEqual(
    directConfig.models.list.map((model) => model.modelId).sort(),
    ["big-pickle", "claude-haiku-5-5", "deepseek-v4.1-flash", "deepseek-v4.1-flash-free"],
    "direct Antigravity config uses raw upstream model IDs",
  )
  const directState = JSON.parse(fs.readFileSync(directStateFile, "utf8"))
  assert.equal(directState.mode, "direct")
  assert.equal(directState.directUrl, `${mockBase}/openai`)
  assert.equal(directState.directToken, undefined, "direct token is never stored in plaintext gateway state")
  assert.match(directState.directTokenHash || "", /^[0-9a-f]{16}$/, "direct state stores only a token hash")
  assert.match(directState.directHeaders["x-opencode-session"], /^ses_atool_/)
  const directDoctorNoEnv = await runGateway(["--doctor", "--json"], directEnv)
  assert.equal(directDoctorNoEnv.status, 0, `--doctor (no env) failed: ${directDoctorNoEnv.stderr}`)
  const directReportNoEnv = JSON.parse(directDoctorNoEnv.stdout)
  assert.equal(directReportNoEnv.antigravity.sessionHeader, true, "gateway.customHeaders supplies x-opencode-session without env var")
  assert.equal(directReportNoEnv.antigravity.configHeadersPresent, true)
  const directDoctorEnv = {
    ...directEnv,
    AGY_LLM_GATEWAY_HEADERS: JSON.stringify(directState.directHeaders),
  }
  const directDoctor = await runGateway(["--doctor", "--json"], directDoctorEnv)
  assert.equal(directDoctor.status, 0, `--doctor failed: ${directDoctor.stderr}`)
  const directReport = JSON.parse(directDoctor.stdout)
  assert.equal(directReport.antigravity.mode, "direct-remote")
  assert.equal(directReport.antigravity.sessionHeader, true)
  assert.equal(directReport.directions["OpenCode models in Antigravity"].direct, true)
  assert.equal(directReport.directions["OpenCode models in Antigravity"].harness.owner, "host")
  assert.equal(directReport.directions["OpenCode models in Antigravity"].harness.mode, "direct-native")
  assert.equal(directReport.directions["OpenCode models in Antigravity"].harness.toolsPreserved, true)
  assert.equal(directReport.harness["antigravity-acp"].owner, "antigravity")
  assert.equal(directReport.harness["antigravity-acp"].toolsPreserved, false)
  assert.equal(directReport.harness["antigravity-model-only"].owner, "host")
  assert.equal(directReport.harness["antigravity-model-only"].toolsPreserved, true)
  assert.equal(directReport.harness["codex-app-server-bridge"].toolsPreserved, true)
  assert.equal(directReport.harness["opencode-acp-and-delegation"].owner, "opencode")
  const directDoctorText = await runGateway(["--doctor"], directDoctorEnv)
  assert.equal(directDoctorText.status, 0)
  assert.match(directDoctorText.stdout, /Harness ownership by connection type:/)
  assert.match(directDoctorText.stdout, /harness=host mode=direct-native/)
  const directRemoved = await runGateway(["--remove-antigravity-config"], directDoctorEnv)
  assert.equal(directRemoved.status, 0, `direct remove failed: ${directRemoved.stderr}`)
  const directAfterRemove = JSON.parse(fs.readFileSync(directConfigFile, "utf8"))
  assert.equal(directAfterRemove.keep, "yes")
  assert.equal(Boolean(directAfterRemove.gateway), false)
  assert.equal(Boolean(directAfterRemove.models), false)
  const directStateAfterRemove = JSON.parse(fs.readFileSync(directStateFile, "utf8"))
  assert.equal(directStateAfterRemove.mode, undefined)

  // Direct mode honours the chosen models, remembers them and resets with "all".
  const directIds = () => JSON.parse(fs.readFileSync(directConfigFile, "utf8")).models.list.map((model) => model.modelId).sort()
  const directRun = async (...args) => {
    const result = await runGateway(["--direct-antigravity", ...args], directEnv)
    assert.equal(result.status, 0, `--direct-antigravity ${args.join(" ")} failed: ${result.stderr}`)
    return directIds()
  }
  const sharedSelection = { visibleModels: { antigravity: ["opencode-go/claude-haiku-5-5", "claude-agent/sonnet"] } }
  fs.writeFileSync(directStateFile, JSON.stringify(sharedSelection), "utf8")
  assert.deepEqual(await directRun(), ["claude-haiku-5-5"], "direct mode uses this provider's part of the shared selection")
  fs.writeFileSync(directStateFile, JSON.stringify({ visibleModels: { antigravity: ["claude-agent/sonnet"] } }), "utf8")
  assert.equal((await directRun()).length, 4, "a selection without models from this provider falls back to automatic")
  assert.deepEqual(await directRun("--models", "opencode-go/big-pickle,deepseek-v4.1-flash"), ["big-pickle", "deepseek-v4.1-flash"])
  assert.equal((await runGateway(["--remove-antigravity-config"], directEnv)).status, 0)
  assert.deepEqual(await directRun(), ["big-pickle", "deepseek-v4.1-flash"], "the direct selection survives switching to Google and back")

  // Phase 2: generic OpenCode providers with public compatible endpoints work directly too.
  const acmeConfigFile = path.join(work, "acme-direct-config.json")
  const acmeStateFile = path.join(work, "acme-direct-state.json")
  fs.writeFileSync(acmeConfigFile, `${JSON.stringify({ keep: "acme" }, null, 2)}\n`, "utf8")
  const acmeDirectEnv = gatewayEnv({
    ATOOL_ANTIGRAVITY_CONFIG: acmeConfigFile,
    ATOOL_OPENCODE_GATEWAY_STATE: acmeStateFile,
    ATOOL_DIRECT_NO_USER_ENV: "1",
    ACME_API_KEY: "acme-secret",
  })
  const acmeDirect = await runGateway(["--direct-antigravity", "--provider", "acme"], acmeDirectEnv)
  assert.equal(acmeDirect.status, 0, `generic direct-antigravity failed: ${acmeDirect.stderr}`)
  assert.match(acmeDirect.stdout, /Acme \(acme\)/)
  const acmeWritten = JSON.parse(fs.readFileSync(acmeConfigFile, "utf8"))
  assert.equal(acmeWritten.gateway.url, `${mockBase}/acme`)
  assert.equal(acmeWritten.gateway.apiKey, "acme-secret")
  assert.equal(acmeWritten.gateway.wireProtocol, "openai")
  assert.equal(acmeWritten.gateway.customHeaders["X-Acme"], "yes", "custom provider headers are preserved")
  assert.deepEqual(acmeWritten.models.list.map((model) => model.modelId), ["upstream-coder"])
  assert.equal(acmeWritten.models.defaultModelId, "upstream-coder")
  assert.equal((await runGateway(["--remove-antigravity-config"], acmeDirectEnv)).status, 0)
  assert.equal(JSON.parse(fs.readFileSync(acmeConfigFile, "utf8")).keep, "acme")

  const genericClaudeSettings = path.join(work, "generic-claude-settings.json")
  fs.writeFileSync(genericClaudeSettings, `${JSON.stringify({ theme: "dark" }, null, 2)}\n`, "utf8")
  const genericClaudeEnv = gatewayEnv({
    ATOOL_CLAUDE_SETTINGS: genericClaudeSettings,
    ATOOL_OPENCODE_GATEWAY_STATE: path.join(work, "generic-claude-state.json"),
    ATOOL_DIRECT_NO_USER_ENV: "1",
    ACME_API_KEY: "acme-secret",
  })
  const genericClaude = await runGateway(["--direct-claude", "--provider", "anthropic"], genericClaudeEnv)
  assert.equal(genericClaude.status, 0, `generic direct-claude failed: ${genericClaude.stderr}`)
  assert.match(genericClaude.stdout, /Anthropic \(anthropic\)/)
  const genericClaudeWritten = JSON.parse(fs.readFileSync(genericClaudeSettings, "utf8"))
  assert.equal(genericClaudeWritten.env.ANTHROPIC_BASE_URL, `${mockBase}/anthropic`)
  assert.equal(genericClaudeWritten.env.ANTHROPIC_AUTH_TOKEN, "anthropic-secret")
  assert.equal(genericClaudeWritten.env.ANTHROPIC_MODEL, "claude-upstream")
  assert.equal((await runGateway(["--remove-direct-claude"], genericClaudeEnv)).status, 0)
  assert.deepEqual(JSON.parse(fs.readFileSync(genericClaudeSettings, "utf8")), { theme: "dark" })
  const wrongClaudeProtocol = await runGateway(["--direct-claude", "--provider", "acme"], genericClaudeEnv)
  assert.equal(wrongClaudeProtocol.status, 1)
  assert.match(wrongClaudeProtocol.stderr, /Anthropic Messages|Anthropic-compatible endpoint/)
  const wrongAgyProtocol = await runGateway(["--direct-antigravity", "--provider", "anthropic"], {
    ...acmeDirectEnv,
    ATOOL_ANTIGRAVITY_CONFIG: path.join(work, "wrong-agy-protocol-config.json"),
  })
  assert.equal(wrongAgyProtocol.status, 1)
  assert.match(wrongAgyProtocol.stderr, /cannot be used directly by Antigravity|local gateway/)
  const wrongCodexProtocol = await runGateway(["--direct-codex", "--provider", "acme"], gatewayEnv({
    CODEX_HOME: path.join(work, "wrong-codex-home"),
    ATOOL_OPENCODE_GATEWAY_STATE: path.join(work, "wrong-codex-state.json"),
    ACME_API_KEY: "acme-secret",
  }))
  assert.equal(wrongCodexProtocol.status, 1)
  assert.match(wrongCodexProtocol.stderr, /Responses endpoint|local gateway/)

  const directModels = JSON.parse((await runGateway(["--direct-models", "--json"], directEnv)).stdout)
  assert.equal(directModels.limit, 32)
  const directGo = directModels.providers.find((provider) => provider.id === "opencode-go")
  assert.equal(directGo.models.length, 4)
  assert.deepEqual([...directGo.selection].sort(), ["big-pickle", "deepseek-v4.1-flash"])
  const directAcme = directModels.providers.find((provider) => provider.id === "acme")
  assert.equal(directAcme.direct, true, "direct-models lists configured generic providers")
  assert.equal(directAcme.protocol, "openai-chat")
  assert.equal(directAcme.endpoint, `${mockBase}/acme`)
  assert.deepEqual(directAcme.models.map((model) => model.id), ["upstream-coder"])
  assert.equal((await directRun("--models", "all")).length, 4, "all resets the direct selection")
  assert.equal((await directRun()).length, 4)
  // A direct config ATool wrote for another provider is replaced; a foreign one is not.
  const ownedByAtool = JSON.parse(fs.readFileSync(directConfigFile, "utf8"))
  ownedByAtool.gateway.url = "https://other-provider.test/openai"
  fs.writeFileSync(directConfigFile, JSON.stringify(ownedByAtool), "utf8")
  const foreignGateway = await runGateway(["--direct-antigravity"], directEnv)
  assert.notEqual(foreignGateway.status, 0)
  assert.match(foreignGateway.stderr, /different gateway configured/)
  const ownedState = JSON.parse(fs.readFileSync(directStateFile, "utf8"))
  fs.writeFileSync(directStateFile, JSON.stringify({ ...ownedState, directUrl: ownedByAtool.gateway.url }), "utf8")
  assert.equal((await directRun()).length, 4, "switching between direct providers works without --force-config")
  const directUnknown = await runGateway(["--direct-antigravity", "--models", "nope"], directEnv)
  assert.notEqual(directUnknown.status, 0)
  assert.match(directUnknown.stderr, /None of the requested models/)
  assert.equal((await runGateway(["--remove-antigravity-config"], directEnv)).status, 0)

  // Direct Claude Code settings env: writes remote Anthropic endpoint and restores previous env.
  const claudeSettingsFile = path.join(work, "claude-settings.json")
  const claudeStateFile = path.join(work, "claude-direct-state.json")
  fs.writeFileSync(
    claudeSettingsFile,
    `${JSON.stringify({ theme: "dark", env: { KEEP_ME: "1", ANTHROPIC_MODEL: "old-model" } }, null, 2)}\n`,
    "utf8",
  )
  const claudeDirectEnv = gatewayEnv({
    ATOOL_CLAUDE_SETTINGS: claudeSettingsFile,
    ATOOL_OPENCODE_GATEWAY_STATE: claudeStateFile,
    ATOOL_DIRECT_NO_USER_ENV: "1",
  })
  const directClaude = await runGateway(["--direct-claude"], claudeDirectEnv)
  assert.equal(directClaude.status, 0, `--direct-claude failed: ${directClaude.stderr}`)
  assert.match(directClaude.stdout, /No local server was started and no port was opened/)
  const claudeWritten = JSON.parse(fs.readFileSync(claudeSettingsFile, "utf8"))
  assert.equal(claudeWritten.theme, "dark")
  assert.equal(claudeWritten.env.KEEP_ME, "1")
  assert.equal(claudeWritten.env.ANTHROPIC_BASE_URL, `${mockBase}/anthropic`)
  assert.equal(claudeWritten.env.ANTHROPIC_AUTH_TOKEN, upstreamToken)
  assert.equal(claudeWritten.env.ANTHROPIC_MODEL, "claude-haiku-5-5")
  assert.match(claudeWritten.env.ANTHROPIC_CUSTOM_HEADERS, /x-opencode-session: ses_atool_cc_/)
  assert.equal(claudeWritten.modelPicker.replaceBuiltInOptions, true, "direct Claude settings replace the picker lineup")
  assert.ok(
    claudeWritten.modelPicker.options.some((row) => row.model === "deepseek-v4.1-flash"),
    "direct Claude modelPicker includes non-Claude model IDs",
  )
  const claudeDoctor = await runGateway(["--doctor", "--json"], claudeDirectEnv)
  assert.equal(claudeDoctor.status, 0, `--doctor claude failed: ${claudeDoctor.stderr}`)
  const claudeReport = JSON.parse(claudeDoctor.stdout)
  assert.equal(claudeReport.claudeCode.mode, "direct-remote")
  assert.equal(claudeReport.claudeCode.sessionHeader, true)
  assert.equal(claudeReport.directions["OpenCode models in Claude Code"].direct, true)
  assert.equal(claudeReport.directions["OpenCode models in Claude Code"].harness.owner, "host")
  assert.equal(claudeReport.directions["OpenCode models in Claude Code"].harness.mode, "direct-native")
  assert.equal(claudeReport.directions["OpenCode models in Claude Code"].harness.toolsPreserved, true)
  const claudeRemoved = await runGateway(["--remove-direct-claude"], claudeDirectEnv)
  assert.equal(claudeRemoved.status, 0, `--remove-direct-claude failed: ${claudeRemoved.stderr}`)
  const claudeRestored = JSON.parse(fs.readFileSync(claudeSettingsFile, "utf8"))
  assert.equal(claudeRestored.theme, "dark")
  assert.deepEqual(claudeRestored.env, { KEEP_ME: "1", ANTHROPIC_MODEL: "old-model" })
  assert.equal(claudeRestored.modelPicker, undefined, "direct remove drops the ATool modelPicker it added")

  // Codex connected directly to OpenCode: remote endpoint, raw model IDs, no local server.
  const codexRemoteHome = path.join(work, "direct-codex-home")
  fs.mkdirSync(codexRemoteHome, { recursive: true })
  const codexRemoteEnv = gatewayEnv({
    CODEX_HOME: codexRemoteHome,
    ATOOL_OPENCODE_GATEWAY_STATE: path.join(work, "direct-codex-state.json"),
  })
  const codexRemote = await runGateway(["--direct-codex"], codexRemoteEnv)
  assert.equal(codexRemote.status, 0, `--direct-codex failed: ${codexRemote.stderr}`)
  const codexRemoteFile = path.join(codexRemoteHome, "atool-opencode.config.toml")
  const codexRemoteToml = fs.readFileSync(codexRemoteFile, "utf8")
  assert.ok(codexRemoteToml.includes(`base_url = "${mockBase}/openai/v1"`), codexRemoteToml)
  assert.match(codexRemoteToml, /^model = "deepseek-v4\.1-flash"$/m)
  assert.match(codexRemoteToml, /"x-opencode-session" = "ses_atool_/)
  assert.ok(
    !fs.existsSync(path.join(codexRemoteHome, "config.toml")),
    "--direct-codex writes only the opt-in profile; plain codex's native config is untouched",
  )
  assert.equal((await runGateway(["--remove-codex"], codexRemoteEnv)).status, 0)
  assert.ok(!fs.existsSync(codexRemoteFile), "--remove-codex removes the direct profile")

  // Claude Code over a private socket. On Windows this needs OpenCode's runtime.
  if (process.platform !== "win32") {
    const launchSettings = path.join(work, "claude-launch-settings.json")
    const launchState = path.join(work, "claude-launch-state.json")
    const launchLog = path.join(work, "claude-launch.json")
    fs.writeFileSync(launchSettings, JSON.stringify({ theme: "dark", model: "opus" }), "utf8")
    const fakeClaudeScript = path.join(work, "fake-claude.cjs")
    fs.writeFileSync(
      fakeClaudeScript,
      `const fs = require("node:fs")
const http = require("node:http")
const args = process.argv.slice(2)
const picker = JSON.parse(fs.readFileSync(args[args.indexOf("--settings") + 1], "utf8")).modelPicker
const user = JSON.parse(fs.readFileSync(process.env.ATOOL_CLAUDE_SETTINGS, "utf8"))
fs.writeFileSync(process.env.ATOOL_CLAUDE_SETTINGS, JSON.stringify({ ...user, model: "lmstudio/local-model" }))
const env = process.env
const req = http.request({ socketPath: env.ANTHROPIC_UNIX_SOCKET, path: "/v1/messages", method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + env.ANTHROPIC_AUTH_TOKEN } }, (res) => {
  let body = ""
  res.on("data", (chunk) => (body += chunk))
  res.on("end", () => fs.writeFileSync(env.FAKE_CLAUDE_LOG, JSON.stringify({ status: res.statusCode, body, args, picker, socket: env.ANTHROPIC_UNIX_SOCKET, base: env.ANTHROPIC_BASE_URL, model: env.ANTHROPIC_MODEL, apiKey: env.ANTHROPIC_API_KEY })))
})
req.end(JSON.stringify({ model: env.ANTHROPIC_MODEL, max_tokens: 16, messages: [{ role: "user", content: "hi" }] }))
`,
      "utf8",
    )
    const launched = await runGateway(["--launch-claude", "--direct-model", "opencode-go/deepseek-v4.1-flash", "--", "-p", "hi"], gatewayEnv({
      ATOOL_CLAUDE_BIN: makeFakeBinary("fake-claude", fakeClaudeScript),
      ATOOL_CLAUDE_SETTINGS: launchSettings,
      ATOOL_OPENCODE_GATEWAY_STATE: launchState,
      FAKE_CLAUDE_LOG: launchLog,
      ANTHROPIC_API_KEY: "must-not-win",
    }))
    assert.equal(launched.status, 0, `--launch-claude failed: ${launched.stderr}`)
    const seen = JSON.parse(fs.readFileSync(launchLog, "utf8"))
    assert.equal(seen.status, 200, seen.body)
    assert.equal(seen.model, "opencode-go/deepseek-v4.1-flash")
    assert.equal(seen.base, "http://atool.invalid")
    assert.equal(seen.apiKey, undefined, "other credentials do not take precedence")
    assert.deepEqual(seen.args.slice(-2), ["-p", "hi"])
    assert.ok(seen.picker.options.some((row) => row.model === "lmstudio/local-model"))
    assert.ok(!seen.picker.options.some((row) => row.model.startsWith("claude-agent/")))
    assert.ok(!fs.existsSync(path.dirname(seen.socket)), "the private folder is removed")
    assert.deepEqual(JSON.parse(fs.readFileSync(launchSettings, "utf8")), { theme: "dark", model: "opus" }, "claude keeps its own default model")
    assert.equal(JSON.parse(fs.readFileSync(launchState, "utf8")).claudeLaunchModel, "lmstudio/local-model")
  }

  // Gateway Claude Code settings: local all-provider gateway, modelPicker lineup and restore.
  const gatewayClaudeSettings = path.join(work, "claude-gateway-settings.json")
  const gatewayClaudeState = path.join(work, "claude-gateway-state.json")
  const originalPicker = { options: [{ model: "custom-before", label: "Before" }] }
  fs.writeFileSync(
    gatewayClaudeSettings,
    `${JSON.stringify(
      { theme: "dark", env: { KEEP_ME: "1", ANTHROPIC_MODEL: "old-model" }, modelPicker: originalPicker },
      null,
      2,
    )}\n`,
    "utf8",
  )
  fs.writeFileSync(
    gatewayClaudeState,
    `${JSON.stringify({ token: "atool-oc-gateway-claude", port: 8788, host: "127.0.0.1" }, null, 2)}\n`,
    "utf8",
  )
  const gatewayClaudeEnv = gatewayEnv({
    ATOOL_CLAUDE_SETTINGS: gatewayClaudeSettings,
    ATOOL_OPENCODE_GATEWAY_STATE: gatewayClaudeState,
    ATOOL_DIRECT_NO_USER_ENV: "1",
  })
  const gatewayClaude = await runGateway(
    ["--gateway-claude", "--provider", "all", "--direct-model", "claude-agent/opus"],
    gatewayClaudeEnv,
  )
  assert.equal(gatewayClaude.status, 0, `--gateway-claude failed: ${gatewayClaude.stderr}`)
  assert.match(gatewayClaude.stdout, /Claude Code gateway settings configured: http:\/\/127\.0\.0\.1:8788/)
  const gatewayClaudeWritten = JSON.parse(fs.readFileSync(gatewayClaudeSettings, "utf8"))
  assert.equal(gatewayClaudeWritten.env.KEEP_ME, "1")
  assert.equal(gatewayClaudeWritten.env.ANTHROPIC_BASE_URL, "http://127.0.0.1:8788")
  assert.equal(gatewayClaudeWritten.env.ANTHROPIC_AUTH_TOKEN, "atool-oc-gateway-claude")
  assert.equal(gatewayClaudeWritten.env.ANTHROPIC_MODEL, "claude-agent/opus")
  assert.equal(gatewayClaudeWritten.env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY, "1")
  assert.equal(gatewayClaudeWritten.modelPicker.replaceBuiltInOptions, true)
  assert.equal(
    gatewayClaudeWritten.modelPicker.options.length,
    7,
    "gatewayClaude modelPicker lists every discovered OpenCode gateway model",
  )
  const pickerModels = gatewayClaudeWritten.modelPicker.options.map((row) => row.model)
  for (const expected of [
    "claude-agent/opus",
    "opencode-go/deepseek-v4.1-flash",
    "lmstudio/local-model",
    "anthropic/claude-test",
    "google/gemini-test",
  ]) {
    assert.ok(pickerModels.includes(expected), `modelPicker includes ${expected}`)
  }
  const opusPicker = gatewayClaudeWritten.modelPicker.options.find((row) => row.model === "claude-agent/opus")
  assert.equal(opusPicker.behavesAs, "claude-opus-5-6", "Claude Agent rows map capabilities via behavesAs")
  const gatewayClaudeRemoved = await runGateway(["--remove-direct-claude"], gatewayClaudeEnv)
  assert.equal(gatewayClaudeRemoved.status, 0, `--remove-direct-claude gateway failed: ${gatewayClaudeRemoved.stderr}`)
  const gatewayClaudeRestored = JSON.parse(fs.readFileSync(gatewayClaudeSettings, "utf8"))
  assert.deepEqual(gatewayClaudeRestored.env, { KEEP_ME: "1", ANTHROPIC_MODEL: "old-model" })
  assert.deepEqual(gatewayClaudeRestored.modelPicker, originalPicker, "previous modelPicker is restored")

  // Codex profile: write atool-opencode.config.toml, default model selection, and restore previous file.
  const codexHome = path.join(work, "codex-home")
  fs.mkdirSync(codexHome, { recursive: true })
  const codexProfile = path.join(codexHome, "atool-opencode.config.toml")
  const previousCodexProfile = '# existing user profile\nmodel = "previous"\n'
  fs.writeFileSync(codexProfile, previousCodexProfile, "utf8")
  const codexEnv = { ...gatewayClaudeEnv, CODEX_HOME: codexHome, ATOOL_CODEX_BIN: fakeCodexBinary }
  const codexConfigured = await runGateway(
    ["--configure-codex", "--codex-model", "lmstudio/local-model", "--port", "8788", "--token", "atool-oc-gateway-claude"],
    codexEnv,
  )
  assert.equal(codexConfigured.status, 0, `--configure-codex failed: ${codexConfigured.stderr}`)
  assert.match(codexConfigured.stdout, /Codex profile configured:/)
  assert.match(codexConfigured.stdout, /no Codex\/OpenAI account needed/)
  const codexWritten = fs.readFileSync(codexProfile, "utf8")
  assert.match(codexWritten, /model = "lmstudio\/local-model"/)
  assert.match(codexWritten, /model_provider = "atool-opencode"/)
  assert.match(codexWritten, /base_url = "http:\/\/127\.0\.0\.1:8788\/v1"/)
  assert.match(codexWritten, /experimental_bearer_token = "atool-oc-gateway-claude"/)
  assert.match(codexWritten, /wire_api = "responses"/)
  assert.match(codexWritten, /requires_openai_auth = false/)
  assert.ok(!fs.existsSync(path.join(codexHome, "config.toml")), "--configure-codex never patches plain codex's base config")
  const codexCatalogFile = path.join(codexHome, "atool-opencode.models.json")
  const codexModels = () => JSON.parse(fs.readFileSync(codexCatalogFile, "utf8")).models
  assert.ok(codexWritten.includes("model_catalog_json = "), "Codex /model lists gateway models")
  const codexSlugs = codexModels().map((model) => model.slug)
  assert.ok(codexSlugs.includes("lmstudio/local-model") && codexSlugs.includes("google/gemini-test"))
  assert.equal(codexSlugs.some((slug) => slug.startsWith("codex/")), false, "Codex is not offered inside Codex")
  assert.equal(codexModels()[0].base_instructions, "You are Codex, a coding agent. Work.")
  assert.equal(codexModels()[0].tool_mode, undefined)

  // Per-app selection: saved, applied to configured apps, independent and validated.
  const selected = await runGateway(["--app", "codex", "--select", "google/*,acme/coder"], codexEnv)
  assert.equal(selected.status, 0, selected.stderr)
  assert.match(selected.stdout, /Codex: 2 models visible[\s\S]*Restart Codex/)
  assert.deepEqual(codexModels().map((model) => model.slug).sort(), ["acme/coder", "google/gemini-test"])
  assert.match(fs.readFileSync(codexProfile, "utf8"), /experimental_bearer_token = "atool-oc-gateway-claude"/)
  const visibility = JSON.parse((await runGateway(["--visible-models", "--json"], codexEnv)).stdout)
  assert.deepEqual(visibility.apps.codex.selection, ["google/*", "acme/coder"])
  assert.equal(visibility.apps.antigravity.selection, null, "other apps keep their own selection")
  assert.equal(visibility.apps.antigravity.limit, 32)
  const visibleClaude = visibility.providers.find((provider) => provider.id === "claude-agent")
  assert.equal(visibleClaude.textOnly, false)
  assert.deepEqual(visibleClaude.harnessOwners, ["host"])
  assert.ok(visibleClaude.harnessModes.includes("model-only-bridge"))
  const visibleClaudeModel = visibleClaude.models.find((model) => model.id === "claude-agent/opus")
  assert.equal(visibleClaudeModel.harness.owner, "host")
  assert.equal(visibleClaudeModel.harness.toolsPreserved, true)
  assert.equal(visibleClaudeModel.capabilities.tools, true)
  const visibleGo = visibility.providers.find((provider) => provider.id === "opencode-go")
  assert.deepEqual(visibleGo.harnessOwners, ["host"])
  assert.equal(visibleGo.models[0].harness.mode, "gateway-proxy")
  assert.equal(visibility.providers.find((provider) => provider.id === "acme").textOnly, false)
  const unknownSelection = await runGateway(["--app", "claude", "--select", "nope/x"], codexEnv)
  assert.equal(unknownSelection.status, 1)
  assert.match(unknownSelection.stderr, /Unknown model/)
  const codexRemoved = await runGateway(["--remove-codex"], codexEnv)
  assert.equal(fs.existsSync(codexCatalogFile), false, "Codex model catalog is removed")
  const adapters = await import(pathToFileURL(path.join(path.dirname(CODEX_RUNTIME), "opencode-gateway-adapters.mjs")).href)
  for (const protocol of ["anthropic-messages", "google-gemini", "openai-chat"]) {
    const descriptor = { protocol, providerId: "opencode-go", upstreamId: "m", baseURL: "https://example.test/v1", apiKey: "k", headers: {} }
    const request = adapters.buildUpstreamRequest(descriptor, { messages: [{ role: "user", content: "hi" }] }, "ses_x")
    assert.equal(request.headers["x-opencode-session"], "ses_x", `${protocol} sends the OpenCode session`)
  }
  assert.equal(codexRemoved.status, 0, `--remove-codex failed: ${codexRemoved.stderr}`)
  assert.match(codexRemoved.stdout, /restored the previous profile/)
  assert.equal(fs.readFileSync(codexProfile, "utf8"), previousCodexProfile, "previous Codex profile restored")

  // v0.6.5 forced plain codex onto ATool by patching config.toml. v0.6.6 restores
  // the saved native config so Codex keeps its own models alongside ATool.
  const legacyCodexHome = path.join(work, "legacy-codex-home")
  fs.mkdirSync(legacyCodexHome, { recursive: true })
  const legacyBasePath = path.join(legacyCodexHome, "config.toml")
  const legacyBackupPath = path.join(legacyCodexHome, "config.toml.atool-backup.bak")
  const legacyOriginalBase =
    'model = "gpt-6-luna"\nmodel_reasoning_effort = "max"\napproval_policy = "never"\n\n[marketplaces.keep]\nsource = "local"\n'
  fs.writeFileSync(legacyBackupPath, legacyOriginalBase, "utf8")
  const legacyPatchedBase = [
    'model = "opencode-go/deepseek-v4.1-flash"',
    'model_reasoning_effort = "none"',
    'approval_policy = "never"',
    'model_provider = "atool-opencode"',
    'model_catalog_json = "C:\\\\Users\\\\test\\\\.codex\\\\atool-opencode.models.json"',
    "",
    "[marketplaces.keep]",
    'source = "local"',
    "",
    "# >>> ATool managed Codex provider (remove with: atool gateway --remove-codex)",
    "[model_providers.atool-opencode]",
    'name = "ATool OpenCode Gateway"',
    'base_url = "http://127.0.0.1:8788/v1"',
    'wire_api = "responses"',
    "requires_openai_auth = false",
    "# <<< ATool managed Codex provider",
    "",
  ].join("\n")
  fs.writeFileSync(legacyBasePath, legacyPatchedBase, "utf8")
  const legacyState = path.join(work, "legacy-codex-state.json")
  fs.writeFileSync(
    legacyState,
    JSON.stringify({
      codexProfile: {
        file: path.join(legacyCodexHome, "atool-opencode.config.toml"),
        baseConfig: {
          file: legacyBasePath,
          existed: true,
          backup: legacyBackupPath,
          keys: {
            model: 'model = "gpt-6-luna"',
            model_provider: null,
            model_catalog_json: null,
          },
        },
      },
    }),
    "utf8",
  )
  const legacyEnv = gatewayEnv({ CODEX_HOME: legacyCodexHome, ATOOL_OPENCODE_GATEWAY_STATE: legacyState })
  const healed = await runGateway(["--restore-codex-base"], legacyEnv)
  assert.equal(healed.status, 0, `--restore-codex-base failed: ${healed.stderr}`)
  assert.match(healed.stdout, /Restored Codex base config/)
  assert.equal(fs.readFileSync(legacyBasePath, "utf8"), legacyOriginalBase, "v0.6.5 base config patch restored exactly")
  assert.equal(
    JSON.parse(fs.readFileSync(legacyState, "utf8")).codexProfile.baseConfig,
    undefined,
    "legacy base snapshot removed from gateway state",
  )
  const healedAgain = await runGateway(["--restore-codex-base"], legacyEnv)
  assert.equal(healedAgain.status, 0)
  assert.match(healedAgain.stdout, /No legacy ATool Codex base config found/)

  // Native Codex/ChatGPT runtime: app-server model discovery, cache fallback,
  // exec JSONL turns and failure handling.
  const runtimeModule = await import(pathToFileURL(CODEX_RUNTIME).href)
  const directCodexEnv = {
    ...process.env,
    ATOOL_CODEX_BIN: fakeCodexBinary,
    FAKE_CODEX_LOG: codexLog,
    CODEX_HOME: emptyCodexHome,
  }
  const directCodexModels = await runtimeModule.discoverCodexModels({ env: directCodexEnv, timeoutMs: 8000 })
  assert.deepEqual(
    directCodexModels.map((model) => model.id),
    ["gpt-6-luna", "gpt-5.6-luna"],
    "app-server discovery returns visible native Codex models",
  )
  assert.equal(directCodexModels[0].name, "GPT-6-Luna")
  assert.equal(directCodexModels[0].source, "app-server")
  assert.deepEqual(directCodexModels[0].supportedReasoningEfforts, ["low", "high"])
  assert.equal(directCodexModels[0].defaultReasoningEffort, "low")
  assert.deepEqual(directCodexModels[0].inputModalities, ["text", "image"])
  const fallbackCodexHome = path.join(work, "codex-fallback-home")
  fs.mkdirSync(fallbackCodexHome, { recursive: true })
  fs.writeFileSync(
    path.join(fallbackCodexHome, "models_cache.json"),
    JSON.stringify({
      models: [
        { slug: "gpt-6-luna", display_name: "GPT-6-Luna", description: "Cached model", visibility: "list" },
        { slug: "hidden-model", display_name: "Hidden", visibility: "hide" },
      ],
    }),
    "utf8",
  )
  const fallbackCodexModels = await runtimeModule.discoverCodexModels({
    env: { ...directCodexEnv, ATOOL_CODEX_BIN: fakeCodexUnavailable, CODEX_HOME: fallbackCodexHome },
    timeoutMs: 8000,
  })
  assert.deepEqual(fallbackCodexModels.map((model) => model.id), ["gpt-6-luna"], "models_cache.json fallback filters hidden models")
  assert.equal(fallbackCodexModels[0].source, "cache")
  const directTurn = await runtimeModule.runCodexExecTurn({
    prompt: "hello direct codex",
    model: "gpt-6-luna",
    cwd: work,
    env: { ...directCodexEnv, ATOOL_CODEX_GATEWAY_REASONING_EFFORT: "high" },
    sandbox: "workspace-write",
    timeoutSec: 20,
  })
  assert.equal(directTurn.text, "CODEX_GATEWAY_OK")
  assert.equal(directTurn.threadId, "thread-fake")
  assert.deepEqual(directTurn.usage, { input: 12, output: 7, total: 19 })
  const directExec = readCodexLog().filter((entry) => entry.mode === "exec").at(-1)
  assert.ok(directExec.args.includes("--ephemeral"))
  assert.ok(directExec.args.includes("--skip-git-repo-check"))
  assert.equal(directExec.args[directExec.args.indexOf("--sandbox") + 1], "workspace-write")
  assert.equal(directExec.args[directExec.args.indexOf("-m") + 1], "gpt-6-luna")
  assert.ok(directExec.args.includes("model_reasoning_effort=high"))
  assert.equal(directExec.stdin, "hello direct codex")
  await assert.rejects(
    () =>
      runtimeModule.runCodexExecTurn({
        prompt: "FAIL_CODEX",
        model: "gpt-6-luna",
        cwd: work,
        env: directCodexEnv,
        timeoutSec: 20,
      }),
    /Codex exit 1: fake codex failure/,
  )

  // Native Codex gateway: --provider codex, --provider all, discovery IDs and chat/SSE.
  const missingCodex = await runGateway(["--provider", "codex", "--list-models"])
  assert.equal(missingCodex.status, 1, "missing Codex CLI is reported clearly")
  assert.match(missingCodex.stderr, /Codex models unavailable/)
  const codexListing = await runGateway(["--provider", "codex", "--list-models"], codexTestEnv())
  assert.equal(codexListing.status, 0, `--provider codex --list-models failed: ${codexListing.stderr}`)
  assert.match(codexListing.stdout, /Providers: Codex \(ChatGPT\) \(codex, 2\/2 models, codex-app-server\)/)
  assert.match(codexListing.stdout, /codex\/gpt-6-luna\tCodex · GPT-6-Luna/)
  assert.match(codexListing.stdout, /codex\/gpt-5\.6-luna\tCodex · GPT-5\.6-Luna/)
  assert.doesNotMatch(codexListing.stdout, /hidden-model/)
  assert.doesNotMatch(codexListing.stdout, /opencode-go\//)
  const codexFiltered = await runGateway(
    ["--provider", "codex", "--models", "gpt-5.6-luna", "--list-models"],
    codexTestEnv(),
  )
  assert.equal(codexFiltered.status, 0, `--provider codex --models failed: ${codexFiltered.stderr}`)
  assert.match(codexFiltered.stdout, /codex\/gpt-5\.6-luna/)
  assert.doesNotMatch(codexFiltered.stdout, /codex\/gpt-6-luna/)
  const allWithCodex = await runGateway(["--provider", "all", "--list-models"], codexTestEnv())
  assert.equal(allWithCodex.status, 0, `--provider all with Codex failed: ${allWithCodex.stderr}`)
  assert.match(allWithCodex.stdout, /Codex \(ChatGPT\) \(codex, 2\/2 models, codex-app-server\)/)
  assert.match(allWithCodex.stdout, /codex\/gpt-6-luna/)
  assert.match(allWithCodex.stdout, /codex\/gpt-5\.6-luna/)

  const codexServerStateFile = path.join(work, "codex-server-state.json")
  const codexServerEnv = codexTestEnv({
    ATOOL_OPENCODE_GATEWAY_STATE: codexServerStateFile,
    ATOOL_ANTIGRAVITY_CONFIG: path.join(work, "codex-unused-config.json"),
    ATOOL_CODEX_GATEWAY_REASONING_EFFORT: "high",
    ATOOL_OPENCODE_GATEWAY_DEBUG: "1",
  })
  const codexServer = spawn(process.execPath, [GATEWAY, "--provider", "codex", "--port", "0", "--host", "127.0.0.1"], {
    cwd: ROOT,
    env: codexServerEnv,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  })
  try {
    const started = await waitForOutput(codexServer, /listening on (http:\/\/127\.0\.0\.1:(\d+))/)
    const baseUrl = started.match[1]
    const codexServerState = JSON.parse(fs.readFileSync(codexServerStateFile, "utf8"))
    const codexAuth = {
      Authorization: `Bearer ${codexServerState.token}`,
      "Content-Type": "application/json",
    }
    const health = await fetch(`${baseUrl}/health`, { headers: { Authorization: codexAuth.Authorization } })
    assert.equal(health.status, 200)
    const healthBody = await health.json()
    assert.equal(healthBody.ok, true)
    assert.equal(healthBody.provider, "codex")
    assert.deepEqual(healthBody.providers, ["codex"])
    assert.equal(healthBody.models, 2)

    const unauthCodexModels = await fetch(`${baseUrl}/v1/codex-models`)
    assert.equal(unauthCodexModels.status, 401)
    const codexModelsResponse = await fetch(`${baseUrl}/v1/codex-models`, {
      headers: { Authorization: codexAuth.Authorization },
    })
    assert.equal(codexModelsResponse.status, 200)
    const codexModelsBody = await codexModelsResponse.json()
    assert.deepEqual(
      codexModelsBody.data.map((model) => model.id),
      ["gpt-6-luna", "gpt-5.6-luna"],
      "OpenCode discovery endpoint returns raw Codex IDs (provider prefix is added by OpenCode)",
    )
    assert.equal(codexModelsBody.data[0].owned_by, "codex")
    assert.match(codexModelsBody.data[0].display_name, /Codex · GPT-6-Luna/)

    const gatewayModelsResponse = await fetch(`${baseUrl}/v1/models`, {
      headers: { Authorization: codexAuth.Authorization },
    })
    assert.equal(gatewayModelsResponse.status, 200)
    const gatewayModelsBody = await gatewayModelsResponse.json()
    assert.deepEqual(
      gatewayModelsBody.data.map((model) => model.id),
      ["codex/gpt-6-luna", "codex/gpt-5.6-luna"],
    )

    const codexChat = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: codexAuth,
      body: JSON.stringify({
        model: "codex/gpt-6-luna",
        messages: [{ role: "user", content: "hello codex" }],
        stream: false,
      }),
    })
    assert.equal(codexChat.status, 200)
    const codexChatBody = await codexChat.json()
    assert.equal(codexChatBody.model, "codex/gpt-6-luna")
    assert.equal(codexChatBody.choices[0].message.content, "CODEX_GATEWAY_OK")
    assert.equal(codexChatBody.usage.prompt_tokens, 12)
    assert.equal(codexChatBody.usage.completion_tokens, 7)
    assert.equal(codexChatBody.usage.total_tokens, 19)
    const chatTurnLog = readCodexLog().filter((entry) => entry.mode === "app-server-turn").at(-1)
    assert.equal(chatTurnLog.model, "gpt-6-luna")
    assert.equal(chatTurnLog.effort, "high", "reasoning effort override is passed")
    assert.match(chatTurnLog.inputText, /hello codex/)

    // Phase 1 full-harness test: isolatedDynamicTools tool-call + resume on live thread!
    const codexTools = [
      {
        type: "function",
        function: {
          name: "read_harness_file",
          description: "Reads a file inside the calling harness.",
          parameters: { type: "object", properties: { key: { type: "string" } }, required: ["key"] },
        },
      },
    ]
    const codexToolStep1 = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { ...codexAuth, "x-opencode-session": "smoke-codex-tools" },
      body: JSON.stringify({
        model: "codex/gpt-6-luna",
        messages: [
          { role: "system", content: "External harness prompt." },
          { role: "user", content: "CALL_TOOL now" },
        ],
        tools: codexTools,
        stream: false,
      }),
    })
    assert.equal(codexToolStep1.status, 200)
    const codexToolBody1 = await codexToolStep1.json()
    assert.equal(codexToolBody1.choices[0].finish_reason, "tool_calls")
    assert.equal(codexToolBody1.choices[0].message.tool_calls[0].id, "call_fake_codex_1")
    assert.equal(codexToolBody1.choices[0].message.tool_calls[0].function.name, "read_harness_file")
    const codexToolStep2 = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { ...codexAuth, "x-opencode-session": "smoke-codex-tools" },
      body: JSON.stringify({
        model: "codex/gpt-6-luna",
        messages: [
          { role: "system", content: "External harness prompt." },
          { role: "user", content: "CALL_TOOL now" },
          codexToolBody1.choices[0].message,
          { role: "tool", tool_call_id: "call_fake_codex_1", content: "TOOL_OUTPUT_OK" },
        ],
        tools: codexTools,
        stream: false,
      }),
    })
    assert.equal(codexToolStep2.status, 200)
    const codexToolBody2 = await codexToolStep2.json()
    assert.equal(codexToolBody2.choices[0].message.content, "RESUMED:TOOL_OUTPUT_OK")
    assert.equal(codexToolBody2.usage.prompt_tokens_details.cached_tokens, 5)
    assert.equal(codexToolBody2.usage.completion_tokens_details.reasoning_tokens, 2)

    const codexStream = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: codexAuth,
      body: JSON.stringify({
        model: "codex/gpt-5.6-luna",
        messages: [{ role: "user", content: "hello stream" }],
        stream: true,
      }),
    })
    assert.equal(codexStream.status, 200)
    assert.match(codexStream.headers.get("content-type") ?? "", /text\/event-stream/)
    const codexStreamText = await codexStream.text()
    assert.match(codexStreamText, /CODEX_GPT56_OK/)
    assert.match(codexStreamText, /"model":"codex\/gpt-5\.6-luna"/)
    assert.match(codexStreamText, /data: \[DONE\]/)
    const streamTurnLog = readCodexLog().filter((entry) => entry.mode === "app-server-turn").at(-1)
    assert.equal(streamTurnLog.model, "gpt-5.6-luna")
  } finally {
    await stopChild(codexServer)
  }

  // Strict model-only: older Codex builds without isolated dynamic tools must fail
  // clearly and never silently run Codex's own prompt/tools through `codex exec`.
  const codexStrictStateFile = path.join(work, "codex-strict-state.json")
  const codexStrictServer = spawn(
    process.execPath,
    [GATEWAY, "--provider", "codex", "--port", "0", "--host", "127.0.0.1"],
    {
      cwd: ROOT,
      env: codexTestEnv({
        FAKE_CODEX_REJECT_ISOLATED: "1",
        ATOOL_OPENCODE_GATEWAY_STATE: codexStrictStateFile,
        ATOOL_ANTIGRAVITY_CONFIG: path.join(work, "codex-strict-unused-config.json"),
      }),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    },
  )
  try {
    const started = await waitForOutput(codexStrictServer, /listening on (http:\/\/127\.0\.0\.1:(\d+))/)
    const strictToken = JSON.parse(fs.readFileSync(codexStrictStateFile, "utf8")).token
    const execBefore = readCodexLog().filter((entry) => entry.mode === "exec").length
    const strictRes = await fetch(`${started.match[1]}/v1/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${strictToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "codex/gpt-6-luna",
        messages: [{ role: "user", content: "hello strict codex" }],
        stream: false,
      }),
    })
    assert.equal(strictRes.status, 502)
    const strictBody = await strictRes.json()
    assert.equal(strictBody.error.type, "upstream_error")
    assert.match(strictBody.error.message, /isolatedDynamicTools/)
    assert.match(strictBody.error.message, /model-only/)
    assert.match(strictBody.error.message, /codex_delegate/)
    assert.equal(
      readCodexLog().filter((entry) => entry.mode === "exec").length,
      execBefore,
      "strict model-only never falls back to codex exec",
    )
  } finally {
    await stopChild(codexStrictServer)
  }

  // --configure-opencode-codex / --remove-opencode-codex: add, backup, restore.
  const openCodeConfigFile = path.join(work, "opencode-config.json")
  const openCodeStateFile = path.join(work, "opencode-codex-state.json")
  fs.writeFileSync(
    openCodeConfigFile,
    `${JSON.stringify({ providers: { other: { name: "Other" } }, plugins: ["keep-me"] }, null, 2)}\n`,
    "utf8",
  )
  const openCodeCodexEnv = codexTestEnv({
    ATOOL_OPENCODE_CONFIG: openCodeConfigFile,
    ATOOL_OPENCODE_GATEWAY_STATE: openCodeStateFile,
  })
  const configureOpenCodeCodex = await runGateway(
    ["--configure-opencode-codex", "--port", "8788", "--token", "atool-codex-opencode-token"],
    openCodeCodexEnv,
  )
  assert.equal(configureOpenCodeCodex.status, 0, `--configure-opencode-codex failed: ${configureOpenCodeCodex.stderr}`)
  assert.match(configureOpenCodeCodex.stdout, /OpenCode Codex provider configured:/)
  assert.match(configureOpenCodeCodex.stdout, /Models discovered: codex\/gpt-6-luna, codex\/gpt-5\.6-luna/)
  const openCodeWritten = JSON.parse(fs.readFileSync(openCodeConfigFile, "utf8"))
  assert.deepEqual(openCodeWritten.plugins, ["keep-me"])
  assert.equal(openCodeWritten.providers.other.name, "Other")
  assert.deepEqual(openCodeWritten.providers.codex, {
    name: "Codex (ChatGPT)",
    package: "@opencode/ai/providers/openai-compatible",
    settings: { baseURL: "http://127.0.0.1:8788/v1", apiKey: "atool-codex-opencode-token" },
    discovery: { format: "openai", path: "/v1/codex-models" },
  })
  assert.ok(
    fs.readdirSync(work).some((name) => name.startsWith("opencode-config.json.atool-") && name.endsWith(".bak")),
    "OpenCode config backup created for Codex provider",
  )
  const openCodeState = JSON.parse(fs.readFileSync(openCodeStateFile, "utf8"))
  assert.equal(openCodeState.opencodeCodexProvider.previous, null)
  const removeOpenCodeCodex = await runGateway(["--remove-opencode-codex"], openCodeCodexEnv)
  assert.equal(removeOpenCodeCodex.status, 0, `--remove-opencode-codex failed: ${removeOpenCodeCodex.stderr}`)
  assert.match(removeOpenCodeCodex.stdout, /Removed ATool Codex provider from OpenCode config:/)
  const openCodeRestored = JSON.parse(fs.readFileSync(openCodeConfigFile, "utf8"))
  assert.equal(openCodeRestored.providers.codex, undefined)
  assert.equal(openCodeRestored.providers.other.name, "Other")
  assert.deepEqual(openCodeRestored.plugins, ["keep-me"])
  const openCodeStateAfter = JSON.parse(fs.readFileSync(openCodeStateFile, "utf8"))
  assert.equal(openCodeStateAfter.opencodeCodexProvider, undefined)

  const previousCodexProvider = {
    name: "My Codex",
    package: "custom-provider",
    settings: { baseURL: "https://example.invalid/v1", apiKey: "keep" },
  }
  fs.writeFileSync(
    openCodeConfigFile,
    `${JSON.stringify({ providers: { other: { name: "Other" }, codex: previousCodexProvider } }, null, 2)}\n`,
    "utf8",
  )
  const reconfigureOpenCodeCodex = await runGateway(
    ["--configure-opencode-codex", "--port", "8788", "--token", "atool-codex-opencode-token"],
    openCodeCodexEnv,
  )
  assert.equal(reconfigureOpenCodeCodex.status, 0, `second --configure-opencode-codex failed: ${reconfigureOpenCodeCodex.stderr}`)
  const openCodeOverwritten = JSON.parse(fs.readFileSync(openCodeConfigFile, "utf8"))
  assert.equal(openCodeOverwritten.providers.codex.package, "@opencode/ai/providers/openai-compatible")
  const restorePreviousCodexProvider = await runGateway(["--remove-opencode-codex"], openCodeCodexEnv)
  assert.equal(restorePreviousCodexProvider.status, 0, `--remove-opencode-codex restore failed: ${restorePreviousCodexProvider.stderr}`)
  const openCodePreviousRestored = JSON.parse(fs.readFileSync(openCodeConfigFile, "utf8"))
  assert.deepEqual(openCodePreviousRestored.providers.codex, previousCodexProvider, "previous OpenCode Codex provider restored")

  // Phase 2: OpenCode full-harness bridge (`opencode-harness.mjs` via plugin RPC + SSE events).
  {
    const { handleOpenCodeHarnessChat } = await import(
      pathToFileURL(path.join(ROOT, "app", "scripts", "opencode-harness.mjs")).href
    )
    const rpcLog = []
    let interruptedId = ""
    let deletedId = ""
    const sseClients = []
    const harnessMock = http.createServer(async (req, res) => {
      const parsedUrl = new URL(req.url || "/", "http://127.0.0.1")
      let raw = ""
      for await (const chunk of req) raw += chunk.toString("utf8")
      const json = raw ? JSON.parse(raw) : undefined
      if (req.method === "POST" && parsedUrl.pathname === "/api/session") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ data: { id: "ses_p2_mock" } }))
        return
      }
      if (req.method === "POST" && parsedUrl.pathname === "/api/rpc/antigravity-local/gatewaySetContext") {
        rpcLog.push({ method: "set", input: json?.input })
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ output: { ok: true } }))
        return
      }
      if (req.method === "POST" && parsedUrl.pathname === "/api/rpc/antigravity-local/gatewayClearContext") {
        rpcLog.push({ method: "clear", input: json?.input })
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ output: { ok: true } }))
        return
      }
      if (req.method === "GET" && parsedUrl.pathname === "/api/event") {
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
        res.write(`data: ${JSON.stringify({ type: "server.connected", data: { stream: "s1" } })}\n\n`)
        sseClients.push(res)
        return
      }
      if (req.method === "POST" && parsedUrl.pathname === "/api/session/ses_p2_mock/prompt") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ data: { id: "msg_1" } }))
        const target = sseClients.at(-1)
        const emit = (type, data) => target?.write(`data: ${JSON.stringify({ type, data })}\n\n`)
        emit("session.reasoning.delta", { sessionID: "ses_p2_mock", delta: "checking tool" })
        emit("session.tool.input.started", { sessionID: "ses_p2_mock", id: "call_p2_1", name: "harness_read" })
        emit("session.tool.called", { sessionID: "ses_p2_mock", id: "call_p2_1", input: { file: "a.txt" } })
        emit("session.step.streamed", { sessionID: "ses_p2_mock" })
        emit("session.step.ended", {
          sessionID: "ses_p2_mock",
          finish: "tool-calls",
          tokens: { input: 50, output: 14, reasoning: 6, cache: { read: 20, write: 0 } },
        })
        return
      }
      if (req.method === "POST" && parsedUrl.pathname === "/api/session/ses_p2_mock/interrupt") {
        interruptedId = "ses_p2_mock"
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: true }))
        return
      }
      if (req.method === "DELETE" && parsedUrl.pathname === "/api/session/ses_p2_mock") {
        deletedId = "ses_p2_mock"
        res.writeHead(204)
        res.end()
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise((resolve) => harnessMock.listen(0, "127.0.0.1", resolve))
    try {
      const mockPort = harnessMock.address().port
      let resStatus = 0
      let resBody = ""
      const fakeRes = {
        headersSent: false,
        writableEnded: false,
        destroyed: false,
        writeHead(s) {
          resStatus = s
          this.headersSent = true
        },
        write(c) {
          resBody += c
        },
        end(c = "") {
          resBody += c
          this.writableEnded = true
        },
      }
      const outcome = await handleOpenCodeHarnessChat({
        entry: { id: "opencode/deepseek-v4.1-flash-free", providerId: "opencode", upstreamId: "deepseek-v4.1-flash-free" },
        body: {
          messages: [
            { role: "system", content: "Calling harness prompt." },
            { role: "user", content: "Read a.txt" },
          ],
          tools: [
            {
              type: "function",
              function: {
                name: "harness_read",
                description: "Read a file",
                parameters: { type: "object", properties: { file: { type: "string" } }, required: ["file"] },
              },
            },
          ],
          stream: false,
        },
        res: fakeRes,
        service: { url: `http://127.0.0.1:${mockPort}`, password: "pw" },
      })
      assert.equal(resStatus, 200)
      const parsed = JSON.parse(resBody)
      assert.equal(parsed.choices[0].finish_reason, "tool_calls")
      assert.equal(parsed.choices[0].message.tool_calls[0].id, "call_p2_1")
      assert.equal(parsed.choices[0].message.tool_calls[0].function.name, "harness_read")
      assert.equal(parsed.choices[0].message.tool_calls[0].function.arguments, '{"file":"a.txt"}')
      assert.equal(parsed.choices[0].message.reasoning_content, "checking tool")
      assert.equal(parsed.usage.prompt_tokens_details.cached_tokens, 20)
      assert.equal(interruptedId, "ses_p2_mock")
      assert.equal(deletedId, "ses_p2_mock")
      assert.equal(rpcLog[0].method, "set")
      assert.ok(rpcLog[0].input.tools.harness_read, "caller tools forwarded to gatewaySetContext RPC")
      assert.equal(rpcLog.at(-1).method, "clear")
    } finally {
      for (const client of sseClients) try { client.end() } catch {}
      await new Promise((resolve) => harnessMock.close(resolve))
    }
  }

  // Phase 3: Antigravity ACP in Claude Code (/v1/messages) & Codex (/v1/responses); never self-listed in agy.
  {
    const agyCatalogFile = path.join(work, "antigravity-model-catalog.json")
    fs.writeFileSync(
      agyCatalogFile,
      JSON.stringify({
        version: 1,
        models: [
          {
            id: "gemini-4-neon",
            name: "Gemini Neon",
            family: "gemini-4-neon",
            protocolFamily: "gemini",
            variants: ["low", "medium", "high", "xhigh"],
            defaultVariant: "medium",
            context: 1048576,
            output: 65536,
            inputModalities: ["text", "image", "pdf"],
            supportsThinking: true,
          },
          {
            id: "gemini-pro-orchestrator-neon",
            name: "Orchestrator (Neon)",
            family: "orchestrator",
            inputModalities: ["text"],
          },
        ],
      }),
      "utf8",
    )

    // Antigravity ACP via mock `agy acp` stdio server.
    const mockAcpFile = path.join(work, "mock-agy-acp.mjs")
    const mockAcpLog = path.join(work, "mock-agy-acp-log.jsonl")
    fs.writeFileSync(
      mockAcpFile,
      `import fs from "node:fs"
import readline from "node:readline"
const rl = readline.createInterface({ input: process.stdin })
const write = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n")
let seq = 1
rl.on("line", (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  const msg = JSON.parse(trimmed)
  fs.appendFileSync(${JSON.stringify(mockAcpLog)}, JSON.stringify(msg) + "\\n")
  if (msg.method === "initialize") {
    write({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } })
  } else if (msg.method === "authenticate") {
    write({ jsonrpc: "2.0", id: msg.id, result: { ok: true } })
  } else if (msg.method === "session/new") {
    write({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: "acp_ses_" + seq++,
        configOptions: [
          { id: "model", options: [{ value: "gemini-4-neon", name: "Gemini Neon" }] },
          { id: "thought_level", options: [{ value: "low" }, { value: "medium" }, { value: "high" }, { value: "xhigh" }] },
        ],
      },
    })
  } else if (msg.method === "session/set_mode" || msg.method === "session/set_config_option" || msg.method === "session/close") {
    write({ jsonrpc: "2.0", id: msg.id, result: {} })
  } else if (msg.method === "session/prompt") {
    const sid = msg.params.sessionId
    const promptText = (msg.params.prompt || []).map((b) => b.text || "").join("|")
    write({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking..." } } } })
    write({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "AGY_ACP_OK:" + promptText } } } })
    write({
      jsonrpc: "2.0",
      id: msg.id,
      result: { stopReason: "end_turn", usage: { inputTokens: 210, outputTokens: 25, cachedReadTokens: 40, thoughtTokens: 15 } },
    })
  }
})
`,
      "utf8",
    )

    const agyAcpStateFile = path.join(work, "agy-acp-state.json")
    const agyAcpEnv = gatewayEnv({
      ATOOL_ANTIGRAVITY_MODEL_CATALOG: agyCatalogFile,
      ATOOL_ANTIGRAVITY_ACP_BIN: process.execPath,
      ATOOL_ANTIGRAVITY_ACP_LAUNCHER_ARGS: JSON.stringify([mockAcpFile]),
      ATOOL_OPENCODE_GATEWAY_STATE: agyAcpStateFile,
      ATOOL_ANTIGRAVITY_CONFIG: path.join(work, "agy-self-check-config.json"),
    })
    const agyList = await runGateway(["--provider", "antigravity", "--list-models"], agyAcpEnv)
    assert.equal(agyList.status, 0, `--provider antigravity --list-models failed: ${agyList.stderr}`)
    assert.match(agyList.stdout, /antigravity\/gemini-4-neon/)
    assert.match(agyList.stdout, /Antigravity \(ACP\)/, "antigravity gateway provider uses ACP")
    assert.doesNotMatch(agyList.stdout, /orchestrator/, "orchestrator meta-models are excluded")

    const allWithAgy = await runGateway(["--provider", "all", "--include-antigravity", "--list-models"], agyAcpEnv)
    assert.equal(allWithAgy.status, 0, `--provider all --include-antigravity failed: ${allWithAgy.stderr}`)
    assert.match(allWithAgy.stdout, /antigravity\/gemini-4-neon/)
    const agyVisibility = JSON.parse((await runGateway(["--visible-models", "--json"], agyAcpEnv)).stdout)
    const agyProvider = agyVisibility.providers.find((provider) => provider.id === "antigravity")
    assert.deepEqual(agyProvider.harnessOwners, ["antigravity"])
    assert.equal(agyProvider.models[0].protocol, "antigravity-acp")
    assert.equal(agyProvider.models[0].harness.mode, "delegated-harness")
    assert.equal(agyProvider.models[0].harness.toolsPreserved, false)
    assert.equal(agyProvider.models[0].harness.promptPreserved, false)

    // --sync-antigravity-catalog discovers models through `agy acp` and writes the shared catalog.
    const syncCatalogFile = path.join(work, "antigravity-sync-catalog.json")
    const syncFakeScript = path.join(work, "fake-agy-sync.mjs")
    fs.writeFileSync(
      syncFakeScript,
      `import readline from "node:readline"
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n")
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  const msg = JSON.parse(trimmed)
  if (msg.id === undefined) return
  if (msg.method === "initialize") return write({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [{ id: "oauth-personal" }] } })
  if (msg.method === "authenticate") return write({ id: msg.id, result: { _meta: { antigravity: { tier: { name: "Smoke" } } } } })
  if (msg.method === "session/new") return write({ id: msg.id, result: { sessionId: "sync-ses-1", configOptions: [{ id: "model", type: "select", currentValue: "gemini-sync-lab", options: [{ value: "gemini-sync-lab", name: "Gemini Sync Lab" }] }] } })
  return write({ id: msg.id, result: {} })
})
`,
      "utf8",
    )
    const syncBinary = path.join(work, process.platform === "win32" ? "fake-agy-sync.cmd" : "fake-agy-sync")
    if (process.platform === "win32") {
      fs.writeFileSync(syncBinary, `@echo off\r\n"${process.execPath}" "${syncFakeScript}" %*\r\n`, "utf8")
    } else {
      fs.writeFileSync(syncBinary, `#!/bin/sh\nexec "${process.execPath}" "${syncFakeScript}" "$@"\n`, "utf8")
      fs.chmodSync(syncBinary, 0o755)
    }
    const syncEnv = gatewayEnv({
      ATOOL_ANTIGRAVITY_MODEL_CATALOG: syncCatalogFile,
      ATOOL_ANTIGRAVITY_ACP_BIN: syncBinary,
      AGY_BIN: syncBinary,
      ATOOL_ANTIGRAVITY_GOOGLE_DIR: path.join(work, "sync-google-dir"),
      ATOOL_ANTIGRAVITY_CONFIG: path.join(work, "sync-empty-config.json"),
      ATOOL_OPENCODE_GATEWAY_STATE: path.join(work, "sync-empty-state.json"),
      ANTIGRAVITY_DISABLE_MODEL_METADATA: "1",
    })
    const syncedCatalog = await runGateway(["--sync-antigravity-catalog"], syncEnv)
    assert.equal(syncedCatalog.status, 0, `--sync-antigravity-catalog failed: ${syncedCatalog.stderr}`)
    assert.match(syncedCatalog.stdout, /Synced 1 Antigravity model\(s\)/)
    const syncedFile = JSON.parse(fs.readFileSync(syncCatalogFile, "utf8"))
    assert.ok(
      JSON.stringify(syncedFile).includes("gemini-sync-lab"),
      "synced catalog contains the model discovered through agy acp",
    )
    const syncMissing = await runGateway(
      ["--sync-antigravity-catalog"],
      { ...syncEnv, ATOOL_ANTIGRAVITY_ACP_BIN: path.join(work, "no-agy-binary"), AGY_BIN: path.join(work, "no-agy-binary") },
    )
    assert.equal(syncMissing.status, 1)
    assert.match(syncMissing.stderr, /Antigravity CLI \(agy\) is not installed/)

    // A gateway started by hand lists antigravity/* in Antigravity only when asked to.
    const agySelfConfig = await runGateway(
      ["--provider", "all", "--configure-only", "--port", "8788", "--token", "atool-self-check"],
      agyAcpEnv,
    )
    assert.equal(agySelfConfig.status, 0, `agy self-check configure-only failed: ${agySelfConfig.stderr}`)
    const agyWrittenCfg = JSON.parse(fs.readFileSync(path.join(work, "agy-self-check-config.json"), "utf8"))
    assert.equal(
      agyWrittenCfg.models.list.some((m) => String(m.modelId).startsWith("antigravity/")),
      false,
      "antigravity/* needs --include-antigravity or --connect-antigravity",
    )

    const agyAcpServer = spawn(
      process.execPath,
      [GATEWAY, "--provider", "antigravity", "--antigravity-acp-mode", "plan", "--port", "0", "--host", "127.0.0.1"],
      { cwd: ROOT, env: agyAcpEnv, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    )
    try {
      const started = await waitForOutput(agyAcpServer, /listening on (http:\/\/127\.0\.0\.1:(\d+))/)
      const acpBaseUrl = started.match[1]
      const acpToken = JSON.parse(fs.readFileSync(agyAcpStateFile, "utf8")).token
      const acpModelsRes = await fetch(`${acpBaseUrl}/v1/models`, { headers: { Authorization: `Bearer ${acpToken}` } })
      assert.equal(acpModelsRes.status, 200)
      const acpModelsBody = await acpModelsRes.json()
      assert.equal(acpModelsBody.data[0].atool_harness.owner, "antigravity")
      assert.equal(acpModelsBody.data[0].atool_harness.mode, "delegated-harness")
      assert.equal(acpModelsBody.data[0].atool_harness.promptPreserved, false)
      assert.equal(acpModelsBody.data[0].atool_harness.toolsPreserved, false)

      // Claude Code /v1/messages over Antigravity ACP (strips <system-reminder>, applies effort=max -> xhigh).
      const ccAcpRes = await fetch(`${acpBaseUrl}/v1/messages`, {
        method: "POST",
        headers: { "x-api-key": acpToken, "anthropic-version": "2023-06-01", "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "antigravity/gemini-4-neon",
          max_tokens: 256,
          output_config: { effort: "max" },
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: "<system-reminder>Internal CC reminder</system-reminder>" },
                { type: "text", text: "Hello from Claude ACP" },
              ],
            },
          ],
        }),
      })
      assert.equal(ccAcpRes.status, 200)
      const ccAcpJson = await ccAcpRes.json()
      assert.equal(ccAcpJson.content[0].text, "AGY_ACP_OK:Hello from Claude ACP")
      assert.equal(ccAcpJson.usage.input_tokens, 210)
      assert.equal(ccAcpJson.usage.cache_read_input_tokens, 40)
      assert.equal(ccAcpJson.usage.output_tokens, 25)

      // Codex /v1/responses over Antigravity ACP (strips <environment_context>, applies reasoning.effort=xhigh).
      const cxAcpRes = await fetch(`${acpBaseUrl}/v1/responses`, {
        method: "POST",
        headers: { Authorization: `Bearer ${acpToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "antigravity/gemini-4-neon",
          reasoning: { effort: "xhigh" },
          input: [
            { type: "message", role: "developer", content: [{ type: "input_text", text: "Codex system prompt" }] },
            { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context><cwd>.</cwd></environment_context>" }] },
            { type: "message", role: "user", content: [{ type: "input_text", text: "Hello from Codex ACP" }] },
          ],
        }),
      })
      assert.equal(cxAcpRes.status, 200)
      const cxAcpJson = await cxAcpRes.json()
      assert.equal(cxAcpJson.output[0].content[0].text, "AGY_ACP_OK:Hello from Codex ACP")
      assert.equal(cxAcpJson.usage.input_tokens, 250)
      assert.equal(cxAcpJson.usage.output_tokens, 25)

      const acpMsgs = fs.readFileSync(mockAcpLog, "utf8").trim().split(/\r?\n/).map((line) => JSON.parse(line))
      assert.ok(
        acpMsgs.some((m) => m.method === "session/set_config_option" && m.params?.configId === "thought_level" && m.params?.value === "xhigh"),
        "ACP thought_level xhigh configured from effort/reasoning",
      )
      assert.ok(
        acpMsgs.some((m) => m.method === "session/set_mode" && m.params?.modeId === "plan"),
        "--antigravity-acp-mode plan switches the agy ACP session to plan mode",
      )
    } finally {
      await stopChild(agyAcpServer)
    }
  }

  // Phase 1: Antigravity model-only (Cloud Code) keeps the calling harness prompt and tools.
  {
    const directCatalogFile = path.join(work, "antigravity-direct-catalog.json")
    fs.writeFileSync(
      directCatalogFile,
      JSON.stringify({
        version: 1,
        models: [
          {
            id: "gemini-4-neon",
            name: "Gemini Neon",
            family: "gemini-4-neon",
            protocolFamily: "gemini",
            variants: ["low", "medium", "high", "xhigh"],
            defaultVariant: "medium",
            context: 1048576,
            output: 65536,
            inputModalities: ["text", "image", "pdf"],
            supportsThinking: true,
          },
        ],
      }),
      "utf8",
    )
    const directRequests = []
    const directServer = http.createServer(async (req, res) => {
      let raw = ""
      for await (const chunk of req) raw += chunk
      let payload = {}
      try {
        payload = JSON.parse(raw)
      } catch {}
      directRequests.push({ headers: req.headers, body: payload, raw })
      const request = payload?.request || {}
      const contentsText = JSON.stringify(request.contents || [])
      if (request?.systemInstruction?.parts?.[0]?.text?.includes("DIRECT_ERROR")) {
        res.writeHead(400, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: { message: "request too large" } }))
        return
      }
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      const send = (value) => res.write(`data: ${JSON.stringify(value)}\n\n`)
      if (contentsText.includes("DIRECT_TOOL_ROUNDTRIP") && !contentsText.includes("functionResponse")) {
        send({
          candidates: [
            {
              content: {
                role: "model",
                parts: [
                  { text: "DIRECT_THOUGHT", thought: true, thoughtSignature: "SIG_DIRECT" },
                  { functionCall: { id: "call_direct_1", name: "read_file", args: { path: "a.txt" } } },
                ],
              },
              finishReason: "STOP",
            },
          ],
          usageMetadata: {
            promptTokenCount: 21,
            candidatesTokenCount: 8,
            thoughtsTokenCount: 2,
            totalTokenCount: 31,
            cachedContentTokenCount: 4,
          },
        })
      } else if (contentsText.includes("functionResponse")) {
        send({
          candidates: [{ content: { role: "model", parts: [{ text: "DIRECT_TOOL_DONE" }] }, finishReason: "STOP" }],
          usageMetadata: {
            promptTokenCount: 30,
            candidatesTokenCount: 5,
            totalTokenCount: 35,
            cachedContentTokenCount: 10,
          },
        })
      } else {
        send({
          candidates: [
            {
              content: {
                role: "model",
                parts: [
                  { text: "DIRECT_THOUGHT", thought: true, thoughtSignature: "SIG_DIRECT" },
                  { text: "DIRECT_OK" },
                ],
              },
              finishReason: "STOP",
            },
          ],
          usageMetadata: {
            promptTokenCount: 11,
            candidatesTokenCount: 5,
            thoughtsTokenCount: 2,
            totalTokenCount: 18,
            cachedContentTokenCount: 3,
          },
        })
      }
      res.end()
    })
    await new Promise((resolve) => directServer.listen(0, "127.0.0.1", resolve))
    const directUrl = `http://127.0.0.1:${directServer.address().port}/v1internal:streamGenerateContent?alt=sse`
    const agyMarkerFile = path.join(work, "direct-agy-marker.log")
    const fakeAgyForDirect = makeFakeBinary(
      "fake-agy-direct",
      (() => {
        const script = path.join(work, "fake-agy-direct.mjs")
        fs.writeFileSync(
          script,
          `import fs from "node:fs"
fs.appendFileSync(${JSON.stringify(agyMarkerFile)}, JSON.stringify(process.argv.slice(2)) + "\\n")
if (process.argv.includes("--version")) {
  console.log("agy version 1.6.2")
  process.exit(0)
}
process.exit(1)
`,
          "utf8",
        )
        return script
      })(),
    )
    const directStateFile = path.join(work, "antigravity-direct-state.json")
    const directEnv = gatewayEnv({
      ATOOL_ANTIGRAVITY_MODEL_CATALOG: directCatalogFile,
      ATOOL_ANTIGRAVITY_ACP_BIN: fakeAgyForDirect,
      AGY_BIN: fakeAgyForDirect,
      ATOOL_OPENCODE_GATEWAY_STATE: directStateFile,
      ATOOL_ANTIGRAVITY_CONFIG: path.join(work, "direct-antigravity-config.json"),
      ANTIGRAVITY_DIRECT_ENDPOINT: directUrl,
      ANTIGRAVITY_ACCESS_TOKEN: "direct-test-token",
      ANTIGRAVITY_PROVIDER_STATS_FILE: path.join(work, "direct-provider-stats.json"),
    })
    try {
      const directListing = await runGateway(
        ["--provider", "antigravity", "--antigravity-model-only", "--list-models"],
        directEnv,
      )
      assert.equal(directListing.status, 0, `model-only list failed: ${directListing.stderr}`)
      assert.match(directListing.stdout, /Antigravity \(model-only\)/)
      assert.match(directListing.stdout, /antigravity-direct/)
      assert.match(directListing.stdout, /antigravity\/gemini-4-neon/)
      const directAllListing = await runGateway(
        ["--provider", "all", "--include-antigravity", "--antigravity-model-only", "--list-models"],
        directEnv,
      )
      assert.equal(directAllListing.status, 0, `model-only all list failed: ${directAllListing.stderr}`)
      assert.match(directAllListing.stdout, /Antigravity \(model-only\)/)
      const directVisibility = JSON.parse(
        (await runGateway(["--antigravity-model-only", "--visible-models", "--json"], directEnv)).stdout,
      )
      const directProvider = directVisibility.providers.find((provider) => provider.id === "antigravity")
      assert.deepEqual(directProvider.harnessOwners, ["host"])
      assert.equal(directProvider.models[0].protocol, "antigravity-direct")
      assert.equal(directProvider.models[0].harness.mode, "model-only-bridge")
      assert.equal(directProvider.models[0].harness.toolsPreserved, true)

      const directServerProcess = spawn(
        process.execPath,
        [GATEWAY, "--provider", "antigravity", "--antigravity-model-only", "--port", "0", "--host", "127.0.0.1"],
        { cwd: ROOT, env: directEnv, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
      )
      try {
        const started = await waitForOutput(directServerProcess, /listening on (http:\/\/127\.0\.0\.1:(\d+))/)
        const directBase = started.match[1]
        const directToken = JSON.parse(fs.readFileSync(directStateFile, "utf8")).token
        const authHeaders = { Authorization: `Bearer ${directToken}`, "Content-Type": "application/json" }
        const directModelsRes = await fetch(`${directBase}/v1/models`, { headers: { Authorization: authHeaders.Authorization } })
        assert.equal(directModelsRes.status, 200)
        const directModelsBody = await directModelsRes.json()
        assert.equal(directModelsBody.data[0].atool_harness.owner, "host")
        assert.equal(directModelsBody.data[0].atool_harness.mode, "model-only-bridge")
        assert.equal(directModelsBody.data[0].atool_harness.toolsPreserved, true)
        const directHealthRes = await fetch(`${directBase}/health`, { headers: { Authorization: authHeaders.Authorization } })
        const directHealthBody = await directHealthRes.json()
        assert.deepEqual(directHealthBody.harnessOwners, ["host"])
        assert.ok(directHealthBody.connectionModes.includes("model-only-bridge"))

        // Chat completions: host system prompt + tools reach Cloud Code; reasoning/usage return.
        const chatRes = await fetch(`${directBase}/v1/chat/completions`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            model: "antigravity/gemini-4-neon",
            messages: [
              { role: "system", content: "HOST_SYSTEM_PROMPT_DIRECT" },
              { role: "developer", content: "HOST_DEVELOPER_DIRECT" },
              {
                role: "user",
                content: [
                  { type: "text", text: "hello direct model-only" },
                  { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } },
                ],
              },
            ],
            tools: [
              {
                type: "function",
                function: {
                  name: "read_file",
                  description: "Read a host file",
                  parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
                },
              },
            ],
            tool_choice: "auto",
            stream: false,
          }),
        })
        assert.equal(chatRes.status, 200)
        const chatBody = await chatRes.json()
        assert.equal(chatBody.choices[0].message.content, "DIRECT_OK")
        assert.equal(chatBody.choices[0].message.reasoning_content, "DIRECT_THOUGHT")
        assert.equal(chatBody.usage.prompt_tokens, 11)
        assert.equal(chatBody.usage.completion_tokens, 7)
        assert.equal(chatBody.usage.total_tokens, 18)
        assert.equal(chatBody.usage.prompt_tokens_details.cached_tokens, 3)
        assert.equal(chatBody.usage.completion_tokens_details.reasoning_tokens, 2)
        const directCall = directRequests.at(-1)
        assert.equal(directCall.headers.authorization, "Bearer direct-test-token")
        assert.match(directCall.body.request.systemInstruction.parts[0].text, /HOST_SYSTEM_PROMPT_DIRECT/)
        assert.match(directCall.body.request.systemInstruction.parts[0].text, /HOST_DEVELOPER_DIRECT/)
        assert.equal(directCall.body.request.tools[0].functionDeclarations[0].name, "read_file")
        assert.match(JSON.stringify(directCall.body.request.contents), /hello direct model-only/)
        assert.match(JSON.stringify(directCall.body.request.contents), /"inlineData":\{"mimeType":"image\/png","data":"iVBORw0KGgo="\}/)
        assert.ok(directCall.body.request.tools[0].functionDeclarations[0].parameters?.properties?.path)

        // Streaming chat completions still streams SSE and usage.
        const streamRes = await fetch(`${directBase}/v1/chat/completions`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            model: "antigravity/gemini-4-neon",
            messages: [{ role: "user", content: "hello direct stream" }],
            stream: true,
          }),
        })
        assert.equal(streamRes.status, 200)
        assert.match(streamRes.headers.get("content-type") || "", /text\/event-stream/)
        const streamText = await streamRes.text()
        assert.match(streamText, /DIRECT_OK/)
        assert.match(streamText, /"reasoning_content":"DIRECT_THOUGHT"/)
        assert.match(streamText, /"usage":\{"prompt_tokens":11/)
        assert.match(streamText, /data: \[DONE\]/)

        // Tool call round-trip: Cloud Code returns functionCall; host result comes back.
        const toolStep1 = await fetch(`${directBase}/v1/chat/completions`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            model: "antigravity/gemini-4-neon",
            messages: [
              { role: "system", content: "HOST_TOOL_SYSTEM" },
              { role: "user", content: "DIRECT_TOOL_ROUNDTRIP" },
            ],
            tools: [
              {
                type: "function",
                function: {
                  name: "read_file",
                  description: "Read a host file",
                  parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
                },
              },
            ],
            stream: false,
          }),
        })
        assert.equal(toolStep1.status, 200)
        const toolBody1 = await toolStep1.json()
        assert.equal(toolBody1.choices[0].finish_reason, "tool_calls")
        const toolCall = toolBody1.choices[0].message.tool_calls[0]
        assert.equal(toolCall.id, "call_direct_1")
        assert.equal(toolCall.function.name, "read_file")
        assert.equal(toolCall.function.arguments, '{"path":"a.txt"}')
        const toolStep2 = await fetch(`${directBase}/v1/chat/completions`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            model: "antigravity/gemini-4-neon",
            messages: [
              { role: "system", content: "HOST_TOOL_SYSTEM" },
              { role: "user", content: "DIRECT_TOOL_ROUNDTRIP" },
              { role: "assistant", content: null, tool_calls: [toolCall] },
              { role: "tool", tool_call_id: "call_direct_1", content: "file body direct" },
            ],
            tools: [
              {
                type: "function",
                function: {
                  name: "read_file",
                  description: "Read a host file",
                  parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
                },
              },
            ],
            stream: false,
          }),
        })
        assert.equal(toolStep2.status, 200)
        const toolBody2 = await toolStep2.json()
        assert.equal(toolBody2.choices[0].finish_reason, "stop")
        assert.equal(toolBody2.choices[0].message.content, "DIRECT_TOOL_DONE")
        const toolRequest2 = JSON.stringify(directRequests.at(-1).body.request.contents)
        assert.match(toolRequest2, /functionResponse/)
        assert.match(toolRequest2, /"name":"read_file"/)
        assert.match(toolRequest2, /file body direct/)

        // Claude Code /v1/messages keeps Claude Code system prompt and tools.
        const claudeRes = await fetch(`${directBase}/v1/messages`, {
          method: "POST",
          headers: {
            "x-api-key": directToken,
            "anthropic-version": "2023-06-01",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: "antigravity/gemini-4-neon",
            max_tokens: 256,
            system: "CLAUDE_DIRECT_SYSTEM",
            messages: [{ role: "user", content: [{ type: "text", text: "hello Claude direct" }] }],
            tools: [
              {
                name: "claude_read",
                description: "Claude tool",
                input_schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
              },
            ],
          }),
        })
        assert.equal(claudeRes.status, 200)
        const claudeJson = await claudeRes.json()
        assert.equal(claudeJson.content[0].text, "DIRECT_OK")
        const claudeCall = directRequests.at(-1).body.request
        assert.match(claudeCall.systemInstruction.parts[0].text, /CLAUDE_DIRECT_SYSTEM/)
        assert.equal(claudeCall.tools[0].functionDeclarations[0].name, "claude_read")

        // Codex /v1/responses keeps Codex instructions and tools.
        const codexRes = await fetch(`${directBase}/v1/responses`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            model: "antigravity/gemini-4-neon",
            instructions: "CODEX_DIRECT_SYSTEM",
            input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "hello Codex direct" }] }],
            tools: [
              {
                type: "function",
                name: "codex_read",
                description: "Codex tool",
                parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
              },
            ],
          }),
        })
        assert.equal(codexRes.status, 200)
        const codexJson = await codexRes.json()
        assert.equal(codexJson.output[0].content[0].text, "DIRECT_OK")
        const codexCall = directRequests.at(-1).body.request
        assert.match(codexCall.systemInstruction.parts[0].text, /CODEX_DIRECT_SYSTEM/)
        assert.equal(codexCall.tools[0].functionDeclarations[0].name, "codex_read")

        // Typed payload-too-large failure maps to 413 instead of a fake finish.
        const errorRes = await fetch(`${directBase}/v1/chat/completions`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            model: "antigravity/gemini-4-neon",
            messages: [{ role: "system", content: "DIRECT_ERROR" }, { role: "user", content: "fail" }],
            stream: false,
          }),
        })
        assert.equal(errorRes.status, 413)
        const errorJson = await errorRes.json()
        assert.equal(errorJson.error.type, "request_too_large")

        // The model-only transport never starts agy acp; only version probing may run.
        const marker = fs.existsSync(agyMarkerFile) ? fs.readFileSync(agyMarkerFile, "utf8") : ""
        assert.equal(/"acp"/.test(marker), false, "antigravity-direct does not spawn agy acp")
      } finally {
        await stopChild(directServerProcess)
      }
    } finally {
      await new Promise((resolve) => directServer.close(resolve))
    }
  }

  // Phase 4: local provider sources without the OpenCode service, metadata-only
  // catalog snapshot fallback, and official `opencode acp` transport (no plugin).
  {
    const startServer = async (args, env, stateFile) => {
      const child = spawn(process.execPath, [GATEWAY, ...args], {
        cwd: ROOT,
        env,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      })
      const started = await waitForOutput(child, /listening on (http:\/\/127\.0\.0\.1:(\d+))/)
      const token = JSON.parse(fs.readFileSync(stateFile, "utf8")).token
      return { child, baseUrl: started.match[1], token }
    }

    // A. Local opencode.jsonc providers work with no service descriptor at all.
    const localConfigFile = path.join(work, "local-fallback-opencode.jsonc")
    fs.writeFileSync(
      localConfigFile,
      `{
  // Local provider config parsed without the OpenCode service
  "providers": {
    "acme": {
      "name": "Acme Local",
      "package": "@opencode/ai/providers/openai-compatible",
      "env": ["ACME_API_KEY"],
      "settings": { "baseURL": "${mockBase}/acme/v1", "apiKey": "{env:ACME_API_KEY}" },
      "headers": { "X-Acme": "yes" },
      "body": { "metadata": { "source": "acme-test" } },
      "models": {
        "coder": {
          "modelID": "upstream-coder",
          "name": "Acme Coder",
          "limit": { "context": 50000, "output": 4000 },
          "capabilities": { "tools": true, "input": ["text"], "output": ["text"] },
        },
      },
    },
    "remote": {
      "name": "Remote Missing Key",
      "package": "@opencode/ai/providers/openai-compatible",
      "env": ["REMOTE_API_KEY"],
      "settings": { "baseURL": "https://api.remote.invalid/v1" },
      "models": {
        "r1": { "name": "Remote One" },
      },
    },
  },
}
`,
      "utf8",
    )
    const localEnv = gatewayEnv({
      ATOOL_OPENCODE_SERVICE_FILE: path.join(work, "missing-service.json"),
      ATOOL_OPENCODE_CONFIG: localConfigFile,
      ATOOL_OPENCODE_GATEWAY_STATE: path.join(work, "local-fallback-state.json"),
      ATOOL_OPENCODE_GATEWAY_CATALOG: path.join(work, "local-fallback-catalog.json"),
      ATOOL_ANTIGRAVITY_CONFIG: path.join(work, "local-fallback-antigravity.json"),
      ATOOL_DIRECT_NO_USER_ENV: "1",
    })
    const localListing = await runGateway(["--provider", "acme", "--list-models"], localEnv)
    assert.equal(localListing.status, 0, `local-config list failed: ${localListing.stderr}`)
    assert.match(localListing.stdout, /acme\/coder/)
    assert.match(localListing.stdout, /openai-chat/)
    const localAllListing = await runGateway(["--provider", "all", "--list-models"], localEnv)
    assert.equal(localAllListing.status, 0, `local-config all list failed: ${localAllListing.stderr}`)
    assert.match(localAllListing.stdout, /acme\/coder/)
    assert.match(
      localAllListing.stdout,
      /Skipped remote: missing credentials \(set REMOTE_API_KEY or connect the provider in OpenCode\)/,
      "missing credential diagnostics name the env variable",
    )
    const localDirectModels = JSON.parse((await runGateway(["--direct-models", "--json"], localEnv)).stdout)
    const localAcmeDirect = localDirectModels.providers.find((provider) => provider.id === "acme")
    assert.equal(localAcmeDirect.direct, true, "generic provider direct mode works from local config")
    assert.equal(localAcmeDirect.endpoint, `${mockBase}/acme`)
    assert.deepEqual(localAcmeDirect.models.map((model) => model.id), ["upstream-coder"])
    const localDoctor = await runGateway(["--doctor", "--json"], localEnv)
    assert.equal(localDoctor.status, 0, `doctor without service failed: ${localDoctor.stderr}`)
    const localDoctorReport = JSON.parse(localDoctor.stdout)
    assert.equal(localDoctorReport.openCode.available, false)
    assert.match(localDoctorReport.openCode.error, /Could not read the local OpenCode service descriptor/)
    assert.equal(localDoctorReport.localCatalog.source, "local-config")
    assert.equal(localDoctorReport.localCatalog.configExists, true)
    assert.equal(localDoctorReport.localCatalog.configFile, localConfigFile)
    assert.equal(localDoctorReport.localCatalog.configProviders, 2)
    assert.equal(localDoctorReport.localCatalog.configModels, 2)
    assert.equal(localDoctorReport.localCatalog.configError, undefined)
    assert.equal(localDoctorReport.localCatalog.snapshotValid, false)

    // Invalid local config is reported clearly in commands and doctor.
    const badLocalConfig = path.join(work, "bad-opencode.jsonc")
    fs.writeFileSync(badLocalConfig, "{ providers: { acme: { settings: { baseURL: } } }\n", "utf8")
    const badLocalEnv = {
      ...localEnv,
      ATOOL_OPENCODE_CONFIG: badLocalConfig,
      ATOOL_OPENCODE_GATEWAY_STATE: path.join(work, "bad-local-state.json"),
      ATOOL_OPENCODE_GATEWAY_CATALOG: path.join(work, "missing-bad-catalog.json"),
    }
    const badLocalList = await runGateway(["--provider", "all", "--list-models"], badLocalEnv)
    assert.equal(badLocalList.status, 1)
    assert.match(badLocalList.stderr, /Could not parse .*bad-opencode\.jsonc/)
    const badLocalDoctor = JSON.parse((await runGateway(["--doctor", "--json"], badLocalEnv)).stdout)
    assert.match(badLocalDoctor.localCatalog.configError, /Could not parse/)

    const localDirectAgyConfig = path.join(work, "local-direct-antigravity.json")
    fs.writeFileSync(localDirectAgyConfig, `${JSON.stringify({ keep: true }, null, 2)}\n`, "utf8")
    const localDirectEnv = {
      ...localEnv,
      ATOOL_OPENCODE_GATEWAY_STATE: path.join(work, "local-direct-state.json"),
      ATOOL_ANTIGRAVITY_CONFIG: localDirectAgyConfig,
    }
    const localDirectAgy = await runGateway(["--direct-antigravity", "--provider", "acme"], localDirectEnv)
    assert.equal(localDirectAgy.status, 0, `local direct-antigravity failed: ${localDirectAgy.stderr}`)
    const localDirectAgyWritten = JSON.parse(fs.readFileSync(localDirectAgyConfig, "utf8"))
    assert.equal(localDirectAgyWritten.gateway.url, `${mockBase}/acme`)
    assert.equal(localDirectAgyWritten.gateway.customHeaders["X-Acme"], "yes")
    assert.deepEqual(localDirectAgyWritten.models.list.map((model) => model.modelId), ["upstream-coder"])
    assert.equal((await runGateway(["--remove-antigravity-config"], localDirectEnv)).status, 0)
    assert.equal(JSON.parse(fs.readFileSync(localDirectAgyConfig, "utf8")).keep, true)

    const localServerState = path.join(work, "local-server-state.json")
    const localServerEnv = { ...localEnv, ATOOL_OPENCODE_GATEWAY_STATE: localServerState }
    const localServer = await startServer(["--provider", "acme", "--port", "0", "--host", "127.0.0.1"], localServerEnv, localServerState)
    try {
      const localChat = await fetch(`${localServer.baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${localServer.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "acme/coder", messages: [{ role: "user", content: "hello local" }], stream: false }),
      })
      assert.equal(localChat.status, 200)
      assert.equal((await localChat.json()).choices[0].message.content, "ACME_OK")
      const localUpstream = adapterRequests.filter((entry) => entry.kind === "acme").at(-1)
      assert.equal(localUpstream.body.model, "upstream-coder", "local modelID is sent upstream")
      assert.equal(localUpstream.headers["x-acme"], "yes")

      // Hot reload: editing opencode.jsonc (JSON5-style syntax) updates the running gateway.
      fs.writeFileSync(
        localConfigFile,
        `{
  // Updated live without restarting the gateway
  providers: {
    acme: {
      name: 'Acme Local',
      package: '@opencode/ai/providers/openai-compatible',
      env: ['ACME_API_KEY'],
      settings: { baseURL: '${mockBase}/acme/v1', apiKey: '{env:ACME_API_KEY}' },
      headers: { 'X-Acme': 'yes' },
      body: { metadata: { source: 'acme-test' } },
      models: {
        coder: { modelID: 'upstream-coder', name: 'Acme Coder', limit: { context: 50000, output: 4000 } },
        coder2: { modelID: 'upstream-coder', name: 'Acme Coder 2', limit: { context: 60000, output: 5000 } },
      },
    },
  },
}
`,
        "utf8",
      )
      const hotChat = await fetch(`${localServer.baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${localServer.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "acme/coder2", messages: [{ role: "user", content: "hello hot reload" }], stream: false }),
      })
      assert.equal(hotChat.status, 200, await hotChat.clone().text())
      assert.equal((await hotChat.json()).choices[0].message.content, "ACME_OK")
      const hotModels = await fetch(`${localServer.baseUrl}/v1/models`, {
        headers: { Authorization: `Bearer ${localServer.token}` },
      })
      const hotModelIds = (await hotModels.json()).data.map((model) => model.id)
      assert.ok(hotModelIds.includes("acme/coder2"), "hot reloaded local config model is visible")
      assert.equal(hotModelIds.includes("acme/coder"), true)
    } finally {
      await stopChild(localServer.child)
    }

    // B. A metadata-only snapshot lets the gateway restart with OpenCode closed.
    const snapshotFile = path.join(work, "service-catalog-snapshot.json")
    const snapshotState = path.join(work, "snapshot-warm-state.json")
    const snapshotWarmEnv = gatewayEnv({
      ATOOL_OPENCODE_GATEWAY_STATE: snapshotState,
      ATOOL_OPENCODE_GATEWAY_CATALOG: snapshotFile,
    })
    const snapshotWarm = await runGateway(["--provider", "all", "--list-models"], snapshotWarmEnv)
    assert.equal(snapshotWarm.status, 0, `snapshot warm list failed: ${snapshotWarm.stderr}`)
    assert.equal(fs.existsSync(snapshotFile), true, "service discovery writes a catalog snapshot")
    const snapshotText = fs.readFileSync(snapshotFile, "utf8")
    for (const secret of [upstreamToken, "anthropic-secret", "google-secret", "acme-secret", servicePassword]) {
      assert.equal(snapshotText.includes(secret), false, `catalog snapshot never stores secret ${secret.slice(0, 6)}...`)
    }
    const snapshotFallbackState = path.join(work, "snapshot-fallback-state.json")
    const snapshotFallbackEnv = gatewayEnv({
      ATOOL_OPENCODE_SERVICE_FILE: path.join(work, "missing-snapshot-service.json"),
      ATOOL_OPENCODE_CONFIG: path.join(work, "missing-opencode-config.json"),
      ATOOL_OPENCODE_GATEWAY_STATE: snapshotFallbackState,
      ATOOL_OPENCODE_GATEWAY_CATALOG: snapshotFile,
      ATOOL_ANTIGRAVITY_CONFIG: path.join(work, "snapshot-fallback-antigravity.json"),
      ATOOL_DIRECT_NO_USER_ENV: "1",
      OPENCODE_GO_API_KEY: upstreamToken,
    })
    const snapshotList = await runGateway(["--provider", "all", "--list-models"], snapshotFallbackEnv)
    assert.equal(snapshotList.status, 0, `snapshot fallback list failed: ${snapshotList.stderr}`)
    assert.match(snapshotList.stdout, /opencode-go\/deepseek-v4\.1-flash/)
    assert.match(snapshotList.stdout, /lmstudio\/local-model/)
    assert.match(snapshotList.stdout, /acme\/coder/)
    const snapshotServer = await startServer(
      ["--provider", "all", "--port", "0", "--host", "127.0.0.1"],
      snapshotFallbackEnv,
      snapshotFallbackState,
    )
    try {
      const snapshotChat = await fetch(`${snapshotServer.baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${snapshotServer.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "acme/coder", messages: [{ role: "user", content: "hello snapshot" }], stream: false }),
      })
      assert.equal(snapshotChat.status, 200)
      assert.equal((await snapshotChat.json()).choices[0].message.content, "ACME_OK")
      const snapshotGo = await fetch(`${snapshotServer.baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${snapshotServer.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "opencode-go/deepseek-v4.1-flash",
          messages: [{ role: "user", content: "hello snapshot go" }],
          stream: false,
        }),
      })
      assert.equal(snapshotGo.status, 200)
      assert.equal((await snapshotGo.json()).choices[0].message.content, "NONSTREAM_OK")
    } finally {
      await stopChild(snapshotServer.child)
    }
    // Stale snapshots are reported by doctor without blocking startup.
    const staleSnapshot = JSON.parse(fs.readFileSync(snapshotFile, "utf8"))
    staleSnapshot.updatedAt = "2020-01-01T00:00:00.000Z"
    fs.writeFileSync(snapshotFile, `${JSON.stringify(staleSnapshot, null, 2)}\n`, "utf8")
    const staleDoctor = JSON.parse((await runGateway(["--doctor", "--json"], snapshotFallbackEnv)).stdout)
    assert.equal(staleDoctor.localCatalog.source, "catalog-snapshot")
    assert.equal(staleDoctor.localCatalog.snapshotValid, true)
    assert.equal(staleDoctor.localCatalog.snapshotStale, true)
    const staleDoctorText = await runGateway(["--doctor"], snapshotFallbackEnv)
    assert.equal(staleDoctorText.status, 0, staleDoctorText.stderr)
    assert.match(staleDoctorText.stdout, /Local catalog:/)
    assert.match(staleDoctorText.stdout, /snapshot=.*valid=yes.*\(stale\)/)

    // C. --opencode-acp serves session models through official OpenCode ACP (no ATool plugin RPC).
    const fakeAcpLog = path.join(work, "fake-opencode-acp-log.jsonl")
    const fakeAcpScript = path.join(work, "fake-opencode-acp.mjs")
    fs.writeFileSync(
      fakeAcpScript,
      `import fs from "node:fs"
import readline from "node:readline"
const log = ${JSON.stringify(fakeAcpLog)}
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n")
let seq = 0
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  let msg
  try { msg = JSON.parse(trimmed) } catch { return }
  fs.appendFileSync(log, trimmed + "\\n")
  if (msg.id === undefined) return
  if (msg.method === "initialize") return write({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { embeddedContext: true } } } })
  if (msg.method === "session/new") return write({ id: msg.id, result: { sessionId: "oc_acp_session_" + (++seq), configOptions: [{ id: "mode", type: "select", currentValue: "build", options: [{ value: "build" }, { value: "plan" }] }] } })
  if (msg.method === "session/set_config_option" || msg.method === "session/set_mode" || msg.method === "session/close") return write({ id: msg.id, result: {} })
  if (msg.method === "session/prompt") {
    const sid = msg.params.sessionId
    const promptText = (msg.params.prompt || []).map((block) => block.text || "").join("|")
    write({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "OC_THOUGHT" } } } })
    write({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OPENCODE_ACP_OK:" + promptText } } } })
    return write({ id: msg.id, result: { stopReason: "end_turn", usage: { inputTokens: 12, outputTokens: 4, totalTokens: 16 } } })
  }
  write({ id: msg.id, result: {} })
})
`,
      "utf8",
    )
    const fakeOpenCodeAcpBinary = makeFakeBinary("fake-opencode-acp", fakeAcpScript)
    const acpState = path.join(work, "opencode-acp-state.json")
    const acpEnv = gatewayEnv({
      ATOOL_OPENCODE_BIN: fakeOpenCodeAcpBinary,
      ATOOL_OPENCODE_GATEWAY_STATE: acpState,
      FAKE_OPENCODE_ACP_LOG: fakeAcpLog,
    })
    const acpList = await runGateway(["--provider", "claude-agent", "--opencode-acp", "--list-models"], acpEnv)
    assert.equal(acpList.status, 0, `opencode-acp list failed: ${acpList.stderr}`)
    assert.match(acpList.stdout, /claude-agent\/opus/)
    assert.match(acpList.stdout, /Claude Agent \(claude-agent, 1\/1 models, opencode-acp\)/)
    const acpVisibility = JSON.parse(
      (await runGateway(["--opencode-acp", "--visible-models", "--json"], acpEnv)).stdout,
    )
    const acpProvider = acpVisibility.providers.find((provider) => provider.id === "claude-agent")
    assert.deepEqual(acpProvider.harnessOwners, ["opencode"])
    assert.equal(acpProvider.models[0].protocol, "opencode-acp")
    assert.equal(acpProvider.models[0].harness.mode, "delegated-harness")
    assert.equal(acpProvider.models[0].harness.promptPreserved, false)
    assert.equal(acpProvider.models[0].harness.toolsPreserved, false)

    const acpServerState = path.join(work, "opencode-acp-server-state.json")
    const acpServerEnv = { ...acpEnv, ATOOL_OPENCODE_GATEWAY_STATE: acpServerState }
    const acpServer = await startServer(
      ["--provider", "claude-agent", "--opencode-acp", "--port", "0", "--host", "127.0.0.1"],
      acpServerEnv,
      acpServerState,
    )
    try {
      const rpcBeforeAcp = rpcCallCount
      const acpChat = await fetch(`${acpServer.baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${acpServer.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-agent/opus",
          messages: [{ role: "user", content: "hello from opencode acp" }],
          stream: false,
        }),
      })
      assert.equal(acpChat.status, 200)
      const acpChatBody = await acpChat.json()
      assert.equal(acpChatBody.choices[0].message.reasoning_content, "OC_THOUGHT")
      assert.match(acpChatBody.choices[0].message.content, /^OPENCODE_ACP_OK:/)
      assert.match(acpChatBody.choices[0].message.content, /hello from opencode acp/)
      assert.equal(acpChatBody.usage.prompt_tokens, 12)
      assert.equal(acpChatBody.usage.completion_tokens, 4)
      assert.equal(rpcCallCount, rpcBeforeAcp, "OpenCode ACP does not call the ATool plugin RPC")
      const acpLogLines = fs.readFileSync(fakeAcpLog, "utf8").trim().split(/\r?\n/).map((line) => JSON.parse(line))
      assert.ok(
        acpLogLines.some((message) => message.method === "session/set_config_option" && message.params?.configId === "model" && message.params?.value === "claude-agent/opus"),
        "ACP selects the full OpenCode provider/model id",
      )
      assert.ok(
        acpLogLines.some((message) => message.method === "session/prompt" && JSON.stringify(message.params).includes("hello from opencode acp")),
        "ACP forwards the user message",
      )
    } finally {
      await stopChild(acpServer.child)
    }
  }

  console.log("SMOKE OPENCODE GATEWAY OK", process.platform)
} finally {
  await new Promise((resolve) => mockServer.close(resolve))
  fs.rmSync(work, { recursive: true, force: true })
}
