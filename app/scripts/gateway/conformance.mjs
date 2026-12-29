// Protocol conformance matrix: which inbound API and upstream transport
// combinations the gateway supports, how they are translated, and who owns
// the prompt/tools for delegated harness protocols.

import { harnessForProtocol } from "./descriptors.mjs"

export const INBOUND_PROTOCOLS = Object.freeze([
  {
    id: "openai-chat",
    name: "OpenAI Chat Completions",
    endpoint: "POST /v1/chat/completions",
    nativeRequest: "openai-chat",
    nativeResponse: "openai-chat",
  },
  {
    id: "anthropic-messages",
    name: "Anthropic Messages",
    endpoint: "POST /v1/messages",
    nativeRequest: "anthropic-messages",
    nativeResponse: "anthropic-messages",
    nativeUpstream: "anthropic-messages",
  },
  {
    id: "openai-responses",
    name: "OpenAI Responses",
    endpoint: "POST /v1/responses",
    nativeRequest: "responses",
    nativeResponse: "responses",
  },
  {
    id: "google-gemini",
    name: "Google Gemini generateContent",
    endpoint: "POST /v1beta/models/{model}:generateContent",
    nativeRequest: "google-gemini",
    nativeResponse: "google-gemini",
  },
])

export const UPSTREAM_PROTOCOLS = Object.freeze([
  { id: "openai-chat", name: "OpenAI Chat Completions (proxy)", adapter: "openai-chat", kind: "http" },
  { id: "anthropic-messages", name: "Anthropic Messages (translated or native)", adapter: "anthropic-messages", kind: "http" },
  { id: "google-gemini", name: "Google Gemini (translated)", adapter: "google-gemini", kind: "http" },
  { id: "responses", name: "OpenAI Responses (native adapter)", adapter: "responses", kind: "http" },
  { id: "antigravity-direct", name: "Antigravity Cloud Code (model-only)", adapter: "antigravity-direct", kind: "harness" },
  { id: "codex-app-server", name: "Codex app-server (strict isolated dynamic tools model-only)", adapter: "codex-app-server", kind: "harness" },
  { id: "chatgpt-responses", name: "ChatGPT plan Responses client (model-only)", adapter: "chatgpt-responses", kind: "harness" },
  { id: "opencode-session", name: "OpenCode session + ATool plugin context bridge", adapter: "opencode-session", kind: "harness" },
  { id: "opencode-acp", name: "OpenCode official ACP (delegated harness)", adapter: "opencode-acp", kind: "delegated" },
  { id: "antigravity-acp", name: "Antigravity official ACP (delegated harness)", adapter: "antigravity-acp", kind: "delegated" },
])

const HARNESS_PROTOCOLS = new Set(UPSTREAM_PROTOCOLS.filter((entry) => entry.kind !== "http").map((entry) => entry.id))

const DELEGATED = new Set(["antigravity-acp", "opencode-acp"])

function matrixCell(inbound, upstream) {
  const harness = harnessForProtocol(upstream.id)
  const delegated = DELEGATED.has(upstream.id)
  const nativePassthrough = inbound.id === "openai-chat" && upstream.id === "openai-chat"
  const nativeMessages = inbound.id === "anthropic-messages" && upstream.id === "anthropic-messages"
  const nativeResponses = inbound.id === "openai-responses" && upstream.id === "responses"
  const nativeGemini = inbound.id === "google-gemini" && upstream.id === "google-gemini"
  const transport = delegated
    ? "delegated-harness"
    : HARNESS_PROTOCOLS.has(upstream.id)
      ? "model-only-bridge"
      : nativePassthrough || nativeMessages || nativeResponses || nativeGemini
        ? "native-passthrough"
        : "translated"
  const notes = []
  if (delegated) notes.push("upstream harness runs its own prompt/tools")
  if (upstream.id === "antigravity-acp" || upstream.id === "opencode-acp") notes.push("host prompt/tools are not preserved")
  if (upstream.id === "google-gemini" && inbound.id === "google-gemini") {
    notes.push("native Gemini pass-through preserves Gemini fields; 400/422 falls back to Chat translation")
  }
  if (upstream.id === "responses" && inbound.id === "openai-responses") {
    notes.push("native Responses pass-through preserves native fields; 400/422 falls back to Chat translation")
  }
  if (upstream.id === "openai-chat" && inbound.id === "openai-chat") notes.push("raw JSON/SSE pass-through")
  if (upstream.id === "anthropic-messages" && inbound.id === "anthropic-messages") {
    notes.push("native Messages pass-through when attachments fit; otherwise translated")
  }
  if (!nativePassthrough && !nativeMessages && !nativeResponses && !nativeGemini && !delegated && !HARNESS_PROTOCOLS.has(upstream.id)) {
    notes.push(`translates ${inbound.nativeRequest} -> ${upstream.adapter} -> ${inbound.nativeResponse}`)
  }
  return {
    inbound: inbound.id,
    upstream: upstream.id,
    supported: true,
    transport,
    streaming: true,
    tools: true,
    attachments: true,
    usage: true,
    promptPreserved: harness.promptPreserved,
    toolsPreserved: harness.toolsPreserved,
    harnessOwner: harness.owner,
    harnessMode: harness.mode,
    adapter: upstream.adapter,
    notes: notes.join("; "),
  }
}

/** Complete inbound x upstream matrix with translation and harness metadata. */
export function buildConformanceMatrix() {
  return {
    version: 1,
    inbound: INBOUND_PROTOCOLS.map((entry) => ({ ...entry })),
    upstream: UPSTREAM_PROTOCOLS.map((entry) => ({
      ...entry,
      harness: harnessForProtocol(entry.id),
    })),
    matrix: INBOUND_PROTOCOLS.flatMap((inbound) => UPSTREAM_PROTOCOLS.map((upstream) => matrixCell(inbound, upstream))),
  }
}

/** Internal consistency checks used by tests and `--conformance`. */
export function validateConformanceMatrix(report = buildConformanceMatrix()) {
  const inboundIds = report.inbound.map((entry) => entry.id)
  const upstreamIds = report.upstream.map((entry) => entry.id)
  if (new Set(inboundIds).size !== inboundIds.length) throw new Error("duplicate inbound protocol")
  if (new Set(upstreamIds).size !== upstreamIds.length) throw new Error("duplicate upstream protocol")
  if (!upstreamIds.includes("responses")) throw new Error("responses upstream adapter missing")
  if (!inboundIds.includes("google-gemini")) throw new Error("Gemini inbound adapter missing")
  if (report.matrix.length !== inboundIds.length * upstreamIds.length) {
    throw new Error("conformance matrix is incomplete")
  }
  for (const cell of report.matrix) {
    if (!cell.supported) throw new Error(`unsupported cell ${cell.inbound} -> ${cell.upstream}`)
    if (["antigravity-acp", "opencode-acp"].includes(cell.upstream)) {
      if (cell.harnessOwner === "host" || cell.toolsPreserved || cell.promptPreserved) {
        throw new Error(`delegated protocol ${cell.upstream} must not claim host prompt/tools`)
      }
    } else if (cell.harnessOwner !== "host") {
      throw new Error(`host-owned protocol ${cell.upstream} has wrong owner ${cell.harnessOwner}`)
    }
  }
  return true
}

export function formatConformanceMatrix(report = buildConformanceMatrix()) {
  validateConformanceMatrix(report)
  const lines = []
  lines.push("Inbound protocol endpoints:")
  for (const inbound of report.inbound) {
    lines.push(`  ${inbound.id}: ${inbound.endpoint} (${inbound.name})`)
  }
  lines.push("")
  lines.push("Upstream transports:")
  for (const upstream of report.upstream) {
    const harness = upstream.harness
    lines.push(
      `  ${upstream.id}: adapter=${upstream.adapter} owner=${harness.owner} mode=${harness.mode} promptPreserved=${harness.promptPreserved ? "yes" : "no"} toolsPreserved=${harness.toolsPreserved ? "yes" : "no"}`,
    )
  }
  lines.push("")
  lines.push("Conformance matrix (inbound -> upstream):")
  const width = Math.max(...report.upstream.map((entry) => entry.id.length), 8)
  lines.push(`  ${"inbound".padEnd(20)} ${report.upstream.map((entry) => entry.id.padEnd(width)).join(" ")}`)
  for (const inbound of report.inbound) {
    const cells = report.matrix.filter((cell) => cell.inbound === inbound.id)
    const row = cells
      .map((cell) => {
        const mark =
          cell.transport === "delegated-harness"
            ? "deleg"
            : cell.transport === "model-only-bridge"
              ? "bridge"
              : cell.transport === "native-passthrough"
                ? "native"
                : "adapt"
        return mark.padEnd(width)
      })
      .join(" ")
    lines.push(`  ${inbound.id.padEnd(20)} ${row}`)
  }
  lines.push("")
  lines.push(
    "Legend: native=passthrough, adapt=translated adapter, bridge=model-only bridge, deleg=delegated harness (own prompt/tools).",
  )
  return lines.join("\n")
}
