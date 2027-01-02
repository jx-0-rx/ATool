// Local HTTP gateway server and its request routing.

import http from "node:http"
import {
  buildUpstreamRequest,
  listenOnSafePort,
  relayUpstreamResponse,
} from "../opencode-gateway-adapters.mjs"
import {
  disposeAntigravityAcpRuntime,
  handleAntigravityAcpChat,
} from "../antigravity-harness.mjs"
import { CHATGPT_PROVIDER_ID, handleChatGptChat } from "../chatgpt-plan.mjs"
import { closeAllCodexHarnessSessions, handleCodexHarnessChat } from "../codex-harness.mjs"
import { handleOpenCodeHarnessChat } from "../opencode-harness.mjs"
import { disposeOpenCodeAcpRuntime, handleOpenCodeAcpChat } from "../opencode-acp.mjs"
import { handleAntigravityDirectChat } from "./antigravity-direct.mjs"
import { clientAbortSignal, handleAnthropicMessages } from "./anthropic.mjs"
import { annotateCatalogEntry } from "./descriptors.mjs"
import { localCatalogSignature } from "./local-providers.mjs"
import { ATTACHMENT_KINDS } from "./models.mjs"
import { readOpenCodeService } from "./providers.mjs"
import { handleResponses } from "./responses.mjs"
import { buildResponsesUpstreamRequest, relayResponsesUpstream } from "./responses-upstream.mjs"
import {
  geminiModelsList,
  handleGeminiGenerate,
  parseGeminiModelPath,
  sendGeminiError,
} from "./gemini-inbound.mjs"
import { ALL_PROVIDERS, CODEX_PROVIDER_ID, SERVICE_NAME } from "./constants.mjs"
import { armFetchTimeout, fetchUpstream, authorized, readJsonBody, sendJson, sessionIdFor } from "./http-util.mjs"
import { readDisabledProviders } from "./state.mjs"
import { errorText, debug, uniqueStrings } from "./util.mjs"
import { isTextOnlyBridge } from "./catalog.mjs"

const CATALOG_MAX_AGE_MS = 5 * 60_000

/** `loadCatalog` keeps a long-running gateway up to date with the providers in OpenCode. */
function createGatewayServer({ token, options, catalog, loadCatalog }) {
  const withHarness = (entries) => (Array.isArray(entries) ? entries.map(annotateCatalogEntry) : [])
  catalog = withHarness(catalog)
  let modelById = new Map(catalog.map((entry) => [entry.id, entry]))
  let loadedAt = Array.isArray(catalog) && catalog.length > 0 ? Date.now() : 0
  let loading
  let localSignature = loadCatalog ? localCatalogSignature() : ""
  const reload = (signature = localCatalogSignature()) => {
    loading ??= (async () => {
      try {
        const next = await loadCatalog()
        catalog = withHarness(next)
        modelById = new Map(catalog.map((entry) => [entry.id, entry]))
        loadedAt = Date.now()
      } catch (error) {
        // Record the attempted signature so a broken local config does not
        // trigger a full reload on every subsequent request.
        localSignature = signature
        throw error
      }
      localSignature = localCatalogSignature()
    })().finally(() => {
      loading = undefined
    })
    return loading
  }
  const RELOAD_THROTTLE_MS = 5_000
  const unknownReloadAt = new Map()
  const catalogFor = async (requested) => {
    if (!loadCatalog) return
    const signature = localCatalogSignature()
    const localChanged = signature !== localSignature
    const unknownModel = requested && !findModel(requested)
    // Throttle repeated reloads for the *same* unknown model, not globally:
    // a provider connected moments ago must still be picked up on first use.
    let unknownDue = false
    if (unknownModel) {
      const now = Date.now()
      unknownDue = now - (unknownReloadAt.get(requested) || 0) >= RELOAD_THROTTLE_MS
      if (unknownDue) {
        unknownReloadAt.set(requested, now)
        if (unknownReloadAt.size > 100) {
          for (const [model, at] of unknownReloadAt) if (now - at >= RELOAD_THROTTLE_MS) unknownReloadAt.delete(model)
        }
      }
    }
    if (!loadedAt || localChanged || unknownDue) {
      const soft = Boolean(loadedAt)
      try {
        await reload(signature)
        if (requested && findModel(requested)) unknownReloadAt.delete(requested)
      } catch (error) {
        if (!soft) throw error
        debug("catalog refresh failed", String(error))
      }
    } else if (Date.now() - loadedAt > CATALOG_MAX_AGE_MS) {
      reload(signature).catch((error) => debug("catalog refresh failed", String(error)))
    }
  }
  const findModel = (requested) => {
    const raw = String(requested ?? "").trim()
    const exact = modelById.get(raw)
    if (exact) return exact
    const hashIdx = raw.indexOf("#")
    const id = hashIdx > 0 ? raw.slice(0, hashIdx).trim() : raw
    const hashVariant = hashIdx > 0 ? raw.slice(hashIdx + 1).trim().toLowerCase() : ""
    const byBase = modelById.get(id)
    if (byBase) return hashVariant ? { ...byBase, variant: hashVariant } : byBase
    const candidates = catalog.filter((item) => item.upstreamId === id || `${item.providerId}/${item.upstreamId}` === id)
    if (candidates.length === 1) return hashVariant ? { ...candidates[0], variant: hashVariant } : candidates[0]
    return undefined
  }
  const isDisabled = (entry) => options.provider === ALL_PROVIDERS && readDisabledProviders().has(entry.providerId)
  /** The model a Messages or Responses request goes to and the attachments it takes. */
  const target = (requested) => {
    const entry = findModel(requested)
    return {
      entry: entry && !isDisabled(entry) ? entry : undefined,
      inputs: new Set(isTextOnlyBridge(entry) ? [] : (entry?.inputs ?? ATTACHMENT_KINDS)),
    }
  }
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      if (req.method === "GET" && (url.pathname === "/health" || url.pathname === "/")) {
        // Unauthenticated callers only learn that the gateway is alive.
        const details = { ok: true, service: SERVICE_NAME }
        if (authorized(req, token)) {
          const visible = catalog.filter((entry) => !isDisabled(entry))
          details.provider = options.provider
          details.providers = uniqueStrings(visible.map((entry) => entry.providerId))
          details.models = visible.length
          details.harnessOwners = uniqueStrings(visible.map((entry) => entry.harness?.owner || "host"))
          details.connectionModes = uniqueStrings(visible.map((entry) => entry.harness?.mode || "gateway-proxy"))
        }
        sendJson(res, 200, details)
        return
      }
      if (!authorized(req, token)) {
        sendJson(res, 401, { error: { message: "Invalid or missing gateway token", type: "authentication_error" } })
        return
      }
      if (
        req.method === "GET" &&
        (url.pathname === "/v1/models" ||
          url.pathname === "/models" ||
          url.pathname === "/v1beta/models" ||
          url.pathname === "/v1/codex-models" ||
          url.pathname === "/v1/chatgpt-models")
      ) {
        await catalogFor()
        const onlyProvider = { "/v1/codex-models": CODEX_PROVIDER_ID, "/v1/chatgpt-models": CHATGPT_PROVIDER_ID }[
          url.pathname
        ]
        const listed = catalog.filter(
          (entry) => !isDisabled(entry) && (!onlyProvider || entry.providerId === onlyProvider),
        )
        if (url.pathname === "/v1beta/models") {
          sendJson(res, 200, geminiModelsList(listed))
          return
        }
        const data = listed.map((entry) => ({
          id: onlyProvider ? entry.upstreamId : entry.antigravity.modelId,
          type: "model",
          object: "model",
          created: 0,
          created_at: new Date(0).toISOString(),
          owned_by: entry.providerId || "opencode",
          display_name: entry.antigravity.displayName,
          description: entry.antigravity.description,
          atool_harness: entry.harness,
          atool_capabilities: entry.capabilities,
        }))
        sendJson(res, 200, {
          object: "list",
          data,
          has_more: false,
          first_id: data[0]?.id ?? null,
          last_id: data.at(-1)?.id ?? null,
        })
        return
      }
      if (
        req.method === "POST" &&
        (url.pathname === "/v1/messages" ||
          url.pathname === "/messages" ||
          url.pathname === "/v1/messages/count_tokens" ||
          url.pathname === "/messages/count_tokens")
      ) {
        const body = await readJsonBody(req)
        await catalogFor(body.model)
        await handleAnthropicMessages(req, res, body, { token, ...target(body.model) })
        return
      }
      if (req.method === "POST" && (url.pathname === "/v1/responses" || url.pathname === "/responses")) {
        const body = await readJsonBody(req)
        await catalogFor(body.model)
        await handleResponses(req, res, body, { token, ...target(body.model) })
        return
      }
      const geminiRoute = req.method === "POST" ? parseGeminiModelPath(url.pathname) : undefined
      if (geminiRoute) {
        const body = await readJsonBody(req)
        await catalogFor(geminiRoute.model)
        const entry = findModel(geminiRoute.model)
        if (!entry) {
          sendGeminiError(res, 404, `Unknown model '${geminiRoute.model}'. Run with --list-models to see configured gateway IDs.`)
          return
        }
        if (isDisabled(entry)) {
          sendGeminiError(res, 403, `Provider '${entry.providerId}' is disabled in the ATool gateway.`)
          return
        }
        await handleGeminiGenerate(req, res, body, {
          token,
          entry,
          model: geminiRoute.model,
          stream: geminiRoute.stream,
          altSse: url.searchParams.get("alt") === "sse",
        })
        return
      }
      if (
        req.method === "POST" &&
        (url.pathname === "/v1/chat/completions" || url.pathname === "/chat/completions")
      ) {
        const body = await readJsonBody(req)
        const requestedModel = String(body.model ?? "").trim()
        if (!requestedModel) {
          sendJson(res, 400, { error: { message: "model is required", type: "invalid_request_error" } })
          return
        }
        await catalogFor(requestedModel)
        const entry = findModel(requestedModel)
        if (!entry) {
          sendJson(res, 404, {
            error: {
              message: `Unknown model '${requestedModel}'. Run with --list-models to see configured gateway IDs.`,
              type: "not_found_error",
            },
          })
          return
        }
        if (isDisabled(entry)) {
          sendJson(res, 403, {
            error: {
              message: `Provider '${entry.providerId}' is disabled in the ATool gateway. Enable it with --enable-provider ${entry.providerId} and restart the gateway.`,
              type: "provider_disabled",
            },
          })
          return
        }
        if (entry.protocol === "antigravity-acp") {
          debug("antigravity-acp request", {
            model: requestedModel,
            upstreamModel: entry.upstreamId,
            provider: entry.providerId,
            stream: body.stream === true,
            messages: Array.isArray(body.messages) ? body.messages.length : 0,
            acpMode: entry.acpMode,
          })
          await handleAntigravityAcpChat({
            entry,
            body,
            res,
            sessionId: sessionIdFor(req, body),
            signal: clientAbortSignal(res),
            debug,
          })
          return
        }
        if (entry.protocol === "antigravity-direct") {
          debug("antigravity-direct request", {
            model: requestedModel,
            upstreamModel: entry.upstreamId,
            provider: entry.providerId,
            stream: body.stream === true,
            tools: Array.isArray(body.tools) ? body.tools.length : 0,
            messages: Array.isArray(body.messages) ? body.messages.length : 0,
          })
          await handleAntigravityDirectChat({
            entry,
            body,
            res,
            sessionId: sessionIdFor(req, body),
            signal: clientAbortSignal(res),
            onDebug: debug,
          })
          return
        }
        if (entry.protocol === "chatgpt-responses") {
          debug("chatgpt request", {
            model: requestedModel,
            stream: body.stream === true,
            tools: Array.isArray(body.tools) ? body.tools.length : 0,
            messages: Array.isArray(body.messages) ? body.messages.length : 0,
          })
          await handleChatGptChat({ entry, body, res, signal: clientAbortSignal(res), debug })
          return
        }
        if (entry.protocol === "codex-app-server") {
          debug("codex-app-server request", {
            model: requestedModel,
            upstreamModel: entry.upstreamId,
            provider: entry.providerId,
            stream: body.stream === true,
            tools: Array.isArray(body.tools) ? body.tools.length : 0,
            messages: Array.isArray(body.messages) ? body.messages.length : 0,
          })
          await handleCodexHarnessChat({
            entry,
            body,
            res,
            sessionId: sessionIdFor(req, body),
            signal: clientAbortSignal(res),
            debug,
          })
          return
        }
        if (entry.protocol === "opencode-session") {
          try {
            debug("opencode-session request", {
              model: requestedModel,
              upstreamModel: entry.upstreamId,
              provider: entry.providerId,
              stream: body.stream === true,
              tools: Array.isArray(body.tools) ? body.tools.length : 0,
              messages: Array.isArray(body.messages) ? body.messages.length : 0,
            })
            const service = await readOpenCodeService()
            await handleOpenCodeHarnessChat({ entry, body, res, service, signal: clientAbortSignal(res), debug })
          } catch (error) {
            if (!res.writableEnded && !res.destroyed) {
              const status = Number(error?.status) === 400 ? 400 : 502
              sendJson(res, status, {
                error: {
                  message: `OpenCode session provider '${entry.providerId}' failed: ${
                    error instanceof Error ? error.message : String(error)
                  }`,
                  type: "upstream_error",
                },
              })
            }
          }
          return
        }
        if (entry.protocol === "opencode-acp") {
          try {
            debug("opencode-acp request", {
              model: requestedModel,
              upstreamModel: entry.upstreamId,
              provider: entry.providerId,
              stream: body.stream === true,
              tools: Array.isArray(body.tools) ? body.tools.length : 0,
              messages: Array.isArray(body.messages) ? body.messages.length : 0,
            })
            await handleOpenCodeAcpChat({
              entry,
              body,
              res,
              sessionId: sessionIdFor(req, body),
              signal: clientAbortSignal(res),
              debug,
            })
          } catch (error) {
            if (!res.writableEnded && !res.destroyed) {
              sendJson(res, 502, {
                error: {
                  message: `OpenCode ACP provider '${entry.providerId}' failed: ${
                    error instanceof Error ? error.message : String(error)
                  }`,
                  type: "upstream_error",
                },
              })
            }
          }
          return
        }
        const sessionId = sessionIdFor(req, body)
        const requestSpec =
          entry.protocol === "responses"
            ? buildResponsesUpstreamRequest(entry, body, sessionId)
            : buildUpstreamRequest(entry, body, sessionId)
        debug("chat request", {
          model: requestedModel,
          upstreamModel: entry.upstreamId,
          provider: entry.providerId,
          protocol: entry.protocol,
          stream: body.stream === true,
          tools: Array.isArray(body.tools) ? body.tools.length : 0,
          messages: Array.isArray(body.messages) ? body.messages.length : 0,
          session: sessionId.slice(0, 64),
        })
        const controller = new AbortController()
        res.on("close", () => {
          if (!res.writableEnded) controller.abort()
        })
        let upstream
        const clearFetchTimeout = armFetchTimeout(controller)
        try {
          upstream = await fetchUpstream(requestSpec.url, {
            method: "POST",
            headers: requestSpec.headers,
            body: JSON.stringify(requestSpec.body),
            signal: controller.signal,
          })
        } catch (error) {
          if (controller.signal.aborted) {
            if (res.destroyed || res.writableEnded) return
            sendJson(res, 504, {
              error: {
                message: `Upstream ${entry.providerLabel || entry.providerId} did not respond in time.`,
                type: "upstream_timeout",
              },
            })
            return
          }
          sendJson(res, 502, {
            error: {
              message: `Could not reach ${entry.providerLabel || entry.providerId} upstream: ${errorText(error)}`,
              type: "upstream_error",
            },
          })
          return
        } finally {
          clearFetchTimeout()
        }
        if (entry.protocol === "responses") {
          await relayResponsesUpstream({
            descriptor: entry,
            requestBody: body,
            upstream,
            res,
            controller,
            debug,
          })
        } else {
          await relayUpstreamResponse({
            descriptor: entry,
            requestBody: body,
            upstream,
            res,
            controller,
            debug,
          })
        }
        return
      }
      sendJson(res, 404, { error: { message: `Not found: ${req.method} ${url.pathname}`, type: "not_found_error" } })
    } catch (error) {
      // Absurdly nested bodies overflow the stack and broken paths are not URLs.
      const badRequest = error instanceof RangeError || error?.code === "ERR_INVALID_URL"
      const status = Number(error?.status) || (badRequest ? 400 : 500)
      if (!res.headersSent) sendJson(res, status, { error: { message: error instanceof Error ? error.message : String(error) } })
      else if (!res.writableEnded) res.end()
    }
  })
  // Node closes idle connections after 5 seconds, just when an app may be reusing one.
  server.keepAliveTimeout = 120_000
  return server
}

function listen(server, port, host) {
  if (port === 0) return listenOnSafePort(server, host)
  return new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(port, host, () => {
      server.off("error", reject)
      const address = server.address()
      resolve(typeof address === "object" && address ? address.port : port)
    })
  })
}

function closeServer(server) {
  disposeAntigravityAcpRuntime()
  try {
    disposeOpenCodeAcpRuntime()
  } catch {}
  try {
    void Promise.resolve(closeAllCodexHarnessSessions()).catch(() => {})
  } catch {}
  return new Promise((resolve) => {
    if (!server) {
      resolve()
      return
    }
    server.close(() => resolve())
    setTimeout(() => {
      try {
        server.closeAllConnections?.()
      } catch {}
      resolve()
    }, 500).unref?.()
  })
}

// ---------------------------------------------------------------------------
// Antigravity configuration
// ---------------------------------------------------------------------------

export { createGatewayServer, listen, closeServer }
