#!/usr/bin/env node
// ATool delegation wrapper: lets Claude Code (or any external agent) hand a
// self-contained task to Google Antigravity CLI and prints only Antigravity's
// final text on stdout.
//
// Transports:
//   headless (default): `agy --print --output-format json`
//   acp:               `agy acp --stdio --process-per-session` (ACP agent loop)

import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import readline from "node:readline"
import { agyProcessCwd, googleAgyArgs, withoutAtoolGatewayEnv } from "./agy-google-dir.mjs"
import { spawnPortable } from "./windows-shim.mjs"

const MAX_DEPTH = 4
const MODES = new Set(["accept-edits", "auto", "plan"])
const TRANSPORTS = new Set(["headless", "acp"])

function usage() {
  return [
    "Usage: node antigravity-delegate.mjs [options] [--] <prompt...>",
    "",
    "Options:",
    "  --transport MODE       headless (default, agy --print) or acp (agy acp agent loop)",
    "  --model MODEL          Antigravity model id (e.g. gemini-helium-low, claude-sonnet-5-5-low)",
    "  --mode MODE            accept-edits (default), auto, or plan",
    "  --allow-commands       Allow Antigravity terminal commands (--dangerously-skip-permissions)",
    "  --add-dir DIR          Extra directory for the Antigravity workspace (repeatable)",
    "  --timeout SEC          Timeout in seconds (10-1800, default 600)",
    "  --depth N              Delegation hop number (max 4; default 1)",
    "  --workdir DIR          Working directory for the Antigravity turn (default: cwd)",
    "  --prompt-file FILE     Read the prompt from a UTF-8 file instead of argv",
    "  --help, -h             Show this help",
    "",
    "Prompt can also be piped through stdin.",
  ].join("\n")
}

function parseArgs(argv) {
  const options = {
    transport: "headless",
    model: "",
    mode: "accept-edits",
    allowCommands: false,
    addDirs: [],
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
      "--transport": "transport",
      "--model": "model",
      "--mode": "mode",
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
  if (!MODES.has(options.mode)) options.mode = "accept-edits"
  if (!TRANSPORTS.has(options.transport)) options.transport = "headless"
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

function resolveAgyBinary(env = process.env) {
  const override = env.AGY_BIN?.trim()
  if (override) return override
  const names = process.platform === "win32" ? ["agy.exe", "agy.cmd", "agy"] : ["agy"]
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
          ...(localAppData ? [path.join(localAppData, "agy", "bin", "agy.exe")] : []),
          ...(localAppData ? [path.join(localAppData, "Programs", "Antigravity", "bin", "agy.exe")] : []),
          ...(home ? [path.join(home, ".local", "bin", "agy.exe")] : []),
        ]
      : [
          ...(home ? [path.join(home, ".local", "bin", "agy"), path.join(home, "bin", "agy")] : []),
          "/opt/homebrew/bin/agy",
          "/usr/local/bin/agy",
          "/opt/Antigravity/bin/agy",
          "/usr/bin/agy",
        ]
  for (const candidate of fallbacks) {
    if (isExecutable(candidate)) return candidate
  }
  return "agy"
}

const OAUTH_COLLIDING_ENV_KEYS = ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS"]

function buildAgyEnv(source = process.env) {
  const env = withoutAtoolGatewayEnv(source)
  if (process.platform === "win32") {
    const doomed = new Set(OAUTH_COLLIDING_ENV_KEYS.map((key) => key.toLowerCase()))
    for (const key of Object.keys(env)) {
      if (doomed.has(key.toLowerCase())) delete env[key]
    }
  } else {
    for (const key of OAUTH_COLLIDING_ENV_KEYS) delete env[key]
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

function parseAgyJson(stdout) {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("{"))
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      const parsed = JSON.parse(lines[index])
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed
    } catch {}
  }
  try {
    const parsed = JSON.parse(stdout.trim())
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed
  } catch {}
  return undefined
}

function summarizeDeniedActions(denied) {
  const names = denied
    .map((entry) => {
      if (typeof entry === "string") return entry
      if (entry && typeof entry === "object") {
        return String(entry.display_name ?? entry.action ?? JSON.stringify(entry))
      }
      return String(entry)
    })
    .filter(Boolean)
  return names.length > 0 ? names.join(", ") : "tool permission"
}

// ---------------------------------------------------------------------------
// Headless transport (`agy --print --output-format json`)
// ---------------------------------------------------------------------------

async function runHeadless(options, prompt, workdir) {
  const binary = resolveAgyBinary(process.env)
  const args = [
    ...googleAgyArgs(process.env),
    "--output-format",
    "json",
    "--print-timeout",
    `${options.timeoutSec}s`,
    "--mode",
    options.mode,
  ]
  if (options.model) args.push("--model", options.model)
  for (const dir of options.addDirs) args.push("--add-dir", path.resolve(workdir, dir))
  if (options.allowCommands) args.push("--dangerously-skip-permissions")
  const cwd = agyProcessCwd(workdir)
  if (cwd !== workdir) args.push("--add-dir", workdir)
  // `agy --print` takes its prompt attached to the flag.
  args.push(`--print=${prompt}`)

  const started = Date.now()
  const child = spawnPortable(binary, args, {
    cwd,
    env: buildAgyEnv({ ...process.env, ATOOL_DELEGATION_DEPTH: String(options.depth) }),
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  })
  let stdout = ""
  let stderr = ""
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    killTree(child)
  }, (options.timeoutSec + 60) * 1000)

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
    process.stderr.write(`antigravity-delegate: Antigravity did not finish within ${options.timeoutSec}s\n`)
    return 124
  }

  const parsed = parseAgyJson(stdout)
  const elapsedMs = Date.now() - started
  if (!parsed) {
    const details = (stderr || stdout).trim().split(/\r?\n/).slice(-8).join("\n")
    process.stderr.write(
      `antigravity-delegate: Antigravity returned no JSON result (exit ${exitCode})${details ? `\n${details}` : ""}\n`,
    )
    return exitCode || 1
  }

  const status = typeof parsed.status === "string" ? parsed.status : ""
  const text = typeof parsed.response === "string" ? parsed.response.trim() : ""
  const denied = Array.isArray(parsed.denied_actions) ? parsed.denied_actions : []
  const deniedNote = denied.length > 0 ? summarizeDeniedActions(denied) : ""

  if (exitCode !== 0 || (status && status !== "SUCCESS" && !text)) {
    const details = (stderr || text || stdout).trim().split(/\r?\n/).slice(-8).join("\n")
    process.stderr.write(
      `antigravity-delegate: Antigravity failed (status ${status || "unknown"}, exit ${exitCode})${details ? `\n${details}` : ""}\n`,
    )
    return exitCode || 1
  }
  if (!text && denied.length > 0) {
    process.stderr.write(
      `antigravity-delegate: Antigravity could not complete the task: the "${deniedNote}" permission was denied in headless mode. Pass --allow-commands only when the user explicitly authorizes terminal commands.\n`,
    )
    return 1
  }

  const meta = [
    "transport headless",
    parsed.conversation_id ? `conversation ${parsed.conversation_id}` : "",
    status ? `status ${status}` : "",
    options.model ? `model ${options.model}` : "",
    `depth ${options.depth}`,
    `${elapsedMs}ms`,
  ]
    .filter(Boolean)
    .join(", ")
  process.stderr.write(`antigravity-delegate: ${meta}\n`)
  process.stdout.write(`${text || "(Antigravity finished without a text reply.)"}\n`)
  return 0
}

// ---------------------------------------------------------------------------
// ACP transport (`agy acp --stdio --process-per-session`)
// ---------------------------------------------------------------------------

function acpChunkText(update) {
  const content = update?.content
  if (typeof content === "string") return content
  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (typeof item === "string") return item
        if (item && typeof item === "object" && typeof item.text === "string") return item.text
        return ""
      })
      .join("")
  }
  if (content && typeof content === "object" && typeof content.text === "string") return content.text
  return ""
}

function createAcpClient({ binary, args, workdir, allowCommands }) {
  const child = spawnPortable(binary, args, {
    cwd: agyProcessCwd(workdir),
    env: buildAgyEnv(process.env),
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  })
  const rl = readline.createInterface({ input: child.stdout })
  const pending = new Map()
  let nextId = 1
  let closed = false
  let stderrTail = ""
  const updates = { text: [], sessionId: "", updates: 0, toolCalls: 0, stopReason: "" }

  child.stderr.setEncoding("utf8")
  child.stderr.on("data", (chunk) => {
    stderrTail = (stderrTail + chunk).slice(-4000)
  })
  child.stdin.on("error", () => {})
  child.stdout.on("error", () => {})
  child.stderr.on("error", () => {})

  function failAll(error) {
    for (const entry of pending.values()) {
      if (entry.timer) clearTimeout(entry.timer)
      entry.reject(error)
    }
    pending.clear()
  }

  function write(payload) {
    if (closed || !child.stdin.writable) return false
    try {
      child.stdin.write(`${JSON.stringify(payload)}\n`)
      return true
    } catch {
      return false
    }
  }

  function handleLine(line) {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (!message || typeof message !== "object") return
    if (message.id !== undefined && message.method === undefined) {
      const entry = pending.get(Number(message.id))
      if (!entry) return
      if (entry.timer) clearTimeout(entry.timer)
      pending.delete(Number(message.id))
      if (message.error) {
        const text = typeof message.error?.message === "string" ? message.error.message : JSON.stringify(message.error)
        const error = new Error(`${text}${message.error?.code !== undefined ? ` (ACP code ${message.error.code})` : ""}`)
        entry.reject(error)
      } else {
        entry.resolve(message.result)
      }
      return
    }
    if (message.id !== undefined && typeof message.method === "string") {
      void handleServerRequest(message.id, message.method, message.params)
      return
    }
    if (message.method === "session/update" && message.params?.update) {
      const sessionId = String(message.params.sessionId ?? "")
      if (updates.sessionId && sessionId && sessionId !== updates.sessionId) return
      const update = message.params.update
      updates.updates += 1
      if (update.sessionUpdate === "agent_message_chunk") {
        const text = acpChunkText(update)
        if (text) updates.text.push(text)
      } else if (update.sessionUpdate === "tool_call") {
        updates.toolCalls += 1
      }
    }
  }

  async function handleServerRequest(id, method, params) {
    if (method === "session/request_permission") {
      const options = Array.isArray(params?.options) ? params.options : []
      const allow =
        options.find((option) => option?.kind === "allow_always") ??
        options.find((option) => option?.kind === "allow_once") ??
        options.find((option) => /allow|approve|proceed/i.test(`${option?.optionId ?? ""} ${option?.kind ?? ""}`))
      const deny =
        options.find((option) => option?.kind === "reject_once") ??
        options.find((option) => option?.kind === "reject_always") ??
        options.find((option) => /deny|reject|cancel/i.test(`${option?.optionId ?? ""} ${option?.kind ?? ""}`))
      const toolCall = params?.toolCall ?? {}
      const kind = String(toolCall.kind ?? "").toLowerCase()
      const title = String(toolCall.title ?? toolCall.name ?? "")
      const dangerous = kind === "execute" || kind === "delete" || /\b(delete|remove|rm -|del )\b/i.test(title)
      const shouldDeny = !allowCommands && dangerous
      const outcome = shouldDeny
        ? deny
          ? { outcome: "selected", optionId: deny.optionId }
          : { outcome: "cancelled" }
        : allow
          ? { outcome: "selected", optionId: allow.optionId }
          : { outcome: "cancelled" }
      write({ jsonrpc: "2.0", id, result: { outcome } })
      return
    }
    write({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Unsupported client method: ${method}` },
    })
  }

  rl.on("line", handleLine)
  const onExit = (error) => {
    closed = true
    failAll(error instanceof Error ? error : new Error(String(error)))
  }
  child.on("error", (error) => {
    onExit(
      error?.code === "ENOENT"
        ? new Error(`Antigravity CLI (${binary}) was not found. Install it and sign in with "agy".`)
        : error,
    )
  })
  child.on("close", (code, signal) => {
    if (closed) return
    const tail = stderrTail.trim().split(/\r?\n/).slice(-4).join(" | ")
    onExit(
      new Error(
        `agy acp exited unexpectedly (code=${code ?? "?"}, signal=${signal ?? "none"})${tail ? `: ${tail}` : ""}`,
      ),
    )
  })

  function request(method, params, options = {}) {
    if (closed) return Promise.reject(new Error(`Cannot call ${method}: the agy acp process is closed`))
    const id = nextId++
    const timeoutMs = options.timeoutMs ?? 30_000
    return new Promise((resolve, reject) => {
      let timer
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          if (!pending.has(id)) return
          pending.delete(id)
          reject(new Error(`ACP request ${method} timed out (${timeoutMs} ms)`))
        }, timeoutMs)
      }
      pending.set(id, { resolve, reject, timer })
      if (!write({ jsonrpc: "2.0", id, method, params })) {
        if (timer) clearTimeout(timer)
        pending.delete(id)
        reject(new Error(`Could not write to agy acp (${method})`))
      }
    })
  }

  function notify(method, params) {
    write({ jsonrpc: "2.0", method, params })
  }

  async function dispose() {
    if (closed) return
    closed = true
    failAll(new Error("agy acp client disposed"))
    try {
      rl.close()
    } catch {}
    try {
      child.stdin.end()
    } catch {}
    killTree(child)
  }

  return { request, notify, updates, dispose, child }
}

function findConfigOption(session, id) {
  return (session?.configOptions ?? []).find((option) => option?.id === id)
}

function resolveAcpModelSelection(session, requested) {
  if (!requested) return { base: "", variant: "" }
  const modelOption = findConfigOption(session, "model")
  const thoughtOption = findConfigOption(session, "thought_level")
  const modelValues = Array.isArray(modelOption?.options)
    ? modelOption.options.map((option) => String(option?.value ?? "")).filter(Boolean)
    : []
  const suffix = /-(minimal|low|medium|high|xhigh|max)$/i.exec(requested)
  let base = suffix ? requested.slice(0, suffix.index) : requested
  let variant = suffix ? suffix[1].toLowerCase() : ""
  if (modelValues.length > 0 && !modelValues.includes(base)) {
    const exact = (session?.models?.availableModels ?? [])
      .map((item) => String(item?.modelId ?? ""))
      .find((id) => id === requested)
    if (exact) {
      const exactSuffix = /-(minimal|low|medium|high|xhigh|max)$/i.exec(exact)
      base = exactSuffix ? exact.slice(0, exactSuffix.index) : exact
      variant = variant || (exactSuffix ? exactSuffix[1].toLowerCase() : "")
    }
    if (!modelValues.includes(base)) {
      throw new Error(`Unknown ACP model '${requested}'. Available: ${modelValues.join(", ")}`)
    }
  }
  const thoughtValues = Array.isArray(thoughtOption?.options)
    ? thoughtOption.options.map((option) => String(option?.value ?? "")).filter(Boolean)
    : []
  if (variant && thoughtValues.length > 0 && !thoughtValues.includes(variant)) {
    if ((variant === "max" || variant === "minimal") && thoughtValues.includes("xhigh")) variant = "xhigh"
    else if (!thoughtValues.includes(variant)) variant = ""
  }
  return { base, variant }
}

async function runAcp(options, prompt, workdir) {
  const started = Date.now()
  const binary = resolveAgyBinary(process.env)
  const args = ["acp", "--stdio", "--process-per-session", "--disable-telemetry", ...googleAgyArgs(process.env)]
  for (const dir of options.addDirs) args.push("--add-dir", path.resolve(workdir, dir))
  if (options.allowCommands) args.push("--dangerously-skip-permissions")

  const client = createAcpClient({ binary, args, workdir, allowCommands: options.allowCommands })
  let sessionId = ""
  let hardTimer
  try {
    await client.request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "atool-antigravity-delegate", version: "0.1.0" },
      },
      { timeoutMs: 30_000 },
    )
    try {
      await client.request("authenticate", { methodId: "oauth-personal" }, { timeoutMs: 15_000 })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!/Method not found|Unsupported client method|-32601|already (authenticated|logged in|signed in)/i.test(message)) {
        throw error
      }
    }
    const session = await client.request("session/new", { cwd: workdir, mcpServers: [] }, { timeoutMs: 30_000 })
    sessionId = String(session?.sessionId ?? "")
    if (!sessionId) throw new Error("agy acp did not return a sessionId")
    client.updates.sessionId = sessionId

    const selection = resolveAcpModelSelection(session, options.model)
    if (selection.base) {
      await client.request(
        "session/set_config_option",
        { sessionId, configId: "model", value: selection.base },
        { timeoutMs: 10_000 },
      )
    }
    if (selection.variant) {
      try {
        await client.request(
          "session/set_config_option",
          { sessionId, configId: "thought_level", value: selection.variant },
          { timeoutMs: 10_000 },
        )
      } catch (error) {
        process.stderr.write(
          `antigravity-delegate: could not set thought level ${selection.variant}: ${error instanceof Error ? error.message : String(error)}\n`,
        )
      }
    }

    const modeValues = Array.isArray(findConfigOption(session, "mode")?.options)
      ? findConfigOption(session, "mode").options.map((option) => String(option?.value ?? "")).filter(Boolean)
      : (session?.modes?.availableModes ?? []).map((mode) => String(mode?.id ?? "")).filter(Boolean)
    if (modeValues.includes(options.mode)) {
      try {
        await client.request(
          "session/set_config_option",
          { sessionId, configId: "mode", value: options.mode },
          { timeoutMs: 10_000 },
        )
      } catch {
        try {
          await client.request("session/set_mode", { sessionId, modeId: options.mode }, { timeoutMs: 10_000 })
        } catch {}
      }
    }

    let timedOut = false
    let cancelTimer
    const promptPromise = client.request(
      "session/prompt",
      { sessionId, prompt: [{ type: "text", text: prompt }] },
      { timeoutMs: 0 },
    )
    // Promise may reject after a later cancel/timeout; keep it handled.
    promptPromise.catch(() => {})
    const timeoutPromise = new Promise((_, reject) => {
      cancelTimer = setTimeout(() => {
        timedOut = true
        try {
          client.notify("session/cancel", { sessionId })
        } catch {}
        reject(new Error(`Antigravity ACP turn did not finish within ${options.timeoutSec}s`))
      }, options.timeoutSec * 1000)
    })
    hardTimer = setTimeout(() => killTree(client.child), (options.timeoutSec + 60) * 1000)

    let result
    try {
      result = await Promise.race([promptPromise, timeoutPromise])
    } finally {
      if (cancelTimer) clearTimeout(cancelTimer)
      if (hardTimer) clearTimeout(hardTimer)
    }
    if (timedOut) {
      process.stderr.write(`antigravity-delegate: Antigravity ACP turn did not finish within ${options.timeoutSec}s\n`)
      return 124
    }
    const stopReason = String(result?.stopReason ?? client.updates.stopReason ?? "")
    const text = client.updates.text.join("").trim()
    if (!text) {
      const details = client.updates.toolCalls > 0 ? ` (${client.updates.toolCalls} tool calls, no text reply)` : ""
      process.stderr.write(
        `antigravity-delegate: Antigravity ACP finished without a text reply${stopReason ? ` (stopReason ${stopReason})` : ""}${details}\n`,
      )
      return 1
    }
    const elapsedMs = Date.now() - started
    const meta = [
      "transport acp",
      `session ${sessionId}`,
      stopReason ? `status ${stopReason}` : "",
      options.model ? `model ${options.model}` : "",
      client.updates.toolCalls > 0 ? `tools ${client.updates.toolCalls}` : "",
      `depth ${options.depth}`,
      `${elapsedMs}ms`,
    ]
      .filter(Boolean)
      .join(", ")
    process.stderr.write(`antigravity-delegate: ${meta}\n`)
    process.stdout.write(`${text}\n`)
    return 0
  } finally {
    if (hardTimer) clearTimeout(hardTimer)
    if (sessionId) {
      try {
        await Promise.race([
          client.request("session/close", { sessionId }, { timeoutMs: 2000 }).catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, 500)),
        ])
      } catch {}
    }
    await client.dispose()
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    process.stdout.write(`${usage()}\n`)
    return 0
  }
  if (options.depth > MAX_DEPTH) {
    process.stderr.write(
      `antigravity-delegate: delegation depth ${options.depth} exceeds the maximum of ${MAX_DEPTH}; return the result instead\n`,
    )
    return 2
  }
  let prompt = options.promptParts.join(" ").trim()
  if (!prompt && options.promptFile) {
    try {
      prompt = fs.readFileSync(options.promptFile, "utf8").trim()
    } catch (error) {
      process.stderr.write(
        `antigravity-delegate: could not read ${options.promptFile}: ${error instanceof Error ? error.message : String(error)}\n`,
      )
      return 2
    }
  }
  if (!prompt) prompt = (await readStdin()).trim()
  if (!prompt) {
    process.stderr.write("antigravity-delegate: a prompt is required\n")
    return 2
  }

  const workdir = options.workdir ? path.resolve(options.workdir) : process.cwd()
  if (!fs.existsSync(workdir) || !fs.statSync(workdir).isDirectory()) {
    process.stderr.write(`antigravity-delegate: workdir does not exist: ${workdir}\n`)
    return 2
  }

  if (options.transport === "acp") return runAcp(options, prompt, workdir)
  return runHeadless(options, prompt, workdir)
}

main()
  .then((code) => {
    process.exitCode = code
  })
  .catch((error) => {
    process.stderr.write(`antigravity-delegate: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
