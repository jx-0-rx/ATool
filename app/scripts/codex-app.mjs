// Antigravity's and OpenCode's models in the model menu of the Codex app.
//
// The app starts its own `codex app-server` and lets CODEX_CLI_PATH name another program for
// that. ATool names a small launcher that runs this file, which starts the app's real Codex
// and passes everything through. Only the added models are different: `agy acp` or
// `opencode acp` answer their turns. The app stays signed in to ChatGPT, its own models are
// not touched and nothing listens on a port.

import { spawn, spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import readline from "node:readline"
import { fileURLToPath, pathToFileURL } from "node:url"
import { ANTIGRAVITY_PROVIDER_ID, discoverAntigravityModels, disposeAntigravityAcpRuntime, hasAgyBinary, runAntigravityTurn } from "./antigravity-harness.mjs"
import { withOpenCode } from "./antigravity-use.mjs"
import { isAtoolCodexLauncher, windowsStoreCodexPath } from "./atool-apps.mjs"
import { CodexAntigravityProxy, createTurnStore } from "./codex-launch.mjs"
import { codexHomeDir, spawnCodexProcess } from "./codex-runtime.mjs"
import { homeDir, isAlive, readJson, sleep, writeJson } from "./conversations/common.mjs"
import { disposeOpenCodeAcpRuntime, listOpenCodeModels, runOpenCodeTurn } from "./opencode-acp.mjs"

const SCRIPT = fileURLToPath(import.meta.url)
const FIRST_LIST_MS = 15_000
const REFRESH_MS = 60_000

const configDir = (env) =>
  env.OPENCODE_CONFIG_DIR?.trim()
    ? path.resolve(env.OPENCODE_CONFIG_DIR.trim())
    : env.ATOOL_CONFIG_DIR?.trim()
      ? path.resolve(env.ATOOL_CONFIG_DIR.trim())
      : path.join(homeDir(env), ".config", "opencode")
export const codexAppDir = (env = process.env) =>
  env.ATOOL_CODEX_APP_DIR?.trim() ? path.resolve(env.ATOOL_CODEX_APP_DIR.trim()) : path.join(configDir(env), "atool-codex-app")
const launcherFile = (env) => path.join(codexAppDir(env), "codex.exe")
const stateFile = (env) => path.join(codexAppDir(env), "state.json")
const gatewayStateFile = (env) =>
  env.ATOOL_OPENCODE_GATEWAY_STATE?.trim() ? path.resolve(env.ATOOL_OPENCODE_GATEWAY_STATE.trim()) : path.join(configDir(env), "atool-opencode-gateway.json")

// ---------------------------------------------------------------- Serving the app

/** Whether these arguments start the app-server that talks to the app. */
export function isAppServer(args) {
  let index = 0
  while (args[index]?.startsWith("-")) index += /^(-c|--config|--enable|--disable|-p|--profile)$/.test(args[index]) ? 2 : 1
  if (args[index] !== "app-server") return false
  const rest = args.slice(index + 1)
  if (/^(daemon|proxy|generate-.*|help)$/.test(rest[0] ?? "") || rest.includes("--help") || rest.includes("-h")) return false
  const listen = rest.indexOf("--listen")
  return listen < 0 || rest[listen + 1] === "stdio://"
}

/** The choice of ATool's panel for Codex. Antigravity's models are not part of it. */
function chosenModels(models, env) {
  const chosen = readJson(gatewayStateFile(env), {})?.visibleModels?.codex
  if (!Array.isArray(chosen)) return models
  return models.filter((model) => chosen.includes(model.id) || chosen.includes(`${model.id.split("/")[0]}/*`))
}

function antigravityModels() {
  try {
    if (!hasAgyBinary()) return []
    return discoverAntigravityModels().map((model) => ({ ...model, id: `${ANTIGRAVITY_PROVIDER_ID}/${model.id}`, upstreamId: model.id }))
  } catch {
    return []
  }
}

async function serve(args, env = process.env) {
  const codex = env.ATOOL_CODEX_REAL
  if (!codex) throw new Error("ATOOL_CODEX_REAL is not set. The Codex app starts this file through ATool's launcher.")
  const proxied = isAppServer(args)
  const server = spawnCodexProcess(codex, args, { env, windowsHide: true, stdio: proxied ? ["pipe", "pipe", "inherit"] : "inherit" })
  const ended = new Promise((resolve, reject) => {
    server.on("error", reject)
    server.on("close", (code) => resolve(code ?? 1))
  })
  if (!proxied) return ended

  const saved = readJson(stateFile(env), {})
  const save = (changes) => {
    try {
      writeJson(stateFile(env), Object.assign(saved, changes))
    } catch {}
  }
  const agy = antigravityModels()
  let proxy
  let listed = 0
  const refresh = async (find) => {
    listed = Date.now()
    const models = await find()
    save({ models })
    proxy.setModels([...agy, ...chosenModels(models, env)])
  }
  const debugLog = env.ATOOL_CODEX_DEBUG_LOG?.trim()
  const debug = (side, raw) => debugLog && fs.appendFileSync(debugLog, `${side} ${raw}\n`)
  const write = (stream, raw) => stream.writable && stream.write(`${raw}\n`)
  proxy = new CodexAntigravityProxy({
    models: [...agy, ...chosenModels(saved.models ?? [], env)],
    inApp: true,
    preferred: saved.preferred ?? {},
    onChosen: (preferred) => save({ preferred }),
    configFile: path.join(codexHomeDir(env), "config.toml"),
    // Shared with `atool launch codex`, so either one can continue the other's sessions.
    store: createTurnStore(path.join(configDir(env), "atool-codex-turns")),
    runTurn: (turn) => (turn.entry.runner === "OpenCode" ? runOpenCodeTurn(turn) : runAntigravityTurn(turn)),
    sendClient: (raw) => {
      debug(">C", raw)
      write(process.stdout, raw)
    },
    sendServer: (raw) => {
      debug(">S", raw)
      write(server.stdin, raw)
    },
  })
  // Only the very first time is there no list to show at once. Later ones update it, and do
  // not start OpenCode just because the app was opened.
  const first = refresh(saved.models ? listOpenCodeModels : () => withOpenCode(listOpenCodeModels)).catch((error) => debug("E", error.message))
  if (!saved.models) proxy.modelsReady = Promise.race([first, sleep(FIRST_LIST_MS)])

  let closing = false
  const close = () => {
    if (closing) return
    closing = true
    for (const thread of proxy.threads.values()) thread.turn?.abort.abort()
    server.stdin.end()
    // Agents get a moment to stop their work before their programs are closed.
    setTimeout(() => {
      disposeAntigravityAcpRuntime()
      disposeOpenCodeAcpRuntime()
    }, 1_000)
  }
  for (const stream of [process.stdin, process.stdout, server.stdin, server.stdout]) stream.on("error", () => {})
  readline.createInterface({ input: process.stdin }).on("line", (line) => {
    debug("C>", line)
    if (line.includes('"model/list"') && Date.now() - listed > REFRESH_MS) refresh(listOpenCodeModels).catch(() => {})
    proxy.fromClient(line)
  }).on("close", close)
  readline.createInterface({ input: server.stdout }).on("line", (line) => {
    debug("S>", line)
    proxy.fromServer(line)
  })
  // The app can end its launcher without closing this input.
  const watch = setInterval(() => isAlive(process.ppid) || close(), 2_000)
  const code = await ended
  clearInterval(watch)
  close()
  return code
}

// ---------------------------------------------------------------- Connecting the app

function userCodexPath() {
  // `reg query` prints in the OEM code page and corrupts non-ASCII profile paths.
  // A `reg export` file is UTF-16LE, so read CODEX_CLI_PATH from there instead.
  const tmpFile = path.join(os.tmpdir(), `atool-codex-env-${process.pid}-${Date.now()}.reg`)
  try {
    const exported = spawnSync("reg", ["export", "HKCU\\Environment", tmpFile, "/y"], { windowsHide: true, timeout: 10_000 })
    if (exported.status === 0 && fs.existsSync(tmpFile)) {
      const bytes = fs.readFileSync(tmpFile)
      const text = bytes.toString("utf16le").replace(/^\uFEFF/, "")
      // Join wrapped hex continuations before matching values.
      const joined = text.replace(/,\\\r?\n\s*/g, ",")
      const quoted = /^"CODEX_CLI_PATH"="((?:[^"\\]|\\["\\])*)"$/im.exec(joined)
      if (quoted) return quoted[1].replace(/\\(["\\])/g, "$1")
      const hex = /^"CODEX_CLI_PATH"=hex:(.+)$/im.exec(joined)
      if (hex) {
        const hexBytes = Buffer.from(hex[1].replace(/[^0-9a-fA-F]/g, ""), "hex")
        return hexBytes.toString("utf16le").replace(/\0.*$/, "")
      }
      return ""
    }
  } catch {} finally {
    try {
      fs.rmSync(tmpFile, { force: true })
    } catch {}
  }
  const result = spawnSync("reg", ["query", "HKCU\\Environment", "/v", "CODEX_CLI_PATH"], { encoding: "buffer", windowsHide: true })
  const stdout = result.stdout ? Buffer.from(result.stdout).toString("utf8") : ""
  return /CODEX_CLI_PATH\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/m.exec(stdout)?.[1] ?? ""
}

// Another copy of ATool, such as a test, can have its own launcher.
const isConnected = (env) => path.resolve(userCodexPath() || ".").toLowerCase() === launcherFile(env).toLowerCase()

function runLauncher(args, env) {
  return spawnSync(launcherFile(env), args, { encoding: "utf8", windowsHide: true, timeout: 60_000, env: { ...env, ATOOL_CODEX_REAL: "" } })
}

/** Compiles the launcher and checks that it reaches the app's own Codex. */
export function prepareLauncher(env = process.env) {
  if (process.platform !== "win32") throw new Error("ATool can add models to the Codex app on Windows only for now. Use `atool launch codex` instead.")
  const codex = env.ATOOL_CODEX_APP_BIN?.trim() || windowsStoreCodexPath()
  if (!codex) throw new Error("The Codex app was not found. Install it from the Microsoft Store.")
  const dir = codexAppDir(env)
  const launcher = launcherFile(env)
  const source = path.join(path.dirname(SCRIPT), "codex-app-launcher.cs")
  const version = crypto.createHash("sha256").update(fs.readFileSync(source)).digest("hex")
  fs.mkdirSync(dir, { recursive: true })
  if (!fs.existsSync(launcher) || readJson(stateFile(env), {}).launcher !== version) {
    const windows = env.SystemRoot || env.windir || "C:\\Windows"
    const compiler = ["Framework64", "Framework"].map((name) => path.join(windows, "Microsoft.NET", name, "v4.0.30319", "csc.exe")).find((file) => fs.existsSync(file))
    if (!compiler) throw new Error("The C# compiler of .NET Framework 4 was not found. Windows includes it, so this PC may have it turned off.")
    const built = path.join(dir, `codex-${process.pid}.exe`)
    const result = spawnSync(compiler, ["/nologo", "/optimize", `/out:${built}`, source], { encoding: "utf8", windowsHide: true })
    if (result.status !== 0) throw new Error(`Could not compile the launcher: ${(result.stdout || result.stderr || result.error?.message || "").trim()}`)
    // A running program cannot be replaced, but it can be renamed.
    if (fs.existsSync(launcher)) fs.renameSync(launcher, path.join(dir, `codex-old-${Date.now()}.exe`))
    fs.renameSync(built, launcher)
    writeJson(stateFile(env), { ...readJson(stateFile(env), {}), launcher: version })
  }
  removeOldLaunchers(dir)
  fs.writeFileSync(path.join(dir, "launcher.txt"), [process.execPath, SCRIPT, codex].join("\n"))
  const check = runLauncher(["--version"], env)
  if (check.status !== 0) {
    throw new Error(`Windows did not run ATool's launcher (${launcher}): ${oneLineError(check)}`)
  }
  return { launcher, codex, version: check.stdout.trim() }
}

const oneLineError = (result) => (result.error?.message || result.stderr || `code ${result.status}`).trim().split(/\r?\n/)[0]

function removeOldLaunchers(dir) {
  for (const name of fs.readdirSync(dir)) {
    if (!/^codex-(old-)?\d+\.exe$/.test(name)) continue
    try {
      fs.rmSync(path.join(dir, name), { force: true })
    } catch {}
  }
}

export function codexAppStatus(env = process.env) {
  if (process.platform !== "win32") return { supported: false, connected: false }
  return { supported: true, connected: isConnected(env) && fs.existsSync(launcherFile(env)) }
}

export function connectCodexApp(env = process.env) {
  const current = userCodexPath()
  if (current && !isAtoolCodexLauncher(current)) {
    throw new Error(`CODEX_CLI_PATH is already set to ${current}. Remove that variable first if you want ATool's models in the Codex app.`)
  }
  const prepared = prepareLauncher(env)
  const result = runLauncher(["--atool-connect", "on"], env)
  if (result.status !== 0 || !isConnected(env)) throw new Error(`Could not set CODEX_CLI_PATH: ${oneLineError(result)}`)
  return prepared
}

/** Opens the app with ATool's models this time only. */
export function openCodexApp(env = process.env) {
  const { launcher, codex } = prepareLauncher(env)
  const app = path.join(path.dirname(codex), "..", "ChatGPT.exe")
  if (!fs.existsSync(app)) throw new Error(`The Codex app was not found at ${app}.`)
  spawn(app, [], { env: { ...env, CODEX_CLI_PATH: launcher }, detached: true, stdio: "ignore" }).unref()
}

export function disconnectCodexApp(env = process.env) {
  if (process.platform !== "win32") return { changed: false }
  const changed = isConnected(env)
  if (changed) {
    if (fs.existsSync(launcherFile(env))) runLauncher(["--atool-connect", "off"], env)
    if (userCodexPath()) spawnSync("reg", ["delete", "HKCU\\Environment", "/v", "CODEX_CLI_PATH", "/f"], { windowsHide: true })
  }
  // While the app is open its launcher stays; without ATool it only starts the app's Codex.
  try {
    fs.rmSync(codexAppDir(env), { recursive: true, force: true })
  } catch {}
  if (fs.existsSync(codexAppDir(env))) {
    // The running app still holds its launcher open: delete the folder once it closes.
    try {
      const script =
        "const fs=require('node:fs');const d=process.argv[1];let n=0;const t=setInterval(()=>{try{fs.rmSync(d,{recursive:true,force:true})}catch{}if(!fs.existsSync(d)||++n>1800){clearInterval(t)}},500);"
      const child = spawn(process.execPath, ["-e", script, codexAppDir(env)], { detached: true, stdio: "ignore", windowsHide: true })
      child.unref()
    } catch {}
  }
  return { changed }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href
if (isMain) {
  const [command, ...args] = process.argv.slice(2)
  try {
    if (command === "--serve") {
      process.exitCode = await serve(args)
      // Whatever is still open must not keep the app waiting.
      setTimeout(() => process.exit(), 3_000).unref()
    } else if (command === "--connect") {
      const { version } = connectCodexApp()
      console.log(`The Codex app will show Antigravity's and OpenCode's models next to its own (${version}).`)
      console.log("Close the app completely and open it again. Undo with: atool disconnect codex-app")
    } else if (command === "--open") {
      openCodexApp()
      console.log("Opening the Codex app with Antigravity's and OpenCode's models. If it was already open, close it completely first.")
    } else if (command === "--refresh") {
      if (codexAppStatus().connected) prepareLauncher()
    } else if (command === "--disconnect") {
      const { changed } = disconnectCodexApp()
      console.log(changed ? "The Codex app uses only its own models again. Close it completely and open it again." : "ATool was not connected to the Codex app.")
    } else if (command === "--status") {
      console.log(JSON.stringify(codexAppStatus()))
    } else {
      throw new Error("Usage: codex-app.mjs --connect | --disconnect | --open | --status")
    }
  } catch (error) {
    console.error(`[X] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
