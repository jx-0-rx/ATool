// Shared Codex CLI runtime helpers for ATool's gateway and tooling.
// Uses the installed Codex CLI (Windows Store package, PATH, or overrides),
// its native ChatGPT login and its app-server JSON-RPC model catalog.

import { spawn, spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { isAtoolCodexLauncher } from "./atool-apps.mjs"
import { spawnPortable, spawnSyncPortable } from "./windows-shim.mjs"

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

export function codexHomeDir(env = process.env) {
  return env.CODEX_HOME?.trim()
    ? path.resolve(env.CODEX_HOME.trim())
    : path.join(env.USERPROFILE || env.HOME || os.homedir(), ".codex")
}

function codexCliPathFromConfig(env = process.env) {
  try {
    const text = fs.readFileSync(path.join(codexHomeDir(env), "config.toml"), "utf8")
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

export function resolveCodexBinary(env = process.env) {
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

function fallbackCatalog(env = process.env) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(codexHomeDir(env), "models_cache.json"), "utf8"))
    const models = Array.isArray(parsed?.models) ? parsed.models : []
    return models
      .filter((model) => model && typeof model.slug === "string" && model.visibility !== "hide")
      .map((model) => ({
        id: model.slug,
        name: typeof model.display_name === "string" && model.display_name ? model.display_name : model.slug,
        description: typeof model.description === "string" ? model.description : "",
        source: "cache",
      }))
  } catch {
    return []
  }
}

/**
 * Spawn the Codex CLI. On Windows, `.cmd`/`.bat` shims (npm/global installs and
 * the smoke test fakes) are resolved to their real .exe or Node script; no
 * argument is ever passed through cmd.exe.
 */
export function spawnCodexProcess(binary, args, options = {}) {
  return spawnPortable(binary, args, options)
}

/**
 * Ask `codex app-server` for the authenticated model catalog (`model/list`).
 * Returns visible chat models (`gpt-6-luna`, `gpt-5.6-luna`, ...).
 */
/** The installed Codex CLI's own model catalog, used as a template for others. */
export function readBundledCodexCatalog(env = process.env, binary = resolveCodexBinary(env)) {
  const settings = { encoding: "utf8", env, windowsHide: true, timeout: 20_000, maxBuffer: 64 * 1024 * 1024 }
  const result = spawnSyncPortable(binary, ["debug", "models", "--bundled"], settings)
  try {
    const models = JSON.parse(result.stdout).models
    return Array.isArray(models) ? models : []
  } catch {
    return []
  }
}

// Writing the ATool provider into the base config.toml means a nested `codex app-server`
// or `codex exec` (the gateway's own `codex/*` provider) would otherwise read the ATool
// catalog and call this gateway again. Keep the native Codex runtime on its bundled catalog.
function writeNativeCodexCatalog(env = process.env, binary = resolveCodexBinary(env)) {
  const settings = { encoding: "utf8", env, windowsHide: true, timeout: 20_000, maxBuffer: 64 * 1024 * 1024 }
  const result = spawnSyncPortable(binary, ["debug", "models", "--bundled"], settings)
  const text = String(result.stdout || "").trim()
  if (!text) return ""
  try {
    const parsed = JSON.parse(text)
    if (!Array.isArray(parsed?.models)) return ""
  } catch {
    return ""
  }
  const hash = crypto.createHash("sha256").update(text).digest("hex").slice(0, 16)
  const dir = path.join(os.tmpdir(), "atool-codex-native")
  const file = path.join(dir, `models-${hash}.json`)
  try {
    fs.mkdirSync(dir, { recursive: true })
    if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== text) fs.writeFileSync(file, text, "utf8")
    return file
  } catch {
    return ""
  }
}

export function nativeCodexArgs(env = process.env, { model = "", binary = "" } = {}) {
  const catalog = writeNativeCodexCatalog(env, binary || resolveCodexBinary(env))
  const args = ["-c", 'model_provider="openai"']
  if (catalog) args.push("-c", `model_catalog_json=${JSON.stringify(catalog)}`)
  if (model) args.push("-c", `model=${JSON.stringify(String(model))}`)
  return args
}

export async function discoverCodexModels(options = {}) {
  const env = options.env ?? process.env
  const timeoutMs = Number.isFinite(Number(options.timeoutMs)) ? Math.max(1000, Number(options.timeoutMs)) : 12_000
  const binary = resolveCodexBinary(env)
  const models = await new Promise((resolve, reject) => {
    let child
    try {
      child = spawnCodexProcess(binary, ["app-server", "--stdio", ...nativeCodexArgs(env)], {
        env,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      })
    } catch (error) {
      reject(error)
      return
    }
    let buffer = ""
    let stderr = ""
    let settled = false
    const finish = (fn) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        child.kill()
      } catch {}
      fn()
    }
    const timer = setTimeout(() => {
      finish(() => reject(new Error(`Codex app-server model/list timed out after ${timeoutMs}ms`)))
    }, timeoutMs)
    timer.unref?.()
    const send = (payload) => {
      try {
        child.stdin.write(`${JSON.stringify(payload)}\n`)
      } catch {}
    }
    child.stdin.on("error", () => {})
    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk).slice(-2000)
    })
    child.on("error", (error) => {
      finish(() => reject(new Error(`Could not start Codex (${binary}): ${error.message}`)))
    })
    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk) => {
      buffer += chunk
      let newlineIndex
      while ((newlineIndex = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newlineIndex).trim()
        buffer = buffer.slice(newlineIndex + 1)
        if (!line) continue
        let message
        try {
          message = JSON.parse(line)
        } catch {
          continue
        }
        if (message?.id === 1) {
          if (message.error) {
            const detail = message.error.message || JSON.stringify(message.error)
            finish(() => reject(new Error(`Codex initialize failed: ${detail}`)))
            return
          }
          // Wait for the initialize response before sending initialized/model/list.
          send({ jsonrpc: "2.0", method: "initialized", params: {} })
          send({ jsonrpc: "2.0", id: 2, method: "model/list", params: {} })
          return
        }
        if (message?.id === 2) {
          if (message.error) {
            const detail = message.error.message || JSON.stringify(message.error)
            finish(() => reject(new Error(`Codex model/list failed: ${detail}`)))
            return
          }
          const data = Array.isArray(message.result?.data) ? message.result.data : []
          finish(() =>
            resolve(
              data
                .filter((model) => model && model.hidden !== true && typeof (model.model || model.id) === "string")
                .map((model) => {
                  const id = String(model.model || model.id)
                  const efforts = Array.isArray(model.supportedReasoningEfforts)
                    ? model.supportedReasoningEfforts
                        .map((entry) => (typeof entry?.reasoningEffort === "string" ? entry.reasoningEffort : ""))
                        .filter(Boolean)
                    : []
                  return {
                    id,
                    name: typeof model.displayName === "string" && model.displayName ? model.displayName : id,
                    description: typeof model.description === "string" ? model.description : "",
                    defaultReasoningEffort:
                      typeof model.defaultReasoningEffort === "string" ? model.defaultReasoningEffort : "",
                    supportedReasoningEfforts: efforts,
                    inputModalities: Array.isArray(model.inputModalities) ? model.inputModalities : ["text"],
                    source: "app-server",
                  }
                }),
            ),
          )
          return
        }
      }
    })
    child.once("exit", (code) => {
      if (settled) return
      const detail = stderr.trim().split(/\r?\n/).slice(-3).join(" | ")
      finish(() =>
        reject(new Error(`Codex app-server exited (code ${code ?? "?"}) before returning models${detail ? `: ${detail}` : ""}`)),
      )
    })
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { clientInfo: { name: "atool", title: "ATool", version: "0.6.0" } },
    })
  }).catch(async (error) => {
    const cached = fallbackCatalog(env)
    if (cached.length > 0) return cached
    throw error
  })
  return models
}

function parseCodexEvents(stdout) {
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
      failure = String(event.error?.message || event.message || event.failure || "turn failed")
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

/**
 * Run one non-interactive Codex turn using the native Codex configuration
 * (ChatGPT login or whatever `model_provider` the user configured).
 */
export async function runCodexExecTurn({
  prompt,
  model,
  cwd,
  env = process.env,
  timeoutSec = 180,
  sandbox = "read-only",
  signal,
  binary,
} = {}) {
  const text = String(prompt ?? "")
  if (!text.trim()) throw new Error("a prompt is required for Codex")
  const exe = binary || resolveCodexBinary(env)
  const args = [
    "exec",
    "--json",
    "--skip-git-repo-check",
    "--ephemeral",
    "--sandbox",
    sandbox,
    "-c",
    "approval_policy=never",
    ...nativeCodexArgs(env),
  ]
  if (model) args.push("-m", String(model))
  const effort = env.ATOOL_CODEX_GATEWAY_REASONING_EFFORT?.trim()
  if (effort) args.push("-c", `model_reasoning_effort=${effort}`)
  const workingDir = cwd && fs.existsSync(cwd) ? cwd : process.cwd()
  const started = Date.now()
  const child = spawnCodexProcess(exe, args, {
    cwd: workingDir,
    env: { ...env, ATOOL_DELEGATION_DEPTH: env.ATOOL_DELEGATION_DEPTH || "1" },
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  })
  let stdout = ""
  let stderr = ""
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    killTree(child)
  }, Math.max(10, Number(timeoutSec) || 180) * 1000)
  timer.unref?.()
  const onAbort = () => {
    killTree(child)
  }
  signal?.addEventListener("abort", onAbort, { once: true })
  child.stdout.setEncoding("utf8")
  child.stdout.on("data", (chunk) => {
    stdout += chunk
  })
  child.stderr.setEncoding("utf8")
  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-4000)
  })
  child.stdin.on("error", () => {})
  child.stdin.end(text)
  const exitCode = await new Promise((resolve) => {
    child.on("error", (error) => {
      stderr += `\n${error.message}`
      resolve(1)
    })
    child.on("close", (code) => resolve(code ?? 1))
  })
  clearTimeout(timer)
  signal?.removeEventListener("abort", onAbort)
  if (timedOut) throw new Error(`Codex did not finish within ${timeoutSec}s`)
  const parsed = parseCodexEvents(stdout)
  if (exitCode !== 0 || parsed.failure || !parsed.text) {
    const details = (parsed.failure || stderr || stdout).trim().split(/\r?\n/).slice(-5).join(" | ")
    throw new Error(`Codex exit ${exitCode}${details ? `: ${details.slice(0, 600)}` : ""}`)
  }
  const input = Number(parsed.usage?.input_tokens ?? 0) || 0
  const output = Number(parsed.usage?.output_tokens ?? 0) || 0
  return {
    text: parsed.text,
    threadId: parsed.threadId,
    usage: {
      input,
      output,
      total: Number(parsed.usage?.total_tokens ?? input + output) || input + output,
    },
    elapsedMs: Date.now() - started,
    model: model || "",
  }
}
