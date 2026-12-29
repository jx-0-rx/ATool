#!/usr/bin/env node
// Deterministic A/B measurement for gateway connections. Runs fixed requests
// against the isolated harness lab and reports upstream calls, payload bytes,
// returned usage and latency. Compare two runs with --baseline.
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { startLab, MODELS } from "./harness-lab.mjs"

function parseArgs() {
  const args = process.argv.slice(2)
  const options = { out: "", baseline: "", strict: false, runs: 3, label: "" }
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--out") options.out = path.resolve(args[++i])
    else if (args[i] === "--baseline") options.baseline = path.resolve(args[++i])
    else if (args[i] === "--label") options.label = args[++i]
    else if (args[i] === "--runs") options.runs = Math.max(1, Number(args[++i]) || 1)
    else if (args[i] === "--strict") options.strict = true
  }
  return options
}

const options = parseArgs()
const lab = await startLab()

// Second lab: Antigravity model-only transport (Cloud Code) for A/B comparison.
const directRequests = []
const directServer = http.createServer(async (req, res) => {
  let raw = ""
  for await (const chunk of req) raw += chunk
  directRequests.push(raw)
  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
  res.write(
    `data: ${JSON.stringify({
      candidates: [
        {
          content: {
            role: "model",
            parts: [
              { text: "LAB_THOUGHT", thought: true, thoughtSignature: "LAB_SIG" },
              { text: "LAB_OK" },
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
    })}\n\n`,
  )
  res.end()
})
await new Promise((resolve) => directServer.listen(0, "127.0.0.1", resolve))
const directStatsFile = path.join(os.tmpdir(), `atool-ab-stats-${process.pid}.json`)
const directLab = await startLab({
  gatewayArgs: ["--antigravity-model-only"],
  env: {
    ANTIGRAVITY_DIRECT_ENDPOINT: `http://127.0.0.1:${directServer.address().port}/v1internal:streamGenerateContent?alt=sse`,
    ANTIGRAVITY_ACCESS_TOKEN: "ab-direct-token",
    ANTIGRAVITY_PROVIDER_STATS_FILE: directStatsFile,
  },
})

function normalizeText(text) {
  let out = String(text || "")
  const roots = new Set([lab.work, path.resolve(lab.work)])
  for (const root of roots) {
    out = out.split(root).join("<WORK>")
    out = out.split(root.replace(/\\/g, "\\\\")).join("<WORK>")
    out = out.split(root.replace(/\\/g, "/")).join("<WORK>")
  }
  return out
    .replace(/\bacp_\d+_\d+\b/g, "acp_<id>")
    .replace(/\bthread-\d+\b/g, "thread-<id>")
    .replace(/\bpid=\d+\b/g, "pid=<id>")
    .replace(/\bses_lab_\d+\b/g, "ses_<id>")
    .replace(/"pid":\d+/g, '"pid":<id>')
}

function countLines(text) {
  return text ? normalizeText(text).split(/\r?\n/).filter(Boolean).length : 0
}

function bytes(text) {
  return Buffer.byteLength(normalizeText(text), "utf8")
}

function usageOf(text) {
  try {
    const parsed = JSON.parse(text)
    const usage = parsed.usage || parsed.message?.usage
    if (!usage) return { prompt: 0, completion: 0 }
    return {
      prompt: Number(usage.prompt_tokens ?? usage.input_tokens ?? 0),
      completion: Number(usage.completion_tokens ?? usage.output_tokens ?? 0),
    }
  } catch {
    return { prompt: 0, completion: 0 }
  }
}

const tools = [
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a file",
      parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    },
  },
]

const scenarios = [
  {
    id: "chat.text",
    route: "/v1/chat/completions",
    body: {
      model: MODELS.chat,
      messages: [{ role: "system", content: "AB_SYSTEM_PROMPT" }, { role: "user", content: "AB text request" }],
      stream: false,
    },
    kinds: ["chat"],
    promptMarker: "AB_SYSTEM_PROMPT",
  },
  {
    id: "chat.stream",
    route: "/v1/chat/completions",
    body: {
      model: MODELS.chat,
      messages: [{ role: "user", content: "AB stream request" }],
      stream: true,
    },
    kinds: ["chat"],
  },
  {
    id: "chat.tools",
    route: "/v1/chat/completions",
    body: {
      model: MODELS.chat,
      messages: [{ role: "system", content: "AB_TOOLS_SYSTEM" }, { role: "user", content: "AB tools MODE:tools" }],
      tools,
      tool_choice: "auto",
      stream: false,
    },
    kinds: ["chat"],
    promptMarker: "AB_TOOLS_SYSTEM",
    toolMarker: "read_file",
  },
  {
    id: "messages.to-chat",
    route: "/v1/messages",
    headers: { "anthropic-version": "2023-06-01" },
    body: {
      model: MODELS.chat,
      max_tokens: 256,
      system: "AB_ANTHROPIC_SYSTEM",
      messages: [{ role: "user", content: [{ type: "text", text: "AB Claude request" }] }],
    },
    kinds: ["chat"],
    promptMarker: "AB_ANTHROPIC_SYSTEM",
  },
  {
    id: "messages.native",
    route: "/v1/messages",
    headers: { "anthropic-version": "2023-06-01" },
    body: {
      model: MODELS.anthropic,
      max_tokens: 256,
      system: "AB_ANTHROPIC_SYSTEM",
      messages: [{ role: "user", content: [{ type: "text", text: "AB native Claude request" }] }],
    },
    kinds: ["anthropic"],
    promptMarker: "AB_ANTHROPIC_SYSTEM",
  },
  {
    id: "responses.to-chat",
    route: "/v1/responses",
    body: {
      model: MODELS.chat,
      instructions: "AB_RESPONSES_SYSTEM",
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "AB Responses request" }] }],
      stream: false,
    },
    kinds: ["chat"],
    promptMarker: "AB_RESPONSES_SYSTEM",
  },
  {
    id: "opencode.bridge",
    route: "/v1/chat/completions",
    body: {
      model: MODELS.opencode,
      messages: [{ role: "system", content: "AB_OPENCODE_HOST_PROMPT" }, { role: "user", content: "AB opencode request" }],
      tools,
      stream: false,
    },
    kinds: ["opencode"],
    promptMarker: "AB_OPENCODE_HOST_PROMPT",
    toolMarker: "read_file",
  },
  {
    id: "codex.bridge",
    route: "/v1/chat/completions",
    body: {
      model: MODELS.codex,
      messages: [{ role: "system", content: "AB_CODEX_HOST_PROMPT" }, { role: "user", content: "AB codex request" }],
      tools,
      stream: false,
    },
    kinds: ["codex"],
    promptMarker: "AB_CODEX_HOST_PROMPT",
    toolMarker: "read_file",
  },
  {
    id: "antigravity.acp",
    route: "/v1/chat/completions",
    body: {
      model: MODELS.antigravity,
      messages: [{ role: "system", content: "AB_ANTIGRAVITY_HOST_PROMPT" }, { role: "user", content: "AB antigravity request" }],
      tools,
      stream: false,
    },
    kinds: ["antigravity"],
    promptMarker: "AB_ANTIGRAVITY_HOST_PROMPT",
    toolMarker: "read_file",
  },
  {
    id: "antigravity.direct",
    lab: "direct",
    route: "/v1/chat/completions",
    body: {
      model: MODELS.antigravity,
      messages: [{ role: "system", content: "AB_ANTIGRAVITY_HOST_PROMPT" }, { role: "user", content: "AB antigravity direct request" }],
      tools,
      stream: false,
    },
    kinds: ["direct"],
    promptMarker: "AB_ANTIGRAVITY_HOST_PROMPT",
    toolMarker: "read_file",
  },
  {
    id: "chat.responses-upstream",
    route: "/v1/chat/completions",
    body: {
      model: MODELS.responses,
      messages: [{ role: "system", content: "AB_RESPONSES_UPSTREAM_PROMPT" }, { role: "user", content: "AB responses upstream request" }],
      tools,
      stream: false,
    },
    kinds: ["responses"],
    promptMarker: "AB_RESPONSES_UPSTREAM_PROMPT",
    toolMarker: "read_file",
  },
  {
    id: "messages.responses-upstream",
    route: "/v1/messages",
    headers: { "anthropic-version": "2023-06-01" },
    body: {
      model: MODELS.responses,
      max_tokens: 256,
      system: "AB_RESPONSES_ANTHROPIC_PROMPT",
      messages: [{ role: "user", content: [{ type: "text", text: "AB responses via messages" }] }],
    },
    kinds: ["responses"],
    promptMarker: "AB_RESPONSES_ANTHROPIC_PROMPT",
  },
  {
    id: "gemini.to-chat",
    route: `/v1beta/models/${encodeURIComponent(MODELS.chat)}:generateContent`,
    body: {
      systemInstruction: { parts: [{ text: "AB_GEMINI_CHAT_PROMPT" }] },
      contents: [{ role: "user", parts: [{ text: "AB gemini request" }] }],
      tools: [
        {
          functionDeclarations: [
            {
              name: "read_file",
              description: "Read a file",
              parameters: { type: "object", properties: { path: { type: "string" } } },
            },
          ],
        },
      ],
    },
    kinds: ["chat"],
    promptMarker: "AB_GEMINI_CHAT_PROMPT",
    toolMarker: "read_file",
  },
  {
    id: "gemini.to-responses",
    route: `/v1beta/models/${encodeURIComponent(MODELS.responses)}:generateContent`,
    body: {
      systemInstruction: { parts: [{ text: "AB_GEMINI_RESPONSES_PROMPT" }] },
      contents: [{ role: "user", parts: [{ text: "AB gemini responses" }] }],
    },
    kinds: ["responses"],
    promptMarker: "AB_GEMINI_RESPONSES_PROMPT",
  },
  {
    id: "messages.stream",
    route: "/v1/messages",
    headers: { "anthropic-version": "2023-06-01" },
    body: {
      model: MODELS.chat,
      max_tokens: 256,
      system: "AB_ANTHROPIC_STREAM_SYSTEM",
      messages: [{ role: "user", content: [{ type: "text", text: "AB messages stream request" }] }],
      stream: true,
    },
    kinds: ["chat"],
    promptMarker: "AB_ANTHROPIC_STREAM_SYSTEM",
  },
  {
    id: "messages.native-stream",
    route: "/v1/messages",
    headers: { "anthropic-version": "2023-06-01" },
    body: {
      model: MODELS.anthropic,
      max_tokens: 256,
      system: "AB_ANTHROPIC_NATIVE_STREAM",
      messages: [{ role: "user", content: [{ type: "text", text: "AB native anthropic stream" }] }],
      stream: true,
    },
    kinds: ["anthropic"],
    promptMarker: "AB_ANTHROPIC_NATIVE_STREAM",
  },
  {
    id: "responses.stream",
    route: "/v1/responses",
    body: {
      model: MODELS.chat,
      instructions: "AB_RESPONSES_STREAM_SYSTEM",
      input: "AB responses stream request",
      stream: true,
    },
    kinds: ["chat"],
    promptMarker: "AB_RESPONSES_STREAM_SYSTEM",
  },
  {
    id: "responses.native",
    route: "/v1/responses",
    body: {
      model: MODELS.responses,
      instructions: "AB_RESPONSES_NATIVE_SYSTEM",
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "AB native responses request" }] }],
      tools: [
        {
          type: "function",
          name: "read_file",
          description: "Read a file",
          parameters: { type: "object", properties: { path: { type: "string" } } },
        },
      ],
      metadata: { lab: "AB_NATIVE_RESPONSES" },
      include: ["reasoning.encrypted_content"],
      stream: false,
    },
    kinds: ["responses"],
    promptMarker: "AB_RESPONSES_NATIVE_SYSTEM",
    toolMarker: "read_file",
  },
  {
    id: "gemini.stream",
    route: `/v1beta/models/${encodeURIComponent(MODELS.chat)}:streamGenerateContent?alt=sse`,
    body: {
      systemInstruction: { parts: [{ text: "AB_GEMINI_STREAM_SYSTEM" }] },
      contents: [{ role: "user", parts: [{ text: "AB gemini stream request" }] }],
    },
    kinds: ["chat"],
    promptMarker: "AB_GEMINI_STREAM_SYSTEM",
  },
  {
    id: "gemini.native",
    route: `/v1beta/models/${encodeURIComponent(MODELS.gemini)}:generateContent`,
    body: {
      systemInstruction: { parts: [{ text: "AB_GEMINI_NATIVE_SYSTEM" }] },
      contents: [{ role: "user", parts: [{ text: "AB native gemini request" }] }],
      safetySettings: [{ category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" }],
      generationConfig: { temperature: 0.1, seed: 7 },
    },
    kinds: ["gemini"],
    promptMarker: "AB_GEMINI_NATIVE_SYSTEM",
  },
  {
    id: "chat.tools-resume",
    route: "/v1/chat/completions",
    steps: [
      {
        body: {
          model: MODELS.chat,
          messages: [{ role: "system", content: "AB_TOOLS_SYSTEM" }, { role: "user", content: "AB tools MODE:tools" }],
          tools,
          stream: false,
        },
      },
      {
        body: {
          model: MODELS.chat,
          messages: [
            { role: "system", content: "AB_TOOLS_SYSTEM" },
            { role: "user", content: "AB tools MODE:tools" },
            {
              role: "assistant",
              content: null,
              tool_calls: [{ id: "call_1", type: "function", function: { name: "read_file", arguments: '{"path":"a"}' } }],
            },
            { role: "tool", tool_call_id: "call_1", content: "MODE:ok" },
          ],
          tools,
          stream: false,
        },
      },
    ],
    kinds: ["chat"],
    promptMarker: "AB_TOOLS_SYSTEM",
    toolMarker: "read_file",
  },
  {
    id: "codex.tools-resume",
    route: "/v1/chat/completions",
    steps: [
      {
        body: {
          model: MODELS.codex,
          messages: [
            { role: "system", content: "AB_CODEX_TOOLS_SYSTEM" },
            { role: "user", content: "AB codex tools MODE:tools" },
          ],
          tools,
          stream: false,
        },
      },
      {
        body: {
          model: MODELS.codex,
          messages: [
            { role: "system", content: "AB_CODEX_TOOLS_SYSTEM" },
            { role: "user", content: "AB codex tools MODE:tools" },
            {
              role: "assistant",
              content: null,
              tool_calls: [
                { id: "call_a_1", type: "function", function: { name: "read_file", arguments: '{"path":"call_a_1"}' } },
                { id: "call_b_1", type: "function", function: { name: "read_file", arguments: '{"path":"call_b_1"}' } },
              ],
            },
            { role: "tool", tool_call_id: "call_a_1", content: "TOOL_A" },
            { role: "tool", tool_call_id: "call_b_1", content: "TOOL_B" },
          ],
          tools,
          stream: false,
        },
      },
    ],
    kinds: ["codex"],
    promptMarker: "AB_CODEX_TOOLS_SYSTEM",
    toolMarker: "read_file",
  },
  {
    id: "chat.error",
    route: "/v1/chat/completions",
    body: {
      model: MODELS.chat,
      messages: [{ role: "user", content: "MODE:error" }],
      stream: false,
    },
    kinds: ["chat"],
  },
  {
    id: "chat.truncated",
    route: "/v1/chat/completions",
    body: {
      model: MODELS.chat,
      messages: [{ role: "user", content: "MODE:truncated" }],
      stream: true,
    },
    kinds: ["chat"],
  },
]

function usageTotal(texts) {
  const total = { prompt: 0, completion: 0 }
  for (const text of texts) {
    try {
      const parsed = JSON.parse(text)
      const usage = parsed.usage || parsed.message?.usage
      if (!usage) continue
      total.prompt += Number(usage.prompt_tokens ?? usage.input_tokens ?? 0) || 0
      total.completion += Number(usage.completion_tokens ?? usage.output_tokens ?? 0) || 0
    } catch {}
  }
  return total
}

async function runScenario(scenario) {
  const latencies = []
  let result
  const targetLab = scenario.lab === "direct" ? directLab : lab
  const steps = Array.isArray(scenario.steps)
    ? scenario.steps
    : [{ route: scenario.route, body: scenario.body, headers: scenario.headers }]
  for (let run = 0; run < options.runs; run++) {
    if (scenario.lab === "direct") directRequests.length = 0
    else lab.clearReceived()
    const started = performance.now()
    const responses = []
    for (const step of steps) {
      const response = await targetLab.request(step.route || scenario.route, step.body, {
        headers: step.headers || scenario.headers || {},
      })
      const text = await response.text()
      responses.push({ status: response.status, text, headers: response.headers })
    }
    latencies.push(Math.round(performance.now() - started))
    if (run === 0 || options.runs === 1) {
      let upstreamCalls = 0
      let upstreamBytes = 0
      let rawUpstream = ""
      if (scenario.lab === "direct") {
        rawUpstream = directRequests.join("\n")
        upstreamCalls = directRequests.length
        upstreamBytes = bytes(rawUpstream)
      } else {
        for (const kind of scenario.kinds) {
          const raw = lab.receivedBy(kind)
          rawUpstream += `${raw}\n`
          upstreamCalls += countLines(raw)
          upstreamBytes += bytes(raw)
        }
      }
      const texts = responses.map((response) => response.text)
      const usage = usageTotal(texts)
      result = {
        status: responses.length === 1 ? responses[0].status : responses.map((response) => response.status).join(","),
        upstreamCalls,
        upstreamBytes,
        responseBytes: texts.reduce((sum, text) => sum + bytes(text), 0),
        usagePrompt: usage.prompt,
        usageCompletion: usage.completion,
        ...(scenario.promptMarker ? { promptForwarded: normalizeText(rawUpstream).includes(scenario.promptMarker) } : {}),
        ...(scenario.toolMarker ? { toolsForwarded: normalizeText(rawUpstream).includes(scenario.toolMarker) } : {}),
        contentCheck: /LAB_OK|LAB_TOOLS|LAB_TOOLS_DONE|LAB_THOUGHT|read_file|tool_calls|content|RESP_OK|error/.test(texts.join("\n")),
      }
    }
  }
  latencies.sort((a, b) => a - b)
  result.latencyMedianMs = latencies[Math.floor(latencies.length / 2)]
  return result
}

try {
  const report = {
    label: options.label || "current",
    generatedAt: new Date().toISOString(),
    runs: options.runs,
    scenarios: {},
  }
  for (const scenario of scenarios) {
    report.scenarios[scenario.id] = await runScenario(scenario)
  }

  if (options.out) {
    fs.mkdirSync(path.dirname(options.out), { recursive: true })
    fs.writeFileSync(options.out, `${JSON.stringify(report, null, 2)}\n`)
  }

  if (options.baseline) {
    const baseline = JSON.parse(fs.readFileSync(options.baseline, "utf8"))
    const structural = [
      "status",
      "upstreamCalls",
      "upstreamBytes",
      "responseBytes",
      "usagePrompt",
      "usageCompletion",
      "promptForwarded",
      "toolsForwarded",
    ]
    let changed = false
    console.log(`A/B ${baseline.label || "baseline"} -> ${report.label}`)
    console.log("scenario".padEnd(22), "metric".padEnd(18), "baseline".padStart(10), "current".padStart(10), "delta".padStart(10))
    for (const scenario of scenarios) {
      const before = baseline.scenarios?.[scenario.id] || {}
      const after = report.scenarios[scenario.id]
      for (const metric of [...structural, "latencyMedianMs"]) {
        const a = before[metric]
        const b = after[metric]
        if (a === undefined || b === undefined) continue
        const delta = b - a
        if (unknownChange(metric, a, b)) changed = true
        if (delta !== 0 || metric === "latencyMedianMs") {
          console.log(
            scenario.id.padEnd(22),
            metric.padEnd(18),
            String(a).padStart(10),
            String(b).padStart(10),
            `${delta > 0 ? "+" : ""}${delta}`.padStart(10),
          )
        }
      }
    }
    if (!changed) console.log("No structural metric changed (calls, bytes, status, usage, response size).")
    if (options.strict && changed) process.exitCode = 1
  } else if (!options.out) {
    console.log(JSON.stringify(report, null, 2))
  }
} finally {
  await lab.stop()
  await directLab.stop()
  await new Promise((resolve) => directServer.close(resolve))
  try {
    fs.rmSync(directStatsFile, { force: true })
  } catch {}
}

function unknownChange(metric, before, after) {
  if (metric === "latencyMedianMs") return false
  return before !== after
}
