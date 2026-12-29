// Checks that every route accepts the full input and output formats of the app that
// uses it, whatever backend answers. Nothing may disappear without the model or the
// user being told. Runs in the isolated lab; needs Node.js 24 (TypeScript imports).
import assert from "node:assert/strict"
import { MODELS, sseEvents, startLab } from "./harness-lab.mjs"

const src = (relative) => new URL(`../../${relative}`, import.meta.url).href
const { GatewayContextBridge } = await import(src("app/src/gateway-bridge.ts"))
const { buildPromptBlocks } = await import(src("app/src/bridge.ts"))
const { v3CallOptionsToOpenAIBody } = await import(src("app/src/inprocess-chat-model.ts"))
const { buildChatGptRequest } = await import(src("app/scripts/chatgpt-plan.mjs"))
const { buildGeminiRequest, buildAnthropicRequest } = await import(src("app/scripts/opencode-gateway-adapters.mjs"))
const parts = await import(src("app/scripts/content-parts.mjs"))

const lab = await startLab()
const pending = []
const test = (name, run) => pending.push({ name, run })
const base64 = (text) => Buffer.from(text).toString("base64")
const session = () => ({ "x-opencode-session": `ses_${Math.random().toString(36).slice(2)}` })
const dataUrl = (mime, data) => `data:${mime};base64,${data}`

const FILES = {
  image: { mime: "image/png", data: base64("LAB_IMAGE_BYTES_1"), note: /image \(image\/png\).*does not accept images/ },
  pdf: { mime: "application/pdf", data: base64("%PDF-LAB_BYTES_12"), name: "report.pdf", note: /report\.pdf.*does not accept PDF files/ },
  audio: { mime: "audio/wav", data: base64("LAB_AUDIO_BYTES_1"), note: /audio \(audio\/wav\).*does not accept audio/ },
  text: { mime: "text/plain", text: "LAB_TEXT_DOCUMENT", name: "notes.txt" },
  link: { url: "https://lab.test/remote.png" },
}
const textUrl = dataUrl("text/plain", base64(FILES.text.text))
const SHAPES = {
  chat: {
    image: { type: "image_url", image_url: { url: dataUrl("image/png", FILES.image.data) } },
    pdf: { type: "file", file: { filename: "report.pdf", file_data: dataUrl("application/pdf", FILES.pdf.data) } },
    audio: { type: "input_audio", input_audio: { data: FILES.audio.data, format: "wav" } },
    text: { type: "file", file: { filename: "notes.txt", file_data: textUrl } },
    link: { type: "image_url", image_url: { url: FILES.link.url } },
  },
  messages: {
    image: { type: "image", source: { type: "base64", media_type: "image/png", data: FILES.image.data } },
    pdf: { type: "document", title: "report.pdf", source: { type: "base64", media_type: "application/pdf", data: FILES.pdf.data } },
    text: { type: "document", title: "notes.txt", source: { type: "text", media_type: "text/plain", data: FILES.text.text } },
    link: { type: "image", source: { type: "url", url: FILES.link.url } },
  },
  responses: {
    image: { type: "input_image", image_url: dataUrl("image/png", FILES.image.data) },
    pdf: { type: "input_file", filename: "report.pdf", file_data: dataUrl("application/pdf", FILES.pdf.data) },
    audio: { type: "input_audio", input_audio: { data: FILES.audio.data, format: "wav" } },
    text: { type: "input_file", filename: "notes.txt", file_data: textUrl },
    link: { type: "input_image", image_url: FILES.link.url },
  },
}
const PATHS = { chat: "/v1/chat/completions", messages: "/v1/messages", responses: "/v1/responses" }
const REQUESTS = {
  chat: {
    user: (part) => ({ messages: [{ role: "user", content: [{ type: "text", text: "hi" }, part] }] }),
    tool: (part) => ({ messages: [{ role: "user", content: "go" }, { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "read_file", arguments: "{}" } }] }, { role: "tool", tool_call_id: "c1", content: [{ type: "text", text: "out" }, part] }] }),
  },
  messages: {
    user: (part) => ({ max_tokens: 9, messages: [{ role: "user", content: [{ type: "text", text: "hi" }, part] }] }),
    tool: (part) => ({ max_tokens: 9, messages: [{ role: "user", content: "go" }, { role: "assistant", content: [{ type: "tool_use", id: "c1", name: "read_file", input: {} }] }, { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: [{ type: "text", text: "out" }, part] }] }] }),
  },
  responses: {
    user: (part) => ({ input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "hi" }, part] }] }),
    tool: (part) => ({ input: [{ type: "message", role: "user", content: "go" }, { type: "function_call", call_id: "c1", name: "read_file", arguments: "{}" }, { type: "function_call_output", call_id: "c1", output: [{ type: "input_text", text: "out" }, part] }] }),
  },
}
// What each backend takes in its own format; the rest must arrive as a note.
const ACCEPTS = {
  chat: ["image", "pdf", "audio"],
  chatImages: ["image"],
  chatText: [],
  anthropic: ["image", "pdf"],
  gemini: ["image", "pdf", "audio"],
  responses: ["image", "pdf"],
  opencode: ["image", "pdf"],
  codex: ["image"],
  antigravity: ["image", "pdf", "audio"],
}

/** The messages OpenCode ends up with, after ATool's plugin converts the request. */
function throughPlugin(input) {
  const bridge = new GatewayContextBridge()
  bridge.set(input)
  const event = { sessionID: input.sessionID, system: [], messages: [], tools: {}, options: {} }
  bridge.applyContext(event)
  return event
}

function strings(value, out = []) {
  if (typeof value === "string") out.push(value)
  else if (value && typeof value === "object") for (const item of Object.values(value)) strings(item, out)
  return out
}

/** Every string the backend received, so escaped JSON does not count as a real attachment. */
function deliveredTo(backend) {
  if (backend === "opencode") return strings(throughPlugin(lab.contexts.at(-1)).messages)
  return lab.receivedBy(backend).split("\n").filter(Boolean).flatMap((line) => strings(JSON.parse(line)))
}

test("attachments reach every backend in its own format or as a visible note", async () => {
  const problems = []
  for (const [route, shapes] of Object.entries(SHAPES)) {
    for (const [place, make] of Object.entries(REQUESTS[route])) {
      for (const [backend, model] of Object.entries(MODELS)) {
        for (const [kind, part] of Object.entries(shapes)) {
          lab.clearReceived()
          const response = await lab.request(PATHS[route], { model, ...make(part) }, { headers: session() })
          const where = `${route}/${place} -> ${backend} ${kind}`
          const answer = await response.text()
          if (!response.ok) {
            problems.push(`${where}: HTTP ${response.status} ${answer.slice(0, 120)}`)
            continue
          }
          const received = deliveredTo(backend)
          const file = FILES[kind]
          const native = file.data && received.some((text) => text === file.data || text === dataUrl(file.mime, file.data))
          const noted = file.note && received.some((text) => file.note.test(text))
          // Compatible providers get Chat Completions requests as the caller wrote them.
          const verbatim = route === "chat" && backend.startsWith("chat")
          // Matching native protocols forward the request untouched (data URLs keep text files encoded).
          const nativeProtocol = (route === "responses" && backend === "responses") || (route === "messages" && backend === "anthropic")
          if (kind === "text") {
            if (
              !received.some(
                (text) => text.includes(FILES.text.text) || (nativeProtocol && text.includes(textUrl)),
              )
            ) {
              problems.push(`${where}: text lost`)
            }
          } else if (kind === "link") {
            if (!received.some((text) => text.includes(FILES.link.url))) problems.push(`${where}: link lost`)
          } else if (nativeProtocol || verbatim || ACCEPTS[backend].includes(kind) || (backend === "opencode" && route === "chat")) {
            if (!native) problems.push(`${where}: not delivered`)
          } else if (!noted) problems.push(`${where}: lost without a note`)
        }
      }
    }
  }
  assert.deepEqual(problems, [])
})

test("system text, sampling, limits and JSON answers survive the conversion", async () => {
  const schema = { type: "object", properties: { city: { type: "string" } }, required: ["city"] }
  const last = (backend) => JSON.parse(lab.receivedBy(backend).split("\n").at(-1))
  const requests = {
    messages: { system: [{ type: "text", text: "LAB_SYSTEM" }], max_tokens: 77, temperature: 0.3, top_p: 0.8, stop_sequences: ["END"], output_config: { effort: "high", format: { type: "json_schema", schema } }, messages: [{ role: "user", content: "hi" }] },
    responses: { instructions: "LAB_SYSTEM", max_output_tokens: 77, temperature: 0.3, top_p: 0.8, reasoning: { effort: "high" }, text: { format: { type: "json_schema", name: "place", strict: true, schema } }, input: "hi" },
  }
  for (const [route, body] of Object.entries(requests)) {
    lab.clearReceived()
    await (await lab.request(PATHS[route], { model: MODELS.chat, ...body })).text()
    const chat = last("chat")
    assert.equal(chat.messages[0].content, "LAB_SYSTEM")
    assert.equal(chat.max_tokens, 77)
    assert.equal(chat.temperature, 0.3)
    assert.equal(chat.top_p, 0.8)
    assert.equal(chat.reasoning_effort, "high")
    assert.equal(chat.response_format.type, "json_schema")
    assert.deepEqual(chat.response_format.json_schema.schema, schema)
    if (route === "messages") assert.deepEqual(chat.stop, ["END"])

    await (await lab.request(PATHS[route], { model: MODELS.gemini, ...body })).text()
    const gemini = last("gemini")
    assert.equal(gemini.generationConfig.responseMimeType, "application/json")
    assert.equal(gemini.generationConfig.responseSchema.properties.city.type, "string")
    assert.equal(gemini.generationConfig.maxOutputTokens, 77)

    lab.clearReceived()
    await (await lab.request(PATHS[route], { model: MODELS.codex, ...body }, { headers: session() })).text()
    const codex = lab.receivedBy("codex").split("\n").map((line) => JSON.parse(line))
    assert.deepEqual(codex.find((line) => line.method === "turn/start").params.outputSchema, schema)
    assert.equal(codex.find((line) => line.method === "turn/start").params.effort, "high")
    assert.equal(codex.find((line) => line.method === "thread/start").params.baseInstructions, "LAB_SYSTEM")
  }
})

test("providers that speak Messages receive the request of Claude Code unchanged", async () => {
  lab.clearReceived()
  const body = {
    model: MODELS.anthropic,
    max_tokens: 50,
    stream: true,
    thinking: { type: "enabled", budget_tokens: 1024 },
    system: [{ type: "text", text: "S", cache_control: { type: "ephemeral" } }],
    messages: [
      { role: "user", content: "a" },
      { role: "assistant", content: [{ type: "thinking", thinking: "own", signature: "REAL" }, { type: "thinking", thinking: "other", signature: "atool:reasoning_content:x/y" }, { type: "text", text: "b" }] },
      { role: "user", content: [{ type: "text", text: "c", cache_control: { type: "ephemeral" } }] },
    ],
  }
  const events = sseEvents(await (await lab.request("/v1/messages", body)).text())
  const sent = JSON.parse(lab.receivedBy("anthropic"))
  assert.equal(sent.model, "claude-lab")
  assert.deepEqual(sent.system, body.system)
  assert.deepEqual(sent.thinking, body.thinking)
  assert.deepEqual(sent.messages[2], body.messages[2])
  assert.deepEqual(sent.messages[1].content.map((block) => block.signature ?? block.text), ["REAL", "b"], "only valid thinking may be sent back")
  assert.ok(events.some((event) => event.delta?.signature === "LAB_SIGNATURE"))
})

test("thinking, stop reasons and cached usage reach every client", async () => {
  for (const backend of ["chat", "anthropic", "gemini", "opencode", "codex", "antigravity"]) {
    for (const stream of [true, false]) {
      const label = `${backend} stream=${stream}`
      const claude = await (await lab.request("/v1/messages", { model: MODELS[backend], max_tokens: 50, stream, thinking: { type: "enabled", budget_tokens: 1024 }, messages: [{ role: "user", content: "hi" }] }, { headers: session() })).text()
      assert.match(claude, /LAB_THOUGHT/, label)
      const codex = await (await lab.request("/v1/responses", { model: MODELS[backend], stream, reasoning: { summary: "auto" }, input: "hi" }, { headers: session() })).text()
      assert.match(codex, /"summary_text"/, label)
      assert.match(codex, /LAB_THOUGHT/, label)
      const usage = stream ? sseEvents(codex).at(-1).response.usage : JSON.parse(codex).usage
      assert.deepEqual([usage.input_tokens, usage.input_tokens_details.cached_tokens, usage.output_tokens], [11, 3, 5], label)
      if (!stream) assert.equal(JSON.parse(claude).usage.cache_read_input_tokens, 3, label)
      const plain = await (await lab.request("/v1/messages", { model: MODELS[backend], max_tokens: 50, stream, messages: [{ role: "user", content: "hi" }] }, { headers: session() })).text()
      if (backend !== "anthropic") assert.doesNotMatch(plain, /LAB_THOUGHT/, `${label}: thinking nobody asked for`)
    }
  }
  for (const backend of ["chat", "anthropic", "gemini"]) {
    for (const stream of [true, false]) {
      for (const [mode, claudeReason, openaiReason] of [["length", "max_tokens", "max_output_tokens"], ["filter", "refusal", "content_filter"]]) {
        const label = `${backend} ${mode} stream=${stream}`
        const claude = await (await lab.request("/v1/messages", { model: MODELS[backend], max_tokens: 5, stream, messages: [{ role: "user", content: `MODE:${mode}` }] })).text()
        const reason = stream ? sseEvents(claude).find((event) => event.type === "message_delta").delta.stop_reason : JSON.parse(claude).stop_reason
        assert.equal(reason, claudeReason, label)
        const request = { model: MODELS[backend], stream, input: `MODE:${mode}` }
        const answer = await (await lab.request("/v1/responses", request)).text()
        const response = stream ? sseEvents(answer).at(-1).response : JSON.parse(answer)
        assert.equal(response.status, "incomplete", label)
        assert.equal(response.incomplete_details.reason, openaiReason, label)
        if (mode === "length") {
          // Codex repeats incomplete answers, so it gets the text with a note.
          const forCodex = await (await lab.request("/v1/responses", request, { headers: { originator: "codex_cli_rs" } })).text()
          assert.match(forCodex, /"status":"completed"/, label)
          assert.match(forCodex, /reached its output limit/, label)
        }
      }
    }
  }
})

test("event order is valid for Claude Code and Codex, with parallel tool calls", async () => {
  const tools = [{ name: "read_file", input_schema: { type: "object", properties: { path: { type: "string" } } } }]
  for (const backend of ["chat", "gemini", "codex"]) {
    const request = { model: MODELS[backend], max_tokens: 50, stream: true, thinking: { type: "enabled", budget_tokens: 1024 }, tools, messages: [{ role: "user", content: "MODE:tools" }] }
    const events = sseEvents(await (await lab.request("/v1/messages", request, { headers: session() })).text())
    const open = new Set()
    const inputs = new Map()
    let next = 0
    for (const event of events) {
      if (event.type === "content_block_start") {
        assert.equal(event.index, next++, `${backend}: blocks must be numbered in order`)
        open.add(event.index)
        if (event.content_block.type === "tool_use") inputs.set(event.index, "")
      } else if (event.type === "content_block_delta") {
        assert.ok(open.has(event.index), `${backend}: delta outside its block`)
        if (event.delta.type === "input_json_delta") inputs.set(event.index, inputs.get(event.index) + event.delta.partial_json)
      } else if (event.type === "content_block_stop") assert.ok(open.delete(event.index), `${backend}: closed twice`)
    }
    assert.equal(open.size, 0, `${backend}: blocks left open`)
    assert.equal(inputs.size, backend === "gemini" ? 1 : 2, backend)
    for (const input of inputs.values()) assert.ok(JSON.parse(input).path, backend)
    assert.equal(events.at(-1).type, "message_stop")
    assert.equal(events.at(-2).delta.stop_reason, "tool_use")

    const codex = sseEvents(await (await lab.request("/v1/responses", { model: MODELS[backend], stream: true, reasoning: { summary: "auto" }, tools: tools.map((tool) => ({ type: "function", name: tool.name, parameters: tool.input_schema })), input: "MODE:tools" }, { headers: session() })).text())
    const final = codex.at(-1).response
    const added = codex.filter((event) => event.type === "response.output_item.added")
    const done = codex.filter((event) => event.type === "response.output_item.done")
    assert.deepEqual(added.map((event) => event.output_index), final.output.map((_, index) => index), backend)
    assert.deepEqual(done.map((event) => event.item), final.output, backend)
    assert.equal(final.output.filter((item) => item.type === "function_call").length, inputs.size, backend)
  }
})

test("Codex loads the tools of its connected apps only when the model asks", async () => {
  const search = { type: "tool_search", execution: "client", description: "Finds tools", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } }
  const input = [{ type: "message", role: "user", content: [{ type: "input_text", text: "MODE:search" }] }]
  const events = sseEvents(await (await lab.request("/v1/responses", { model: MODELS.chat, stream: true, tools: [search], input })).text())
  const call = events.at(-1).response.output.at(-1)
  assert.equal(call.type, "tool_search_call")
  assert.equal(call.execution, "client")
  assert.deepEqual(call.arguments, { query: "pictures" })
  assert.deepEqual(events.filter((event) => event.type === "response.output_item.done").at(-1).item, call)

  const picture = { type: "function", name: "draw", description: "Draws", parameters: { type: "object", properties: {} } }
  const found = { type: "tool_search_output", call_id: call.call_id, execution: "client", tools: [{ type: "namespace", name: "mcp__studio", tools: [picture] }] }
  lab.clearReceived()
  await (await lab.request("/v1/responses", { model: MODELS.chat, stream: true, tools: [search], input: [...input, call, found, { role: "user", content: "MODE:ok" }] })).text()
  const sent = JSON.parse(lab.receivedBy("chat"))
  assert.deepEqual(sent.tools.map((tool) => tool.function.name), ["tool_search", "draw"])
  assert.equal(sent.messages[1].tool_calls[0].function.name, "tool_search")
  assert.equal(sent.messages[1].tool_calls[0].function.arguments, '{"query":"pictures"}')
  assert.deepEqual(sent.messages[2], { role: "tool", tool_call_id: call.call_id, content: "You can call these tools now: draw" })
})

test("tool errors, forced tools and single calls are passed on", async () => {
  const failed = {
    max_tokens: 50,
    tools: [{ name: "read_file", input_schema: { type: "object", properties: {} } }],
    tool_choice: { type: "any", disable_parallel_tool_use: true },
    messages: [
      { role: "user", content: "go" },
      { role: "assistant", content: [{ type: "tool_use", id: "functions.read:0", name: "read_file", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "functions.read:0", is_error: true, content: "no such file" }] },
    ],
  }
  lab.clearReceived()
  await (await lab.request("/v1/messages", { model: MODELS.chat, ...failed })).text()
  const chat = JSON.parse(lab.receivedBy("chat"))
  assert.equal(chat.parallel_tool_calls, false)
  assert.equal(chat.tool_choice, "required")
  assert.deepEqual(chat.messages.at(-1), { role: "tool", tool_call_id: "functions.read:0", content: "Error: no such file" })
  await (await lab.request("/v1/messages", { model: MODELS.gemini, ...failed })).text()
  assert.deepEqual(JSON.parse(lab.receivedBy("gemini")).contents.at(-1).parts[0].functionResponse, { name: "read_file", response: { error: "no such file" } })
  await (await lab.request("/v1/messages", { model: MODELS.opencode, ...failed })).text()
  assert.deepEqual(throughPlugin(lab.contexts.at(-1)).messages.at(-1).content[0].result, { type: "error", value: "no such file" })

  const anthropic = buildAnthropicRequest({ upstreamId: "claude-x", baseURL: "http://x" }, chat).body
  assert.deepEqual(anthropic.tool_choice, { type: "any", disable_parallel_tool_use: true })
  assert.match(anthropic.messages[1].content[0].id, /^[\w-]+$/, "Anthropic rejects other characters in call IDs")
  assert.equal(anthropic.messages[1].content[0].id, anthropic.messages[2].content[0].tool_use_id)
})

test("a paused Codex thread takes tool results, errors and extra user text", async () => {
  const headers = session()
  const first = JSON.parse(await (await lab.request("/v1/messages", { model: MODELS.codex, max_tokens: 50, messages: [{ role: "user", content: "MODE:tools" }] }, { headers })).text())
  const calls = first.content.filter((block) => block.type === "tool_use")
  assert.equal(calls.length, 2)
  lab.clearReceived()
  const second = await (await lab.request("/v1/messages", {
    model: MODELS.codex,
    max_tokens: 50,
    messages: [
      { role: "user", content: "MODE:tools" },
      { role: "assistant", content: first.content },
      { role: "user", content: [
        { type: "tool_result", tool_use_id: calls[0].id, is_error: true, content: "broken" },
        { type: "tool_result", tool_use_id: calls[1].id, content: [SHAPES.messages.image] },
        { type: "text", text: "EXTRA_USER_TEXT" },
      ] },
    ],
  }, { headers })).text()
  assert.match(second, /LAB_TOOLS_DONE/, "the same thread must continue")
  const results = lab.receivedBy("codex").split("\n").map((line) => JSON.parse(line).result).filter(Boolean)
  assert.equal(results[0].success, false)
  assert.ok(results[1].contentItems.some((item) => item.type === "inputImage"))
  assert.ok(results[1].contentItems.some((item) => item.text === "EXTRA_USER_TEXT"))
})

test("Codex models can use tools whose names Codex reserves", async () => {
  for (const [name, stream] of [["mcp__files__read", false], ["mcp__files__read", true], ["exec_command", true]]) {
    const tools = [{ name, input_schema: { type: "object", properties: {} } }]
    const response = await lab.request("/v1/messages", { model: MODELS.codex, max_tokens: 50, stream, tools, messages: [{ role: "user", content: "MODE:tools" }] }, { headers: session() })
    const names = [...(await response.text()).matchAll(/"name":"([^"]+)"/g)].map((match) => match[1])
    assert.deepEqual(names, [name, name])
  }
})

test("reasoning goes back only to the model that wrote it", async () => {
  const ask = async (model, messages) => {
    lab.clearReceived()
    return (await lab.request("/v1/messages", { model, max_tokens: 50, thinking: { type: "enabled", budget_tokens: 1024 }, messages })).json()
  }
  const first = await ask(MODELS.chat, [{ role: "user", content: "hi" }])
  const history = [{ role: "user", content: "hi" }, { role: "assistant", content: first.content }, { role: "user", content: "more" }]
  await ask(MODELS.chat, history)
  assert.equal(JSON.parse(lab.receivedBy("chat")).messages[1].reasoning_content, "LAB_THOUGHT")
  await ask(MODELS.chatImages, history)
  assert.equal(JSON.parse(lab.receivedBy("chat")).messages[1].reasoning_content, undefined)

  const response = await (await lab.request("/v1/responses", { model: MODELS.chat, reasoning: { summary: "auto" }, input: "hi" })).json()
  lab.clearReceived()
  await (await lab.request("/v1/responses", { model: MODELS.chat, input: [{ role: "user", content: "hi" }, ...response.output, { role: "user", content: "more" }] })).text()
  assert.equal(JSON.parse(lab.receivedBy("chat")).messages[1].reasoning_content, "LAB_THOUGHT")
  const missing = await lab.request("/v1/responses", { model: MODELS.chat, previous_response_id: "resp_1", input: "hi" })
  assert.equal(missing.status, 400, "a forgotten history must be reported")
})

test("Gemini gets schemas it accepts, thought signatures and generated images", async () => {
  const schema = {
    $defs: { node: { type: "object", properties: { next: { $ref: "#/$defs/node" }, size: { type: "integer", enum: [1, 2] } } } },
    type: "object",
    additionalProperties: false,
    properties: {
      node: { $ref: "#/$defs/node" },
      mode: { const: "fast" },
      value: { type: ["string", "number", "null"] },
      either: { oneOf: [{ type: "string", format: "uri" }, { type: "null" }] },
      list: { type: "array" },
      count: { type: "integer", exclusiveMinimum: 0 },
      merged: { allOf: [{ type: "object", properties: { a: { type: "string" } } }, { properties: { b: { type: "string" } }, required: ["b"] }] },
    },
    required: ["node", "ghost"],
    patternProperties: { "^x": {} },
  }
  const built = buildGeminiRequest({ upstreamId: "gemini-3-pro", baseURL: "http://x" }, {
    tools: [{ type: "function", function: { name: "t", parameters: schema } }],
    messages: [{ role: "user", content: "x" }, { role: "assistant", content: null, tool_calls: [{ id: "unknown", type: "function", function: { name: "t", arguments: "{}" } }] }, { role: "tool", tool_call_id: "unknown", content: "[1,2]" }],
  }).body
  const out = built.tools[0].functionDeclarations[0].parameters
  const allowed = new Set(["type", "format", "description", "nullable", "enum", "minItems", "maxItems", "properties", "required", "minLength", "maxLength", "pattern", "anyOf", "items", "minimum", "maximum"])
  const check = (node, where) => {
    for (const key of Object.keys(node)) assert.ok(allowed.has(key), `${where}.${key}`)
    assert.ok(node.anyOf || typeof node.type === "string", `${where} needs one type`)
    if (node.type === "array") assert.ok(node.items, `${where} needs items`)
    if (node.enum) assert.equal(node.type, "string", `${where} enum`)
    for (const [name, value] of Object.entries(node.properties || {})) check(value, `${where}.${name}`)
    for (const option of node.anyOf || []) check(option, `${where}|`)
    if (node.items) check(node.items, `${where}[]`)
  }
  check(out, "schema")
  assert.deepEqual(out.required, ["node"])
  assert.equal(out.properties.either.nullable, true)
  assert.deepEqual(Object.keys(out.properties.merged.properties).sort(), ["a", "b"])
  assert.equal(built.contents[1].parts[0].thoughtSignature, "skip_thought_signature_validator")
  assert.deepEqual(built.contents[2].parts[0].functionResponse.response, { result: [1, 2] })

  const call = (await (await lab.request("/v1/chat/completions", { model: MODELS.gemini, messages: [{ role: "user", content: "MODE:tools" }] })).json()).choices[0].message
  lab.clearReceived()
  await (await lab.request("/v1/chat/completions", { model: MODELS.gemini, messages: [{ role: "user", content: "go" }, call, { role: "tool", tool_call_id: call.tool_calls[0].id, content: "ok" }] })).text()
  assert.match(lab.receivedBy("gemini"), /"thoughtSignature":"LAB_SIGNATURE"/)
  const picture = (await (await lab.request("/v1/chat/completions", { model: MODELS.gemini, messages: [{ role: "user", content: "MODE:picture" }] })).json()).choices[0].message
  assert.match(picture.images[0].image_url.url, /^data:image\/png;base64,/)
  assert.match(await (await lab.request("/v1/messages", { model: MODELS.gemini, max_tokens: 9, messages: [{ role: "user", content: "MODE:picture" }] })).text(), /image that this app cannot show/)
})

test("models inside OpenCode receive files, tool attachments and JSON formats", () => {
  const bytes = (text) => new Uint8Array(Buffer.from(text))
  const prompt = [
    { role: "user", content: [
      { type: "file", mediaType: "application/pdf", filename: "report.pdf", data: bytes("%PDF-LAB_BYTES_12") },
      { type: "file", mediaType: "text/plain", filename: "notes.txt", data: bytes("LAB_TEXT_DOCUMENT") },
      { type: "file", mediaType: "image/png", data: new URL(FILES.link.url) },
      { type: "file", mediaType: "audio/wav", data: bytes("LAB_AUDIO_BYTES_1") },
    ] },
    { role: "assistant", content: [{ type: "tool-call", toolCallId: "a", toolName: "t", input: {} }, { type: "tool-call", toolCallId: "b", toolName: "t", input: {} }] },
    { role: "tool", content: [
      { type: "tool-result", toolCallId: "a", toolName: "t", output: { type: "content", value: [{ type: "text", text: "one" }, { type: "media", mediaType: "image/png", data: FILES.image.data }] } },
      { type: "tool-result", toolCallId: "b", toolName: "t", output: { type: "error-text", value: "two" } },
    ] },
  ]
  const body = v3CallOptionsToOpenAIBody({ modelID: "m", options: { prompt, responseFormat: { type: "json", schema: { type: "object" } } } })
  assert.deepEqual(body.messages.map((message) => message.role), ["user", "assistant", "tool", "tool", "user"], "tool results must stay together")
  assert.equal(body.messages[3].is_error, true)
  assert.equal(body.response_format.type, "json_schema")
  const sent = strings(body)
  assert.ok(sent.includes(dataUrl("application/pdf", FILES.pdf.data)))
  assert.ok(sent.some((text) => text.includes("LAB_TEXT_DOCUMENT")))
  assert.ok(sent.includes(FILES.link.url))
  assert.ok(sent.includes(FILES.audio.data))

  const chatgpt = buildChatGptRequest("m", body)
  assert.equal(chatgpt.input[0].content[0].type, "input_file")
  assert.ok(strings(chatgpt).some((text) => FILES.audio.note.test(text)))
  assert.match(chatgpt.input.find((item) => item.call_id === "b" && item.type === "function_call_output").output, /^Error: two/)

  const blocks = buildPromptBlocks([prompt[0]])
  assert.deepEqual(blocks.map((block) => block.type), ["resource", "resource", "resource_link", "audio"])
  assert.equal(blocks[0].resource.blob, FILES.pdf.data)
  assert.equal(blocks[1].resource.text, "LAB_TEXT_DOCUMENT")
})

test("odd parts are read or named, never dropped", () => {
  const { readParts, attachmentAsText, toolCallKey } = parts
  assert.deepEqual(readParts([{ type: "thinking", thinking: "x" }, null, 5, ""]), [])
  assert.match(attachmentAsText(readParts([{ type: "hologram", value: 1 }])[0]), /hologram/)
  assert.equal(readParts([{ type: "file", file: { filename: "a.pdf", file_data: "JVBERg==" } }])[0].mime, "application/pdf")
  assert.equal(readParts([{ type: "image_url", image_url: "data:image/png;charset=x;base64,QUJD" }])[0].data, "QUJD")
  assert.match(attachmentAsText(readParts([{ type: "file", file: { file_id: "file_1", filename: "b.docx" } }])[0]), /b\.docx/)
  assert.match(readParts([{ type: "search_result", title: "T", content: [{ type: "text", text: "found" }] }])[0].text, /T\nfound/)
  const calls = new Map([[0, { id: "a" }]])
  assert.equal(toolCallKey({ id: "b" }, calls), 1, "a new ID without index is a new call")
  assert.equal(toolCallKey({ id: "a" }, calls), 0)
  assert.equal(toolCallKey({}, calls), 0)
})

const only = process.argv[2]
let failed = 0
try {
  for (const { name, run } of pending) {
    if (only && !name.includes(only)) continue
    try {
      await run()
      console.log(`ok - ${name}`)
    } catch (error) {
      failed += 1
      console.log(`FAIL - ${name}\n  ${String(error?.stack || error).slice(0, 2500)}`)
    }
  }
} finally {
  await lab.stop()
}
if (failed > 0) {
  console.error(`Formats: ${failed} checks failed`)
  process.exit(1)
}
console.log("Formats: all checks passed")
