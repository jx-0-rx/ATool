// Runs one Claude Code session on ATool's gateway without localhost or an open
// port. The gateway listens on a private Unix socket (a file only this user can
// reach), which Claude Code supports through ANTHROPIC_UNIX_SOCKET. Everything
// is passed to that one process: ~/.claude/settings.json is not configured, and
// the gateway ends with the session.
//
// Node.js cannot create Unix sockets on Windows (it only offers named pipes), so
// there the gateway runs on the Bun runtime that ships inside OpenCode.

import { spawn, spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawnPortable } from "./windows-shim.mjs"
import { resolveClaudeBinary as findInstalledClaude } from "./atool-apps.mjs"

// `.invalid` never resolves, so a Claude Code version that ignored the socket
// would fail instead of sending the session somewhere else.
const SOCKET_BASE_URL = "http://atool.invalid"
const MODEL_CHECK_MS = 1_500
const SOCKET_DIR_PREFIX = "atool-cc-"
// Other credentials or cloud providers would take precedence over the socket.
const CONFLICTING_ENV =
  /^(ANTHROPIC_(API_KEY|AUTH_TOKEN|BASE_URL|MODEL|SMALL_FAST_MODEL|CUSTOM_HEADERS|UNIX_SOCKET|DEFAULT_\w+)|CLAUDECODE|CLAUDE_CODE_(OAUTH_TOKEN|USE_\w+|ENTRYPOINT|SSE_PORT|SESSION_ID|ENABLE_GATEWAY_MODEL_DISCOVERY)|BUN_BE_BUN)$/i

function isFile(file) {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

function onPath(names, env) {
  return (env.PATH ?? env.Path ?? "")
    .split(path.delimiter)
    .filter(Boolean)
    .flatMap((dir) => names.map((name) => path.join(dir, name)))
}

export function resolveClaudeBinary(env = process.env) {
  const override = env.ATOOL_CLAUDE_BIN?.trim()
  if (override) return override
  const windows = process.platform === "win32"
  const names = windows ? ["claude.exe", "claude.cmd"] : ["claude"]
  const found = [...onPath(names, env), path.join(os.homedir(), ".local", "bin", names[0])].find(isFile)
  if (found) return found
  const installed = findInstalledClaude(env)
  if (installed) return installed
  throw new Error("Claude Code was not found. Install Claude Code or Claude Desktop, or set ATOOL_CLAUDE_BIN.")
}

export function resolveBun(env) {
  const windows = process.platform === "win32"
  const home = env.HOME || env.USERPROFILE || os.homedir()
  const localAppData = env.LOCALAPPDATA || (home ? path.join(home, "AppData", "Local") : "")
  const npmDirs = onPath(["node_modules"], env)
  const exe = (name) => (windows ? `${name}.exe` : name)
  const candidates = [
    env.ATOOL_BUN_BIN?.trim(),
    ...npmDirs.map((dir) => path.join(dir, "@opencode", "cli", "bin", exe("opencode"))),
    ...onPath([exe("opencode"), exe("opencode-cli"), exe("bun")], env),
    path.join(home, ".opencode", "bin", exe("opencode")),
    path.join(home, ".bun", "bin", exe("bun")),
    ...(windows && localAppData
      ? [
          path.join(localAppData, "Programs", "ai.opencode.desktop", "opencode-cli.exe"),
          path.join(localAppData, "Programs", "OpenCode", "opencode-cli.exe"),
          path.join(localAppData, "OpenCode", "opencode-cli.exe"),
        ]
      : []),
    ...(process.platform === "darwin"
      ? [
          "/Applications/OpenCode.app/Contents/MacOS/opencode-cli",
          "/Applications/OpenCode.app/Contents/Resources/opencode-cli",
          "/opt/homebrew/bin/opencode",
          "/opt/homebrew/bin/bun",
        ]
      : []),
    ...(!windows ? ["/usr/local/bin/opencode", "/usr/local/bin/bun", path.join(home, ".local", "bin", "opencode")] : []),
  ]
  for (const candidate of candidates) {
    if (!candidate || !isFile(candidate)) continue
    const check = spawnSync(candidate, ["-e", "console.log(process.versions.bun)"], {
      env: { ...env, BUN_BE_BUN: "1" },
      encoding: "utf8",
      windowsHide: true,
      timeout: 15_000,
    })
    if (check.status === 0 && /^\d+\.\d+/.test(check.stdout.trim())) return candidate
  }
  throw new Error("ATool's private Claude Code/Codex connection needs OpenCode installed (its Bun runtime provides it).")
}

export function needsBunRuntime() {
  return process.platform === "win32" && !process.versions.bun
}

function waitForExit(child, label) {
  // Ctrl+C belongs to Claude Code; the parents only wait for it.
  const ignore = () => {}
  process.on("SIGINT", ignore)
  return new Promise((resolve, reject) => {
    child.on("error", (error) => reject(new Error(`Could not start ${label}: ${error.message}`)))
    child.on("close", (code) => {
      process.off("SIGINT", ignore)
      resolve(code ?? 0)
    })
  })
}

export function relaunchWithBun(script, argv, env = process.env) {
  const child = spawn(resolveBun(env), [script, ...argv], { stdio: "inherit", env: { ...env, BUN_BE_BUN: "1" } })
  return waitForExit(child, "the ATool runtime")
}

function isRunning(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === "EPERM"
  }
}

// A closed terminal window ends the process before it can delete its folder.
function removeStaleSockets() {
  for (const name of fs.readdirSync(os.tmpdir())) {
    if (!name.startsWith(SOCKET_DIR_PREFIX)) continue
    const dir = path.join(os.tmpdir(), name)
    try {
      const pid = Number(fs.readFileSync(path.join(dir, "pid"), "utf8"))
      if (pid > 0 && !isRunning(pid)) fs.rmSync(dir, { recursive: true, force: true })
    } catch {}
  }
}

/** Creates the private folder that holds the socket and the session settings. */
export function createPrivateSocket() {
  removeStaleSockets()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), SOCKET_DIR_PREFIX))
  fs.writeFileSync(path.join(dir, "pid"), String(process.pid))
  return { dir, socket: path.join(dir, "g.sock"), token: crypto.randomBytes(24).toString("base64url") }
}

export function listenOnSocket(server, socket) {
  return new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(socket, () => {
      server.off("error", reject)
      resolve()
    })
  })
}

function readSettings(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""))
  } catch {
    return undefined
  }
}

/**
 * `/model` saves its choice for every Claude Code session. An ATool model would
 * break the normal `claude`, so the previous value is put back and the choice is
 * handed to ATool instead.
 */
export function keepClaudeDefaultModel({ file, isAtoolModel, onChosen }) {
  const initial = readSettings(file)?.model
  const previous = isAtoolModel(initial) ? undefined : initial
  const pause = (ms) => {
    try {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
    } catch {}
  }
  const check = () => {
    let settings = readSettings(file)
    if (!settings || !isAtoolModel(settings.model)) return
    onChosen(settings.model)
    for (let attempt = 0; attempt < 6; attempt += 1) {
      if (attempt > 0) settings = readSettings(file)
      if (!settings || !isAtoolModel(settings.model)) return
      const next = { ...settings }
      if (previous === undefined) delete next.model
      else next.model = previous
      const temp = `${file}.atool-${process.pid}-${crypto.randomBytes(4).toString("hex")}.tmp`
      try {
        fs.writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", mode: 0o600 })
        if (process.platform !== "win32") {
          try {
            fs.chmodSync(temp, 0o600)
          } catch {}
        }
        fs.renameSync(temp, file)
        return
      } catch (error) {
        try {
          fs.rmSync(temp, { force: true })
        } catch {}
        // Claude Code may hold settings.json open on Windows; try again shortly.
        if (!error || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) return
        pause(40)
      }
    }
  }
  check()
  const timer = setInterval(check, MODEL_CHECK_MS)
  return () => {
    clearInterval(timer)
    check()
  }
}

export function claudeSessionEnv({ source = process.env, socket, token, models }) {
  const env = {}
  for (const [key, value] of Object.entries(source)) if (!CONFLICTING_ENV.test(key)) env[key] = value
  return {
    ...env,
    ANTHROPIC_UNIX_SOCKET: socket,
    ANTHROPIC_BASE_URL: SOCKET_BASE_URL,
    ANTHROPIC_AUTH_TOKEN: token,
    ANTHROPIC_MODEL: models.main,
    ANTHROPIC_DEFAULT_OPUS_MODEL: models.main,
    ANTHROPIC_DEFAULT_SONNET_MODEL: models.main,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: models.fast,
  }
}

export function runClaude({ dir, env, modelPicker, args }) {
  const settings = path.join(dir, "settings.json")
  fs.writeFileSync(settings, JSON.stringify({ modelPicker }), { mode: 0o600 })
  const binary = resolveClaudeBinary(env)
  const child = spawnPortable(binary, ["--settings", settings, ...args], {
    stdio: "inherit",
    env,
  })
  return waitForExit(child, "Claude Code")
}

const SHORTCUTS = [
  { name: "Claude Code + ATool", script: "opencode-gateway.mjs", args: " --launch-claude" },
  { name: "Codex + ATool", script: "atool-codex.mjs", args: "" },
]

function shortcutFile(name, env) {
  return path.join(env.APPDATA, "Microsoft", "Windows", "Start Menu", "Programs", `${name}.lnk`)
}

export function createShortcuts(scriptsDir, env = process.env) {
  if (process.platform !== "win32") throw new Error("--shortcuts works on Windows only.")
  for (const { name, script, args } of SHORTCUTS) {
    // Values travel as environment variables, so paths need no PowerShell quoting.
    const result = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$l=(New-Object -ComObject WScript.Shell).CreateShortcut($env:ATOOL_LNK);$l.TargetPath=$env:ComSpec;$l.Arguments=$env:ATOOL_LNK_ARGS;$l.WorkingDirectory=$env:USERPROFILE;$l.Save()",
      ],
      {
        env: {
          ...env,
          ATOOL_LNK: shortcutFile(name, env),
          // Keeps the window open only when something fails, so the message can be read.
          ATOOL_LNK_ARGS: `/d /c "title ${name}& "${process.execPath}" "${path.join(scriptsDir, script)}"${args} || pause"`,
        },
        windowsHide: true,
        encoding: "utf8",
      },
    )
    if (result.status !== 0) throw new Error(`Could not create the shortcut '${name}': ${result.stderr.trim()}`)
  }
  return SHORTCUTS.map(({ name }) => name)
}

export function removeShortcuts(env = process.env) {
  if (process.platform !== "win32") return []
  const existing = SHORTCUTS.map(({ name }) => name).filter((name) => isFile(shortcutFile(name, env)))
  for (const name of existing) fs.rmSync(shortcutFile(name, env), { force: true })
  return existing
}
