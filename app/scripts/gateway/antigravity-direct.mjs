// OpenAI Chat Completions handler for the Antigravity model-only transport.
// The calling harness owns system prompt, tools, permissions and tool execution;
// Antigravity only supplies model inference and quota through Cloud Code.
import crypto from "node:crypto"
import { writeChunk } from "../opencode-gateway-adapters.mjs"
import {
  classifyAntigravityDirectError,
  directUsageToOpenAI,
  finishReasonToOpenAI,
  streamAntigravityDirect,
} from "../provider-runtime/antigravity-direct.mjs"
import { drained } from "../content-parts.mjs"
import { sendJson } from "./http-util.mjs"

function toolArgumentsText(input) {
  if (typeof input === "string") return input || "{}"
  try {
    return JSON.stringify(input ?? {})
  } catch {
    return "{}"
  }
}

export async function handleAntigravityDirectChat({ entry, body, res, sessionId, signal, onDebug }) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  if (messages.length === 0) {
    sendJson(res, 400, { error: { message: "At least one message is required", type: "invalid_request_error" } })
    return
  }

  const id = `chatcmpl-${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`
  const created = Math.floor(Date.now() / 1000)
  const streaming = body?.stream === true
  const message = { role: "assistant", content: "" }
  const toolCalls = []
  let sentRole = false
  let hasToolCalls = false
  let finishEvent

  const emitDelta = (delta) => {
    if (streaming) {
      if (!res.headersSent) {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
        })
      }
      if (!sentRole) {
        delta = { role: "assistant", content: "", ...delta }
        sentRole = true
      }
      writeChunk(res, {
        id,
        object: "chat.completion.chunk",
        created,
        model: entry.id,
        choices: [{ index: 0, delta, finish_reason: null }],
      })
      return
    }
    if (delta.content) message.content += delta.content
    if (delta.reasoning_content) message.reasoning_content = (message.reasoning_content || "") + delta.reasoning_content
  }

  const emitToolCall = (event) => {
    hasToolCalls = true
    const argumentsText = toolArgumentsText(event.input)
    if (streaming) {
      if (!res.headersSent) {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
        })
      }
      let delta = {
        tool_calls: [
          {
            index: toolCalls.length,
            id: String(event.id || ""),
            type: "function",
            function: { name: String(event.name || ""), arguments: argumentsText },
          },
        ],
      }
      if (!sentRole) {
        delta = { role: "assistant", content: "", ...delta }
        sentRole = true
      }
      writeChunk(res, {
        id,
        object: "chat.completion.chunk",
        created,
        model: entry.id,
        choices: [{ index: 0, delta, finish_reason: null }],
      })
      toolCalls.push({ id: String(event.id || ""), type: "function", function: { name: String(event.name || ""), arguments: argumentsText } })
      return
    }
    const call = { id: String(event.id || ""), type: "function", function: { name: String(event.name || ""), arguments: argumentsText } }
    toolCalls.push(call)
    message.tool_calls = toolCalls
  }

  const keepAlive = setInterval(() => {
    if (!streaming || res.writableEnded || res.destroyed) return
    if (res.headersSent) res.write(": keep-alive\n\n")
  }, 15_000)
  keepAlive.unref?.()

  try {
    for await (const event of streamAntigravityDirect({ entry, body, sessionId, signal, debug: onDebug })) {
      if (signal?.aborted || res.writableEnded || res.destroyed) return
      switch (event.type) {
        case "text-delta":
          if (typeof event.text === "string" && event.text) emitDelta({ content: event.text })
          break
        case "reasoning-delta":
          if (typeof event.text === "string" && event.text) emitDelta({ reasoning_content: event.text })
          break
        case "tool-call":
          emitToolCall(event)
          break
        case "media": {
          // Chat Completions has no generated-media part; leave a visible note.
          const note = "[Generated media returned by Antigravity was not attached by the OpenAI-compatible gateway.]"
          emitDelta({ content: note })
          break
        }
        case "finish":
          finishEvent = event
          break
        default:
          break
      }
      await drained(res)
      if (finishEvent) break
    }
    if (!finishEvent) {
      throw Object.assign(new Error("Antigravity direct stream ended before completion"), {
        reason: { _tag: "Provider", problem: "incomplete-stream" },
      })
    }

    const finishReason = finishReasonToOpenAI(finishEvent?.reason, hasToolCalls)
    const usage = directUsageToOpenAI(finishEvent?.usage)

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
        created,
        model: entry.id,
        choices: [{ index: 0, delta: sentRole ? {} : { role: "assistant", content: "" }, finish_reason: finishReason }],
        ...(usage ? { usage } : {}),
      })
      writeChunk(res, "[DONE]")
      if (!res.writableEnded) res.end()
      return
    }

    if (toolCalls.length > 0) message.tool_calls = toolCalls
    if (toolCalls.length > 0 && !message.content) message.content = null
    const payload = {
      id,
      object: "chat.completion",
      created,
      model: entry.id,
      choices: [{ index: 0, message, finish_reason: finishReason }],
      ...(usage ? { usage } : {}),
    }
    sendJson(res, 200, payload)
  } catch (error) {
    if (signal?.aborted || res.writableEnded || res.destroyed) return
    const failure = classifyAntigravityDirectError(error)
    onDebug?.("antigravity-direct error", { model: entry.id, status: failure.status, message: failure.message })
    if (streaming && res.headersSent) {
      writeChunk(res, { error: { message: failure.message, type: failure.type } })
      writeChunk(res, "[DONE]")
      if (!res.writableEnded) res.end()
      return
    }
    sendJson(res, failure.status, { error: { message: failure.message, type: failure.type } })
  } finally {
    clearInterval(keepAlive)
  }
}
