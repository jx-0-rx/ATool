// ChatGPT plan models for ATool's gateway, using OpenAI's documented
// "Sign in with ChatGPT" flow for open-source, locally hosted apps:
// https://developers.openai.com/siwc/token-sharing-open-source
//
// ATool registers its own OAuth client and keeps its own credentials. It never
// reads or reuses Codex CLI or OpenCode logins. The calling harness (OpenCode,
// Antigravity, Claude Code) owns the system prompt, tools and agent loop; this
// module only supplies the model through the public Responses API.

import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { listenOnSafePort, readSseFrames, sendJson, writeChunk } from "./opencode-gateway-adapters.mjs"
import { attachmentAsText, attachmentText, drained, readParts, textOf, toDataUrl } from "./content-parts.mjs"

export const CHATGPT_PROVIDER_ID = "chatgpt"
export const CHATGPT_USAGE_URL = "https://chatgpt.com/settings/usage"

const APP_NAME = "ATool"
const AUTH_BASE = "https://auth.openai.com"
const API_BASE = "https://api.openai.com/v1"
const PLAN_SCOPE = "chatgpt.tokens.use.direct"
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`
const CALLBACK_PATH = "/auth/callback"
const REFRESH_MARGIN_MS = 5 * 60_000
const LOCK_STALE_MS = 60_000
const TOOL_NAMESPACE = "client"
const MAX_REMEMBERED_CALLS = 2000
const TERMINAL_REFRESH_ERRORS = new Set([
  "invalid_grant",
  "invalid_refresh_token",
  "token_expired",
  "refresh_token_expired",
  "refresh_token_invalidated",
  "refresh_token_reused",
])

// Overrides exist for offline tests only and must stay on loopback, so an
// environment variable can never send tokens to a remote host.
function loopbackOverride(name) {
  const raw = process.env[name]?.trim()
  if (!raw) return undefined
  const url = new URL(raw)
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1") {
    throw new Error(`${name} only accepts http://127.0.0.1 URLs`)
  }
  return raw.replace(/\/+$/, "")
}

function authBase() {
  return loopbackOverride("ATOOL_CHATGPT_AUTH_URL") || AUTH_BASE
}

function apiBase() {
  return loopbackOverride("ATOOL_CHATGPT_API_URL") || API_BASE
}

export function chatGptCredentialsFile() {
  const override = process.env.ATOOL_CHATGPT_CREDENTIALS?.trim()
  if (override) return path.resolve(override)
  const home = process.env.HOME || process.env.USERPROFILE || os.homedir()
  return path.join(home, ".config", "atool", "chatgpt-plan.json")
}

export function chatGptModelsCacheFile() {
  return path.join(path.dirname(chatGptCredentialsFile()), "chatgpt-plan-models.json")
}

/**
 * Synchronously read the metadata-only ChatGPT model catalog snapshot written by
 * `discoverChatGptModels()`. Returns an empty array when disconnected or absent.
 */
export function readCachedChatGptModels() {
  try {
    if (!chatGptStatus()?.connected) return []
    const parsed = JSON.parse(fs.readFileSync(chatGptModelsCacheFile(), "utf8"))
    const models = Array.isArray(parsed?.models) ? parsed.models : []
    return models.filter((model) => model && typeof model.id === "string" && model.id.trim())
  } catch {
    return []
  }
}

function writeChatGptModelsCache(models) {
  try {
    const file = chatGptModelsCacheFile()
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    const temp = `${file}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`
    fs.writeFileSync(temp, `${JSON.stringify({ updatedAt: Date.now(), models }, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    })
    try {
      fs.renameSync(temp, file)
    } catch {
      fs.rmSync(temp, { force: true })
    }
  } catch {}
}

function readRecord() {
  let text
  try {
    text = fs.readFileSync(chatGptCredentialsFile(), "utf8")
  } catch (error) {
    if (error?.code === "ENOENT") return {}
    throw error
  }
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed
  } catch {}
  throw new Error(`Could not parse ${chatGptCredentialsFile()}; delete it and run --chatgpt-login again.`)
}

function writeRecord(record) {
  const file = chatGptCredentialsFile()
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`
  try {
    fs.writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`, { encoding: "utf8", mode: 0o600 })
    fs.renameSync(temp, file)
  } catch (error) {
    fs.rmSync(temp, { force: true })
    throw error
  }
}

function withoutTokens(record) {
  const { access_token, refresh_token, id_token, expires_at, scopes, ...identity } = record
  return identity
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Refresh tokens rotate, so two processes must never refresh at the same time.
async function withCredentialLock(action) {
  const lock = `${chatGptCredentialsFile()}.lock`
  fs.mkdirSync(path.dirname(lock), { recursive: true, mode: 0o700 })
  const deadline = Date.now() + LOCK_STALE_MS + 5000
  while (true) {
    try {
      fs.closeSync(fs.openSync(lock, "wx", 0o600))
      break
    } catch (error) {
      if (error?.code !== "EEXIST" && error?.code !== "EPERM") throw error
      try {
        const info = fs.statSync(lock)
        if (Date.now() - info.mtimeMs > LOCK_STALE_MS) {
          // Rename the stale lock before deleting it, so a fresh lock created
          // concurrently is never removed by mistake.
          const stale = `${lock}.stale-${process.pid}-${crypto.randomBytes(4).toString("hex")}`
          try {
            fs.renameSync(lock, stale)
            const moved = fs.statSync(stale)
            if (moved.mtimeMs === info.mtimeMs && moved.ino === info.ino) {
              fs.rmSync(stale, { force: true })
            } else {
              try {
                fs.linkSync(stale, lock)
              } catch {}
              fs.rmSync(stale, { force: true })
            }
          } catch {}
        }
      } catch {}
      if (Date.now() > deadline) throw new Error("Timed out waiting for another ATool process to update ChatGPT credentials.")
      await delay(100)
    }
  }
  try {
    return await action()
  } finally {
    fs.rmSync(lock, { force: true })
  }
}

function planError(message, status, code) {
  return Object.assign(new Error(message), { status, code })
}

function signInAgainError(detail) {
  return planError(`${detail} To connect it, run: atool login chatgpt`, 401, "chatgpt_sign_in_required")
}

async function postForm(url, fields) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(fields).toString(),
    signal: AbortSignal.timeout(30_000),
  })
  const text = await response.text()
  let body
  try {
    body = text ? JSON.parse(text) : {}
  } catch {
    body = {}
  }
  return { ok: response.ok, status: response.status, body }
}

function oauthErrorCode(body) {
  return String((typeof body?.error === "string" ? body.error : body?.error?.code) || body?.code || "")
}

function tokenFields(body) {
  return {
    access_token: body.access_token,
    expires_at: Date.now() + (Number(body.expires_in) || 3600) * 1000,
    saved_at: new Date().toISOString(),
  }
}

// ---------------------------------------------------------------------------
// Sign-in, refresh and sign-out
// ---------------------------------------------------------------------------

function decodeJwtPart(part) {
  return JSON.parse(Buffer.from(String(part), "base64url").toString("utf8"))
}

async function validateIdToken(idToken, { clientId, nonce }) {
  const parts = String(idToken || "").split(".")
  if (parts.length !== 3) throw new Error("OpenAI did not return a valid ID token.")
  const header = decodeJwtPart(parts[0])
  if (header.alg !== "RS256") throw new Error(`Unexpected ID token algorithm '${header.alg}'.`)
  const response = await fetch(`${authBase()}/.well-known/jwks.json`, { signal: AbortSignal.timeout(15_000) })
  if (!response.ok) throw new Error(`Could not load OpenAI signing keys (HTTP ${response.status}).`)
  const { keys } = await response.json()
  const jwk = (Array.isArray(keys) ? keys : []).find((key) => key.kid === header.kid)
  if (!jwk) throw new Error("The ID token was signed with an unknown key.")
  const verified = crypto.verify(
    "RSA-SHA256",
    Buffer.from(`${parts[0]}.${parts[1]}`),
    crypto.createPublicKey({ key: jwk, format: "jwk" }),
    Buffer.from(parts[2], "base64url"),
  )
  if (!verified) throw new Error("The ID token signature is invalid.")
  const claims = decodeJwtPart(parts[1])
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  if (claims.iss !== authBase()) throw new Error("The ID token issuer is invalid.")
  if (!audience.includes(clientId)) throw new Error("The ID token was issued to a different client.")
  if (!(Number(claims.exp) * 1000 > Date.now() - 60_000)) throw new Error("The ID token has expired.")
  if (claims.nonce !== nonce) throw new Error("The ID token nonce does not match this sign-in.")
  if (!claims.sub) throw new Error("The ID token has no subject.")
  return claims
}

function openBrowser(url) {
  if (process.env.ATOOL_CHATGPT_NO_BROWSER === "1") return
  const [command, args] =
    process.platform === "win32"
      ? ["rundll32.exe", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]]
  const child = spawn(command, args, { stdio: "ignore", detached: true, windowsHide: true })
  child.on("error", () => {})
  child.unref()
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character])
}

function callbackPage(res, status, title, detail) {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    connection: "close",
  })
  res.end(
    `<!doctype html><meta charset="utf-8"><title>ATool</title><body style="font-family:system-ui;max-width:34rem;margin:15vh auto;padding:0 1rem"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p></body>`,
  )
}

function startCallbackListener(state) {
  let settle
  const result = new Promise((resolve, reject) => {
    settle = { resolve, reject }
  })
  result.catch(() => {})
  const server = http.createServer((req, res) => {
    let url
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1")
    } catch {
      callbackPage(res, 400, "Bad request", "This address only handles ATool sign-in.")
      return
    }
    if (req.method !== "GET" || url.pathname !== CALLBACK_PATH) {
      callbackPage(res, 404, "Not found", "This address only handles ATool sign-in.")
      return
    }
    // Ignore anything that is not the browser returning from this attempt.
    if (url.searchParams.get("state") !== state) {
      callbackPage(res, 400, "Sign-in not recognized", "Start again from ATool.")
      return
    }
    const error = url.searchParams.get("error")
    if (error) {
      callbackPage(res, 200, "Sign-in cancelled", "ATool was not connected. You can close this tab.")
      settle.reject(
        new Error(error === "access_denied" ? "ChatGPT sign-in was declined." : `ChatGPT sign-in failed (${error.slice(0, 80)}).`),
      )
      return
    }
    const code = url.searchParams.get("code")
    if (!code) {
      callbackPage(res, 400, "Sign-in incomplete", "OpenAI returned no authorization code.")
      settle.reject(new Error("OpenAI returned no authorization code."))
      return
    }
    callbackPage(res, 200, "Almost done", "Return to ATool to confirm the connection. You can close this tab.")
    settle.resolve({ code, clientId: url.searchParams.get("client_id") || undefined })
  })
  return { server, result, reject: (error) => settle.reject(error) }
}

export async function signInWithChatGpt({ log = console.log, timeoutMs = 10 * 60_000 } = {}) {
  try {
    return await attemptSignIn({ log, timeoutMs })
  } catch (error) {
    if (error?.code !== "invalid_grant") throw error
    // OpenAI's documented recovery: discard the code and authorize once more
    // with the client ID that was just issued.
    log(error.message)
    log("Trying once more; approve again if the browser asks.")
    return attemptSignIn({ log, timeoutMs })
  }
}

async function attemptSignIn({ log, timeoutMs }) {
  const saved = readRecord()
  let hostId = saved.ext_agent_host_id || `urn:uuid:${crypto.randomUUID()}`
  if (!saved.ext_agent_host_id) {
    await withCredentialLock(() => {
      const current = readRecord()
      if (current.ext_agent_host_id) hostId = current.ext_agent_host_id
      else writeRecord({ ...current, ext_agent_host_id: hostId })
    })
  }

  const state = crypto.randomBytes(24).toString("base64url")
  const nonce = crypto.randomBytes(24).toString("base64url")
  const verifier = crypto.randomBytes(48).toString("base64url")
  const listener = startCallbackListener(state)
  const port = await listenOnSafePort(listener.server)
  const timer = setTimeout(() => listener.reject(new Error("Timed out waiting for ChatGPT sign-in.")), timeoutMs)
  try {
    const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`
    const url = new URL(`${authBase()}/api/accounts/authorize`)
    const params = {
      client_id: saved.client_id || "dynamic_agent_client",
      ...(saved.client_id ? {} : { agent_name_hint: APP_NAME }),
      ext_agent_host_id: hostId,
      response_type: "code",
      redirect_uri: redirectUri,
      scope: SCOPES,
      resource: API_BASE,
      state,
      nonce,
      code_challenge_method: "S256",
      code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"),
    }
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value)
    log("Continue with ChatGPT in the browser window on this computer.")
    log(`If it does not open, visit:\n${url}`)
    // The ID token hint skips account selection but must not reach logs.
    const browserUrl = new URL(url)
    if (saved.client_id && saved.id_token) browserUrl.searchParams.set("id_token_hint", saved.id_token)
    openBrowser(browserUrl.toString())

    const callback = await listener.result
    if (saved.client_id && callback.clientId && callback.clientId !== saved.client_id) {
      throw new Error("OpenAI returned a different client registration; the saved account was not changed.")
    }
    const clientId = saved.client_id || callback.clientId
    if (!clientId || clientId === "dynamic_agent_client") {
      throw new Error("OpenAI did not return a client registration for ATool.")
    }
    const exchange = await postForm(`${authBase()}/api/accounts/oauth/token`, {
      grant_type: "authorization_code",
      client_id: clientId,
      code: callback.code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
      resource: API_BASE,
    })
    if (!exchange.ok || !exchange.body.access_token) {
      const code = oauthErrorCode(exchange.body)
      if (code === "invalid_grant" && !saved.client_id) {
        await withCredentialLock(() => {
          const current = readRecord()
          if (!current.client_id) writeRecord({ ext_agent_host_id: current.ext_agent_host_id || hostId, client_id: clientId })
        })
      }
      const detail = [exchange.body.error_description, exchange.body.error?.message].find((value) => typeof value === "string")
      throw planError(
        `ChatGPT sign-in could not be completed (${code || `HTTP ${exchange.status}`}${detail ? `: ${detail.slice(0, 200)}` : ""}).`,
        exchange.status,
        code,
      )
    }
    const claims = await validateIdToken(exchange.body.id_token, { clientId, nonce })
    if (saved.subject && saved.subject !== claims.sub) {
      throw new Error("You signed in with a different ChatGPT account. Run --chatgpt-logout --forget first to switch accounts.")
    }
    const scopes = String(exchange.body.scope || "").split(/\s+/).filter(Boolean)
    const record = {
      issuer: claims.iss,
      subject: claims.sub,
      ...(typeof claims.email === "string" ? { email: claims.email } : {}),
      client_id: clientId,
      ext_agent_host_id: hostId,
      scopes,
      id_token: exchange.body.id_token,
      refresh_token: exchange.body.refresh_token,
      ...tokenFields(exchange.body),
    }
    await withCredentialLock(() => writeRecord(record))
    return { email: record.email, planEnabled: scopes.includes(PLAN_SCOPE), firstSignIn: !saved.subject }
  } finally {
    clearTimeout(timer)
    listener.server.close()
    listener.server.closeAllConnections?.()
  }
}

let refreshInFlight

async function refreshTokens(staleToken) {
  return withCredentialLock(async () => {
    const record = readRecord()
    // Another process may have refreshed while this one waited for the lock.
    if (record.access_token && record.access_token !== staleToken && record.expires_at > Date.now() + 30_000) {
      return record.access_token
    }
    if (!record.refresh_token || !record.client_id) throw signInAgainError("ChatGPT is not connected.")
    const result = await postForm(`${authBase()}/api/accounts/oauth/token`, {
      grant_type: "refresh_token",
      client_id: record.client_id,
      refresh_token: record.refresh_token,
      resource: API_BASE,
    })
    if (!result.ok || !result.body.access_token) {
      const code = oauthErrorCode(result.body)
      if (TERMINAL_REFRESH_ERRORS.has(code)) {
        writeRecord(withoutTokens(record))
        throw signInAgainError("The ChatGPT connection expired or was removed.")
      }
      throw planError(`Could not renew the ChatGPT connection (${code || `HTTP ${result.status}`}). Try again shortly.`, 503, code)
    }
    writeRecord({
      ...record,
      ...tokenFields(result.body),
      refresh_token: result.body.refresh_token || record.refresh_token,
      ...(result.body.id_token ? { id_token: result.body.id_token } : {}),
      ...(result.body.scope ? { scopes: String(result.body.scope).split(/\s+/).filter(Boolean) } : {}),
    })
    return result.body.access_token
  })
}

export async function chatGptAccessToken({ rejectedToken } = {}) {
  const record = readRecord()
  if (!record.access_token) throw signInAgainError("ChatGPT is not connected.")
  if (!record.scopes?.includes(PLAN_SCOPE)) {
    throw planError(
      "ATool is signed in, but permission to use your ChatGPT plan was not granted. Run --chatgpt-login and allow it.",
      403,
      "chatgpt_plan_not_enabled",
    )
  }
  const usable = record.access_token !== rejectedToken
  if (usable && record.expires_at > Date.now() + REFRESH_MARGIN_MS) return record.access_token
  refreshInFlight ??= refreshTokens(record.access_token).finally(() => {
    refreshInFlight = undefined
  })
  try {
    return await refreshInFlight
  } catch (error) {
    // A temporary failure does not invalidate a token that still works.
    if (usable && error?.status !== 401 && record.expires_at > Date.now() + 30_000) return record.access_token
    throw error
  }
}

export function chatGptStatus() {
  const record = readRecord()
  return {
    connected: Boolean(record.access_token),
    planEnabled: Boolean(record.access_token && record.scopes?.includes(PLAN_SCOPE)),
    email: record.email,
    file: chatGptCredentialsFile(),
  }
}

export async function signOutOfChatGpt({ forget = false } = {}) {
  if (!fs.existsSync(chatGptCredentialsFile())) return { changed: false, revoked: false }
  return withCredentialLock(async () => {
    const record = readRecord()
    let revoked = !record.refresh_token
    for (let attempt = 0; !revoked && attempt < 3; attempt++) {
      if (attempt > 0) await delay(500 * attempt)
      try {
        const result = await postForm(`${authBase()}/api/accounts/oauth/revoke`, {
          token: record.refresh_token,
          token_type_hint: "refresh_token",
          client_id: record.client_id,
        })
        revoked = result.ok
        if (!result.ok && result.status < 500) break
      } catch {}
    }
    // Keep the client registration so signing in again does not create another.
    if (forget) writeRecord(record.ext_agent_host_id ? { ext_agent_host_id: record.ext_agent_host_id } : {})
    else writeRecord(withoutTokens(record))
    try {
      fs.rmSync(chatGptModelsCacheFile(), { force: true })
    } catch {}
    return { changed: Boolean(record.access_token || record.refresh_token), revoked }
  })
}

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

async function authorizedFetch(pathname, init = {}) {
  const send = (token) =>
    fetch(`${apiBase()}${pathname}`, {
      ...init,
      headers: { ...init.headers, authorization: `Bearer ${token}`, "user-agent": "atool-gateway" },
    })
  const token = await chatGptAccessToken()
  const response = await send(token)
  if (response.status !== 401) return response
  const renewed = await chatGptAccessToken({ rejectedToken: token })
  await response.body?.cancel().catch(() => {})
  return send(renewed)
}

export async function discoverChatGptModels() {
  const response = await authorizedFetch("/models", { signal: AbortSignal.timeout(20_000) })
  if (!response.ok) {
    const failure = describeFailure(response.status, await response.text().catch(() => ""))
    throw planError(failure.message, failure.status, failure.code)
  }
  const payload = await response.json()
  const models = (Array.isArray(payload?.models) ? payload.models : [])
    .filter((model) => model?.visibility === "list" && typeof model.slug === "string" && model.slug)
    .map((model) => ({
      id: model.slug,
      name: typeof model.display_name === "string" && model.display_name ? model.display_name : model.slug,
      description: typeof model.description === "string" ? model.description : "",
      context: Number(model.context_window) || undefined,
      inputModalities: Array.isArray(model.input_modalities) ? model.input_modalities : ["text", "image"],
      reasoning: Array.isArray(model.supported_reasoning_levels) && model.supported_reasoning_levels.length > 0,
    }))
  if (models.length > 0) writeChatGptModelsCache(models)
  return models
}

// ---------------------------------------------------------------------------
// Chat Completions <-> Responses
// ---------------------------------------------------------------------------

// Clients speaking Chat Completions cannot carry encrypted reasoning items, but
// the model needs them back together with its tool results.
const rememberedCalls = new Map()

function rememberCall(callId, value) {
  rememberedCalls.delete(callId)
  rememberedCalls.set(callId, value)
  if (rememberedCalls.size > MAX_REMEMBERED_CALLS) rememberedCalls.delete(rememberedCalls.keys().next().value)
}

function inputPart(part) {
  if (part.kind === "text") return { type: "input_text", text: part.text }
  const source = toDataUrl(part)
  if (part.kind === "image" && source) return { type: "input_image", image_url: source, detail: part.detail || "auto" }
  if ((part.kind === "pdf" || part.kind === "file") && attachmentText(part) === undefined && source) {
    return { type: "input_file", ...(part.data ? { filename: part.name || "file", file_data: source } : { file_url: source }) }
  }
  return { type: "input_text", text: attachmentAsText(part) }
}

function inputParts(content) {
  return readParts(content).map(inputPart)
}

function toolOutput(message) {
  const parts = inputParts(message.content)
  if (parts.some((part) => part.type !== "input_text")) return parts
  const text = parts.map((part) => part.text).join("\n")
  return message.is_error === true && !/^\W*error\b/i.test(text) ? `Error: ${text}` : text
}

function assistantItems(message, model) {
  const items = []
  const calls = (Array.isArray(message.tool_calls) ? message.tool_calls : []).map((call) => {
    const id = String(call?.id || `call_${crypto.randomUUID().replace(/-/g, "")}`)
    const remembered = rememberedCalls.get(id)
    return { call, id, remembered, reasoning: remembered?.model === model ? remembered.reasoning : [] }
  })
  if (calls.length > 0) items.push(...calls[0].reasoning)
  const text = textOf(message.content)
  if (text) items.push({ type: "message", role: "assistant", content: [{ type: "output_text", text }] })
  calls.forEach(({ call, id, remembered, reasoning }, index) => {
    if (index > 0) items.push(...reasoning)
    const namespace = remembered ? remembered.namespace : TOOL_NAMESPACE
    const args = call?.function?.arguments
    items.push({
      type: "function_call",
      call_id: id,
      name: String(call?.function?.name || "tool"),
      ...(namespace ? { namespace } : {}),
      arguments: typeof args === "string" ? args || "{}" : JSON.stringify(args ?? {}),
    })
  })
  return items
}

function responseFormat(format) {
  if (format?.type === "json_object") return { format: { type: "json_object" } }
  if (format?.type === "json_schema" && format.json_schema) return { format: { type: "json_schema", ...format.json_schema } }
  return undefined
}

export function buildChatGptRequest(model, body) {
  const instructions = []
  const input = []
  for (const message of Array.isArray(body.messages) ? body.messages : []) {
    if (!message || typeof message !== "object") continue
    if (message.role === "system" || message.role === "developer") {
      const text = textOf(message.content)
      if (!text) continue
      if (input.length === 0) instructions.push(text)
      else input.push({ type: "message", role: "developer", content: [{ type: "input_text", text }] })
    } else if (message.role === "assistant") {
      input.push(...assistantItems(message, model))
    } else if (message.role === "tool") {
      input.push({
        type: "function_call_output",
        call_id: String(message.tool_call_id || ""),
        output: toolOutput(message),
      })
    } else {
      const content = inputParts(message.content)
      if (content.length > 0) input.push({ type: "message", role: "user", content })
    }
  }

  // Sampling, token-limit and stop fields are rejected by this route, so they
  // are intentionally not forwarded.
  const request = { model, input, store: false, stream: true, include: ["reasoning.encrypted_content"] }
  if (instructions.length > 0) request.instructions = instructions.join("\n\n")
  if (typeof body.reasoning_effort === "string" && body.reasoning_effort) {
    request.reasoning = { effort: body.reasoning_effort }
  }
  const text = responseFormat(body.response_format)
  if (text) request.text = text

  let functions = (Array.isArray(body.tools) ? body.tools : [])
    .filter((tool) => tool?.type === "function" && tool.function?.name)
    .map((tool) => ({
      type: "function",
      name: tool.function.name,
      ...(tool.function.description ? { description: tool.function.description } : {}),
      parameters: tool.function.parameters || { type: "object", properties: {} },
      strict: tool.function.strict === true,
    }))
  let choice = body.tool_choice
  const forced = typeof choice === "object" ? choice?.function?.name || choice?.name : undefined
  if (forced) {
    functions = functions.filter((tool) => tool.name === forced)
    choice = "required"
  }
  if (functions.length > 0) {
    request.tools = [
      {
        type: "namespace",
        name: TOOL_NAMESPACE,
        description: "Tools provided by the calling application.",
        tools: functions,
      },
    ]
    if (typeof choice === "string") request.tool_choice = choice
    if (typeof body.parallel_tool_calls === "boolean") request.parallel_tool_calls = body.parallel_tool_calls
  }
  return request
}

function describeFailure(status, raw) {
  let payload = raw
  if (typeof raw === "string") {
    try {
      payload = JSON.parse(raw)
    } catch {
      payload = {}
    }
  }
  const error = payload?.error && typeof payload.error === "object" ? payload.error : payload
  const code = typeof error?.code === "string" ? error.code : ""
  const detail = [error?.message, payload?.detail].find((value) => typeof value === "string" && value) || ""
  const knownStatus = {
    subscription_sharing_usage_limit_exceeded: 429,
    rate_limit_exceeded: 429,
    subscription_sharing_usage_unavailable: 503,
    subscription_sharing_user_unavailable: 503,
    subscription_sharing_unsupported_capability: 400,
    context_length_exceeded: 400,
  }[code]
  let message = detail || `ChatGPT returned ${status ? `HTTP ${status}` : "an error"}.`
  if (code === "subscription_sharing_usage_limit_exceeded") {
    message = `ChatGPT usage limit reached for your plan or for ATool. Manage usage: ${CHATGPT_USAGE_URL}`
  } else if (code === "subscription_sharing_user_not_eligible") {
    message = "This ChatGPT account or workspace cannot share its plan with other apps."
  } else if (error?.param) {
    message += ` (parameter: ${error.param})`
  }
  return { message, code: code || undefined, status: knownStatus || status || 502 }
}

function chatUsage(usage) {
  const prompt = Number(usage?.input_tokens) || 0
  const completion = Number(usage?.output_tokens) || 0
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: Number(usage?.total_tokens) || prompt + completion,
    prompt_tokens_details: { cached_tokens: Number(usage?.input_tokens_details?.cached_tokens) || 0 },
    completion_tokens_details: { reasoning_tokens: Number(usage?.output_tokens_details?.reasoning_tokens) || 0 },
  }
}

// Reads the Responses stream and reports Chat Completions deltas. Only
// response.completed or response.incomplete counts as success.
async function readResponsesStream(stream, model, onDelta, waitForClient) {
  const calls = new Map()
  let reasoning = []
  const startCall = (event) => {
    const existing = calls.get(event.output_index)
    if (existing) return existing
    const call = { index: calls.size, sentArguments: false }
    calls.set(event.output_index, call)
    onDelta({
      tool_calls: [
        { index: call.index, id: event.item.call_id, type: "function", function: { name: event.item.name, arguments: "" } },
      ],
    })
    return call
  }
  const sendArguments = (call, value) => {
    if (!call || !value) return
    call.sentArguments = true
    onDelta({ tool_calls: [{ index: call.index, function: { arguments: value } }] })
  }
  for await (const frame of readSseFrames(stream)) {
    let event
    try {
      event = JSON.parse(frame.data)
    } catch {
      continue
    }
    await waitForClient?.()
    switch (event?.type || frame.event) {
      case "response.output_text.delta":
      case "response.refusal.delta":
        if (event.delta) onDelta({ content: event.delta })
        break
      case "response.reasoning_summary_text.delta":
        if (event.delta) onDelta({ reasoning_content: event.delta })
        break
      case "response.output_item.added":
        if (event.item?.type === "function_call") startCall(event)
        break
      case "response.function_call_arguments.delta":
        sendArguments(calls.get(event.output_index), event.delta)
        break
      case "response.output_item.done": {
        const item = event.item
        if (item?.type === "reasoning" && item.encrypted_content) {
          reasoning.push({ type: "reasoning", summary: item.summary || [], encrypted_content: item.encrypted_content })
        } else if (item?.type === "function_call") {
          const call = startCall(event)
          if (!call.sentArguments) sendArguments(call, item.arguments)
          rememberCall(item.call_id, { model, namespace: item.namespace, reasoning })
          reasoning = []
        }
        break
      }
      case "response.completed":
        return { finishReason: calls.size > 0 ? "tool_calls" : "stop", usage: chatUsage(event.response?.usage) }
      case "response.incomplete":
        return {
          finishReason: event.response?.incomplete_details?.reason === "content_filter" ? "content_filter" : "length",
          usage: chatUsage(event.response?.usage),
        }
      case "response.failed":
        throw Object.assign(new Error("failed"), { failure: describeFailure(0, { error: event.response?.error }) })
      case "error":
        throw Object.assign(new Error("failed"), { failure: describeFailure(0, event) })
    }
  }
  throw new Error("The ChatGPT response ended before it was complete.")
}

function errorPayload({ message, code }) {
  return { error: { message, type: "upstream_error", ...(code ? { code } : {}) } }
}

export async function handleChatGptChat({ entry, body, res, signal, debug }) {
  const model = entry.upstreamId
  const id = `chatcmpl-${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`
  const created = Math.floor(Date.now() / 1000)
  const message = { role: "assistant", content: "" }
  const chunk = (delta, finishReason = null, extra = {}) => {
    // Headers wait for the first output so early failures keep a real status.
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
      created,
      model: entry.id,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...extra,
    })
  }
  const collect = (delta) => {
    if (delta.content) message.content += delta.content
    if (delta.reasoning_content) message.reasoning_content = (message.reasoning_content || "") + delta.reasoning_content
    for (const call of delta.tool_calls || []) {
      message.tool_calls ??= []
      if (call.id) message.tool_calls[call.index] = { id: call.id, type: call.type, function: { ...call.function } }
      else message.tool_calls[call.index].function.arguments += call.function.arguments
    }
  }
  // Long reasoning can be silent for minutes; keep the client connection alive.
  const keepAlive = setInterval(() => {
    if (body.stream !== true || res.writableEnded || res.destroyed) return
    if (res.headersSent) res.write(": keep-alive\n\n")
    else if (upstreamAccepted) chunk({})
  }, 15_000)
  let upstreamAccepted = false
  try {
    const upstream = await authorizedFetch("/responses", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify(buildChatGptRequest(model, body)),
      signal,
    })
    if (!upstream.ok) {
      const failure = describeFailure(upstream.status, await upstream.text().catch(() => ""))
      debug?.("chatgpt error", { status: upstream.status, code: failure.code, request: upstream.headers.get("x-request-id") })
      sendJson(res, failure.status, errorPayload(failure))
      return
    }
    upstreamAccepted = true
    const streaming = body.stream === true
    const result = await readResponsesStream(upstream.body, model, streaming ? chunk : collect, () => drained(res))
    if (streaming) {
      chunk({}, result.finishReason, { usage: result.usage })
      writeChunk(res, "[DONE]")
      res.end()
      return
    }
    if (message.tool_calls && !message.content) message.content = null
    sendJson(res, 200, {
      id,
      object: "chat.completion",
      created,
      model: entry.id,
      choices: [{ index: 0, message, finish_reason: result.finishReason }],
      usage: result.usage,
    })
  } catch (error) {
    if (signal?.aborted || res.writableEnded || res.destroyed) return
    const failure = error?.failure || {
      message: error instanceof Error ? error.message : String(error),
      code: typeof error?.code === "string" ? error.code : undefined,
      status: Number(error?.status) || 502,
    }
    debug?.("chatgpt error", { status: failure.status, code: failure.code })
    if (!res.headersSent) {
      sendJson(res, failure.status, errorPayload(failure))
      return
    }
    writeChunk(res, errorPayload(failure))
    writeChunk(res, "[DONE]")
    res.end()
  } finally {
    clearInterval(keepAlive)
  }
}
