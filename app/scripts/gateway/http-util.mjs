// HTTP body parsing, bearer auth and session-id extraction for the gateway.

import crypto from "node:crypto"
import { MAX_BODY_BYTES } from "./constants.mjs"

function sendJson(res, status, payload) {
  if (res.writableEnded || res.destroyed || res.headersSent) return
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" })
  res.end(JSON.stringify(payload))
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on("data", (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        // Keep reading without storing so the client can receive the answer.
        chunks.length = 0
        const error = new Error("Request body is too large")
        error.status = 413
        reject(error)
        if (size > MAX_BODY_BYTES * 4) req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8")
      if (!raw.trim()) {
        resolve({})
        return
      }
      try {
        const parsed = JSON.parse(raw)
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          const error = new Error("Request body must be a JSON object")
          error.status = 400
          reject(error)
          return
        }
        if (parsed.model !== undefined && typeof parsed.model !== "string") {
          reject(Object.assign(new Error("model must be a string"), { status: 400 }))
          return
        }
        resolve(parsed)
      } catch (error) {
        const wrapped = new Error(`Invalid JSON body: ${error instanceof Error ? error.message : String(error)}`)
        wrapped.status = 400
        reject(wrapped)
      }
    })
    req.on("error", reject)
  })
}

const UPSTREAM_FETCH_TIMEOUT_MS = 120_000

/** Arms a connect/headers timeout on `controller`; call the returned clear fn once `fetch` resolves. */
function armFetchTimeout(controller, timeoutMs = UPSTREAM_FETCH_TIMEOUT_MS) {
  const timer = setTimeout(() => {
    try {
      controller.abort(new Error("Upstream request timed out before responding"))
    } catch {}
  }, timeoutMs)
  timer.unref?.()
  return () => clearTimeout(timer)
}

/**
 * `fetch` that tries once more when a kept-open connection turns out to be closed:
 * providers drop idle ones, and the request that reuses it fails without being read.
 */
async function fetchUpstream(url, init) {
  try {
    return await fetch(url, init)
  } catch (error) {
    if (init?.signal?.aborted || !["ECONNRESET", "EPIPE", "UND_ERR_SOCKET"].includes(error?.cause?.code)) throw error
    return fetch(url, init)
  }
}

function tokenMatches(value, token) {
  const actual = Buffer.from(String(value ?? ""))
  const expected = Buffer.from(String(token ?? ""))
  return actual.length === expected.length && actual.length > 0 && crypto.timingSafeEqual(actual, expected)
}

function authorized(req, token) {
  // Fail closed: a gateway with no configured token is not open to everyone.
  if (typeof token !== "string" || token.length === 0) return false
  const authorization = String(req.headers.authorization ?? "")
  if (authorization.startsWith("Bearer ") && tokenMatches(authorization.slice(7), token)) return true
  if (tokenMatches(req.headers["x-api-key"], token)) return true
  // Native Gemini clients send the key in `x-goog-api-key` or `?key=`.
  if (tokenMatches(req.headers["x-goog-api-key"], token)) return true
  try {
    const supplied = new URL(req.url ?? "/", "http://127.0.0.1").searchParams.get("key")
    if (supplied !== null && tokenMatches(supplied, token)) return true
  } catch {}
  return false
}

function fallbackSessionId(body) {
  try {
    const messages = Array.isArray(body?.messages) ? body.messages : []
    const firstUser = messages.find((message) => message?.role === "user")
    const seed = JSON.stringify(firstUser ?? messages[0] ?? body?.model ?? "opencode")
    const digest = crypto.createHash("sha256").update(seed).digest("hex").slice(0, 24)
    return `ses_${digest}`
  } catch {
    return `ses_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`
  }
}

function normalizeSessionId(value) {
  const raw = String(value ?? "").trim()
  if (!raw) return ""
  if (/^ses_[A-Za-z0-9_-]+$/.test(raw)) return raw
  return `ses_${crypto.createHash("sha256").update(raw).digest("hex").slice(0, 24)}`
}

function sessionIdFor(req, body) {
  // ATool's direct mode sends one fixed ID for everything, and programs opened back then
  // keep sending it. It does not tell conversations apart.
  const shared = String(req.headers["x-opencode-session"] || "").startsWith("ses_atool_")
  const header =
    (!shared && req.headers["x-opencode-session"]) ||
    req.headers["session-id"] ||
    req.headers["thread-id"] ||
    req.headers["x-antigravity-conversation-id"] ||
    req.headers["x-antigravity-session-id"] ||
    req.headers["x-claude-code-session-id"] ||
    req.headers["x-session-affinity"] ||
    body?.prompt_cache_key ||
    body?.client_metadata?.thread_id ||
    body?.client_metadata?.threadId
  if (typeof header === "string" && header.trim()) return normalizeSessionId(header)
  return fallbackSessionId(body)
}

export {
  sendJson,
  armFetchTimeout,
  fetchUpstream,
  readJsonBody,
  tokenMatches,
  authorized,
  fallbackSessionId,
  normalizeSessionId,
  sessionIdFor,
}
