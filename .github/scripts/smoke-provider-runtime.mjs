#!/usr/bin/env node
// Phase 0 integrity tests for the canonical model contract and provider
// descriptors (harness ownership, direct endpoints, transport selection).
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const contract = await import(pathToFileURL(path.join(ROOT, "app", "scripts", "provider-runtime", "contract.mjs")).href)
const antigravityDirect = await import(pathToFileURL(path.join(ROOT, "app", "scripts", "provider-runtime", "antigravity-direct.mjs")).href)
const descriptors = await import(pathToFileURL(path.join(ROOT, "app", "scripts", "gateway", "descriptors.mjs")).href)
const directProvider = await import(pathToFileURL(path.join(ROOT, "app", "scripts", "gateway", "direct-provider.mjs")).href)
const localProviders = await import(pathToFileURL(path.join(ROOT, "app", "scripts", "gateway", "local-providers.mjs")).href)

// Direct provider model IDs use the upstream name and base URLs keep their version path.
assert.equal(directProvider.upstreamModelId({ id: "coder", modelID: "upstream-coder" }), "upstream-coder")
assert.equal(directProvider.upstreamModelId({ id: "only-id" }), "only-id")
for (const [input, expected] of [
  ["https://api.example.com", "https://api.example.com/v1"],
  ["https://api.example.com/", "https://api.example.com/v1"],
  ["https://opencode.ai/inference/go/openai/v1", "https://opencode.ai/inference/go/openai/v1"],
  ["https://open.bigmodel.cn/api/paas/v4", "https://open.bigmodel.cn/api/paas/v4"],
  ["https://generativelanguage.googleapis.com/v1beta/openai", "https://generativelanguage.googleapis.com/v1beta/openai"],
  ["https://api.example.com/v1/chat/completions", "https://api.example.com/v1"],
  ["https://x.test/inference/openai/v1/responses", "https://x.test/inference/openai/v1"],
]) {
  assert.equal(directProvider.directOpenAiV1BaseUrl({ baseURL: input }), expected, `direct V1 base for ${input}`)
}

// Catalog snapshots keep template auth headers (including mixed "Bearer {env:KEY}") but never literals.
const snapshotFile = path.join(ROOT, ".tmp-snapshot-test.json")
try {
  fs.rmSync(snapshotFile, { force: true })
  localProviders.writeCatalogSnapshot(
    {
      providers: [
        { id: "templated", headers: { Authorization: "Bearer {env:SECRET_KEY}", "x-api-key": "${OTHER_KEY}" } },
        { id: "literal", headers: { Authorization: "Bearer sk-live-secret", "x-api-key": "plain-secret" } },
      ],
      models: [],
      configDocs: [],
    },
    { ATOOL_OPENCODE_GATEWAY_CATALOG: snapshotFile },
  )
  const snap = JSON.parse(fs.readFileSync(snapshotFile, "utf8"))
  assert.equal(snap.providers[0].headers.Authorization, "Bearer {env:SECRET_KEY}")
  assert.equal(snap.providers[0].headers["x-api-key"], "${OTHER_KEY}")
  assert.equal(snap.providers[1].headers.Authorization, undefined)
  assert.equal(snap.providers[1].headers["x-api-key"], undefined)
  assert.equal(fs.readFileSync(snapshotFile, "utf8").includes("sk-live-secret"), false)
} finally {
  fs.rmSync(snapshotFile, { force: true })
}

// ---- contract ----
const caps = contract.createCapabilities({ tools: true, images: true })
assert.equal(caps.tools, true)
assert.equal(caps.images, true)
assert.equal(caps.pdf, false)
assert.equal(caps.streaming, true)
assert.throws(() => contract.createCapabilities({ nope: true }), /unknown capability/)
assert.throws(() => contract.createCapabilities({ tools: "yes" }), /must be boolean/)

const request = contract.createModelRequest({
  providerId: "lmstudio",
  modelId: "local-model",
  system: "Host system prompt",
  messages: [
    { role: "user", content: "hello" },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "call_1", name: "read_file", arguments: { path: "a" } }],
    },
    { role: "tool", toolCallId: "call_1", content: [{ type: "text", text: "file body" }] },
    {
      role: "user",
      content: [
        { type: "image", data: "AAAA", mediaType: "image/png" },
        { type: "pdf", url: "https://example.test/a.pdf" },
      ],
    },
  ],
  tools: [
    {
      type: "function",
      function: {
        name: "read_file",
        description: "Read a file",
        parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      },
    },
  ],
  toolChoice: { name: "read_file" },
  responseFormat: { type: "json_schema", schema: { type: "object" }, name: "answer", strict: true },
  reasoningEffort: "high",
  maxTokens: 512.4,
  sessionId: " ses_abc ",
  metadata: { host: "smoke" },
})
assert.deepEqual(request.system, ["Host system prompt"])
assert.deepEqual(request.messages[0], { role: "user", content: [{ type: "text", text: "hello" }] })
assert.deepEqual(request.messages[1].toolCalls, [{ id: "call_1", name: "read_file", arguments: '{"path":"a"}' }])
assert.deepEqual(request.tools, [
  {
    name: "read_file",
    description: "Read a file",
    inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
])
assert.deepEqual(request.toolChoice, { name: "read_file" })
assert.deepEqual(request.responseFormat, { type: "json_schema", schema: { type: "object" }, name: "answer", strict: true })
assert.equal(request.reasoningEffort, "high")
assert.equal(request.maxTokens, 512)
assert.equal(request.sessionId, "ses_abc")
assert.equal(contract.validateModelRequest(request), true)

assert.throws(() => contract.createModelRequest({ modelId: "m" }), /providerId/)
assert.throws(() => contract.createModelRequest({ providerId: "p" }), /modelId/)
assert.throws(() => contract.createModelRequest({ providerId: "p", modelId: "m", messages: [{ role: "alien", content: "x" }] }), /unknown message role/)
assert.throws(() => contract.createModelRequest({ providerId: "p", modelId: "m", messages: [{ role: "user", content: [{ type: "hologram" }] }] }), /unknown content part type/)
assert.throws(() => contract.createModelRequest({ providerId: "p", modelId: "m", messages: [{ role: "user", content: [{ type: "image", data: "x" }] }] }), /requires mimeType/)
assert.throws(() => contract.createModelRequest({ providerId: "p", modelId: "m", tools: [{ name: "a" }], toolChoice: { name: "b" } }), /references unknown tool/)
assert.throws(() => contract.createModelRequest({ providerId: "p", modelId: "m", maxTokens: 0 }), /maxTokens must be a positive number/)
assert.throws(() => contract.createModelRequest({ providerId: "p", modelId: "m", responseFormat: "xml" }), /unknown response format/)

assert.deepEqual(contract.streamEvent("text-delta", { text: "hi" }), { kind: "text-delta", text: "hi" })
assert.deepEqual(contract.streamEvent("tool-call-start", { id: "c1", name: "read_file" }), { kind: "tool-call-start", id: "c1", name: "read_file" })
assert.equal(contract.validateStreamEvent({ kind: "finish", finishReason: "stop" }), true)
assert.throws(() => contract.streamEvent("bogus", {}), /unknown stream event/)
assert.throws(() => contract.streamEvent("text-delta", {}), /requires text/)
assert.throws(() => contract.streamEvent("tool-call-start", { id: "c1" }), /requires name/)
assert.throws(() => contract.validateStreamEvent({ kind: "usage" }), /requires usage/)

// ---- descriptors ----
const openCodeGo = descriptors.describeProvider("opencode-go")
assert.equal(openCodeGo.label, "OpenCode Go")
assert.deepEqual(openCodeGo.protocols, ["openai-chat", "anthropic-messages", "responses"])
assert.equal(openCodeGo.direct.antigravity.baseURL, "https://opencode.ai/inference/go/openai/v1")
assert.equal(openCodeGo.direct.claude.baseURL, "https://opencode.ai/inference/go/anthropic")
assert.equal(openCodeGo.direct.codex.protocol, "responses")
assert.equal(openCodeGo.harness.owner, "host")
assert.equal(openCodeGo.harness.toolsPreserved, true)

const openCodeConsole = descriptors.describeProvider("opencode")
assert.equal(openCodeConsole.direct.antigravity.baseURL, "https://opencode.ai/inference/openai/v1")
assert.equal(openCodeConsole.direct.claude.baseURL, "https://opencode.ai/inference/anthropic")

for (const target of ["antigravity", "claude", "codex", "hermes", "openclaw", "pi"]) {
  const choice = descriptors.chooseTransport("opencode-go", target)
  assert.equal(choice.transport, "direct-native", `opencode-go -> ${target} is direct`)
  assert.equal(choice.harness.owner, "host")
  assert.equal(choice.harness.promptPreserved, true)
  assert.equal(choice.harness.toolsPreserved, true)
}

const openrouter = descriptors.describeProvider("openrouter")
assert.ok(openrouter.direct.antigravity)
assert.ok(openrouter.direct.hermes)
assert.ok(openrouter.direct.openclaw)
assert.ok(openrouter.direct.pi)
assert.equal(openrouter.direct.claude, undefined)
assert.equal(descriptors.chooseTransport("openrouter", "antigravity").transport, "direct-native")
assert.equal(descriptors.chooseTransport("openrouter", "claude").transport, "gateway-proxy")
assert.equal(descriptors.chooseTransport("openrouter", "claude").harness.promptPreserved, true)

const anthropic = descriptors.describeProvider("anthropic")
assert.equal(anthropic.direct.claude.protocol, "anthropic-messages")
assert.equal(descriptors.chooseTransport("anthropic", "claude").transport, "direct-native")
assert.equal(descriptors.chooseTransport("anthropic", "antigravity").transport, "gateway-proxy")

const google = descriptors.describeProvider("google")
assert.equal(Object.keys(google.direct).length, 0)
assert.equal(descriptors.chooseTransport("google", "antigravity").transport, "gateway-proxy")
assert.equal(descriptors.chooseTransport("google", "antigravity").protocol, "google-gemini")

const claudeAgent = descriptors.describeProvider("claude-agent")
assert.equal(claudeAgent.auth.requiresOpenCodeService, true)
assert.equal(claudeAgent.harness.owner, "host")
assert.equal(claudeAgent.harness.mode, "model-only-bridge")
const claudeBridge = descriptors.chooseTransport(claudeAgent, "claude")
assert.equal(claudeBridge.transport, "model-only-bridge")
assert.equal(claudeBridge.harness.owner, "host")
assert.equal(claudeBridge.harness.toolsPreserved, true)

const codex = descriptors.describeProvider("codex")
assert.equal(codex.harness.owner, "host")
assert.equal(codex.transports["codex-app-server"].available, true)
assert.match(codex.harness.reason, /isolatedDynamicTools/)
assert.equal(descriptors.chooseTransport(codex, "codex").transport, "model-only-bridge")
assert.equal(descriptors.chooseTransport(codex, "codex").harness.toolsPreserved, true)
const chatgpt = descriptors.describeProvider("chatgpt")
assert.equal(chatgpt.harness.owner, "host")
assert.equal(descriptors.chooseTransport(chatgpt, "claude").transport, "model-only-bridge")

const antigravity = descriptors.describeProvider("antigravity")
assert.equal(antigravity.transports["antigravity-acp"].available, true)
assert.equal(antigravity.transports["antigravity-direct"].available, true, "model-only Cloud Code transport is available")
assert.equal(antigravity.harness.owner, "antigravity")
assert.equal(antigravity.harness.mode, "delegated-harness")
assert.equal(antigravity.harness.promptPreserved, false)
assert.equal(antigravity.harness.toolsPreserved, false)
for (const target of ["claude", "codex", "hermes"]) {
  const choice = descriptors.chooseTransport(antigravity, target)
  assert.equal(choice.transport, "delegated-harness")
  assert.equal(choice.protocol, "antigravity-acp")
  assert.equal(choice.harness.owner, "antigravity")
  assert.equal(choice.harness.toolsPreserved, false)
  const modelOnly = descriptors.chooseTransport(antigravity, target, { modelOnly: true })
  assert.equal(modelOnly.transport, "model-only-bridge")
  assert.equal(modelOnly.protocol, "antigravity-direct")
  assert.equal(modelOnly.harness.owner, "host")
  assert.equal(modelOnly.harness.promptPreserved, true)
  assert.equal(modelOnly.harness.toolsPreserved, true)
}

const generic = descriptors.describeProvider("my-local", { protocol: "openai-chat", baseURL: "http://127.0.0.1:9000/v1" })
assert.equal(generic.auth.kind, "local-none")
assert.equal(descriptors.chooseTransport(generic, "pi").transport, "direct-native")
const external = descriptors.describeProvider("vertex", { protocol: "openai-chat", requiresOpenCodeService: true })
assert.equal(external.auth.requiresOpenCodeService, true)
assert.equal(descriptors.chooseTransport(external, "pi").transport, "gateway-proxy")
assert.throws(() => descriptors.chooseTransport("opencode-go", "unknown-target"), /unknown transport target/)

// ---- catalog annotation ----
const cases = [
  ["openai-chat", "host", "gateway-proxy", true, true],
  ["anthropic-messages", "host", "gateway-proxy", true, true],
  ["google-gemini", "host", "gateway-proxy", true, true],
  ["responses", "host", "gateway-proxy", true, true],
  ["codex-app-server", "host", "model-only-bridge", true, true],
  ["chatgpt-responses", "host", "model-only-bridge", true, true],
  ["opencode-session", "host", "model-only-bridge", true, true],
  ["antigravity-direct", "host", "model-only-bridge", true, true],
  ["antigravity-acp", "antigravity", "delegated-harness", false, false],
  ["opencode-acp", "opencode", "delegated-harness", false, false],
]
for (const [protocol, owner, mode, promptPreserved, toolsPreserved] of cases) {
  const annotated = descriptors.annotateCatalogEntry({
    id: `p/m-${protocol}`,
    providerId: "p",
    protocol,
    inputs: ["text", "image", "pdf"],
    antigravity: { supportsThinking: true, supportsImages: true },
  })
  assert.equal(annotated.id, `p/m-${protocol}`)
  assert.equal(annotated.harness.owner, owner, `${protocol} owner`)
  assert.equal(annotated.harness.mode, mode, `${protocol} mode`)
  assert.equal(annotated.harness.promptPreserved, promptPreserved, `${protocol} promptPreserved`)
  assert.equal(annotated.harness.toolsPreserved, toolsPreserved, `${protocol} toolsPreserved`)
  assert.equal(annotated.capabilities.images, true)
  assert.equal(annotated.capabilities.pdf, true)
  assert.equal(annotated.capabilities.tools, true)
}
const textOnly = descriptors.annotateCatalogEntry({ id: "p/t", protocol: "openai-chat", textOnly: true })
assert.equal(textOnly.harness.toolsPreserved, false)
assert.equal(textOnly.capabilities.tools, false)
const unknown = descriptors.annotateCatalogEntry({ id: "p/u", protocol: "future-protocol" })
assert.equal(unknown.harness.owner, "host")
assert.match(unknown.harness.reason, /unclassified protocol/)
assert.equal(descriptors.annotateCatalogEntry(null), null)

// ---- Antigravity model-only conversion helpers ----
const agCanonical = antigravityDirect.canonicalRequestFromOpenAI({
  model: "antigravity/gemini-lab",
  messages: [
    { role: "system", content: "Host system" },
    { role: "developer", content: "Host developer" },
    {
      role: "user",
      content: [
        { type: "text", text: "Read this" },
        { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
      ],
    },
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "call_1", type: "function", function: { name: "read_file", arguments: '{"path":"a"}' } }],
    },
    { role: "tool", tool_call_id: "call_1", content: "file body" },
  ],
  tools: [
    {
      type: "function",
      function: {
        name: "read_file",
        description: "Read a file",
        parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      },
    },
  ],
  tool_choice: { type: "function", function: { name: "read_file" } },
  reasoning_effort: "high",
  max_tokens: 321,
}, { sessionId: "ses_direct" })
assert.deepEqual(agCanonical.system, ["Host system", "Host developer"])
assert.equal(agCanonical.reasoningEffort, "high")
assert.equal(agCanonical.maxTokens, 321)
assert.equal(agCanonical.messages[0].content[1].type, "image")
assert.equal(agCanonical.messages[1].toolCalls[0].name, "read_file")
const agDirect = antigravityDirect.directRequestFromCanonical(agCanonical, { toolNames: new Map() })
assert.match(JSON.stringify(agDirect.system), /Host system/)
assert.match(JSON.stringify(agDirect.system), /Host developer/)
assert.equal(agDirect.tools[0].name, "read_file")
assert.deepEqual(agDirect.toolChoice, { type: "tool", name: "read_file" })
assert.equal(agDirect.maxTokens, 321)
assert.equal(agDirect.affinity, "ses_direct")
assert.match(JSON.stringify(agDirect.messages), /"effort":"high"/)
assert.match(JSON.stringify(agDirect.messages), /"type":"media"/)
assert.match(JSON.stringify(agDirect.messages), /"type":"tool-result"/)
assert.equal(agDirect.messages.find((m) => m.role === "tool").content[0].name, "read_file")
assert.deepEqual(antigravityDirect.directUsageToOpenAI({ inputTokens: 11, outputTokens: 7, reasoningTokens: 2, cacheReadInputTokens: 3, totalTokens: 18 }), {
  prompt_tokens: 11,
  completion_tokens: 7,
  total_tokens: 18,
  prompt_tokens_details: { cached_tokens: 3 },
  completion_tokens_details: { reasoning_tokens: 2 },
})
assert.equal(antigravityDirect.finishReasonToOpenAI("tool-calls", false), "tool_calls")
assert.equal(antigravityDirect.finishReasonToOpenAI("stop", true), "tool_calls")
assert.equal(antigravityDirect.finishReasonToOpenAI("length", false), "length")
assert.equal(antigravityDirect.finishReasonToOpenAI("content-filter", false), "content_filter")
assert.equal(antigravityDirect.classifyAntigravityDirectError({ reason: { _tag: "ContextOverflow", message: "too long" } }).status, 400)
assert.equal(antigravityDirect.classifyAntigravityDirectError({ reason: { _tag: "PayloadTooLarge", message: "big" } }).status, 413)
assert.equal(antigravityDirect.classifyAntigravityDirectError({ reason: { _tag: "Network", message: "down" } }).status, 503)

// Descriptor module must stay listed in validate.yml and provider-runtime must be syntax checked by loop.
const workflow = fs.readFileSync(path.join(ROOT, ".github", "workflows", "validate.yml"), "utf8")
assert.ok(workflow.includes("'app/scripts/gateway/descriptors.mjs'"))
assert.ok(workflow.includes("'app/scripts/gateway/antigravity-direct.mjs'"))
assert.ok(workflow.includes("'app/scripts/gateway/direct-provider.mjs'"))
assert.ok(workflow.includes("'app/scripts/gateway/local-providers.mjs'"))
assert.ok(workflow.includes("'app/scripts/gateway/conformance.mjs'"))
assert.ok(workflow.includes("'app/scripts/gateway/responses-upstream.mjs'"))
assert.ok(workflow.includes("'app/scripts/gateway/gemini-inbound.mjs'"))
assert.ok(workflow.includes("node .github/scripts/smoke-protocol-conformance.mjs"))
assert.ok(workflow.includes("'app/scripts/provider-runtime/contract.mjs'"))
assert.ok(workflow.includes("'app/scripts/provider-runtime/antigravity-direct.mjs'"))
assert.ok(workflow.includes('for file in app/scripts/provider-runtime/*.mjs; do node --check "$file"; done'))

console.log("OK provider runtime contract and descriptors")
