#!/usr/bin/env node
// ATool reverse delegation bridge: lets Antigravity hand a self-contained task
// back to OpenCode without an MCP server. It runs `opencode run --format json`
// in a fresh session and prints only OpenCode's final text on stdout.

import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { spawnPortable } from "./windows-shim.mjs"

function usage() {
  return [
    "Usage: node opencode-delegate.mjs [options] [--] <prompt...>",
    "",
    "Options:",
    "  --title TEXT         Session title shown in OpenCode",
    "  --model MODEL        Model reference, e.g. opencode-go/deepseek-v4.1-flash",
    "  --agent AGENT        Agent name (default: OpenCode default)",
    "  --directory DIR      Working directory for the OpenCode session",
    "  --timeout SEC        Timeout in seconds (default: 600)",
    "  --depth N            Delegation hop number (metadata only; default: 1)",
    "  --prompt-file FILE   Read the prompt from a UTF-8 file instead of argv",
    "  --help, -h           Show this help",
    "",
    "Prompt can also be piped through stdin.",
  ].join("\n")
}

function parseArgs(argv) {
  const options = {
    title: "",
    model: "",
    agent: "",
    directory: "",
    timeoutSec: 600,
    depth: 1,
    promptFile: "",
    promptParts: [],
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
    const takesValue = {
      "--title": "title",
      "--model": "model",
      "--agent": "agent",
      "--directory": "directory",
      "--prompt-file": "promptFile",
    }
    if (takesValue[arg]) {
      options[takesValue[arg]] = argv[index + 1] ?? ""
      index += 2
      continue
    }
    if (arg === "--timeout") {
      const value = Number(argv[index + 1])
      if (Number.isFinite(value) && value >= 5 && value <= 3600) options.timeoutSec = Math.round(value)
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

/**
 * Resolve a real OpenCode executable without relying on a `.cmd` shell shim,
 * so prompts with quotes or newlines can be passed as a single argv entry.
 */
function resolveOpencodeBinary(env = process.env) {
  const override = env.ATOOL_OPENCODE_BIN?.trim()
  if (override && isExecutable(override)) return override
  const pathValue = env.PATH ?? env.Path ?? ""
  const dirs = pathValue.split(path.delimiter).filter(Boolean)
  if (process.platform === "win32") {
    for (const dir of dirs) {
      const direct = path.join(dir, "opencode.exe")
      if (isExecutable(direct)) return direct
    }
    for (const dir of dirs) {
      const shimDir = path.join(dir, "node_modules", "@opencode", "cli", "bin")
      const exe = path.join(shimDir, "opencode.exe")
      if (isExecutable(exe)) return exe
    }
    const npm = env.APPDATA ? path.join(env.APPDATA, "npm", "node_modules", "@opencode", "cli", "bin", "opencode.exe") : ""
    if (npm && isExecutable(npm)) return npm
    const desktop = env.LOCALAPPDATA
      ? path.join(env.LOCALAPPDATA, "Programs", "ai.opencode.desktop", "opencode-cli.exe")
      : ""
    if (desktop && isExecutable(desktop)) return desktop
    return "opencode.cmd"
  }
  for (const dir of dirs) {
    const candidate = path.join(dir, "opencode")
    if (isExecutable(candidate)) return candidate
  }
  return "opencode"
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

function extractText(events) {
  let text = ""
  let messageId = ""
  let sessionId = ""
  for (const event of events) {
    if (!event || typeof event !== "object") continue
    if (typeof event.sessionID === "string" && event.sessionID) sessionId = event.sessionID
    const part = event.part && typeof event.part === "object" ? event.part : null
    if (!part || event.type !== "text" || typeof part.text !== "string") continue
    const id = typeof part.messageID === "string" ? part.messageID : ""
    if (id && id !== messageId) {
      messageId = id
      text = ""
    }
    text += part.text
  }
  return { text: text.trim(), sessionId }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    process.stdout.write(`${usage()}\n`)
    return 0
  }
  let prompt = options.promptParts.join(" ").trim()
  if (!prompt && options.promptFile) {
    try {
      prompt = fs.readFileSync(options.promptFile, "utf8").trim()
    } catch (error) {
      process.stderr.write(`opencode-delegate: could not read ${options.promptFile}: ${error instanceof Error ? error.message : String(error)}\n`)
      return 2
    }
  }
  if (!prompt) prompt = (await readStdin()).trim()
  if (!prompt) {
    process.stderr.write("opencode-delegate: a prompt is required\n")
    return 2
  }

  const cwd = options.directory ? path.resolve(options.directory) : process.cwd()
  if (!fs.existsSync(cwd)) {
    process.stderr.write(`opencode-delegate: directory does not exist: ${cwd}\n`)
    return 2
  }

  const binary = resolveOpencodeBinary(process.env)
  const args = ["run", "--format", "json", "--auto"]
  if (options.title) args.push("--title", options.title)
  if (options.model) args.push("--model", options.model)
  if (options.agent) args.push("--agent", options.agent)
  // A leading space keeps a prompt that starts with "-" from being parsed as a flag.
  args.push(prompt.startsWith("-") ? ` ${prompt}` : prompt)

  const child = spawnPortable(binary, args, {
    cwd,
    env: { ...process.env, ATOOL_DELEGATION_DEPTH: String(options.depth) },
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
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

  const exitCode = await new Promise((resolve) => {
    child.on("error", (error) => {
      stderr += `${error instanceof Error ? error.message : String(error)}\n`
      resolve(1)
    })
    child.on("close", (code) => resolve(code ?? 1))
  })
  clearTimeout(timer)

  if (timedOut) {
    process.stderr.write(`opencode-delegate: OpenCode did not finish within ${options.timeoutSec}s\n`)
    return 124
  }

  const events = []
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith("{")) continue
    try {
      events.push(JSON.parse(trimmed))
    } catch {}
  }
  const { text, sessionId } = extractText(events)

  if (exitCode !== 0) {
    const details = (stderr || stdout).trim().split(/\r?\n/).slice(-8).join("\n")
    process.stderr.write(`opencode-delegate: OpenCode exited with ${exitCode}${details ? `\n${details}` : ""}\n`)
    return exitCode || 1
  }

  if (!text) {
    const details = (stderr || stdout).trim().split(/\r?\n/).slice(-8).join("\n")
    process.stderr.write(`opencode-delegate: OpenCode finished without a text reply${details ? `\n${details}` : ""}\n`)
    return 1
  }

  if (sessionId) process.stderr.write(`opencode-delegate: session ${sessionId}\n`)
  process.stdout.write(`${text}\n`)
  return 0
}

main()
  .then((code) => {
    process.exitCode = code
  })
  .catch((error) => {
    process.stderr.write(`opencode-delegate: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
