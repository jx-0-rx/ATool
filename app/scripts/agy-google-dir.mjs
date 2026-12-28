// Keeps ATool's own `agy` processes on the user's Google account while the
// Antigravity app uses ATool's OpenCode gateway mode.
//
// `agy` reads `<gemini dir>/config/config.json` on startup. When ATool has put
// an OpenCode gateway there, every `agy acp`, `agy usage` and `agy --print`
// started by OpenCode would list and use OpenCode models as if they were
// Antigravity ones. For that case only, ATool passes agy's `--gemini_dir`
// option with a directory that links to the user's real Antigravity data
// (conversations, settings, permissions, plugins) and differs only in a
// config.json without the gateway. The app's own config.json is never edited.
//
// Gateways that ATool did not configure (for example a company gateway) are
// left alone: there `agy` keeps using what the user set up.

import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const GATEWAY_ENV_PREFIX = "AGY_LLM_GATEWAY_"
const RULE_FILES = ["GEMINI.md", "AGENTS.md"]

function homeDir(env) {
  return (process.platform === "win32" ? env.USERPROFILE : env.HOME)?.trim() || os.homedir()
}

export function antigravityConfigPath(env = process.env) {
  const override = env.ATOOL_ANTIGRAVITY_CONFIG?.trim()
  return override ? path.resolve(override) : path.join(homeDir(env), ".gemini", "config", "config.json")
}

function gatewayStatePath(env) {
  const override = env.ATOOL_OPENCODE_GATEWAY_STATE?.trim()
  return override
    ? path.resolve(override)
    : path.join(homeDir(env), ".config", "opencode", "atool-opencode-gateway.json")
}

function googleDirPath(env) {
  const override = env.ATOOL_ANTIGRAVITY_GOOGLE_DIR?.trim()
  return override
    ? path.resolve(override)
    : path.join(homeDir(env), ".local", "share", "atool", "antigravity-google")
}

function readJson(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""))
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function isOpenCodeUrl(value) {
  try {
    const host = new URL(String(value ?? "")).hostname
    return host === "opencode.ai" || host.endsWith(".opencode.ai")
  } catch {
    return false
  }
}

function activeGateway(config) {
  const gateway = config?.gateway
  return gateway && typeof gateway === "object" && gateway.enabled === true ? gateway : undefined
}

function isAtoolGateway(gateway, env) {
  if (isOpenCodeUrl(gateway.url)) return true
  const saved = readJson(gatewayStatePath(env)) ?? {}
  if (saved.mode === "direct" && saved.directUrl && gateway.url === saved.directUrl) return true
  return Boolean(saved.token) && gateway.apiKey === saved.token
}

/**
 * Identifies which models `agy` offers ATool. It is "google" for Google sign-in
 * and for ATool's gateway (ATool stays on Google there), and changes with the
 * gateway's URL and model list otherwise.
 */
export function antigravityModelSource(env = process.env) {
  const config = readJson(antigravityConfigPath(env))
  const gateway = activeGateway(config)
  if (!gateway || isAtoolGateway(gateway, env)) return "google"
  const list = Array.isArray(config.models?.list) ? config.models.list : []
  return JSON.stringify([gateway.url, list.map((model) => model?.modelId)])
}

function writeIfChanged(file, content) {
  try {
    if (fs.readFileSync(file).equals(content)) return
  } catch {}
  const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
  fs.writeFileSync(temp, content, { mode: 0o600 })
  try {
    fs.renameSync(temp, file)
  } catch (error) {
    fs.rmSync(temp, { force: true })
    throw error
  }
}

function samePath(left, right) {
  try {
    return fs.realpathSync(left) === fs.realpathSync(right)
  } catch {
    return false
  }
}

function linkDirectory(target, link) {
  let existing
  try {
    existing = fs.lstatSync(link)
  } catch {}
  if (existing) {
    if (samePath(target, link)) return
    // Removes only the link itself or an empty directory, never its contents.
    if (existing.isSymbolicLink()) fs.unlinkSync(link)
    else fs.rmdirSync(link)
  }
  try {
    fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir")
  } catch (error) {
    if (error?.code !== "EEXIST" || !samePath(target, link)) throw error
  }
}

/**
 * Returns the directory to pass to agy's `--gemini_dir`, or undefined when
 * `agy` can use its normal one.
 */
export function googleGeminiDir(env = process.env) {
  const configFile = antigravityConfigPath(env)
  const config = readJson(configFile)
  const gateway = activeGateway(config)
  if (!gateway || !isAtoolGateway(gateway, env)) return undefined

  const sourceConfig = path.dirname(configFile)
  const source = path.dirname(sourceConfig)
  const target = googleDirPath(env)
  const targetConfig = path.join(target, "config")
  fs.mkdirSync(targetConfig, { recursive: true, mode: 0o700 })

  const cliData = path.join(source, "antigravity-cli")
  fs.mkdirSync(cliData, { recursive: true })
  linkDirectory(cliData, path.join(target, "antigravity-cli"))

  for (const entry of fs.readdirSync(sourceConfig, { withFileTypes: true })) {
    const from = path.join(sourceConfig, entry.name)
    if (fs.statSync(from, { throwIfNoEntry: false })?.isDirectory()) {
      try {
        linkDirectory(from, path.join(targetConfig, entry.name))
      } catch (error) {
        // An optional folder agy already filled here; conversations and
        // settings live in antigravity-cli, which must link.
        if (error?.code !== "ENOTEMPTY" && error?.code !== "EEXIST") throw error
      }
    }
  }
  for (const [from, to] of [
    [path.join(sourceConfig, "mcp_config.json"), path.join(targetConfig, "mcp_config.json")],
    ...RULE_FILES.map((name) => [path.join(source, name), path.join(target, name)]),
  ]) {
    if (fs.existsSync(from)) writeIfChanged(to, fs.readFileSync(from))
    else fs.rmSync(to, { force: true })
  }

  const { gateway: _gateway, models: _models, ...rest } = config
  writeIfChanged(path.join(targetConfig, "config.json"), Buffer.from(`${JSON.stringify(rest, null, 2)}\n`))
  return target
}

/** Extra `agy` arguments that keep it on Google; valid before or after `acp`. */
export function googleAgyArgs(env = process.env) {
  const dir = googleGeminiDir(env)
  return dir ? ["--gemini_dir", dir] : []
}

/**
 * Folder to start `agy` in. From a network path such as \\wsl.localhost\..., agy
 * for Windows finds /proc/version, believes it runs inside WSL, misses the saved
 * Google session and opens its sign-in page in the browser. The project folder is
 * still sent as the ACP session's `cwd` or with `--add-dir`.
 */
export function agyProcessCwd(cwd, env = process.env, platform = process.platform) {
  return platform === "win32" && /^[\\/]{2}/.test(String(cwd ?? "")) ? homeDir(env) : cwd
}

/**
 * Drops an inherited OpenCode gateway, e.g. from ATool's "Open in a new window" session.
 * On Windows it also drops WSL's variables: a program started from a WSL terminal passes
 * them on, and with them agy misses the saved Google session and opens its sign-in page.
 */
export function withoutAtoolGatewayEnv(source, platform = process.platform) {
  const env = { ...source }
  if (platform === "win32") for (const key of Object.keys(env)) if (/^WSL_/i.test(key)) delete env[key]
  if (!isOpenCodeUrl(env.AGY_LLM_GATEWAY_URL)) return env
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith(GATEWAY_ENV_PREFIX)) delete env[key]
  return env
}
