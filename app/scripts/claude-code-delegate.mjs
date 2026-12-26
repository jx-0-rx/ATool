#!/usr/bin/env node
// ATool delegation wrapper: lets OpenCode or Antigravity hand a self-contained
// task to Claude Code (`claude -p --output-format json`) and prints only Claude
// Code's final text on stdout.

import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawnPortable } from "./windows-shim.mjs"
import { resolveClaudeBinary as findInstalledClaude } from "./atool-apps.mjs"

const MAX_DEPTH = 4
const PERMISSION_MODES = new Set(["acceptEdits", "auto", "plan", "manual", "dontAsk", "default"])

function usage() {
  return [
    "Usage: node claude-code-delegate.mjs [options] [--] <prompt...>",
    "",
    "Options:",
    "  --model MODEL            Claude Code model alias or full id (default: Claude Code default)",
    "  --permission-mode MODE   acceptEdits (default), auto, plan, manual, dontAsk, or default",
    "  --allow-commands         Bypass all Claude Code permission checks (--dangerously-skip-permissions)",
    "  --add-dir DIR            Extra directory Claude Code may access (repeatable)",
    "  --max-turns N            Maximum Claude Code turns",
    "  --timeout SEC            Timeout in seconds (10-1800, default 600)",
    "  --depth N                Delegation hop number (max 4; default 1)",
    "  --workdir DIR            Working directory for the Claude Code session (default: cwd)",
    "  --prompt-file FILE       Read the prompt from a UTF-8 file instead of argv",
    "  --help, -h               Show this help",
    "",
    "Prompt can also be piped through stdin.",
  ].join("\n")
}

function parseArgs(argv) {
  const options = {
    model: "",
    permissionMode: "acceptEdits",
    allowCommands: false,
    addDirs: [],
    maxTurns: 0,
    timeoutSec: 600,
    depth: 1,
    workdir: "",
    promptFile: "",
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
    const takesValue = {
      "--model": "model",
      "--permission-mode": "permissionMode",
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
    if (arg === "--max-turns") {
      const value = Number(argv[index + 1])
      if (Number.isFinite(value) && value >= 1) options.maxTurns = Math.round(value)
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
  if (!PERMISSION_MODES.has(options.permissionMode)) options.permissionMode = "acceptEdits"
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

function resolveClaudeBinary(env = process.env) {
  const override = env.ATOOL_CLAUDE_BIN?.trim()
  if (override) return override
  const names = process.platform === "win32" ? ["claude.exe", "claude.cmd", "claude.bat", "claude"] : ["claude"]
  const pathValue = env.PATH ?? env.Path ?? ""
  const dirs = pathValue.split(path.delimiter).filter(Boolean)
  for (const dir of dirs) {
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
          ...(home ? [path.join(home, ".local", "bin", "claude.exe")] : []),
          ...(home ? [path.join(home, ".claude", "local", "claude.exe")] : []),
          ...(localAppData ? [path.join(localAppData, "Programs", "claude-code", "claude.exe")] : []),
        ]
      : [
          ...(home ? [path.join(home, ".local", "bin", "claude"), path.join(home, "bin", "claude")] : []),
          "/usr/local/bin/claude",
          "/opt/homebrew/bin/claude",
        ]
  for (const candidate of fallbacks) {
    if (isExecutable(candidate)) return candidate
  }
  // Claude Desktop downloads a bundled Claude Code binary under %APPDATA%\Claude\claude-code.
  const discovered = findInstalledClaude(env)
  if (discovered) return discovered
  return process.platform === "win32" ? "claude.cmd" : "claude"
}

function buildClaudeEnv(source = process.env) {
  const env = { ...source }
  // Avoid attaching a nested print session to the parent interactive session.
  for (const key of ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SSE_PORT", "CLAUDE_CODE_SESSION_ID"]) {
    delete env[key]
  }
  return env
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

function parseClaudeJson(stdout) {
  const candidates = []
  const trimmedAll = stdout.trim()
  if (trimmedAll.startsWith("{")) {
    try {
      candidates.push(JSON.parse(trimmedAll))
    } catch {}
  }
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith("{")) continue
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) candidates.push(parsed)
    } catch {}
  }
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const candidate = candidates[index]
    if (candidate.type === "result" || typeof candidate.result === "string") return candidate
  }
  return candidates.at(-1)
}

function spawnClaude(binary, args, options) {
  return spawnPortable(binary, args, options)
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    process.stdout.write(`${usage()}\n`)
    return 0
  }
  if (options.depth > MAX_DEPTH) {
    process.stderr.write(`claude-code-delegate: delegation depth ${options.depth} exceeds the maximum of ${MAX_DEPTH}; return the result instead\n`)
    return 2
  }
  let prompt = options.promptParts.join(" ").trim()
  if (!prompt && options.promptFile) {
    try {
      prompt = fs.readFileSync(options.promptFile, "utf8").trim()
    } catch (error) {
      process.stderr.write(`claude-code-delegate: could not read ${options.promptFile}: ${error instanceof Error ? error.message : String(error)}\n`)
      return 2
    }
  }
  if (!prompt) prompt = (await readStdin()).trim()
  if (!prompt) {
    process.stderr.write("claude-code-delegate: a prompt is required\n")
    return 2
  }

  const workdir = options.workdir ? path.resolve(options.workdir) : process.cwd()
  if (!fs.existsSync(workdir) || !fs.statSync(workdir).isDirectory()) {
    process.stderr.write(`claude-code-delegate: workdir does not exist: ${workdir}\n`)
    return 2
  }

  const binary = resolveClaudeBinary(process.env)
  const args = ["-p", "--output-format", "json"]
  if (options.model) args.push("--model", options.model)
  if (options.allowCommands) args.push("--dangerously-skip-permissions")
  else if (options.permissionMode) args.push("--permission-mode", options.permissionMode)
  for (const dir of options.addDirs) args.push("--add-dir", path.resolve(workdir, dir))
  if (options.maxTurns > 0) args.push("--max-turns", String(options.maxTurns))

  const started = Date.now()
  const child = spawnClaude(binary, args, {
    cwd: workdir,
    env: buildClaudeEnv({ ...process.env, ATOOL_DELEGATION_DEPTH: String(options.depth) }),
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
    process.stderr.write(`claude-code-delegate: Claude Code did not finish within ${options.timeoutSec}s\n`)
    return 124
  }

  const parsed = parseClaudeJson(stdout)
  const elapsedMs = Date.now() - started
  if (!parsed) {
    const details = (stderr || stdout).trim().split(/\r?\n/).slice(-8).join("\n")
    process.stderr.write(`claude-code-delegate: Claude Code returned no JSON result (exit ${exitCode})${details ? `\n${details}` : ""}\n`)
    return exitCode || 1
  }

  const isError = parsed.is_error === true
  const text = typeof parsed.result === "string" ? parsed.result.trim() : ""
  if (exitCode !== 0 || isError) {
    const details = (text || stderr || parsed.error || stdout).toString().trim().split(/\r?\n/).slice(-8).join("\n")
    process.stderr.write(`claude-code-delegate: Claude Code failed (exit ${exitCode})${details ? `\n${details}` : ""}\n`)
    return exitCode || 1
  }
  if (!text) {
    const details = (stderr || stdout).trim().split(/\r?\n/).slice(-8).join("\n")
    process.stderr.write(`claude-code-delegate: Claude Code finished without a text reply${details ? `\n${details}` : ""}\n`)
    return 1
  }

  const models = parsed.modelUsage && typeof parsed.modelUsage === "object" ? Object.keys(parsed.modelUsage) : []
  const meta = [
    parsed.session_id ? `session ${parsed.session_id}` : "",
    parsed.num_turns !== undefined ? `turns ${parsed.num_turns}` : "",
    typeof parsed.total_cost_usd === "number" ? `cost $${parsed.total_cost_usd.toFixed(5)}` : "",
    models.length > 0 ? `model ${models.join(",")}` : options.model ? `model ${options.model}` : "",
    `depth ${options.depth}`,
    `${elapsedMs}ms`,
  ]
    .filter(Boolean)
    .join(", ")
  process.stderr.write(`claude-code-delegate: ${meta}\n`)
  process.stdout.write(`${text}\n`)
  return 0
}

main()
  .then((code) => {
    process.exitCode = code
  })
  .catch((error) => {
    process.stderr.write(`claude-code-delegate: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
