// Session launchers: agy direct sessions, Codex (Bun socket) and Claude Code (private socket).

import { spawn, spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawnPortable } from "../windows-shim.mjs"
import {
  claudeSessionEnv,
  createPrivateSocket,
  keepClaudeDefaultModel,
  listenOnSocket,
  needsBunRuntime,
  relaunchWithBun,
  runClaude,
} from "../claude-launch.mjs"
import { createTurnStore, profileOverrides, runCodex } from "../codex-launch.mjs"
import { ANTIGRAVITY_PROVIDER_ID, discoverAntigravityModels, runAntigravityTurn } from "../antigravity-harness.mjs"
import { ensureOpenCodeService } from "./antigravity.mjs"
import { discoverOpenCodeCatalog } from "./catalog.mjs"
import { gatewayClaudeModelPicker } from "./claude-config.mjs"
import { writeCodexModelCatalog, writeCodexProfile } from "./codex-config.mjs"
import {
  ALL_PROVIDERS,
  CODEX_PROVIDER_ID,
  DEFAULT_PROVIDER,
  DIRECT_HEADER_ENV,
  MAX_ANTIGRAVITY_MODELS,
  PREFERRED_DEFAULT_MODEL,
} from "./constants.mjs"
import { directOpenAiBaseUrl, directOpenAiV1BaseUrl, directUpstreamModels, resolveDirectConnection, upstreamModelId } from "./direct-provider.mjs"
import { listenOnSafePort } from "../opencode-gateway-adapters.mjs"
import { claudeSettingsFile } from "./persisted-env.mjs"
import { mapAntigravityModel } from "./providers.mjs"
import { closeServer, createGatewayServer } from "./server.mjs"
import {
  gatewayBaseUrl,
  gatewayStateFile,
  homeDir,
  readGatewayState,
  setPrivateSocket,
  visibleCatalog,
  writePrivateJson,
} from "./state.mjs"
import { directHeaderMap, uniqueStrings } from "./util.mjs"

export function isExecutable(file) {
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile()) return false
    if (process.platform !== "win32") fs.accessSync(file, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

// Environment for one agy session that talks to OpenCode directly. Antigravity's saved
// config is not touched, so the desktop app keeps its Google sign-in and Remote Control.
export function directAgyEnv({ credentials, models }) {
  const env = { ...process.env }
  // Set when this runs from the Antigravity desktop panel; agy must not inherit them.
  for (const key of Object.keys(env)) {
    if (key === "ELECTRON_RUN_AS_NODE" || key.startsWith("ANTIGRAVITY_")) delete env[key]
  }
  const sessionId = `ses_atool_${crypto.randomBytes(12).toString("hex")}`
  env.AGY_LLM_GATEWAY_URL = directOpenAiBaseUrl(credentials)
  env.AGY_LLM_GATEWAY_API_KEY = credentials.token
  env.AGY_LLM_GATEWAY_WIRE_PROTOCOL = "openai"
  env.AGY_LLM_GATEWAY_MODELS = models.slice(0, MAX_ANTIGRAVITY_MODELS).map(upstreamModelId).join(",")
  env[DIRECT_HEADER_ENV] = JSON.stringify(directHeaderMap(credentials, sessionId))
  return env
}

export function runAgy(env, args) {
  const binary = resolveAgyBinary(process.env)
  const child = spawnPortable(binary, args, { stdio: "inherit", env, windowsHide: true })
  return new Promise((resolve) => {
    child.on("error", (error) => {
      process.stderr.write(`opencode-gateway: could not start agy (${binary}): ${error.message}\n`)
      resolve(1)
    })
    child.on("close", (exitCode) => resolve(exitCode ?? 0))
  })
}

export const CLOSE_AND_REOPEN_APP = `
$open = @(Get-Process Antigravity -ErrorAction SilentlyContinue | Where-Object MainWindowHandle -ne 0)
if (-not $open) { exit }
$exe = $open[0].Path
$open | ForEach-Object { [void]$_.CloseMainWindow() }
for ($i = 0; $i -lt 40 -and (Get-Process Antigravity -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 500 }
if (-not (Get-Process Antigravity -ErrorAction SilentlyContinue)) { Start-Process explorer.exe $exe }`

// Antigravity reads its model setup when its language server starts. The app starts
// that server again at once, with its window open, when it ends with exit code 42
// (its own restart code). What the old server had started is closed too, because
// Windows would leave it running. If no new server appears, the app is reopened.
export const RELOAD_APP_MODELS = `
$all = Get-CimInstance Win32_Process
$apps = @($all | Where-Object Name -eq 'Antigravity.exe').ProcessId
$servers = @($all | Where-Object { $_.Name -eq 'language_server.exe' -and $apps -contains $_.ParentProcessId })
if (-not $servers) { exit }
function Children($id) { $all | Where-Object { $_.ParentProcessId -eq $id -and $_.ProcessId -ne $id } | ForEach-Object { $_; Children $_.ProcessId } }
$old = @($servers | ForEach-Object { Children $_.ProcessId })
Add-Type -Namespace ATool -Name Native -MemberDefinition '[DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint access, bool inherit, uint id); [DllImport("kernel32.dll")] public static extern bool TerminateProcess(IntPtr handle, uint code);'
$servers | ForEach-Object { [void][ATool.Native]::TerminateProcess([ATool.Native]::OpenProcess(1, $false, $_.ProcessId), 42) }
foreach ($item in $old) {
  $now = Get-CimInstance Win32_Process -Filter "ProcessId=$($item.ProcessId)"
  if ($now -and $now.CreationDate -eq $item.CreationDate) { Stop-Process -Id $item.ProcessId -Force -ErrorAction SilentlyContinue }
}
for ($i = 0; $i -lt 40; $i++) {
  if (Get-Process language_server -ErrorAction SilentlyContinue | Where-Object { $servers.ProcessId -notcontains $_.Id }) { exit }
  Start-Sleep -Milliseconds 500
}${CLOSE_AND_REOPEN_APP}`

// ATool's panel runs inside Antigravity and closes with it, so Windows itself starts
// the helper. A reopened app also gets the updated user variables that way.
export function runOutsideAntigravity(helper) {
  if (process.platform !== "win32") throw new Error("This works on Windows only. Quit and reopen Antigravity.")
  const encoded = Buffer.from(helper, "utf16le").toString("base64")
  const result = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$s=New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ShowWindow=[uint16]0};" +
        `exit (Invoke-CimMethod Win32_Process Create -Arguments @{CommandLine='powershell.exe -NoProfile -EncodedCommand ${encoded}';ProcessStartupInformation=$s}).ReturnValue`,
    ],
    { encoding: "utf8", windowsHide: true, timeout: 20_000 },
  )
  if (result.status !== 0) throw new Error(`Antigravity could not be updated. Quit and reopen it. ${result.stderr.trim()}`)
}

export async function writeDirectCodexProfile(options) {
  const providerId = String(options.provider ?? "").trim() || DEFAULT_PROVIDER
  const credentials = await resolveDirectConnection(providerId, "codex", options)
  const models = await directUpstreamModels(credentials, options)
  if (models.length === 0) throw new Error(`OpenCode provider '${providerId}' returned no supported chat models.`)
  // The remote endpoint takes OpenCode's own model IDs, without a provider prefix.
  const catalog = models.map((model) => {
    const id = upstreamModelId(model)
    const normalized = id !== model.id ? { ...model, id } : model
    return { id: `${providerId}/${id}`, upstreamId: id, providerId, antigravity: { ...mapAntigravityModel(providerId, normalized), modelId: id } }
  })
  const result = writeCodexProfile({
    token: credentials.token,
    catalog,
    options,
    direct: {
      name: credentials.label,
      baseURL: credentials.endpoints?.responsesBaseUrl || directOpenAiV1BaseUrl(credentials),
      headers: directHeaderMap(credentials, `ses_atool_${crypto.randomBytes(12).toString("hex")}`),
    },
  })
  return { result, credentials }
}

/**
 * Every OpenCode provider for one Codex session. Codex only accepts HTTP addresses for its
 * providers, so this uses a random local port with a random key that closes with Codex.
 */
export async function codexSessionGateway({ options, token, model, catalogFile }) {
  const scoped = { ...options, provider: ALL_PROVIDERS, host: "127.0.0.1", maxModels: Infinity, includeAntigravity: false }
  const { catalog } = await discoverOpenCodeCatalog(scoped)
  // This list replaces Codex's own models in the session, so it includes them.
  const entries = [
    ...catalog.filter((entry) => entry.providerId === CODEX_PROVIDER_ID),
    ...visibleCatalog("codex", catalog, scoped).filter((entry) => entry.providerId !== ANTIGRAVITY_PROVIDER_ID),
  ]
  const wanted =
    entries.find((entry) => entry.id === model) ||
    entries.find((entry) => entry.upstreamId === model) ||
    entries.find((entry) => entry.id === PREFERRED_DEFAULT_MODEL) ||
    entries[0]
  const server = createGatewayServer({ token, options: scoped, catalog })
  const port = await listenOnSafePort(server, scoped.host)
  const modelCatalog = writeCodexModelCatalog(entries, { file: catalogFile })
  return {
    server,
    profile: {
      model: wanted.id,
      model_provider: "atool-opencode",
      ...(modelCatalog ? { model_catalog_json: modelCatalog } : {}),
      model_providers: {
        "atool-opencode": {
          name: "OpenCode",
          base_url: `${gatewayBaseUrl(scoped.host, port)}/v1`,
          experimental_bearer_token: token,
          wire_api: "responses",
          requires_openai_auth: false,
        },
      },
    },
  }
}

export async function launchCodex(options, gatewayScript) {
  // Codex talks WebSocket over the socket, which only Bun serves without extra packages.
  if (!process.versions.bun) return relaunchWithBun(gatewayScript, process.argv.slice(2))
  delete process.env.BUN_BE_BUN
  const models = discoverAntigravityModels().map((model) => ({ ...model, id: `${ANTIGRAVITY_PROVIDER_ID}/${model.id}`, upstreamId: model.id }))
  const saved = readGatewayState().codexLaunch ?? {}
  saved.model = options.directModel || saved.model || models[0]?.id || ""
  const isAntigravity = models.some((model) => model.id === saved.model)
  let overrides = { args: [], env: {} }
  const { dir, socket, token } = createPrivateSocket()
  let server
  try {
    await ensureOpenCodeService()
    if (options.providerChosen && options.provider !== ALL_PROVIDERS) {
      const { result } = await writeDirectCodexProfile({ ...options, directModel: "" })
      const profile = globalThis.Bun.TOML.parse(fs.readFileSync(result.file, "utf8"))
      overrides = profileOverrides(profile, result.models.includes(saved.model) ? saved.model : "")
    } else {
      const session = await codexSessionGateway({ options, token, model: saved.model, catalogFile: path.join(dir, "models.json") })
      server = session.server
      overrides = profileOverrides(session.profile)
    }
  } catch (error) {
    if (models.length === 0) throw error
    console.error(`OpenCode models are not available in this session: ${error.message}`)
  }
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true })
  process.on("exit", cleanup)
  for (const signal of ["SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(0))
  const code = await runCodex({
    socket,
    env: process.env,
    overrides,
    models,
    ownDefaults: overrides.args.length > 0,
    preferred: isAntigravity ? saved : {},
    onChosen: (choice) => writePrivateJson(gatewayStateFile(), { ...readGatewayState(), codexLaunch: choice }),
    store: createTurnStore(path.join(path.dirname(gatewayStateFile()), "atool-codex-turns")),
    runTurn: runAntigravityTurn,
    args: options.agyArgs,
  }).finally(() => closeServer(server))
  process.exit(code)
}

export async function launchClaude(options, gatewayScript) {
  if (needsBunRuntime()) return relaunchWithBun(gatewayScript, process.argv.slice(2))
  // The programs this gateway starts must run as themselves, not as Bun.
  delete process.env.BUN_BE_BUN
  const scoped = {
    ...options,
    provider: ALL_PROVIDERS,
    includeAntigravity: true,
    // Claude Code already has Claude; `claude` keeps the user's own account.
    excludeProviders: uniqueStrings([...options.excludeProviders, "claude-agent"]),
  }
  await ensureOpenCodeService()
  const { catalog } = await discoverOpenCodeCatalog(scoped)
  // Antigravity first, then each provider together, so /model reads as one group per app.
  const visible = visibleCatalog("claude", catalog, scoped).filter((entry) => entry?.antigravity?.modelId)
  const providers = uniqueStrings(["antigravity", ...visible.map((entry) => entry.providerId)])
  // agy runs its own tools, so Claude Code's permission prompts do not cover them.
  const agyTools = {
    plan: "Antigravity's own tools, read-only",
    "accept-edits": "Antigravity's own tools: edits files without asking",
    auto: "Antigravity's own tools: edits files and runs commands without asking",
  }
  const entries = providers
    .flatMap((id) => visible.filter((entry) => entry.providerId === id))
    .map((entry) =>
      entry.providerId === "antigravity" && agyTools[entry.acpMode]
        ? { ...entry, antigravity: { ...entry.antigravity, description: agyTools[entry.acpMode] } }
        : entry,
    )
  if (entries.length === 0) throw new Error("No models are available for Claude Code.")
  const ids = new Set(entries.map((entry) => entry.antigravity.modelId))
  const requested = options.directModel || readGatewayState().claudeLaunchModel
  if (options.directModel && !ids.has(options.directModel)) {
    throw new Error(`Model '${options.directModel}' is not available. Use one of: ${[...ids].slice(0, 12).join(", ")}, ...`)
  }
  const main = ids.has(requested) ? requested : [...ids][0]

  const { dir, socket, token } = createPrivateSocket()
  const server = createGatewayServer({ token, options: scoped, catalog })
  let restoreModel = () => {}
  const cleanup = () => {
    restoreModel()
    fs.rmSync(dir, { recursive: true, force: true })
  }
  process.on("exit", cleanup)
  for (const signal of ["SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(0))
  setPrivateSocket(socket)
  await listenOnSocket(server, socket)
  restoreModel = keepClaudeDefaultModel({
    file: claudeSettingsFile(),
    isAtoolModel: (model) => ids.has(model),
    onChosen: (model) => writePrivateJson(gatewayStateFile(), { ...readGatewayState(), claudeLaunchModel: model }),
  })
  const code = await runClaude({
    dir,
    env: claudeSessionEnv({ socket, token, models: { main, fast: main } }),
    modelPicker: gatewayClaudeModelPicker(entries),
    args: options.agyArgs,
  }).finally(() => closeServer(server))
  process.exit(code)
}

// The new console inherits the environment, so the key never appears in a command line.
export function openAgyWindow(env) {
  if (process.platform !== "win32") {
    throw new Error("--new-window works on Windows only. Run this in a terminal instead: node opencode-gateway.mjs --direct-antigravity --launch-agy")
  }
  const binary = resolveAgyBinary(process.env)
  // cmd.exe parses &, |, <, >, ^, %, ! and newlines even inside arguments.
  if (/["&|<>^%!\r\n]/.test(binary)) {
    throw new Error("AGY_BIN contains characters cmd.exe cannot open safely in a new window.")
  }
  const child = spawn("cmd.exe", ["/d", "/c", "start", "OpenCode in Antigravity CLI", binary], {
    cwd: homeDir(),
    env,
    stdio: "ignore",
    windowsHide: true,
  })
  return new Promise((resolve, reject) => {
    child.on("error", reject)
    child.on("close", (code) => (code === 0 ? resolve(0) : reject(new Error(`Could not open a terminal for agy (exit ${code}).`))))
  })
}

export function resolveAgyBinary(env = process.env) {
  const override = env.AGY_BIN?.trim()
  if (override) return override
  const names = process.platform === "win32" ? ["agy.exe", "agy.cmd", "agy"] : ["agy"]
  const pathValue = env.PATH ?? env.Path ?? ""
  for (const dir of pathValue.split(path.delimiter).filter(Boolean)) {
    for (const name of names) {
      const candidate = path.join(dir, name)
      if (isExecutable(candidate)) return candidate
    }
  }
  const home = env.HOME || env.USERPROFILE || os.homedir()
  const localAppData = env.LOCALAPPDATA || (home ? path.join(home, "AppData", "Local") : undefined)
  const fallbacks =
    process.platform === "win32"
      ? [
          ...(localAppData ? [path.join(localAppData, "agy", "bin", "agy.exe")] : []),
          ...(home ? [path.join(home, ".local", "bin", "agy.exe")] : []),
        ]
      : [
          ...(home ? [path.join(home, ".local", "bin", "agy"), path.join(home, "bin", "agy")] : []),
          "/opt/homebrew/bin/agy",
          "/usr/local/bin/agy",
          "/opt/Antigravity/bin/agy",
          "/usr/bin/agy",
        ]
  for (const candidate of fallbacks) if (isExecutable(candidate)) return candidate
  return "agy"
}
