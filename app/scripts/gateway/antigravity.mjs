// Antigravity gateway configuration, visibility helpers and the Antigravity keeper server.

import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import { keepServer, serveEmptyMcp } from "../antigravity-keeper.mjs"
import { resolveOpenCodeBinary } from "../atool-apps.mjs"
import { listenOnSafePort } from "../opencode-gateway-adapters.mjs"
import { spawnPortable } from "../windows-shim.mjs"
import { discoverOpenCodeCatalog } from "./catalog.mjs"
import {
  ALL_PROVIDERS,
  DIRECT_HEADER_ENV,
  MAX_ANTIGRAVITY_MODELS,
  PREFERRED_DEFAULT_MODEL,
  SERVICE_NAME,
} from "./constants.mjs"
import { ANTIGRAVITY_PROVIDER_ID } from "../antigravity-harness.mjs"
import { readPersistedUserEnv, removePersistedUserEnv, setPersistedUserEnv } from "./persisted-env.mjs"
import { openCodeServiceGet, readOpenCodeService } from "./providers.mjs"
import { closeServer, createGatewayServer, listen } from "./server.mjs"
import { ATOOL_VERSION } from "./version.mjs"
import {
  antigravityConfigFile,
  copyBackupFile,
  filterAppCatalog,
  gatewayBaseUrl,
  gatewayStateFile,
  homeDir,
  readGatewayState,
  resolveTokenAndPort,
  visibleCatalog,
  warnAntigravityLimit,
  writePrivateJson,
} from "./state.mjs"
import { timestamp, uniqueStrings } from "./util.mjs"

function readAntigravityConfig() {
  const file = antigravityConfigFile()
  if (!fs.existsSync(file)) return {}
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"))
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}
  } catch (error) {
    throw new Error(`Could not parse ${file}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function isOurGatewayUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl ?? ""))
    const host = parsed.hostname
    const pathname = parsed.pathname.replace(/\/+$/, "") || "/"
    const loopback = host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]"
    return loopback && (pathname === "/" || pathname === "/v1")
  } catch {
    return false
  }
}

function isOwnAntigravityConfig(config, saved) {
  const gateway = config?.gateway
  return Boolean(
    gateway?.enabled === true &&
      typeof gateway.apiKey === "string" &&
      gateway.apiKey === saved.token &&
      isOurGatewayUrl(gateway.url) &&
      Number(saved.port) > 0,
  )
}

function writeAntigravityConfig({ port, token, catalog, options }) {
  const file = antigravityConfigFile()
  const config = readAntigravityConfig()
  const existingGateway = config.gateway && typeof config.gateway === "object" ? config.gateway : undefined
  const sameToken = typeof existingGateway?.apiKey === "string" && existingGateway.apiKey === token
  if (
    existingGateway &&
    existingGateway.enabled === true &&
    existingGateway.url &&
    (!isOurGatewayUrl(existingGateway.url) || !sameToken) &&
    !options.forceConfig
  ) {
    throw new Error(
      `Antigravity already has a different gateway configured (${existingGateway.url}). Re-run with --force-config to replace it.`,
    )
  }
  const visible = visibleCatalog("antigravity", catalog, options)
  warnAntigravityLimit(visible.length)
  const mapped = visible
    .map((entry) => entry.antigravity)
    .filter(Boolean)
    .slice(0, Math.min(options.maxModels, MAX_ANTIGRAVITY_MODELS))
  if (mapped.length === 0) throw new Error("No OpenCode chat models were found to expose to Antigravity.")
  const requestedDefault = process.env.ATOOL_OPENCODE_GATEWAY_DEFAULT_MODEL?.trim()
  const preferredDefault = mapped.some((model) => model.modelId === PREFERRED_DEFAULT_MODEL)
    ? PREFERRED_DEFAULT_MODEL
    : mapped[0].modelId
  const defaultModelId =
    requestedDefault && mapped.some((model) => model.modelId === requestedDefault) ? requestedDefault : preferredDefault
  let backup
  if (fs.existsSync(file)) {
    backup = `${file}.atool-${timestamp()}.bak`
    try {
      copyBackupFile(file, backup)
    } catch {
      backup = undefined
    }
  }
  const next = {
    ...config,
    gateway: {
      enabled: true,
      url: gatewayBaseUrl(options.host, port),
      apiKey: token,
      wireProtocol: "openai",
    },
    models: {
      defaultModelId,
      list: mapped,
    },
  }
  writePrivateJson(file, next)
  return { file, backup, models: mapped, defaultModelId }
}

/**
 * Starts OpenCode's background service when it is closed, so its providers can be read.
 * Returns false when OpenCode is not installed or does not start: catalog discovery
 * can then fall back to local config/snapshot/environment sources.
 */
async function ensureOpenCodeService() {
  const answers = async () => {
    try {
      await openCodeServiceGet(await readOpenCodeService(), "/api/provider")
      return true
    } catch {
      return false
    }
  }
  if (process.env.ATOOL_OPENCODE_SERVICE_FILE?.trim()) return true
  if (await answers()) return true
  const binary = resolveOpenCodeBinary(process.env)
  if (!binary) return false
  spawnPortable(binary, ["service", "start"], { cwd: homeDir(), stdio: "ignore", windowsHide: true }).on("error", () => {})
  for (let attempt = 0; attempt < 40; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 500))
    if (await answers()) return true
  }
  return false
}

function portIsFree(port, host) {
  return new Promise((resolve) => {
    const probe = http.createServer()
    probe.once("error", () => resolve(false))
    probe.listen(port, host, () => probe.close(() => resolve(true)))
  })
}

async function isOurGatewayRunning(port, host) {
  try {
    const response = await fetch(`${gatewayBaseUrl(host, port)}/health`, { signal: AbortSignal.timeout(2000) })
    return (await response.json()).service === SERVICE_NAME
  } catch {
    return false
  }
}

/** Puts the models of every connected OpenCode provider in Antigravity's picker. */
/** Antigravity's own models, as its picker should show them next to the others. */
function asGoogleModel(entry) {
  if (entry.providerId !== ANTIGRAVITY_PROVIDER_ID) return entry
  const { antigravity } = entry
  const description = "Your Google account through Antigravity CLI: edits files without asking and does not run commands"
  return { ...entry, antigravity: { ...antigravity, displayName: antigravity.displayName.replace(/^Antigravity/, "Google"), description } }
}

async function connectAntigravity(options) {
  await ensureOpenCodeService()
  const scoped = { ...options, provider: ALL_PROVIDERS, includeAntigravity: true, host: "127.0.0.1", modelsFilter: [], providersFilter: [], maxModels: Infinity }
  const { catalog: found } = await discoverOpenCodeCatalog(scoped)
  const catalog = found.map(asGoogleModel)
  const available = new Set(filterAppCatalog("antigravity", catalog).map((entry) => entry.id))
  const chosen = uniqueStrings(options.modelsFilter)
  const unknown = chosen.filter((id) => !available.has(id))
  if (unknown.length > 0) throw new Error(`Unknown model(s): ${unknown.join(", ")}. See --visible-models.`)
  if (chosen.length > MAX_ANTIGRAVITY_MODELS) {
    throw new Error(`Antigravity accepts up to ${MAX_ANTIGRAVITY_MODELS} models and ${chosen.length} are selected.`)
  }
  // Leaves the direct mode first, which also restores the user variable it needs.
  if (readGatewayState().mode === "direct") removeAntigravityConfig()
  const saved = readGatewayState()
  const { token, port: preferred } = resolveTokenAndPort({ ...options, port: options.port || undefined }, false)
  let port = preferred
  if (!(await portIsFree(port, scoped.host)) && !(await isOurGatewayRunning(port, scoped.host))) {
    const probe = http.createServer()
    port = await listenOnSafePort(probe, scoped.host)
    await new Promise((resolve) => probe.close(resolve))
  }
  writePrivateJson(gatewayStateFile(), {
    ...saved,
    provider: ALL_PROVIDERS,
    host: scoped.host,
    port,
    token,
    antigravityModels: true,
    ...(chosen.length > 0 ? { visibleModels: { ...saved.visibleModels, antigravity: chosen } } : {}),
    updatedAt: new Date().toISOString(),
  })
  return writeAntigravityConfig({ port, token, catalog, options: scoped })
}

/** Runs as the plugin's MCP server: serves the gateway while Antigravity is open. */
async function serveAntigravity(options) {
  // Antigravity reads stdout, so nothing else may write there.
  console.log = (...parts) => console.error(...parts)
  const stop = new AbortController()
  serveEmptyMcp({ name: "atool-models", version: ATOOL_VERSION, onClose: () => stop.abort() })
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => stop.abort())
  // OpenCode sessions made for these models belong here, not to the user's projects.
  const workdir = path.join(path.dirname(gatewayStateFile()), "atool-gateway")
  await keepServer({
    signal: stop.signal,
    log: (text) => process.stderr.write(`atool-models: ${text}\n`),
    wanted: () => {
      const saved = readGatewayState()
      if (!isOwnAntigravityConfig(readAntigravityConfig(), saved)) return undefined
      return { host: saved.host || "127.0.0.1", port: Number(saved.port), token: saved.token }
    },
    start: async ({ host, port, token }) => {
      fs.mkdirSync(workdir, { recursive: true, mode: 0o700 })
      process.chdir(workdir)
      const scoped = { ...options, provider: ALL_PROVIDERS, includeAntigravity: true, host, port, modelsFilter: [], providersFilter: [], maxModels: Infinity }
      const loadCatalog = async () => {
        await ensureOpenCodeService()
        return (await discoverOpenCodeCatalog(scoped)).catalog
      }
      const server = createGatewayServer({ token, options: scoped, catalog: [], loadCatalog })
      await listen(server, port, host)
      return { close: () => closeServer(server) }
    },
  })
  process.exit(0)
}

function hashDirectToken(token) {
  return crypto.createHash("sha256").update(String(token || "")).digest("hex").slice(0, 16)
}

function directTokenMatches(apiKey, saved) {
  if (typeof apiKey !== "string" || !apiKey || !saved || typeof saved !== "object") return false
  if (typeof saved.directTokenHash === "string" && saved.directTokenHash) {
    return hashDirectToken(apiKey) === saved.directTokenHash
  }
  return typeof saved.directToken === "string" && Boolean(saved.directToken) && apiKey === saved.directToken
}

function removeAntigravityConfig() {
  const file = antigravityConfigFile()
  if (!fs.existsSync(file)) return { changed: false, file }
  const config = readAntigravityConfig()
  const existingGateway = config.gateway && typeof config.gateway === "object" ? config.gateway : undefined
  const saved = readGatewayState()
  const directOwned =
    saved.mode === "direct" &&
    existingGateway &&
    existingGateway.enabled === true &&
    existingGateway.url === saved.directUrl &&
    directTokenMatches(existingGateway.apiKey, saved)
  const localTokenMismatch =
    typeof existingGateway?.apiKey === "string" &&
    typeof saved.token === "string" &&
    saved.token &&
    existingGateway.apiKey !== saved.token
  const localOwned =
    Boolean(existingGateway && existingGateway.enabled === true && existingGateway.url) &&
    isOurGatewayUrl(existingGateway.url) &&
    !localTokenMismatch
  if (existingGateway && existingGateway.enabled === true && existingGateway.url && !directOwned && !localOwned) {
    throw new Error(`Refusing to remove a different Antigravity gateway (${existingGateway.url}).`)
  }
  const changed = Boolean(config.gateway || config.models)
  delete config.gateway
  delete config.models
  if (changed) writePrivateJson(file, config)
  let envCleaned = false
  if (saved.mode === "direct") {
    if (saved.directEnvManaged) {
      const current = readPersistedUserEnv(DIRECT_HEADER_ENV)
      const expected = saved.directHeaders ? JSON.stringify(saved.directHeaders) : ""
      if (!current || current === expected) {
        if (typeof saved.directEnvPrevious === "string" && saved.directEnvPrevious) {
          const restored = setPersistedUserEnv(DIRECT_HEADER_ENV, saved.directEnvPrevious)
          envCleaned = restored.ok || restored.skipped
        } else {
          const removed = removePersistedUserEnv(DIRECT_HEADER_ENV)
          envCleaned = removed.ok || removed.skipped
        }
      }
    }
    const nextState = { ...saved }
    delete nextState.mode
    delete nextState.directUrl
    delete nextState.directHeaders
    delete nextState.directSessionId
    delete nextState.directToken
    delete nextState.directTokenHash
    delete nextState.directEnvManaged
    delete nextState.directEnvPrevious
    nextState.updatedAt = new Date().toISOString()
    writePrivateJson(gatewayStateFile(), nextState)
  }
  return { changed, file, envCleaned }
}

export {
  hashDirectToken,
  directTokenMatches,
  readAntigravityConfig,
  isOurGatewayUrl,
  isOwnAntigravityConfig,
  writeAntigravityConfig,
  ensureOpenCodeService,
  portIsFree,
  isOurGatewayRunning,
  asGoogleModel,
  connectAntigravity,
  serveAntigravity,
  removeAntigravityConfig,
}
