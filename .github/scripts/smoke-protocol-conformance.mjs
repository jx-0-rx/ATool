#!/usr/bin/env node
// Phase 5 conformance matrix: native inbound/upstream adapters across OpenAI
// Chat, Anthropic Messages, OpenAI Responses and Google Gemini, plus the
// protocol matrix CLI and Responses/Gemini translation units.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { MODELS, startLab } from "./harness-lab.mjs"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const GATEWAY = path.join(ROOT, "app", "scripts", "opencode-gateway.mjs")
const conformance = await import(pathToFileURL(path.join(ROOT, "app", "scripts", "gateway", "conformance.mjs")).href)
const responsesUpstream = await import(pathToFileURL(path.join(ROOT, "app", "scripts", "gateway", "responses-upstream.mjs")).href)
const geminiInbound = await import(pathToFileURL(path.join(ROOT, "app", "scripts", "gateway", "gemini-inbound.mjs")).href)

// ---- matrix module ----
const matrix = conformance.buildConformanceMatrix()
assert.equal(conformance.validateConformanceMatrix(matrix), true)
assert.equal(matrix.inbound.length, 4)
assert.equal(matrix.upstream.length, 10)
assert.equal(matrix.matrix.length, 40)
assert.ok(matrix.inbound.some((entry) => entry.id === "google-gemini"))
assert.ok(matrix.upstream.some((entry) => entry.id === "responses"))
const delegatedCell = matrix.matrix.find((cell) => cell.inbound === "openai-chat" && cell.upstream === "opencode-acp")
assert.equal(delegatedCell.transport, "delegated-harness")
assert.equal(delegatedCell.harnessOwner, "opencode")
assert.equal(delegatedCell.promptPreserved, false)
assert.equal(delegatedCell.toolsPreserved, false)
const nativeMessages = matrix.matrix.find((cell) => cell.inbound === "anthropic-messages" && cell.upstream === "anthropic-messages")
assert.equal(nativeMessages.transport, "native-passthrough")
const nativeResponsesCell = matrix.matrix.find((cell) => cell.inbound === "openai-responses" && cell.upstream === "responses")
assert.equal(nativeResponsesCell.transport, "native-passthrough")
assert.match(nativeResponsesCell.notes, /native Responses pass-through/)
const nativeGeminiCell = matrix.matrix.find((cell) => cell.inbound === "google-gemini" && cell.upstream === "google-gemini")
assert.equal(nativeGeminiCell.transport, "native-passthrough")
assert.match(nativeGeminiCell.notes, /native Gemini pass-through/)
const textReport = conformance.formatConformanceMatrix(matrix)
assert.match(textReport, /google-gemini/)
assert.match(textReport, /responses: adapter=responses/)
assert.match(textReport, /deleg=delegated harness/)

// ---- Responses upstream builder / response translation units ----
const builtResponses = responsesUpstream.buildResponsesUpstreamRequest(
  {
    id: "responses/resp-lab",
    upstreamId: "resp-lab",
    protocol: "responses",
    baseURL: "http://127.0.0.1:1/v1",
    providerId: "responses",
    headers: {},
    body: {},
  },
  {
    messages: [
      { role: "system", content: "CONF_SYS" },
      {
        role: "user",
        content: [
          { type: "text", text: "hello" },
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
          parameters: { type: "object", properties: { path: { type: "string" } } },
        },
      },
    ],
    tool_choice: { type: "function", function: { name: "read_file" } },
    max_tokens: 123,
    reasoning_effort: "high",
    response_format: { type: "json_schema", json_schema: { name: "answer", schema: { type: "object" } } },
    stream: false,
  },
  "ses_conf",
)
assert.equal(builtResponses.url, "http://127.0.0.1:1/v1/responses")
assert.equal(builtResponses.body.instructions, "CONF_SYS")
assert.equal(builtResponses.body.input.some((item) => item.type === "function_call" && item.call_id === "call_1"), true)
assert.equal(builtResponses.body.input.some((item) => item.type === "function_call_output" && item.call_id === "call_1"), true)
assert.equal(builtResponses.body.tools[0].name, "read_file")
assert.equal(builtResponses.body.tools[0].type, "function")
assert.deepEqual(builtResponses.body.tool_choice, { type: "function", name: "read_file" })
assert.equal(builtResponses.body.max_output_tokens, 123)
assert.equal(builtResponses.body.reasoning.effort, "high")
assert.equal(builtResponses.body.text.format.type, "json_schema")
assert.equal(builtResponses.body.store, false)
const responseCompletion = responsesUpstream.chatCompletionFromResponses(
  {
    id: "resp_1",
    status: "completed",
    output: [
      { type: "reasoning", summary: [{ type: "summary_text", text: "THOUGHT" }] },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "ANSWER" }] },
      { type: "function_call", call_id: "call_9", name: "read_file", arguments: '{"path":"b"}' },
    ],
    usage: {
      input_tokens: 9,
      output_tokens: 4,
      total_tokens: 13,
      input_tokens_details: { cached_tokens: 2 },
      output_tokens_details: { reasoning_tokens: 1 },
    },
  },
  { id: "responses/resp-lab" },
)
assert.equal(responseCompletion.choices[0].message.content, "ANSWER")
assert.equal(responseCompletion.choices[0].message.reasoning_content, "THOUGHT")
assert.equal(responseCompletion.choices[0].message.tool_calls[0].function.name, "read_file")
assert.equal(responseCompletion.choices[0].finish_reason, "tool_calls")
assert.equal(responseCompletion.usage.prompt_tokens_details.cached_tokens, 2)
assert.equal(responseCompletion.usage.completion_tokens_details.reasoning_tokens, 1)

// ---- Gemini inbound conversion units ----
const geminiOpenAI = geminiInbound.buildOpenAIFromGemini(
  {
    systemInstruction: { parts: [{ text: "CONF_SYS" }] },
    contents: [
      {
        role: "user",
        parts: [
          { text: "hello" },
          { inlineData: { mimeType: "image/png", data: "AAAA" } },
        ],
      },
      {
        role: "model",
        parts: [{ functionCall: { name: "read_file", args: { path: "a" } } }],
      },
      {
        role: "user",
        parts: [{ functionResponse: { name: "read_file", response: { content: "file body" } } }],
      },
    ],
    tools: [
      {
        functionDeclarations: [
          { name: "read_file", description: "Read a file", parameters: { type: "object", properties: { path: { type: "string" } } } },
        ],
      },
    ],
    toolConfig: { functionCallingConfig: { mode: "ANY", allowedFunctionNames: ["read_file"] } },
    generationConfig: { maxOutputTokens: 55, temperature: 0.2, thinkingConfig: { thinkingLevel: "high" } },
  },
  { protocol: "responses" },
)
assert.equal(geminiOpenAI.messages[0].role, "system")
assert.equal(geminiOpenAI.messages[1].content[1].type, "image_url")
assert.equal(geminiOpenAI.messages[3].role, "tool")
assert.equal(geminiOpenAI.messages[3].content, '{"content":"file body"}')
assert.equal(geminiOpenAI.tools[0].function.name, "read_file")
assert.deepEqual(geminiOpenAI.tool_choice, { type: "function", function: { name: "read_file" } })
assert.equal(geminiOpenAI.max_tokens, 55)
assert.equal(geminiOpenAI.reasoning_effort, "high")
const geminiAnswer = geminiInbound.geminiResponseFromChat(
  {
    choices: [
      {
        message: {
          role: "assistant",
          reasoning_content: "THOUGHT",
          content: "ANSWER",
          tool_calls: [{ id: "c1", type: "function", function: { name: "read_file", arguments: '{"path":"a"}' } }],
        },
        finish_reason: "tool_calls",
      },
    ],
    usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
  },
  "google/gemini-lab",
)
assert.equal(geminiAnswer.candidates[0].content.parts.some((part) => part.functionCall?.name === "read_file"), true)
assert.equal(geminiAnswer.candidates[0].finishReason, "STOP")
assert.equal(geminiInbound.parseGeminiModelPath("/v1beta/models/lmstudio%2Fomni:streamGenerateContent")?.model, "lmstudio/omni")

// ---- conformance CLI ----
const cliEnv = { ...process.env, ATOOL_OPENCODE_GATEWAY_STATE: path.join(ROOT, ".tmp-conformance-state.json") }
const cliJson = spawnSync(process.execPath, [GATEWAY, "--conformance", "--json"], { cwd: ROOT, env: cliEnv, encoding: "utf8" })
assert.equal(cliJson.status, 0, cliJson.stderr)
const cliReport = JSON.parse(cliJson.stdout)
assert.equal(cliReport.matrix.length, 40)
const cliText = spawnSync(process.execPath, [GATEWAY, "--conformance"], { cwd: ROOT, env: cliEnv, encoding: "utf8" })
assert.equal(cliText.status, 0, cliText.stderr)
assert.match(cliText.stdout, /Conformance matrix/)

// ---- live gateway matrix across the local lab ----
const lab = await startLab()
try {
  const targets = [
    { upstream: "openai-chat", model: MODELS.chat, kind: "chat", expected: "LAB_OK" },
    { upstream: "anthropic-messages", model: MODELS.anthropic, kind: "anthropic", expected: "LAB_OK" },
    { upstream: "google-gemini", model: MODELS.gemini, kind: "gemini", expected: "LAB_OK" },
    { upstream: "responses", model: MODELS.responses, kind: "responses", expected: "RESP_OK" },
  ]
  const geminiText = (body) =>
    (body?.candidates?.[0]?.content?.parts || [])
      .filter((part) => part && part.thought !== true && typeof part.text === "string")
      .map((part) => part.text)
      .join("")
  const geminiParts = (body) => body?.candidates?.[0]?.content?.parts || []
  const sseData = (text) =>
    text
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter((value) => value && value !== "[DONE]")
  const expectText = (inbound, body, expected) => {
    if (inbound === "openai-chat") {
      assert.equal(body.choices?.[0]?.message?.content, expected)
    } else if (inbound === "anthropic-messages") {
      assert.equal(body.content?.map((block) => block.text || "").join(""), expected)
    } else if (inbound === "openai-responses") {
      const text = (body.output || [])
        .flatMap((item) => (item.type === "message" ? item.content || [] : []))
        .map((part) => part.text || "")
        .join("")
      assert.equal(text, expected)
    } else {
      assert.equal(geminiText(body), expected)
    }
  }
  const sendInbound = async (inbound, body, { stream = false, route } = {}) => {
    const headers = inbound === "anthropic-messages" ? { "anthropic-version": "2023-06-01" } : {}
    const suffix = stream
      ? inbound === "google-gemini"
        ? ":streamGenerateContent?alt=sse"
        : ""
      : inbound === "google-gemini"
        ? ":generateContent"
        : ""
    const baseRoute =
      route ||
      {
        "openai-chat": "/v1/chat/completions",
        "anthropic-messages": "/v1/messages",
        "openai-responses": "/v1/responses",
        "google-gemini": `/v1beta/models/${encodeURIComponent(body.model)}${suffix}`,
      }[inbound]
    return lab.request(baseRoute, body, { headers })
  }
  const chatBody = (model, extra = {}) => ({
    model,
    messages: [
      { role: "system", content: "CONF_SYS" },
      { role: "user", content: "hello" },
    ],
    stream: false,
    ...extra,
  })
  const anthropicBody = (model, extra = {}) => ({
    model,
    max_tokens: 64,
    system: "CONF_SYS",
    messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
    stream: false,
    ...extra,
  })
  const responsesBody = (model, extra = {}) => ({
    model,
    instructions: "CONF_SYS",
    input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "hello" }] }],
    stream: false,
    ...extra,
  })
  const geminiBody = (model, extra = {}) => ({
    model,
    systemInstruction: { parts: [{ text: "CONF_SYS" }] },
    contents: [{ role: "user", parts: [{ text: "hello" }] }],
    ...extra,
  })
  const buildBody = { "openai-chat": chatBody, "anthropic-messages": anthropicBody, "openai-responses": responsesBody, "google-gemini": geminiBody }

  // JSON and knowledge of system prompt across all 4 x 4 combinations.
  for (const inbound of ["openai-chat", "anthropic-messages", "openai-responses", "google-gemini"]) {
    for (const target of targets) {
      const body = buildBody[inbound](target.model, inbound === "google-gemini" ? { stream: false } : {})
      const res = await sendInbound(inbound, body)
      assert.equal(res.status, 200, `${inbound} -> ${target.upstream} status`)
      const parsed = await res.json()
      expectText(inbound, parsed, target.expected)
      assert.match(lab.receivedBy(target.kind), /CONF_SYS/, `${inbound} -> ${target.upstream} forwards host system prompt`)
      if (inbound === "google-gemini") {
        assert.equal(geminiParts(parsed).some((part) => part.functionCall), false)
      }
    }
  }

  // Streaming across all 4 x 4 combinations.
  for (const inbound of ["openai-chat", "anthropic-messages", "openai-responses", "google-gemini"]) {
    for (const target of targets) {
      const body = buildBody[inbound](target.model, inbound === "google-gemini" ? { stream: true } : { stream: true })
      const res = await sendInbound(inbound, body, { stream: true })
      assert.equal(res.status, 200, `${inbound} -> ${target.upstream} stream status`)
      const text = await res.text()
      assert.match(text, new RegExp(target.expected), `${inbound} -> ${target.upstream} stream content`)
      if (inbound === "google-gemini") {
        const frames = sseData(text).map((line) => JSON.parse(line))
        assert.ok(frames.some((frame) => frame.candidates?.[0]?.finishReason === "STOP"), "Gemini stream finishes")
      } else if (inbound === "openai-chat") {
        assert.match(text, /data: \[DONE\]/)
      } else if (inbound === "anthropic-messages") {
        assert.match(text, /message_stop/)
      } else {
        assert.match(text, /response\.completed|response\.incomplete/)
      }
    }
  }

  // Tool call translation across all 4 x 4 combinations.
  const toolsChat = [
    {
      type: "function",
      function: {
        name: "read_file",
        description: "Read a file",
        parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      },
    },
  ]
  for (const inbound of ["openai-chat", "anthropic-messages", "openai-responses", "google-gemini"]) {
    for (const target of targets) {
      let body
      if (inbound === "openai-chat") {
        body = chatBody(target.model, {
          messages: [{ role: "user", content: "MODE:tools" }],
          tools: toolsChat,
          tool_choice: "auto",
        })
      } else if (inbound === "anthropic-messages") {
        body = anthropicBody(target.model, {
          messages: [{ role: "user", content: [{ type: "text", text: "MODE:tools" }] }],
          tools: [{ name: "read_file", description: "Read a file", input_schema: toolsChat[0].function.parameters }],
        })
      } else if (inbound === "openai-responses") {
        body = responsesBody(target.model, {
          input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "MODE:tools" }] }],
          tools: [{ type: "function", name: "read_file", description: "Read a file", parameters: toolsChat[0].function.parameters }],
        })
      } else {
        body = geminiBody(target.model, {
          contents: [{ role: "user", parts: [{ text: "MODE:tools" }] }],
          tools: [{ functionDeclarations: [{ name: "read_file", description: "Read a file", parameters: toolsChat[0].function.parameters }] }],
        })
      }
      const res = await sendInbound(inbound, body)
      assert.equal(res.status, 200, `${inbound} -> ${target.upstream} tools status`)
      const parsed = await res.json()
      if (inbound === "openai-chat") {
        const calls = parsed.choices?.[0]?.message?.tool_calls || []
        assert.ok(calls.some((call) => call.function?.name === "read_file"), `${inbound} -> ${target.upstream} tool call`)
      } else if (inbound === "anthropic-messages") {
        assert.ok(parsed.content?.some((block) => block.type === "tool_use" && block.name === "read_file"), `${inbound} -> ${target.upstream} tool_use`)
      } else if (inbound === "openai-responses") {
        assert.ok(parsed.output?.some((item) => item.type === "function_call" && item.name === "read_file"), `${inbound} -> ${target.upstream} function_call`)
      } else {
        assert.ok(geminiParts(parsed).some((part) => part.functionCall?.name === "read_file"), `${inbound} -> ${target.upstream} functionCall`)
      }
      assert.match(lab.receivedBy(target.kind), /read_file/, `${inbound} -> ${target.upstream} forwards host tools`)
    }
  }

  // Tool round-trip request from Gemini inbound (functionResponse -> tool result upstream).
  const geminiToolRes = await sendInbound("google-gemini", geminiBody(MODELS.chat, {
    contents: [
      { role: "user", parts: [{ text: "hello" }] },
      { role: "model", parts: [{ functionCall: { name: "read_file", args: { path: "a" } } }] },
      { role: "user", parts: [{ functionResponse: { name: "read_file", response: { content: "file body" } } }] },
    ],
    tools: [{ functionDeclarations: [{ name: "read_file", parameters: { type: "object", properties: { path: { type: "string" } } } }] }],
  }))
  assert.equal(geminiToolRes.status, 200)
  assert.match(lab.receivedBy("chat"), /file body/, "Gemini functionResponse becomes tool result upstream")

  // Native passthrough preserves protocol-native fields and raw response bodies.
  {
    const beforeAnthropic = lab.receivedBy("anthropic")
    const nativeAnthropicRes = await fetch(`${lab.url}/v1/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${lab.token}`, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model: MODELS.anthropic,
        max_tokens: 64,
        system: [{ type: "text", text: "Native prompt", cache_control: { type: "ephemeral" } }],
        metadata: { user_id: "LAB_NATIVE_ANTHROPIC" },
        thinking: { type: "enabled", budget_tokens: 1024 },
        messages: [{ role: "user", content: [{ type: "text", text: "hello native" }] }],
      }),
    })
    assert.equal(nativeAnthropicRes.status, 200)
    const nativeAnthropic = await nativeAnthropicRes.json()
    assert.equal(nativeAnthropic.nativePassthrough, "yes", "native Anthropic response fields survive")
    const nativeAnthropicRaw = lab.receivedBy("anthropic").slice(beforeAnthropic.length)
    const nativeAnthropicRequest = JSON.parse(nativeAnthropicRaw.trim().split(/\r?\n/).at(-1))
    assert.equal(nativeAnthropicRequest.model, "claude-lab")
    assert.equal(nativeAnthropicRequest.metadata.user_id, "LAB_NATIVE_ANTHROPIC")
    assert.deepEqual(nativeAnthropicRequest.thinking, { type: "enabled", budget_tokens: 1024 })
    assert.equal(nativeAnthropicRequest.system[0].cache_control.type, "ephemeral")

    const beforeResponses = lab.receivedBy("responses")
    const nativeResponsesRes = await fetch(`${lab.url}/v1/responses`, {
      method: "POST",
      headers: { Authorization: `Bearer ${lab.token}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: MODELS.responses,
        instructions: "Native Responses prompt",
        input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "hello native responses" }] }],
        metadata: { lab: "LAB_NATIVE_RESPONSES" },
        include: ["reasoning.encrypted_content"],
        previous_response_id: "resp_prev_native",
        store: true,
        stream: false,
      }),
    })
    assert.equal(nativeResponsesRes.status, 200)
    const nativeResponsesBody = await nativeResponsesRes.json()
    assert.equal(nativeResponsesBody.nativePassthrough, "yes")
    assert.equal(nativeResponsesBody.id, "resp_lab", "raw Responses answer is not regenerated")
    const nativeResponsesRequest = JSON.parse(
      lab.receivedBy("responses").slice(beforeResponses.length).trim().split(/\r?\n/).at(-1),
    )
    assert.equal(nativeResponsesRequest.model, "resp-lab")
    assert.equal(nativeResponsesRequest.previous_response_id, "resp_prev_native")
    assert.equal(nativeResponsesRequest.store, true)
    assert.deepEqual(nativeResponsesRequest.include, ["reasoning.encrypted_content"])
    assert.equal(nativeResponsesRequest.metadata.lab, "LAB_NATIVE_RESPONSES")

    const nativeResponsesStream = await fetch(`${lab.url}/v1/responses`, {
      method: "POST",
      headers: { Authorization: `Bearer ${lab.token}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: MODELS.responses,
        input: "LAB_NATIVE_RESPONSES stream",
        metadata: { lab: "LAB_NATIVE_RESPONSES" },
        stream: true,
      }),
    })
    assert.equal(nativeResponsesStream.status, 200)
    const nativeResponsesStreamText = await nativeResponsesStream.text()
    assert.match(nativeResponsesStreamText, /"nativePassthrough":"yes"/)
    assert.match(nativeResponsesStreamText, /"id":"resp_lab"/)
    assert.match(nativeResponsesStreamText, /event: response\.completed/)

    // If a native Responses request is rejected (400), ATool retries via translation.
    const responsesRejectBefore = lab.receivedBy("responses").split(/\r?\n/).filter(Boolean).length
    const nativeResponsesFallback = await fetch(`${lab.url}/v1/responses`, {
      method: "POST",
      headers: { Authorization: `Bearer ${lab.token}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: MODELS.responses,
        instructions: "Fallback prompt",
        input: "hello fallback",
        metadata: { lab: "LAB_NATIVE_RESPONSES_REJECT" },
      }),
    })
    assert.equal(nativeResponsesFallback.status, 200)
    assert.match(JSON.stringify(await nativeResponsesFallback.json()), /RESP_OK/)
    const responsesRejectLines = lab.receivedBy("responses").split(/\r?\n/).filter(Boolean).slice(responsesRejectBefore)
    assert.equal(responsesRejectLines.length, 2, "native rejected request is retried through translation")
    assert.match(responsesRejectLines[0], /LAB_NATIVE_RESPONSES_REJECT/)
    assert.doesNotMatch(responsesRejectLines[1], /LAB_NATIVE_RESPONSES_REJECT/)

    // Truncated native Responses stream ends with a response.failed error frame.
    const nativeResponsesTruncated = await fetch(`${lab.url}/v1/responses`, {
      method: "POST",
      headers: { Authorization: `Bearer ${lab.token}`, "content-type": "application/json" },
      body: JSON.stringify({ model: MODELS.responses, input: "MODE:truncated native", stream: true }),
    })
    assert.equal(nativeResponsesTruncated.status, 200)
    const nativeResponsesTruncatedText = await nativeResponsesTruncated.text()
    assert.match(nativeResponsesTruncatedText, /RESP_PARTIAL/)
    assert.match(nativeResponsesTruncatedText, /response\.failed/)
    assert.match(nativeResponsesTruncatedText, /closed the connection/)

    const beforeGemini = lab.receivedBy("gemini")
    const nativeGeminiRes = await fetch(
      `${lab.url}/v1beta/models/${encodeURIComponent(MODELS.gemini)}:generateContent`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${lab.token}`, "content-type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: "Native Gemini prompt" }] },
          contents: [{ role: "user", parts: [{ text: "hello native gemini LAB_NATIVE_GEMINI" }] }],
          safetySettings: [{ category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" }],
          cachedContent: "cachedContents/native",
          labels: { lab: "native" },
          generationConfig: { temperature: 0.1, topK: 7, seed: 42 },
        }),
      },
    )
    assert.equal(nativeGeminiRes.status, 200)
    const nativeGeminiBody = await nativeGeminiRes.json()
    assert.equal(nativeGeminiBody.nativePassthrough, "yes")
    const nativeGeminiRequest = JSON.parse(lab.receivedBy("gemini").slice(beforeGemini.length).trim().split(/\r?\n/).at(-1))
    assert.equal(nativeGeminiRequest.cachedContent, "cachedContents/native")
    assert.equal(nativeGeminiRequest.generationConfig.seed, 42)
    assert.equal(nativeGeminiRequest.generationConfig.topK, 7)
    assert.deepEqual(nativeGeminiRequest.safetySettings, [
      { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" },
    ])
    assert.equal(nativeGeminiRequest.model, undefined, "native Gemini request uses the model path, not a body model field")

    const nativeGeminiStream = await fetch(
      `${lab.url}/v1beta/models/${encodeURIComponent(MODELS.gemini)}:streamGenerateContent?alt=sse`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${lab.token}`, "content-type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: "LAB_NATIVE_GEMINI stream" }] }],
          generationConfig: { seed: 7 },
        }),
      },
    )
    assert.equal(nativeGeminiStream.status, 200)
    const nativeGeminiStreamText = await nativeGeminiStream.text()
    assert.match(nativeGeminiStreamText, /"nativePassthrough":"yes"/)
    assert.match(nativeGeminiStreamText, /"finishReason":"STOP"/)

    // Native Gemini 400 falls back to the translated Chat route.
    const geminiRejectBefore = lab.receivedBy("gemini").split(/\r?\n/).filter(Boolean).length
    const nativeGeminiFallback = await fetch(
      `${lab.url}/v1beta/models/${encodeURIComponent(MODELS.gemini)}:generateContent`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${lab.token}`, "content-type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: "LAB_NATIVE_GEMINI_REJECT fallback" }] }],
          safetySettings: [{ category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" }],
        }),
      },
    )
    assert.equal(nativeGeminiFallback.status, 200)
    assert.equal(geminiText(await nativeGeminiFallback.json()), "LAB_OK")
    const geminiRejectLines = lab.receivedBy("gemini").split(/\r?\n/).filter(Boolean).slice(geminiRejectBefore)
    assert.equal(geminiRejectLines.length, 2, "native Gemini rejected request is retried through translation")
    assert.match(geminiRejectLines[0], /safetySettings/)
    assert.doesNotMatch(geminiRejectLines[1], /safetySettings/)

    const nativeGeminiTruncated = await fetch(
      `${lab.url}/v1beta/models/${encodeURIComponent(MODELS.gemini)}:streamGenerateContent?alt=sse`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${lab.token}`, "content-type": "application/json" },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "MODE:truncated" }] }] }),
      },
    )
    assert.equal(nativeGeminiTruncated.status, 200)
    const nativeGeminiTruncatedText = await nativeGeminiTruncated.text()
    assert.match(nativeGeminiTruncatedText, /LAB_OK/)
    assert.match(nativeGeminiTruncatedText, /UNAVAILABLE/)
  }

  // Responses upstream error/truncation are visible, and Gemini endpoint errors are typed.
  const responsesError = await lab.request("/v1/chat/completions", {
    model: MODELS.responses,
    messages: [{ role: "user", content: "MODE:error" }],
    stream: false,
  })
  assert.equal(responsesError.status, 429)
  const responsesErrorBody = await responsesError.json()
  assert.match(responsesErrorBody.error.message, /lab rate limit/)
  const responsesTruncated = await lab.request("/v1/chat/completions", {
    model: MODELS.responses,
    messages: [{ role: "user", content: "MODE:truncated" }],
    stream: true,
  })
  assert.equal(responsesTruncated.status, 200)
  const truncatedText = await responsesTruncated.text()
  assert.match(truncatedText, /upstream_error/, "truncated Responses stream ends with an error frame")
  const geminiUnknown = await fetch(`${lab.url}/v1beta/models/no%2Fsuch%3AgenerateContent`.replace("%3A", ":"), {
    method: "POST",
    headers: { Authorization: `Bearer ${lab.token}`, "content-type": "application/json" },
    body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "hi" }] }] }),
  })
  assert.equal(geminiUnknown.status, 404)
  const geminiUnknownBody = await geminiUnknown.json()
  assert.equal(geminiUnknownBody.error.code, 404)
  assert.equal(geminiUnknownBody.error.status, "NOT_FOUND")
  const geminiUnauthorized = await fetch(`${lab.url}/v1beta/models/${encodeURIComponent(MODELS.chat)}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "hi" }] }] }),
  })
  assert.equal(geminiUnauthorized.status, 401)
  const geminiKeyHeader = await fetch(`${lab.url}/v1beta/models`, { headers: { "x-goog-api-key": lab.token } })
  assert.equal(geminiKeyHeader.status, 200)
  const geminiList = await geminiKeyHeader.json()
  assert.ok(Array.isArray(geminiList.models))
  assert.ok(geminiList.models.some((model) => model.name === "models/lmstudio/omni"))
  assert.ok(geminiList.models.find((model) => model.name === "models/lmstudio/omni").supportedGenerationMethods.includes("streamGenerateContent"))
  const geminiKeyQuery = await fetch(`${lab.url}/v1beta/models?key=${encodeURIComponent(lab.token)}`)
  assert.equal(geminiKeyQuery.status, 200)

  // Gemini Responses passthrough sanitizes recursive `$defs` / `$ref` loops cleanly while leaving OpenAI untouched.
  const cyclicSchema = {
    type: "object",
    $defs: {
      __schema0: {
        anyOf: [
          { type: "string" },
          { type: "object", additionalProperties: { $ref: "#/$defs/__schema0" } },
        ],
      },
    },
    properties: { payload: { $ref: "#/$defs/__schema0" } },
    required: ["payload"],
  }
  const sanitized = responsesUpstream.sanitizeGeminiToolSchema(cyclicSchema)
  assert.equal(sanitized.$defs, undefined, "Gemini schema removes $defs")
  assert.ok(!JSON.stringify(sanitized).includes('"$ref"'), "Gemini schema breaks recursive $ref loops")
  const geminiPassthroughReq = responsesUpstream.buildNativeResponsesRequest(
    { id: "opencode-go/gemini-4-argon", upstreamId: "gemini-4-argon", baseURL: "https://example.invalid/v1", headers: {} },
    { model: "opencode-go/gemini-4-argon", input: "hi", tools: [{ type: "function", name: "t", parameters: cyclicSchema }] },
    "ses_1",
  )
  assert.ok(!JSON.stringify(geminiPassthroughReq.body.tools).includes('"$ref"'), "native Responses passthrough sanitizes Gemini tools")
  const openaiPassthroughReq = responsesUpstream.buildNativeResponsesRequest(
    { id: "openai/gpt-6-luna", upstreamId: "gpt-6-luna", baseURL: "https://example.invalid/v1", headers: {} },
    { model: "openai/gpt-6-luna", input: "hi", tools: [{ type: "function", name: "t", parameters: cyclicSchema }] },
    "ses_1",
  )
  assert.ok(JSON.stringify(openaiPassthroughReq.body.tools).includes('"$ref"'), "native Responses passthrough preserves non-Gemini tool schemas")
} finally {
  await lab.stop()
}

console.log("OK protocol conformance")
