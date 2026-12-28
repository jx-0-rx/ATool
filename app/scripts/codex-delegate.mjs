#!/usr/bin/env node
// ATool delegation wrapper: lets OpenCode, Antigravity or Claude Code hand a
// self-contained task to OpenAI Codex CLI (`codex exec --json`) and prints only
// Codex's final text on stdout.

import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { isAtoolCodexLauncher } from "./atool-apps.mjs"
import { spawnPortable } from "./windows-shim.mjs"

const MAX_DEPTH = 4
const SANDBOX_MODES = new Set(["read-only", "workspace-write", "danger-full-access"])

function usage() {
  return [
    "Usage: node codex-delegate.mjs [options] [--] <prompt...>",
    "",
    "Options:",
    "  --model MODEL            Codex model override (e.g. claude-agent/sonnet or opencode-go/deepseek-v4.1-flash)",
    "  --profile NAME           Codex config profile from $CODEX_HOME/<NAME>.config.toml (e.g. atool-opencode)",
    "  --sandbox MODE           read-only | workspace-write (default) | danger-full-access",
    "  --allow-commands         Run with --dangerously-bypass-approvals-and-sandbox",
    "  --add-dir DIR            Extra directory Codex may access (repeatable)",
    "  --timeout SEC            Timeout in seconds (10-1800, default 600)",
    "  --depth N                Delegation hop number (max 4; default 1)",
    "  --workdir DIR            Working directory for the Codex session (default: cwd)",
    "  --prompt-file FILE       Read the prompt from a UTF-8 file instead of argv",
    "  --ephemeral              Do not persist the Codex session (default: true)",
    "  --keep-session           Persist the Codex session instead of using --ephemeral",
    "  --help, -h               Show this help",
    "",
    "Prompt can also be piped through stdin.",
  ].join("\n")
}

function parseArgs(argv) {
  const options = {
    model: "",
    profile: process.env.ATOOL_CODEX_PROFILE?.trim() || "",
    sandbox: "workspace-write",
    allowCommands: false,
    addDirs: [],
    timeoutSec: 600,
    depth: 1,
    workdir: "",
    promptFile: "",
    ephemeral: true,
    promptParts: [],
    help: false,
  }
  let index = 0
  while (index < argv.length) {
    const arg = argv[index]
    if (arg === "--") {
      options.promptParts.push(...argv.slice(index + 1))
      break
    }
    if (arg === "-h" || arg === "--help") {
      options.help = true
      index += 1
      continue
    }
    if (arg === "--allow-commands") {
      options.allowCommands = true
      index += 1
      continue
    }
    if (arg === "--ephemeral") {
      options.ephemeral = true
      index += 1
      continue
    }
    if (arg === "--keep-session") {
      options.ephemeral = false
      index += 1
      continue
    }
    const takesValue = {
      "--model": "model",
      "--profile": "profile",
      "--sandbox": "sandbox",
      "--workdir": "workdir",
      "--directory": "workdir",
      "--prompt-file": "promptFile",
    }
    if (takesValue[arg]) {
      options[takesValue[arg]] = argv[index + 1] ?? ""
      index += 2
      continue
    }
    if (arg === "--add-dir") {
      const value = argv[index + 1] ?? ""
      if (value) options.addDirs.push(value)
      index += 2
      continue
    }
    if (arg === "--timeout") {
      const value = Number(argv[index + 1])
      if (Number.isFinite(value) && value >= 10 && value <= 1800) options.timeoutSec = Math.round(value)
      index += 2
      continue
    }
    if (arg === "--depth") {
      const value = Number(argv[index + 1])
      if (Number.isFinite(value) && value >= 1) options.depth = Math.round(value)
      index += 2
      continue
    }
    options.promptParts.push(arg)
    index += 1
  }
  if (!SANDBOX_MODES.has(options.sandbox)) options.sandbox = "workspace-write"
  return options
}

function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) {
      resolve("")
      return
    }
    let text = ""
    process.stdin.setEncoding("utf8")
    process.stdin.on("data", (chunk) => {
      text += chunk
    })
    process.stdin.on("end", () => resolve(text))
    process.stdin.on("error", () => resolve(text))
  })
}

function isExecutable(file) {
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile()) return false
    if (process.platform !== "win32") fs.accessSync(file, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

function codexHome(env = process.env) {
  return env.CODEX_HOME?.trim() ? path.resolve(env.CODEX_HOME.trim()) : path.join(env.USERPROFILE || env.HOME || os.homedir(), ".codex")
}

function codexCliPathFromConfig(env = process.env) {
  try {
    const text = fs.readFileSync(path.join(codexHome(env), "config.toml"), "utf8")
    const match = /^\s*CODEX_CLI_PATH\s*=\s*['"]([^'"]+)['"]/m.exec(text)
    if (match && !isAtoolCodexLauncher(match[1]) && isExecutable(match[1])) return match[1]
  } catch {}
  return ""
}

function windowsStoreCodexPath() {
  if (process.platform !== "win32") return ""
  try {
    const powershell = path.join(process.env.SystemRoot || process.env.windir || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    const result = spawnSync(
      fs.existsSync(powershell) ? powershell : "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "(Get-AppxPackage -Name 'OpenAI.Codex' | Sort-Object Version -Descending | Select-Object -First 1 -ExpandProperty InstallLocation)",
      ],
      { encoding: "utf8", windowsHide: true, timeout: 10_000 },
    )
    const location = String(result.stdout || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .at(-1)
    if (location) {
      const exe = path.join(location, "app", "resources", "codex.exe")
      if (isExecutable(exe)) return exe
    }
  } catch {}
  return ""
}

function resolveCodexBinary(env = process.env) {
  const override = env.ATOOL_CODEX_BIN?.trim()
  if (override && isExecutable(override)) return override
  const fromEnv = env.CODEX_CLI_PATH?.trim()
  if (fromEnv && !isAtoolCodexLauncher(fromEnv) && isExecutable(fromEnv)) return fromEnv
  const names = process.platform === "win32" ? ["codex.exe", "codex.cmd", "codex.bat", "codex"] : ["codex"]
  const pathValue = env.PATH ?? env.Path ?? ""
  for (const dir of pathValue.split(path.delimiter).filter(Boolean)) {
    for (const name of names) {
      const candidate = path.join(dir, name)
      if (isExecutable(candidate)) return candidate
    }
  }
  // The Codex app writes its own copy here, which can be older than the user's Codex CLI.
  const fromConfig = codexCliPathFromConfig(env)
  if (fromConfig) return fromConfig
  const fromStore = windowsStoreCodexPath()
  if (fromStore) return fromStore
  return process.platform === "win32" ? "codex.cmd" : "codex"
}

function spawnCodexProcess(binary, args, options) {
  return spawnPortable(binary, args, options)
}

function killTree(child) {
  if (!child || child.exitCode !== null) return
  try {
    if (process.platform === "win32" && child.pid) {
      spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" })
    } else {
      child.kill("SIGTERM")
    }
  } catch {}
}

function parseCodexJsonl(stdout) {
  const events = []
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith("{")) continue
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) events.push(parsed)
    } catch {}
  }
  let threadId = ""
  let usage
  const messages = []
  let failure = ""
  for (const event of events) {
    if (event.type === "thread.started" && typeof event.thread_id === "string") threadId = event.thread_id
    if (event.type === "turn.completed" && event.usage && typeof event.usage === "object") usage = event.usage
    if (event.type === "turn.failed") {
      const message = event.error?.message || event.message || event.failure || "turn failed"
      failure = String(message)
    }
    if (event.type === "error" && typeof event.message === "string") failure = event.message
    if (event.type === "item.completed") {
      const item = event.item && typeof event.item === "object" ? event.item : {}
      if (item.type === "agent_message" && typeof item.text === "string" && item.text.trim()) {
        messages.push(item.text.trim())
      }
      if (item.type === "error" && item.severity !== "warning" && typeof item.message === "string") {
        failure = item.message
      }
    }
  }
  return { text: messages.at(-1) || "", threadId, usage, failure }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    process.stdout.write(`${usage()}\n`)
    return 0
  }
  if (options.depth > MAX_DEPTH) {
    process.stderr.write(`codex-delegate: delegation depth ${options.depth} exceeds the maximum of ${MAX_DEPTH}; return the result instead\n`)
    return 2
  }
  let prompt = options.promptParts.join(" ").trim()
  if (!prompt && options.promptFile) {
    try {
      prompt = fs.readFileSync(options.promptFile, "utf8").trim()
    } catch (error) {
      process.stderr.write(`codex-delegate: could not read ${options.promptFile}: ${error instanceof Error ? error.message : String(error)}\n`)
      return 2
    }
  }
  if (!prompt) prompt = (await readStdin()).trim()
  if (!prompt) {
    process.stderr.write("codex-delegate: a prompt is required\n")
    return 2
  }

  const workdir = options.workdir ? path.resolve(options.workdir) : process.cwd()
  if (!fs.existsSync(workdir) || !fs.statSync(workdir).isDirectory()) {
    process.stderr.write(`codex-delegate: workdir does not exist: ${workdir}\n`)
    return 2
  }

  const binary = resolveCodexBinary(process.env)
  const args = ["exec", "--json", "--skip-git-repo-check"]
  if (options.ephemeral) args.push("--ephemeral")
  if (options.allowCommands) {
    args.push("--dangerously-bypass-approvals-and-sandbox")
  } else {
    args.push("--sandbox", options.sandbox, "-c", "approval_policy=never")
  }
  if (options.profile) args.push("-p", options.profile)
  if (options.model) args.push("-m", options.model)
  for (const dir of options.addDirs) args.push("--add-dir", path.resolve(workdir, dir))

  const started = Date.now()
  const child = spawnCodexProcess(binary, args, {
    cwd: workdir,
    env: { ...process.env, ATOOL_DELEGATION_DEPTH: String(options.depth) },
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  })
  let stdout = ""
  let stderr = ""
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    killTree(child)
  }, options.timeoutSec * 1000)

  child.stdout.setEncoding("utf8")
  child.stdout.on("data", (chunk) => {
    stdout += chunk
  })
  child.stderr.setEncoding("utf8")
  child.stderr.on("data", (chunk) => {
    stderr += chunk
  })
  child.stdin.on("error", () => {})
  child.stdin.end(prompt)

  const exitCode = await new Promise((resolve) => {
    child.on("error", (error) => {
      stderr += `${error instanceof Error ? error.message : String(error)}\n`
      resolve(1)
    })
    child.on("close", (code) => resolve(code ?? 1))
  })
  clearTimeout(timer)

  if (timedOut) {
    process.stderr.write(`codex-delegate: Codex did not finish within ${options.timeoutSec}s\n`)
    return 124
  }

  const parsed = parseCodexJsonl(stdout)
  const elapsedMs = Date.now() - started
  if (parsed.failure && !parsed.text) {
    process.stderr.write(`codex-delegate: Codex failed: ${parsed.failure}\n`)
    return exitCode || 1
  }
  if (exitCode !== 0 || parsed.failure) {
    const details = (parsed.text || parsed.failure || stderr || stdout).trim().split(/\r?\n/).slice(-8).join("\n")
    process.stderr.write(`codex-delegate: Codex failed (exit ${exitCode})${details ? `\n${details}` : ""}\n`)
    return exitCode || 1
  }
  if (!parsed.text) {
    const details = (stderr || stdout).trim().split(/\r?\n/).slice(-8).join("\n")
    process.stderr.write(`codex-delegate: Codex finished without a text reply${details ? `\n${details}` : ""}\n`)
    return 1
  }

  const meta = [
    parsed.threadId ? `thread ${parsed.threadId}` : "",
    parsed.usage && typeof parsed.usage === "object"
      ? `tokens ${Number(parsed.usage.input_tokens ?? 0)}/${Number(parsed.usage.output_tokens ?? 0)}`
      : "",
    options.profile ? `profile ${options.profile}` : "",
    options.model ? `model ${options.model}` : "",
    `depth ${options.depth}`,
    `${elapsedMs}ms`,
  ]
    .filter(Boolean)
    .join(", ")
  process.stderr.write(`codex-delegate: ${meta}\n`)
  process.stdout.write(`${parsed.text}\n`)
  return 0
}

main()
  .then((code) => {
    process.exitCode = code
  })
  .catch((error) => {
    process.stderr.write(`codex-delegate: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
