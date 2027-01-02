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
import fs from "node:fs"
import path from "node:path"
import { answerStatus, readSseFrames, sendJson, writeChunk } from "./opencode-gateway-adapters.mjs"
import { drained, responseFormatNote, textOf } from "./content-parts.mjs"

// Time without any event from the session, not the length of the whole answer.
const IDLE_TIMEOUT_MS = 180_000
const SETUP_TIMEOUT_MS = 60_000
const STEP_END_GRACE_MS = 2_000
const PLUGIN_READY_MS = 20_000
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

function networkReason(error) {
  const cause = error?.cause
  const detail = [cause?.code, cause?.message].filter(Boolean).join(" ").trim()
  return detail ? `${error?.message || error} (${detail})` : String(error?.message || error)
}

// A kept-alive connection can be closed by the local service just as it is
// reused. One retry on that reset avoids failing the whole turn.
function isStaleConnection(error) {
  const code = error?.cause?.code || error?.cause?.cause?.code
  return code === "ECONNRESET" || code === "EPIPE"
}

async function retryStale(request, signal) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await request()
    } catch (error) {
      if (attempt > 1 || signal?.aborted || !isStaleConnection(error)) throw error
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
}

async function serviceJson(service, method, pathname, body, signal) {
  let response
  try {
    response = await retryStale(() =>
      fetch(`${service.url}${pathname}`, {
        method,
        headers: {
          ...authHeaders(service),
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal,
      }),
      signal,
    )
  } catch (error) {
    throw new Error(`${method} ${pathname} failed: ${networkReason(error)}`, { cause: error })
  }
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
  // OpenCode counts cached input and reasoning apart; Chat Completions includes them.
  const prompt = input + cacheRead + (Number(tokens?.cache?.write ?? 0) || 0)
  const completion = output + reasoning
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: prompt + completion,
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
 * The project folder the calling app names in its own prompt. Agents such as Claude Agent
 * tell the model the folder of the OpenCode session, so with any other one the model asks
 * the app to edit files in the wrong place.
 */
export function callerDirectory(messages) {
  const pattern =
    /<cwd>\s*([^<\r\n]+?)\s*<\/cwd>|(?:command working directory|primary working directory|working directory|current directory)(?: is)?:[ \t]*([^\r\n]+)/gi
  const folders = (text) => {
    const found = []
    for (const match of text.matchAll(pattern)) {
      const folder = (match[1] || match[2]).trim().replace(/^[`"']|[`"']$/g, "")
      // Network folders are left out: see agyProcessCwd().
      if (!path.isAbsolute(folder) || /^[\\/]{2}/.test(folder)) continue
      if (fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) found.push(folder)
    }
    return found
  }
  let latest
  for (const message of Array.isArray(messages) ? messages : []) {
    const text = textOf(message?.content)
    if (message?.role === "system" || message?.role === "developer") {
      const [folder] = folders(text)
      if (folder) return folder
    } else if (message?.role === "user") {
      // What a person writes or pastes can name any folder; only the block the app adds counts,
      // and the last one is where it is now.
      const blocks = text.match(/<(environment_context|system-reminder|env)>[\s\S]*?<\/\1>/gi) ?? []
      latest = folders(blocks.join("\n")).at(-1) ?? latest
    }
  }
  return latest
}

/**
 * Run a single OpenAI `/v1/chat/completions` turn through OpenCode's session
 * engine using ATool's `gatewaySetContext` plugin RPC (`ctx.session.hook("context")`).
 *
 * Without that RPC the model would answer with OpenCode's own prompt and tools, and
 * could change files the calling app never approved, so the request fails instead.
 */
export async function handleOpenCodeHarnessChat({ entry, body, res, service, signal, debug, env = process.env }) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  if (messages.length === 0) {
    sendJson(res, 400, { error: { message: "At least one message is required", type: "invalid_request_error" } })
    return
  }
  const workdir =
    env.ATOOL_OPENCODE_GATEWAY_WORKDIR?.trim() && path.isAbsolute(env.ATOOL_OPENCODE_GATEWAY_WORKDIR.trim())
      ? env.ATOOL_OPENCODE_GATEWAY_WORKDIR.trim()
      : callerDirectory(messages) || process.cwd()

  const work = new AbortController()
  const stopWork = () => work.abort()
  if (signal?.aborted) stopWork()
  else signal?.addEventListener("abort", stopWork, { once: true })
  let idleTimer = setTimeout(stopWork, SETUP_TIMEOUT_MS)
  idleTimer.unref?.()
  const combinedSignal = work.signal
  const release = () => {
    clearTimeout(idleTimer)
    signal?.removeEventListener("abort", stopWork)
  }

  const model = {
    id: entry.upstreamId,
    providerID: entry.providerId,
    ...(entry.variant ? { variant: entry.variant } : {}),
  }

  const locationQuery = `location[directory]=${encodeURIComponent(workdir)}`
  let sessionID = ""
  const removeSession = async () => {
    release()
    if (!sessionID) return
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

  try {
    // Not cancelled with the request: OpenCode could create the session anyway
    // and nobody would know its ID to delete it.
    const created = await serviceJson(
      service,
      "POST",
      "/api/session",
      {
        title: `ATool gateway · ${entry.providerId}/${entry.upstreamId}`,
        model,
        location: { directory: workdir },
      },
      AbortSignal.timeout(SETUP_TIMEOUT_MS),
    )
    if (!created.ok) {
      throw new Error(`POST /api/session failed (${created.status}): ${String(created.text || "").slice(0, 240)}`)
    }
    const createdBody = created.data?.data && typeof created.data.data === "object" ? created.data.data : created.data
    sessionID = [createdBody?.id, createdBody?.sessionID].find((value) => typeof value === "string") || ""
    if (!sessionID) throw new Error("OpenCode did not return a session id")

    const { tools, extraSystem } = mapToolsForPlugin(body)
    const formatNote = responseFormatNote(body?.response_format)
    if (formatNote) extraSystem.push(formatNote)
    const context = { input: { sessionID, system: extraSystem, messages, tools, options: mapOptionsForPlugin(body) } }
    const deadline = Date.now() + PLUGIN_READY_MS
    for (;;) {
      const rpcSet = await serviceJson(
        service,
        "POST",
        `/api/rpc/antigravity-local/gatewaySetContext?${locationQuery}`,
        context,
        combinedSignal,
      )
      if (rpcSet.ok) break
      const missing = rpcSet.status === 404 || rpcSet.status === 501 || String(rpcSet.text).includes("rpc.unavailable")
      if (!missing) throw new Error(`gatewaySetContext failed (${rpcSet.status}): ${String(rpcSet.text || "").slice(0, 240)}`)
      // OpenCode loads its plugins the first time a folder is used, just after the session exists.
      if (rpcSet.status !== 400 || Date.now() > deadline) {
        throw Object.assign(new Error("OpenCode has not loaded ATool's plugin. Restart OpenCode and try again."), { status: 400 })
      }
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  } catch (error) {
    await removeSession()
    if (signal?.aborted) return
    throw error
  }
  clearTimeout(idleTimer)
  idleTimer = setTimeout(stopWork, IDLE_TIMEOUT_MS)
  idleTimer.unref?.()

  const id = `chatcmpl-${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`
  const createdAt = Math.floor(Date.now() / 1000)
  const streaming = body?.stream === true
  const message = { role: "assistant", content: "" }
  let sentRole = false
  const emitDelta = (delta) => {
    if (streaming) {
      if (!res.headersSent) {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
        })
        delta = { role: "assistant", content: "", ...delta }
        sentRole = true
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
  if (combinedSignal.aborted) onAbort()
  else combinedSignal.addEventListener("abort", onAbort, { once: true })

  const keepAlive = setInterval(() => {
    if (!streaming || res.writableEnded || res.destroyed) return
    if (res.headersSent) res.write(": keep-alive\n\n")
  }, 15_000)
  keepAlive.unref?.()

  let interrupted = false
  const interruptSession = () => {
    if (interrupted) return
    interrupted = true
    void serviceJson(service, "POST", `/api/session/${encodeURIComponent(sessionID)}/interrupt`, {}, AbortSignal.timeout(5_000)).catch(() => {})
  }

  try {
    const query = EVENT_TYPES.map((type) => `types=${encodeURIComponent(type)}`).join("&")
    let eventResponse
    try {
      eventResponse = await retryStale(
        () =>
          fetch(`${service.url}/api/event?${query}`, {
            headers: { ...authHeaders(service), Accept: "text/event-stream" },
            signal: sseController.signal,
          }),
        sseController.signal,
      )
    } catch (error) {
      throw new Error(`GET /api/event failed: ${networkReason(error)}`, { cause: error })
    }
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
        idleTimer.refresh?.()
        await drained(res)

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
    if (!stepDone && !interrupted) {
      throw new Error(
        combinedSignal.aborted
          ? `OpenCode sent nothing for ${IDLE_TIMEOUT_MS / 1000}s`
          : "OpenCode closed the connection before the answer was complete",
      )
    }

    // If any tool name was not seen in tool.input.started, resolve it from the assistant message.
    if (toolOrder.some((rec) => !rec.name)) {
      const msgRes = await serviceJson(
        service,
        "GET",
        `/api/session/${encodeURIComponent(sessionID)}/message?order=asc`,
        undefined,
        AbortSignal.timeout(10_000),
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

    if (signal?.aborted || res.writableEnded || res.destroyed) return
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
        choices: [{ index: 0, delta: sentRole ? {} : { role: "assistant", content: "" }, finish_reason: finishReason }],
        usage,
      })
      writeChunk(res, "[DONE]")
      res.end()
      return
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
    return
  } catch (error) {
    if (signal?.aborted || res.writableEnded || res.destroyed) return
    const text = error instanceof Error ? error.message : String(error)
    debug?.("opencode-harness error", { model: entry.id, error: text })
    const payload = {
      error: {
        message: `OpenCode model '${entry.id}' failed: ${text}`,
        type: "upstream_error",
      },
    }
    if (!res.headersSent) {
      sendJson(res, answerStatus(502, text), payload)
      return
    }
    writeChunk(res, payload)
    writeChunk(res, "[DONE]")
    res.end()
  } finally {
    clearInterval(keepAlive)
    combinedSignal.removeEventListener("abort", onAbort)
    sseController.abort()
    await removeSession()
  }
}
