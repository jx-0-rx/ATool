// Gateway state, private config writes and per-app model visibility.

import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { CODEX_PROVIDER_ID, DEFAULT_PORT, MAX_ANTIGRAVITY_MODELS } from "./constants.mjs"

function homeDir() {
  return process.env.HOME || process.env.USERPROFILE || os.homedir()
}

function openCodeStateFile() {
  return process.env.ATOOL_OPENCODE_SERVICE_FILE?.trim()
    ? path.resolve(process.env.ATOOL_OPENCODE_SERVICE_FILE.trim())
    : path.join(process.env.XDG_STATE_HOME?.trim() || path.join(homeDir(), ".local", "state"), "opencode", "service.json")
}

function gatewayStateFile() {
  return process.env.ATOOL_OPENCODE_GATEWAY_STATE?.trim()
    ? path.resolve(process.env.ATOOL_OPENCODE_GATEWAY_STATE.trim())
    : path.join(homeDir(), ".config", "opencode", "atool-opencode-gateway.json")
}

function gatewayCatalogFile() {
  return process.env.ATOOL_OPENCODE_GATEWAY_CATALOG?.trim()
    ? path.resolve(process.env.ATOOL_OPENCODE_GATEWAY_CATALOG.trim())
    : path.join(path.dirname(gatewayStateFile()), "atool-opencode-gateway-catalog.json")
}

function openCodeConfigFile() {
  const override = process.env.ATOOL_OPENCODE_CONFIG?.trim()
  if (override) return path.resolve(override)
  const dir = process.env.OPENCODE_CONFIG_DIR?.trim()
    ? path.resolve(process.env.OPENCODE_CONFIG_DIR.trim())
    : process.env.ATOOL_CONFIG_DIR?.trim()
      ? path.resolve(process.env.ATOOL_CONFIG_DIR.trim())
      : path.join(process.env.XDG_CONFIG_HOME?.trim() || path.join(homeDir(), ".config"), "opencode")
  const jsonc = path.join(dir, "opencode.jsonc")
  const json = path.join(dir, "opencode.json")
  if (fs.existsSync(jsonc)) return jsonc
  if (fs.existsSync(json)) return json
  return json
}

function antigravityConfigFile() {
  return process.env.ATOOL_ANTIGRAVITY_CONFIG?.trim()
    ? path.resolve(process.env.ATOOL_ANTIGRAVITY_CONFIG.trim())
    : path.join(homeDir(), ".gemini", "config", "config.json")
}

function writePrivateText(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`
  try {
    // Create the temporary file with owner-only permissions before writing anything.
    fs.writeFileSync(temp, data, { encoding: "utf8", mode: 0o600 })
    fs.renameSync(temp, file)
  } catch {
    try {
      fs.rmSync(temp, { force: true })
    } catch {}
    fs.writeFileSync(file, data, { encoding: "utf8", mode: 0o600 })
  }
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(file, 0o600)
    } catch {}
  }
}

function writePrivateJson(file, value) {
  writePrivateText(file, `${JSON.stringify(value, null, 2)}\n`)
}

function copyBackupFile(source, backup) {
  fs.copyFileSync(source, backup)
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(backup, 0o600)
    } catch {}
  }
}

function readGatewayState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(gatewayStateFile(), "utf8"))
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed
  } catch {}
  return {}
}

const VISIBILITY_APPS = {
  antigravity: { name: "Antigravity", limit: MAX_ANTIGRAVITY_MODELS },
  claude: { name: "Claude Code", limit: null },
  codex: { name: "Codex", limit: null },
}

function visibleSelection(app) {
  const saved = readGatewayState().visibleModels?.[app]
  return Array.isArray(saved) ? saved.map(String) : null
}

function selectModels(catalog, selection) {
  if (!selection) return catalog
  const wanted = new Set(selection)
  return catalog.filter((entry) => wanted.has(`${entry.providerId}/*`) || wanted.has(entry.id))
}

function filterAppCatalog(app, catalog) {
  if (app === "codex") return catalog.filter((entry) => entry.providerId !== CODEX_PROVIDER_ID)
  return catalog
}

// Applies the user's saved choice for one app. Explicit --models/--providers win.
function visibleCatalog(app, catalog, options) {
  const allowed = filterAppCatalog(app, catalog)
  if (options.modelsFilter.length > 0 || options.providersFilter.length > 0) return allowed
  const visible = selectModels(allowed, visibleSelection(app))
  if (visible.length === 0) {
    throw new Error(`No models selected for ${VISIBILITY_APPS[app].name} are available. Run --app ${app} --select all.`)
  }
  return visible
}

function warnAntigravityLimit(count) {
  if (count <= MAX_ANTIGRAVITY_MODELS) return
  console.log(
    `[!] Antigravity accepts ${MAX_ANTIGRAVITY_MODELS} models, so ${count - MAX_ANTIGRAVITY_MODELS} are hidden. Choose which ones with /atool-providers or --app antigravity --select LIST.`,
  )
}

function readDisabledProviders() {
  const state = readGatewayState()
  return new Set(
    (Array.isArray(state.disabledProviders) ? state.disabledProviders : [])
      .map((value) => String(value ?? "").trim())
      .filter(Boolean),
  )
}

function writeDisabledProviders(disabledProviders) {
  const state = readGatewayState()
  const next = {
    ...state,
    disabledProviders: [...disabledProviders].sort(),
    updatedAt: new Date().toISOString(),
  }
  writePrivateJson(gatewayStateFile(), next)
  return next
}

function resolveTokenAndPort(options, ephemeral) {
  const saved = ephemeral ? {} : readGatewayState()
  const token =
    (typeof options.token === "string" && options.token.trim()) ||
    (typeof saved.token === "string" && saved.token.trim()) ||
    `atool-oc-${crypto.randomBytes(18).toString("base64url")}`
  const savedPort = Number(saved.port)
  const port =
    options.port !== undefined
      ? options.port
      : ephemeral
        ? 0
        : Number.isFinite(savedPort) && savedPort > 0
          ? Math.round(savedPort)
          : DEFAULT_PORT
  return { token, port }
}

function gatewayBaseUrl(host, port) {
  const bindHost = String(host ?? "127.0.0.1").trim() || "127.0.0.1"
  const publicHost =
    bindHost === "0.0.0.0" || bindHost === "::" ? "127.0.0.1" : bindHost.includes(":") ? `[${bindHost}]` : bindHost
  return `http://${publicHost}:${port}`
}

let privateSocket = ""

/** Set when the gateway serves one app over a private socket instead of a port. */
function setPrivateSocket(socket) {
  privateSocket = socket
}

function getPrivateSocket() {
  return privateSocket
}

export {
  homeDir,
  openCodeStateFile,
  gatewayStateFile,
  gatewayCatalogFile,
  openCodeConfigFile,
  antigravityConfigFile,
  writePrivateText,
  writePrivateJson,
  copyBackupFile,
  readGatewayState,
  VISIBILITY_APPS,
  visibleSelection,
  selectModels,
  filterAppCatalog,
  visibleCatalog,
  warnAntigravityLimit,
  readDisabledProviders,
  writeDisabledProviders,
  resolveTokenAndPort,
  gatewayBaseUrl,
  setPrivateSocket,
  getPrivateSocket,
}
