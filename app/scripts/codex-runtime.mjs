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

function codexModelEfforts(model) {
  const raw = Array.isArray(model?.supported_reasoning_levels)
    ? model.supported_reasoning_levels
    : Array.isArray(model?.supportedReasoningEfforts)
      ? model.supportedReasoningEfforts
      : null
  if (!raw) return []
  return raw
    .map((entry) => {
      if (typeof entry === "string") return entry
      if (typeof entry?.effort === "string") return entry.effort
      if (typeof entry?.reasoningEffort === "string") return entry.reasoningEffort
      return ""
    })
    .filter(Boolean)
}

function codexModelInputs(model) {
  const raw = Array.isArray(model?.input_modalities)
    ? model.input_modalities
    : Array.isArray(model?.inputModalities)
      ? model.inputModalities
      : null
  if (!raw) return null
  const values = raw
    .map((value) => (typeof value === "string" ? value : typeof value?.type === "string" ? value.type : ""))
    .filter(Boolean)
  return values.length > 0 ? values : null
}

function normalizeCodexCatalogModel(model, source, fallback = {}) {
  const id = String(model?.slug ?? model?.id ?? model?.model ?? fallback.id ?? "").trim()
  if (!id) return undefined
  const name =
    (typeof model?.display_name === "string" && model.display_name.trim()) ||
    (typeof model?.displayName === "string" && model.displayName.trim()) ||
    (typeof model?.name === "string" && model.name.trim()) ||
    fallback.name ||
    id
  const description =
    typeof model?.description === "string" && model.description.trim()
      ? model.description
      : fallback.description || ""
  const defaultReasoningEffort =
    (typeof model?.default_reasoning_level === "string" && model.default_reasoning_level) ||
    (typeof model?.defaultReasoningEffort === "string" && model.defaultReasoningEffort) ||
    fallback.defaultReasoningEffort ||
    ""
  const efforts = codexModelEfforts(model)
  return {
    id,
    name,
    description,
    defaultReasoningEffort,
    supportedReasoningEfforts: efforts.length > 0 ? efforts : fallback.supportedReasoningEfforts || [],
    inputModalities: codexModelInputs(model) || fallback.inputModalities || ["text"],
    source,
  }
}

// Every model known to local Codex caches, including hidden/unavailable ones.
function readCachedCodexModels(env = process.env) {
  const dir = codexHomeDir(env)
  let files = []
  try {
    files = fs
      .readdirSync(dir)
      .filter((name) => /^models_cache.*\.json$/i.test(name))
      .sort((a, b) => (a === "models_cache.json" ? -1 : b === "models_cache.json" ? 1 : a.localeCompare(b)))
      .map((name) => path.join(dir, name))
  } catch {
    return []
  }
  const models = []
  const seen = new Set()
  for (const file of files) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"))
      for (const raw of Array.isArray(parsed?.models) ? parsed.models : []) {
        const model = normalizeCodexCatalogModel(raw, "cache")
        if (!model || seen.has(model.id)) continue
        seen.add(model.id)
        models.push(model)
      }
    } catch {}
  }
  return models
}

/** Every model in Codex's bundled catalog plus local caches, hidden ones included. */
export function readAllCodexCatalogModels(env = process.env, binary = resolveCodexBinary(env)) {
  const models = []
  const seen = new Set()
  const add = (model) => {
    if (!model || seen.has(model.id)) return
    seen.add(model.id)
    models.push(model)
  }
  for (const raw of readBundledCodexCatalog(env, binary)) add(normalizeCodexCatalogModel(raw, "bundled"))
  for (const model of readCachedCodexModels(env)) add(model)
  return models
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
  let appServerError
  const appServer = await new Promise((resolve, reject) => {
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
                .map((model) => normalizeCodexCatalogModel(model, "app-server"))
                .filter(Boolean),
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
  }).catch((error) => {
    appServerError = error
    return []
  })
  const bundledModels = readBundledCodexCatalog(env, binary)
    .map((raw) => normalizeCodexCatalogModel(raw, "bundled"))
    .filter(Boolean)
  const cachedModels = readCachedCodexModels(env)
  const bundledById = new Map(bundledModels.map((model) => [model.id, model]))
  const cachedById = new Map(cachedModels.map((model) => [model.id, model]))
  const merged = []
  const seen = new Set()
  const add = (model) => {
    if (!model || seen.has(model.id)) return
    seen.add(model.id)
    merged.push(model)
  }
  // Models the account can use come first; hidden/unavailable ones from the
  // bundled catalog and local caches follow so absolutely every Codex model is listed.
  for (const model of appServer) {
    const bundled = bundledById.get(model.id)
    const cached = cachedById.get(model.id)
    add({
      ...model,
      name: model.name && model.name !== model.id ? model.name : bundled?.name || cached?.name || model.name,
      description: model.description || bundled?.description || cached?.description || "",
      defaultReasoningEffort:
        model.defaultReasoningEffort || bundled?.defaultReasoningEffort || cached?.defaultReasoningEffort || "",
      supportedReasoningEfforts: model.supportedReasoningEfforts.length
        ? model.supportedReasoningEfforts
        : bundled?.supportedReasoningEfforts.length
          ? bundled.supportedReasoningEfforts
          : cached?.supportedReasoningEfforts || [],
      inputModalities: model.inputModalities || bundled?.inputModalities || cached?.inputModalities || ["text"],
    })
  }
  for (const model of bundledModels) add(model)
  for (const model of cachedModels) add(model)
  if (merged.length === 0 && appServerError) throw appServerError
  return merged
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
