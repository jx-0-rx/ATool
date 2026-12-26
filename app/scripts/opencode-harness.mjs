// Full-harness bridge for OpenCode-managed models (`opencode/*-free`,
// `claude-agent/*`, etc.) through OpenCode's own server API + ATool's
// `ctx.session.hook("context")` plugin RPC (`antigravity-local/gatewaySetContext`).
//
// Each gateway request creates a temporary permission-denied OpenCode session,
// injects the calling harness's exact system prompt, multi-turn messages (with
// tool calls, tool results and images) and tool schemas into that session's
// `context` hook, streams real text/reasoning deltas from `/api/event`, stops
// after a single model step when tool calls are emitted, and returns standard
// OpenAI `tool_calls` so Antigravity / Claude Code / Codex runs its own tools.

import crypto from "node:crypto"
import path from "node:path"
import { readSseFrames, sendJson, writeChunk } from "./opencode-gateway-adapters.mjs"

const DEFAULT_TIMEOUT_MS = 180_000
const STEP_END_GRACE_MS = 2_000
const EVENT_TYPES = [
  "session.text.delta",
  "session.reasoning.delta",
  "session.tool.input.started",
  "session.tool.input.ended",
  "session.tool.called",
  "session.step.streamed",
  "session.step.ended",
  "session.step.failed",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.idle",
]

function authHeaders(service) {
  return {
    Authorization: `Basic ${Buffer.from(`opencode:${service.password}`, "utf8").toString("base64")}`,
  }
}

async function serviceJson(service, method, pathname, body, signal) {
  const response = await fetch(`${service.url}${pathname}`, {
    method,
    headers: {
      ...authHeaders(service),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal,
  })
  const text = await response.text()
  let parsed
  try {
    parsed = text ? JSON.parse(text) : undefined
  } catch {
    parsed = text
  }
  return { ok: response.ok, status: response.status, data: parsed, text }
}

function mapToolsForPlugin(body) {
  const choice = body?.tool_choice
  if (choice === "none") return { tools: {}, extraSystem: ["Do not call any tools on this turn."] }
  const forcedName =
    choice && typeof choice === "object" ? String(choice?.function?.name || choice?.name || "").trim() : ""
  const tools = {}
  for (const tool of Array.isArray(body?.tools) ? body.tools : []) {
    if (!tool || tool.type !== "function" || !tool.function?.name) continue
    const name = String(tool.function.name).trim()
    if (!name) continue
    if (forcedName && name !== forcedName) continue
    const input =
      tool.function.parameters && typeof tool.function.parameters === "object" && !Array.isArray(tool.function.parameters)
        ? tool.function.parameters
        : { type: "object", properties: {} }
    tools[name] = {
      description: typeof tool.function.description === "string" ? tool.function.description : "",
      input,
    }
  }
  const extraSystem = []
  if (forcedName) {
    extraSystem.push(`You must call the tool '${forcedName}' to answer this request.`)
  } else if (choice === "required" && Object.keys(tools).length > 0) {
    extraSystem.push("You must call at least one of the declared tools on this turn.")
  }
  return { tools, extraSystem }
}

function mapOptionsForPlugin(body) {
  const options = {}
  if (typeof body?.temperature === "number" && Number.isFinite(body.temperature)) {
    options.temperature = body.temperature
  }
  const maxTokens = Number(body?.max_completion_tokens ?? body?.max_tokens)
  if (Number.isFinite(maxTokens) && maxTokens > 0) {
    options.maxTokens = Math.round(maxTokens)
  }
  if (typeof body?.top_p === "number" && Number.isFinite(body.top_p)) {
    options.topP = body.top_p
  }
  if (typeof body?.stop === "string" && body.stop) options.stop = [body.stop]
  else if (Array.isArray(body?.stop) && body.stop.length > 0) {
    options.stop = body.stop.map((item) => String(item)).filter(Boolean)
  }
  return options
}

function toOpenAIUsage(tokens) {
  const input = Number(tokens?.input ?? 0) || 0
  const output = Number(tokens?.output ?? 0) || 0
  const reasoning = Number(tokens?.reasoning ?? 0) || 0
  const cacheRead = Number(tokens?.cache?.read ?? 0) || 0
  return {
    prompt_tokens: input,
    completion_tokens: output,
    total_tokens: input + output,
    prompt_tokens_details: { cached_tokens: cacheRead },
    completion_tokens_details: { reasoning_tokens: reasoning },
  }
}

function mapFinishReason(rawFinish, hasTools) {
  if (hasTools || rawFinish === "tool-calls") return "tool_calls"
  if (rawFinish === "length") return "length"
  if (rawFinish === "content-filter") return "content_filter"
  return "stop"
}

function extractErrorMessage(error) {
  if (!error) return "OpenCode step failed"
  if (typeof error === "string") return error
  if (typeof error.message === "string" && error.message.trim()) return error.message.trim()
  if (typeof error.data?.message === "string" && error.data.message.trim()) return error.data.message.trim()
  return JSON.stringify(error).slice(0, 400)
}

/**
 * Run a single OpenAI `/v1/chat/completions` turn through OpenCode's session
 * engine using ATool's `gatewaySetContext` plugin RPC (`ctx.session.hook("context")`).
 *
 * Returns `{ handled: false }` when the running OpenCode server does not have
 * ATool's `gatewaySetContext` RPC registered (so the caller can fall back to
 * the legacy text-only session bridge).
 */
export async function handleOpenCodeHarnessChat({ entry, body, res, service, signal, debug, env = process.env }) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  if (messages.length === 0) {
    sendJson(res, 400, { error: { message: "At least one message is required", type: "invalid_request_error" } })
    return { handled: true }
  }
  const workdir =
    env.ATOOL_OPENCODE_GATEWAY_WORKDIR?.trim() && path.isAbsolute(env.ATOOL_OPENCODE_GATEWAY_WORKDIR.trim())
      ? env.ATOOL_OPENCODE_GATEWAY_WORKDIR.trim()
      : process.cwd()

  const timeoutSignal = AbortSignal.timeout(DEFAULT_TIMEOUT_MS)
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal

  const model = {
    id: entry.upstreamId,
    providerID: entry.providerId,
    ...(entry.variant ? { variant: entry.variant } : {}),
  }

  const created = await serviceJson(
    service,
    "POST",
    "/api/session",
    {
      title: `ATool gateway · ${entry.providerId}/${entry.upstreamId}`,
      model,
      location: { directory: workdir },
    },
    combinedSignal,
  )
  if (!created.ok) {
    throw new Error(`POST /api/session failed (${created.status}): ${String(created.text || "").slice(0, 240)}`)
  }
  const createdBody = created.data?.data && typeof created.data.data === "object" ? created.data.data : created.data
  const sessionID =
    typeof createdBody?.id === "string"
      ? createdBody.id
      : typeof createdBody?.sessionID === "string"
        ? createdBody.sessionID
        : ""
  if (!sessionID) throw new Error("OpenCode did not return a session id")

  const locationQuery = `location[directory]=${encodeURIComponent(workdir)}`
  const { tools, extraSystem } = mapToolsForPlugin(body)
  const options = mapOptionsForPlugin(body)

  const rpcSet = await serviceJson(
    service,
    "POST",
    `/api/rpc/antigravity-local/gatewaySetContext?${locationQuery}`,
    {
      input: {
        sessionID,
        system: extraSystem,
        messages,
        tools,
        options,
      },
    },
    combinedSignal,
  )

  if (!rpcSet.ok) {
    // Clean up session before letting caller fall back if the plugin RPC is unavailable.
    await serviceJson(service, "DELETE", `/api/session/${encodeURIComponent(sessionID)}`).catch(() => {})
    if (rpcSet.status === 404 || rpcSet.status === 400 || rpcSet.status === 501) {
      debug?.("opencode-harness rpc unavailable, falling back", {
        status: rpcSet.status,
        detail: String(rpcSet.text || "").slice(0, 200),
      })
      return { handled: false }
    }
    throw new Error(`gatewaySetContext failed (${rpcSet.status}): ${String(rpcSet.text || "").slice(0, 240)}`)
  }

  const id = `chatcmpl-${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`
  const createdAt = Math.floor(Date.now() / 1000)
  const streaming = body?.stream === true
  const message = { role: "assistant", content: "" }
  const emitDelta = (delta) => {
    if (streaming) {
      if (!res.headersSent) {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
        })
        delta = { role: "assistant", content: "", ...delta }
      }
      writeChunk(res, {
        id,
        object: "chat.completion.chunk",
        created: createdAt,
        model: entry.id,
        choices: [{ index: 0, delta, finish_reason: null }],
      })
      return
    }
    if (delta.content) message.content += delta.content
    if (delta.reasoning_content) message.reasoning_content = (message.reasoning_content || "") + delta.reasoning_content
    for (const call of delta.tool_calls || []) {
      message.tool_calls ??= []
      if (call.id) message.tool_calls[call.index] = { id: call.id, type: call.type, function: { ...call.function } }
      else message.tool_calls[call.index].function.arguments += call.function.arguments
    }
  }

  const sseController = new AbortController()
  const onAbort = () => sseController.abort()
  combinedSignal.addEventListener("abort", onAbort, { once: true })

  const keepAlive = setInterval(() => {
    if (!streaming || res.writableEnded || res.destroyed) return
    if (res.headersSent) res.write(": keep-alive\n\n")
  }, 15_000)
  keepAlive.unref?.()

  let interrupted = false
  const interruptSession = () => {
    if (interrupted) return
    interrupted = true
    void serviceJson(service, "POST", `/api/session/${encodeURIComponent(sessionID)}/interrupt`, {}).catch(() => {})
  }

  try {
    const query = EVENT_TYPES.map((type) => `types=${encodeURIComponent(type)}`).join("&")
    const eventResponse = await fetch(`${service.url}/api/event?${query}`, {
      headers: { ...authHeaders(service), Accept: "text/event-stream" },
      signal: sseController.signal,
    })
    if (!eventResponse.ok || !eventResponse.body) {
      throw new Error(`GET /api/event failed (${eventResponse.status})`)
    }

    const toolById = new Map()
    const toolOrder = []
    let finishRaw = "stop"
    let usage = toOpenAIUsage(undefined)
    let promptSent = false
    let stepDone = false
    let stepFailure = ""
    let graceTimer = null

    const ensureTool = (callId, name) => {
      const key = String(callId || "").trim()
      if (!key) return null
      let record = toolById.get(key)
      if (!record) {
        record = { id: key, name: String(name || ""), argumentsText: "", input: undefined }
        toolById.set(key, record)
        toolOrder.push(record)
      } else if (name && !record.name) {
        record.name = String(name)
      }
      return record
    }

    const sendPrompt = async () => {
      if (promptSent) return
      promptSent = true
      const posted = await serviceJson(
        service,
        "POST",
        `/api/session/${encodeURIComponent(sessionID)}/prompt`,
        { text: "." },
        combinedSignal,
      )
      if (!posted.ok) {
        throw new Error(`POST /api/session/${sessionID}/prompt failed (${posted.status}): ${String(posted.text || "").slice(0, 240)}`)
      }
    }

    try {
      for await (const frame of readSseFrames(eventResponse.body)) {
        const raw = frame.data
        if (!raw || raw === "[DONE]") continue
        let event
        try {
          event = JSON.parse(raw)
        } catch {
          continue
        }
        if (event?.type === "server.connected") {
          await sendPrompt()
          continue
        }
        const data = event?.data
        if (!data || String(data.sessionID || "") !== sessionID) continue

        switch (event.type) {
          case "session.text.delta":
            if (typeof data.delta === "string" && data.delta) emitDelta({ content: data.delta })
            break
          case "session.reasoning.delta":
            if (typeof data.delta === "string" && data.delta) emitDelta({ reasoning_content: data.delta })
            break
          case "session.tool.input.started":
            ensureTool(data.id, data.name)
            break
          case "session.tool.input.ended": {
            const rec = ensureTool(data.id)
            if (rec && typeof data.text === "string") rec.argumentsText = data.text
            break
          }
          case "session.tool.called": {
            const rec = ensureTool(data.id, data.name)
            if (rec && data.input !== undefined) rec.input = data.input
            break
          }
          case "session.step.streamed":
            if (toolOrder.length > 0) {
              interruptSession()
              if (!graceTimer) {
                graceTimer = setTimeout(() => sseController.abort(), STEP_END_GRACE_MS)
                graceTimer.unref?.()
              }
            }
            break
          case "session.step.ended":
            finishRaw = String(data.finish || "stop")
            usage = toOpenAIUsage(data.tokens)
            stepDone = true
            if (finishRaw === "tool-calls" || toolOrder.length > 0) interruptSession()
            sseController.abort()
            break
          case "session.step.failed":
            stepFailure = extractErrorMessage(data.error)
            stepDone = true
            sseController.abort()
            break
          case "session.execution.failed":
            if (!stepDone) {
              stepFailure = extractErrorMessage(data.error)
              stepDone = true
              sseController.abort()
            }
            break
          case "session.execution.interrupted":
          case "session.idle":
            if (toolOrder.length > 0 || stepDone) {
              stepDone = true
              sseController.abort()
            }
            break
          default:
            break
        }
        if (stepDone) break
      }
    } catch (streamError) {
      if (!stepDone && !interrupted && !combinedSignal.aborted) {
        throw streamError
      }
    } finally {
      if (graceTimer) clearTimeout(graceTimer)
    }

    if (stepFailure) {
      throw new Error(stepFailure)
    }

    // If any tool name was not seen in tool.input.started, resolve it from the assistant message.
    if (toolOrder.some((rec) => !rec.name)) {
      const msgRes = await serviceJson(
        service,
        "GET",
        `/api/session/${encodeURIComponent(sessionID)}/message?order=asc`,
      ).catch(() => null)
      const list = Array.isArray(msgRes?.data)
        ? msgRes.data
        : Array.isArray(msgRes?.data?.data)
          ? msgRes.data.data
          : []
      for (const item of list) {
        if (item?.type !== "assistant" || !Array.isArray(item.content)) continue
        for (const part of item.content) {
          if (part?.type === "tool" && part.id && toolById.has(part.id)) {
            const rec = toolById.get(part.id)
            if (!rec.name && typeof part.name === "string") rec.name = part.name
            if (rec.input === undefined && part.input !== undefined) rec.input = part.input
          }
        }
      }
    }

    if (toolOrder.length > 0) {
      for (let index = 0; index < toolOrder.length; index++) {
        const rec = toolOrder[index]
        const args =
          rec.input !== undefined
            ? JSON.stringify(rec.input)
            : rec.argumentsText || "{}"
        emitDelta({
          tool_calls: [
            {
              index,
              id: rec.id,
              type: "function",
              function: { name: rec.name || "tool", arguments: args },
            },
          ],
        })
      }
    }

    if (signal?.aborted || res.writableEnded || res.destroyed) return { handled: true }
    const finishReason = mapFinishReason(finishRaw, toolOrder.length > 0)
    if (streaming) {
      if (!res.headersSent) {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
        })
      }
      writeChunk(res, {
        id,
        object: "chat.completion.chunk",
        created: createdAt,
        model: entry.id,
        choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
        usage,
      })
      writeChunk(res, "[DONE]")
      res.end()
      return { handled: true }
    }
    if (message.tool_calls && !message.content) message.content = null
    sendJson(res, 200, {
      id,
      object: "chat.completion",
      created: createdAt,
      model: entry.id,
      choices: [{ index: 0, message, finish_reason: finishReason }],
      usage,
    })
    return { handled: true }
  } catch (error) {
    if (signal?.aborted || res.writableEnded || res.destroyed) return { handled: true }
    const text = error instanceof Error ? error.message : String(error)
    debug?.("opencode-harness error", { model: entry.id, error: text })
    const payload = {
      error: {
        message: `OpenCode model '${entry.id}' failed: ${text}`,
        type: "upstream_error",
      },
    }
    if (!res.headersSent) {
      sendJson(res, 502, payload)
      return { handled: true }
    }
    writeChunk(res, payload)
    writeChunk(res, "[DONE]")
    res.end()
    return { handled: true }
  } finally {
    clearInterval(keepAlive)
    combinedSignal.removeEventListener("abort", onAbort)
    sseController.abort()
    const cleanupSignal = AbortSignal.timeout(3_000)
    await Promise.allSettled([
      serviceJson(
        service,
        "POST",
        `/api/rpc/antigravity-local/gatewayClearContext?${locationQuery}`,
        { input: { sessionID } },
        cleanupSignal,
      ),
      serviceJson(service, "DELETE", `/api/session/${encodeURIComponent(sessionID)}`, undefined, cleanupSignal),
    ])
  }
}
