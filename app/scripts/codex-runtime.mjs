// Shared Codex CLI runtime helpers for ATool's gateway and tooling.
// Uses the installed Codex CLI (Windows Store package, PATH, or overrides),
// its native ChatGPT login and its app-server JSON-RPC model catalog.

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { isAtoolCodexLauncher, windowsStoreCodexPath } from "./atool-apps.mjs"
import { killTree, spawnPortable, spawnSyncPortable } from "./windows-shim.mjs"
import { ATOOL_VERSION } from "./gateway/version.mjs"

export { killTree, ATOOL_VERSION }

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
  const fromStore = windowsStoreCodexPath(env)
  if (fromStore) return fromStore
  return process.platform === "win32" ? "codex.cmd" : "codex"
}

/**
 * Normalize a `--model` argument passed alongside a Codex profile (`-p <name>`).
 * When the profile points directly at OpenCode Go/Console, strips a matching
 * provider prefix (e.g. `opencode-go/deepseek-v4.1-flash` -> `deepseek-v4.1-flash`)
 * and returns a clear error when a different provider is requested.
 */
export function resolveCodexProfileModel(profile, model, env = process.env) {
  if (!profile || !model || !model.includes("/")) return { model }
  const slash = model.indexOf("/")
  const prefix = model.slice(0, slash).trim().toLowerCase()
  const bare = model.slice(slash + 1).trim()
  if (!prefix || !bare) return { model }
  const profileFile = path.join(codexHomeDir(env), `${profile}.config.toml`)
  let text = ""
  try {
    text = fs.readFileSync(profileFile, "utf8")
  } catch {
    return { model }
  }
  const baseMatch = /^\s*base_url\s*=\s*["']([^"']+)["']/m.exec(text)
  const baseUrl = baseMatch?.[1]?.trim() || ""
  if (!baseUrl) return { model }
  let url
  try {
    url = new URL(baseUrl)
  } catch {
    return { model }
  }
  const host = url.hostname.toLowerCase()
  if (host !== "opencode.ai" && !host.endsWith(".opencode.ai")) return { model }
  const directProvider = url.pathname.includes("/inference/go/") ? "opencode-go" : "opencode"
  if (prefix === directProvider) return { model: bare }
  return {
    error: `Codex profile '${profile}' points directly to ${directProvider} (${baseUrl}), so it cannot run '${model}'. Use an ${directProvider} model ID, launch 'atool codex' for all providers, or configure the profile for the local gateway ('atool gateway start' + '--configure-codex').`,
  }
}

/**
 * Synchronously read the local Codex CLI model cache (`<CODEX_HOME>/models_cache.json`).
 * Used both to seed OpenCode's in-process `codex/*` provider immediately at startup
 * (before the background `codex app-server` probe completes) and as a fallback if
 * `codex app-server` is unavailable.
 */
export function readCachedCodexModels(env = process.env) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(codexHomeDir(env), "models_cache.json"), "utf8"))
    const models = Array.isArray(parsed?.models) ? parsed.models : []
    return models
      .filter((model) => model && typeof model.slug === "string" && model.visibility !== "hide")
      .map((model) => {
        const efforts = Array.isArray(model.supported_reasoning_levels)
          ? model.supported_reasoning_levels
              .map((entry) =>
                typeof entry === "string"
                  ? entry
                  : typeof entry?.effort === "string"
                    ? entry.effort
                    : typeof entry?.reasoningEffort === "string"
                      ? entry.reasoningEffort
                      : "",
              )
              .filter(Boolean)
          : []
        const defaultEffort =
          typeof model.default_reasoning_level === "string" && model.default_reasoning_level
            ? model.default_reasoning_level
            : typeof model.default_reasoning_effort === "string"
              ? model.default_reasoning_effort
              : ""
        const modalities = Array.isArray(model.input_modalities) && model.input_modalities.length > 0
          ? model.input_modalities
          : ["text"]
        const contextWindow = Number(model.context_window) || undefined
        const maxOutputTokens = Number(model.max_output_tokens) || undefined
        return {
          id: model.slug,
          name: typeof model.display_name === "string" && model.display_name ? model.display_name : model.slug,
          description: typeof model.description === "string" ? model.description : "",
          defaultReasoningEffort: defaultEffort,
          supportedReasoningEfforts: efforts,
          inputModalities: modalities,
          ...(contextWindow ? { contextWindow } : {}),
          ...(maxOutputTokens ? { maxOutputTokens } : {}),
          source: "cache",
        }
      })
  } catch {
    return []
  }
}

function fallbackCatalog(env = process.env) {
  return readCachedCodexModels(env)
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
export function readBundledCodexCatalog(env = process.env) {
  const binary = resolveCodexBinary(env)
  const settings = { encoding: "utf8", env, windowsHide: true, timeout: 20_000, maxBuffer: 64 * 1024 * 1024 }
  const result = spawnSyncPortable(binary, ["debug", "models", "--bundled"], settings)
  try {
    const models = JSON.parse(result.stdout).models
    return Array.isArray(models) ? models : []
  } catch {
    return []
  }
}

export async function discoverCodexModels(options = {}) {
  const env = options.env ?? process.env
  const timeoutMs = Number.isFinite(Number(options.timeoutMs)) ? Math.max(1000, Number(options.timeoutMs)) : 12_000
  const binary = resolveCodexBinary(env)
  const models = await new Promise((resolve, reject) => {
    let child
    try {
      child = spawnCodexProcess(binary, ["app-server", "--stdio"], {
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
      params: { clientInfo: { name: "atool", title: "ATool", version: ATOOL_VERSION } },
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
