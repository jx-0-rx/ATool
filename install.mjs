#!/usr/bin/env node
// ATool cross-platform installer CLI (Windows, Linux, macOS).
// Usage: node install.mjs [install|uninstall|check|link] [options]

import { spawn, spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
// Repository/archive layout: <root>/install.mjs + <root>/app. Installed copy:
// <config>/antigravity-local/install.mjs already lives next to the app files.
const APP_SOURCE =
  !fs.existsSync(path.join(SCRIPT_DIR, "app", "package.json")) &&
  fs.existsSync(path.join(SCRIPT_DIR, "package.json")) &&
  fs.existsSync(path.join(SCRIPT_DIR, "provider", "provider.mjs"))
    ? SCRIPT_DIR
    : path.join(SCRIPT_DIR, "app")
const PROVIDER_REL = path.join("provider", "provider.mjs")
/** Provider identifier handled by this plugin's OpenCode AI SDK hooks. */
const PROVIDER_PACKAGE = "aisdk:antigravity-local"
/** Package name in app/package.json, used by OpenCode to resolve ./gui-experimental. */
const GUI_PACKAGE_NAME = "opencode-antigravity-local"
/** Antigravity plugin that bridges Antigravity -> OpenCode/Claude Code without MCP. */
const AGY_BRIDGE_PLUGIN_NAME = "atool-opencode-bridge"
/** Claude Code skills-directory plugin that bridges Claude Code -> Antigravity/OpenCode without MCP. */
const CLAUDE_BRIDGE_PLUGIN_NAME = "atool-bridge"
const IS_WIN = process.platform === "win32"
const MIN_NODE_MAJOR = 18
const CLI_LINK_STATE_FILE = "antigravity-cli.json"

const help = `ATool cross-platform installer

Usage:
  node install.mjs install   [--config-dir PATH] [--transport direct|acp] [--native-only] [--no-connect] [--no-reload] [--no-cli-link]
  node install.mjs uninstall [--config-dir PATH] [--no-reload]
  node install.mjs check     [--config-dir PATH]
  node install.mjs link      [--config-dir PATH]
  node install.mjs gateway   [opencode-gateway.mjs options...]
  node install.mjs help

The gateway subcommand runs app/scripts/opencode-gateway.mjs. Direct Native
Mode writes native config only and never opens a local port:
  node install.mjs gateway --direct-antigravity   (remote OpenCode endpoint in Antigravity)
  node install.mjs gateway --direct-claude        (remote OpenCode endpoint in Claude Code)
  node install.mjs gateway --gateway-claude       (all-provider gateway incl. Claude Agent in Claude Code)
  node install.mjs gateway --configure-codex      (opt-in Codex profile using OpenCode via local gateway)
  node install.mjs gateway --configure-opencode-codex (OpenCode 'codex' provider for native Codex/ChatGPT models)
  node install.mjs gateway --provider codex       (gateway exposing only native Codex/ChatGPT models)
  node install.mjs gateway --doctor [--json]      (diagnose every direction)
The local gateway mode (--launch-agy/--configure-antigravity) remains available
for protocol translation/aggregation when a direct endpoint cannot be used.

Options:
  --config-dir PATH   OpenCode config directory (default: $OPENCODE_CONFIG_DIR, $ATOOL_CONFIG_DIR, or ~/.config/opencode)
  --transport MODE    Set transport mode: acp (default, official agy acp) or direct (opt-in, OpenCode harness); preserves an existing mode when omitted
  --native-only       Skip optional Antigravity/Claude Code/Codex bridge plugins and skills
  --no-connect        Do not connect Codex app/CLI, Hermes Agent, OpenClaw or Pi automatically
  --with-codex-app    Kept for compatibility: the Codex app is connected by default on Windows
  --no-reload         Do not run "opencode reload" after install/uninstall
  --no-cli-link       Do not create the "atool" command shortcut
  --help, -h          Show this help

Environment:
  OPENCODE_CONFIG_DIR / ATOOL_CONFIG_DIR   Default config directory
  AGY_BIN                                  Explicit path to the agy binary (provider runtime)
`

function fail(message) {
  console.error(`[X] ${message}`)
  process.exitCode = 1
}

function pad2(value) {
  return String(value).padStart(2, "0")
}

function timestamp() {
  const now = new Date()
  return (
    `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-` +
    `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`
  )
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8")
}

function guiLinkPath(configDir) {
  return path.join(configDir, "node_modules", GUI_PACKAGE_NAME)
}

function removeEmptyDir(dir) {
  try {
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir)
  } catch {}
}

function removeGuiPackageLink(configDir) {
  const linkPath = guiLinkPath(configDir)
  let stat
  try {
    stat = fs.lstatSync(linkPath)
  } catch (error) {
    if (error && error.code === "ENOENT") return false
    throw error
  }
  if (stat.isSymbolicLink()) fs.unlinkSync(linkPath)
  else fs.rmSync(linkPath, { recursive: true, force: true })
  removeEmptyDir(path.dirname(linkPath))
  return true
}

// OpenCode resolves a local plugin's ./gui-experimental export by package name
// through Bun's resolver. Linking the installed copy into
// <config>/node_modules/<package> lets the server expose the Rune GUI part so
// OpenCode Desktop auto-discovers ATool from the active opencode.json entry.
function linkGuiPackage(configDir, target) {
  const linkPath = guiLinkPath(configDir)
  try {
    removeGuiPackageLink(configDir)
    fs.mkdirSync(path.dirname(linkPath), { recursive: true })
    fs.symlinkSync(target, linkPath, IS_WIN ? "junction" : "dir")
    if (!fs.existsSync(path.join(linkPath, "gui", "plugin.toml"))) {
      throw new Error("linked package is missing gui/plugin.toml")
    }
    return { ok: true, path: linkPath }
  } catch (error) {
    return { ok: false, path: linkPath, error }
  }
}

function agyBridgePluginDir() {
  return path.join(os.homedir(), ".gemini", "config", "plugins", AGY_BRIDGE_PLUGIN_NAME)
}

function claudeBridgePluginDir() {
  return path.join(os.homedir(), ".claude", "skills", CLAUDE_BRIDGE_PLUGIN_NAME)
}

function codexHomeDir() {
  return process.env.CODEX_HOME?.trim()
    ? path.resolve(process.env.CODEX_HOME.trim())
    : path.join(os.homedir(), ".codex")
}

function codexBridgeSkillsDir() {
  return path.join(codexHomeDir(), "skills")
}

const CODEX_BRIDGE_SKILLS = ["opencode-delegate", "antigravity-delegate", "claude-code-delegate", "atool-conversations", "atool-intro"]

let atoolIntroMarkdown = () => ""
try {
  ;({ atoolIntroMarkdown } = await import(pathToFileURL(path.join(APP_SOURCE, "scripts", "atool-intro.mjs")).href))
} catch {}

function displayPath(filePath) {
  return String(filePath).replace(/\\/g, "/")
}

function fillBridgeSkill(skillPath, replacements) {
  if (!fs.existsSync(skillPath)) return
  let text = fs.readFileSync(skillPath, "utf8")
  for (const [placeholder, value] of Object.entries(replacements)) {
    // A value inside a JSON string must not end or break that string.
    const safe = skillPath.endsWith(".json") ? JSON.stringify(value).slice(1, -1) : value
    text = text.replace(new RegExp(`\\{\\{${placeholder}\\}\\}`, "g"), () => safe)
  }
  text = text.replace(/\{\{DEPTH\}\}/g, "1")
  fs.writeFileSync(skillPath, text, "utf8")
}

// Antigravity loads skills/rules from <config>/plugins/<name>. Installing the
// bridge there lets Antigravity delegate to OpenCode or Claude Code by running
// the bundled wrapper scripts (no MCP server). Each skill records the installed
// wrapper path so it works regardless of the OpenCode config directory.
function installAgyBridgePlugin(target) {
  const source = path.join(APP_SOURCE, "antigravity-plugin")
  if (!fs.existsSync(path.join(source, "plugin.json"))) {
    throw new Error(`missing Antigravity bridge plugin source at ${source}`)
  }
  const openCodeWrapper = path.join(target, "scripts", "opencode-delegate.mjs")
  const claudeWrapper = path.join(target, "scripts", "claude-code-delegate.mjs")
  const codexWrapper = path.join(target, "scripts", "codex-delegate.mjs")
  const gatewayWrapper = path.join(target, "scripts", "opencode-gateway.mjs")
  if (!fs.existsSync(openCodeWrapper)) {
    throw new Error(`missing OpenCode delegation wrapper at ${openCodeWrapper}`)
  }
  if (!fs.existsSync(claudeWrapper)) {
    throw new Error(`missing Claude Code delegation wrapper at ${claudeWrapper}`)
  }
  if (!fs.existsSync(codexWrapper)) {
    throw new Error(`missing Codex delegation wrapper at ${codexWrapper}`)
  }
  if (!fs.existsSync(gatewayWrapper)) {
    throw new Error(`missing OpenCode gateway wrapper at ${gatewayWrapper}`)
  }
  const dest = agyBridgePluginDir()
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  try {
    fs.rmSync(dest, { recursive: true, force: true })
  } catch (error) {
    // On Windows, a running Antigravity sidecar holds a directory handle on its cwd.
    // Fall back to overwriting files in place so updates succeed while Antigravity is open.
    if (error?.code !== "EPERM" && error?.code !== "EBUSY") throw error
  }
  fs.cpSync(source, dest, { recursive: true, force: true })
  fillBridgeSkill(path.join(dest, "skills", "opencode-delegate", "SKILL.md"), {
    OPENCODE_DELEGATE_WRAPPER: displayPath(openCodeWrapper),
  })
  fillBridgeSkill(path.join(dest, "skills", "claude-code-delegate", "SKILL.md"), {
    CLAUDE_CODE_DELEGATE_WRAPPER: displayPath(claudeWrapper),
  })
  fillBridgeSkill(path.join(dest, "skills", "codex-delegate", "SKILL.md"), {
    CODEX_DELEGATE_WRAPPER: displayPath(codexWrapper),
  })
  fillBridgeSkill(path.join(dest, "skills", "atool-conversations", "SKILL.md"), {
    CONVERSATIONS_SCRIPT: displayPath(path.join(target, "scripts", "conversations.mjs")),
  })
  fillBridgeSkill(path.join(dest, "skills", "atool-intro", "SKILL.md"), {
    ATOOL_INTRO: atoolIntroMarkdown(),
  })
  // Runs through a shell, inside double quotes.
  const shellPath = (file) => (IS_WIN ? displayPath(file) : file.replace(/[\\"$`]/g, "\\$&"))
  fillBridgeSkill(path.join(dest, "hooks.json"), {
    CONVERSATIONS_HOOK: shellPath(path.join(dest, "hooks", "conversations-hook.mjs")),
    USE_SCRIPT: shellPath(path.join(target, "scripts", "antigravity-use.mjs")),
  })
  const sidecarScriptPath = path.join(dest, "sidecars", "atool_providers", "main.mjs")
  fillBridgeSkill(path.join(dest, "skills", "opencode-providers", "SKILL.md"), {
    OPENCODE_GATEWAY_WRAPPER: displayPath(gatewayWrapper),
    ATOOL_SIDECAR_SCRIPT: displayPath(sidecarScriptPath),
  })
  // Serves "All providers" while Antigravity is open; it has no tools and is idle otherwise.
  fillBridgeSkill(path.join(dest, "mcp_config.json"), { OPENCODE_GATEWAY_WRAPPER: displayPath(gatewayWrapper) })
  const sidecarJsonPath = path.join(dest, "sidecars", "atool_providers", "sidecar.json")
  if (fs.existsSync(sidecarJsonPath)) {
    fillBridgeSkill(sidecarJsonPath, {
      OPENCODE_GATEWAY_WRAPPER: displayPath(gatewayWrapper),
    })
  }
  // Registering through `agy plugin enable` is not needed when the plugin sits
  // enabled by default in the standard plugins root, so only files are copied.
  return { ok: true, path: dest, wrapper: openCodeWrapper, claudeWrapper, codexWrapper, gatewayWrapper }
}

function stopAtoolKeeper() {
  if (process.platform !== "win32") return
  try {
    spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*--serve-antigravity*' -and $_.CommandLine -like '*antigravity-local*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
      ],
      { windowsHide: true, timeout: 15000 },
    )
  } catch {}
}

function removeAgyBridgePlugin() {
  const dest = agyBridgePluginDir()
  if (!fs.existsSync(dest)) return false
  try {
    fs.rmSync(dest, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 })
    return true
  } catch {}
  // Antigravity may keep its sidecar's folder open. Remove the plugin files
  // first so it cannot start it again, then stop ATool's own keeper and retry.
  for (const file of ["plugin.json", "mcp_config.json", "hooks.json"]) {
    try {
      fs.rmSync(path.join(dest, file), { force: true })
    } catch {}
  }
  for (const sub of ["skills", "hooks", "rules", "assets", "sidecars"]) {
    try {
      fs.rmSync(path.join(dest, sub), { recursive: true, force: true, maxRetries: 4, retryDelay: 100 })
    } catch {}
  }
  stopAtoolKeeper()
  try {
    fs.rmSync(dest, { recursive: true, force: true, maxRetries: 12, retryDelay: 150 })
    return true
  } catch {}
  // Antigravity (or its sidecar watcher) keeps a folder handle open until the app closes.
  // The plugin files are already gone; remove the empty folders once the handle is released.
  scheduleDeferredRemoval(dest)
  return true
}

// Claude Code loads personal skills-directory plugins from <home>/.claude/skills/<name>/
// when the folder has .claude-plugin/plugin.json. Installing the bridge there lets
// Claude Code delegate to Antigravity or OpenCode via the installed wrappers.
function installClaudeBridgePlugin(target) {
  const source = path.join(APP_SOURCE, "claude-code-plugin")
  if (!fs.existsSync(path.join(source, ".claude-plugin", "plugin.json"))) {
    throw new Error(`missing Claude Code bridge plugin source at ${source}`)
  }
  const openCodeWrapper = path.join(target, "scripts", "opencode-delegate.mjs")
  const antigravityWrapper = path.join(target, "scripts", "antigravity-delegate.mjs")
  const codexWrapper = path.join(target, "scripts", "codex-delegate.mjs")
  if (!fs.existsSync(openCodeWrapper)) {
    throw new Error(`missing OpenCode delegation wrapper at ${openCodeWrapper}`)
  }
  if (!fs.existsSync(antigravityWrapper)) {
    throw new Error(`missing Antigravity delegation wrapper at ${antigravityWrapper}`)
  }
  if (!fs.existsSync(codexWrapper)) {
    throw new Error(`missing Codex delegation wrapper at ${codexWrapper}`)
  }
  const dest = claudeBridgePluginDir()
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.rmSync(dest, { recursive: true, force: true })
  fs.cpSync(source, dest, { recursive: true })
  fillBridgeSkill(path.join(dest, "skills", "antigravity-delegate", "SKILL.md"), {
    ANTIGRAVITY_DELEGATE_WRAPPER: displayPath(antigravityWrapper),
  })
  fillBridgeSkill(path.join(dest, "skills", "opencode-delegate", "SKILL.md"), {
    OPENCODE_DELEGATE_WRAPPER: displayPath(openCodeWrapper),
  })
  fillBridgeSkill(path.join(dest, "skills", "codex-delegate", "SKILL.md"), {
    CODEX_DELEGATE_WRAPPER: displayPath(codexWrapper),
  })
  fillBridgeSkill(path.join(dest, "skills", "atool-conversations", "SKILL.md"), {
    CONVERSATIONS_SCRIPT: displayPath(path.join(target, "scripts", "conversations.mjs")),
  })
  fillBridgeSkill(path.join(dest, "skills", "atool-intro", "SKILL.md"), {
    ATOOL_INTRO: atoolIntroMarkdown(),
  })
  // Inside a JavaScript string in single quotes.
  fillBridgeSkill(path.join(dest, "hooks", "models.js"), {
    CLAUDE_USE_SCRIPT: displayPath(path.join(target, "scripts", "claude-use.mjs")).replace(/[\\']/g, "\\$&"),
  })
  return { ok: true, path: dest, wrappers: { openCodeWrapper, antigravityWrapper, codexWrapper } }
}

function removeClaudeBridgePlugin() {
  const dest = claudeBridgePluginDir()
  if (!fs.existsSync(dest)) return false
  fs.rmSync(dest, { recursive: true, force: true })
  removeEmptyDir(path.dirname(dest))
  return true
}

// Codex discovers user skills in <CODEX_HOME>/skills/<name>/SKILL.md. Install
// only ATool-owned skills there, and do not overwrite unrelated user skills.
function installCodexBridgePlugin(target) {
  const source = path.join(APP_SOURCE, "codex-plugin", "skills")
  if (!fs.existsSync(source)) throw new Error(`missing Codex bridge skills source at ${source}`)
  const wrappers = {
    opencodeWrapper: path.join(target, "scripts", "opencode-delegate.mjs"),
    antigravityWrapper: path.join(target, "scripts", "antigravity-delegate.mjs"),
    claudeWrapper: path.join(target, "scripts", "claude-code-delegate.mjs"),
  }
  for (const [name, file] of Object.entries(wrappers)) {
    if (!fs.existsSync(file)) throw new Error(`missing delegation wrapper (${name}) at ${file}`)
  }
  const root = codexBridgeSkillsDir()
  fs.mkdirSync(root, { recursive: true })
  const installed = []
  const skipped = []
  for (const skill of CODEX_BRIDGE_SKILLS) {
    const src = path.join(source, skill)
    const dest = path.join(root, skill)
    const existing = path.join(dest, "SKILL.md")
    if (fs.existsSync(existing)) {
      let content = ""
      try {
        content = fs.readFileSync(existing, "utf8")
      } catch {}
      if (!/ATool/i.test(content)) {
        skipped.push(skill)
        continue
      }
    }
    fs.rmSync(dest, { recursive: true, force: true })
    fs.mkdirSync(dest, { recursive: true })
    fs.cpSync(src, dest, { recursive: true })
    fillBridgeSkill(path.join(dest, "SKILL.md"), {
      OPENCODE_DELEGATE_WRAPPER: displayPath(wrappers.opencodeWrapper),
      ANTIGRAVITY_DELEGATE_WRAPPER: displayPath(wrappers.antigravityWrapper),
      CLAUDE_CODE_DELEGATE_WRAPPER: displayPath(wrappers.claudeWrapper),
      CONVERSATIONS_SCRIPT: displayPath(path.join(target, "scripts", "conversations.mjs")),
      ATOOL_INTRO: atoolIntroMarkdown(),
    })
    installed.push(skill)
  }
  return { ok: true, path: root, skills: installed, skipped }
}

function removeCodexBridgePlugin() {
  const root = codexBridgeSkillsDir()
  let removed = false
  for (const skill of CODEX_BRIDGE_SKILLS) {
    const dir = path.join(root, skill)
    try {
      const content = fs.readFileSync(path.join(dir, "SKILL.md"), "utf8")
      if (!/ATool/i.test(content)) continue
      fs.rmSync(dir, { recursive: true, force: true })
      removed = true
    } catch {}
  }
  removeEmptyDir(root)
  return removed
}

function removeAtoolCodexProfile() {
  const file = path.join(codexHomeDir(), "atool-opencode.config.toml")
  try {
    if (!fs.existsSync(file)) return false
    if (!fs.readFileSync(file, "utf8").includes("ATool OpenCode gateway profile for Codex")) return false
    fs.rmSync(file, { force: true })
    fs.rmSync(path.join(codexHomeDir(), "atool-opencode.models.json"), { force: true })
    return true
  } catch {
    return false
  }
}

// Remove the OpenCode provider 'codex' added by `--configure-opencode-codex`
// (restoring any previous provider recorded in gateway state) while leaving
// unrelated user providers untouched.
function removeAtoolOpenCodeCodexProvider(providers, configDir) {
  if (!providers || typeof providers !== "object" || Array.isArray(providers)) {
    return { changed: false, restored: false }
  }
  if (!Object.prototype.hasOwnProperty.call(providers, "codex")) {
    return { changed: false, restored: false }
  }
  const stateCandidates = [
    process.env.ATOOL_OPENCODE_GATEWAY_STATE?.trim(),
    path.join(configDir, "atool-opencode-gateway.json"),
    path.join(os.homedir(), ".config", "opencode", "atool-opencode-gateway.json"),
  ].filter(Boolean)
  let info
  let statePath
  for (const candidate of stateCandidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(candidate, "utf8"))
      if (parsed?.opencodeCodexProvider && typeof parsed.opencodeCodexProvider === "object") {
        info = parsed.opencodeCodexProvider
        statePath = candidate
        break
      }
    } catch {}
  }
  let changed = false
  let restored = false
  if (info && Object.prototype.hasOwnProperty.call(info, "previous")) {
    if (info.previous !== null && info.previous !== undefined) {
      providers.codex = info.previous
      restored = true
    } else {
      delete providers.codex
    }
    changed = true
  } else {
    const current = providers.codex
    const owned =
      current &&
      typeof current === "object" &&
      current.package === "@opencode/ai/providers/openai-compatible" &&
      current.discovery?.path === "/v1/codex-models"
    if (!owned) return { changed: false, restored: false }
    delete providers.codex
    changed = true
  }
  if (changed && statePath) {
    try {
      const parsed = JSON.parse(fs.readFileSync(statePath, "utf8"))
      delete parsed.opencodeCodexProvider
      writeJson(statePath, parsed)
    } catch {}
  }
  return { changed, restored }
}

function isLoopbackGatewayUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl ?? ""))
    const host = parsed.hostname
    const pathname = parsed.pathname.replace(/\/+$/, "") || "/"
    const loopback = host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]"
    return loopback && (pathname === "/" || pathname === "/v1")
  } catch {
    return false
  }
}

// The gateway keeps one state file per user, not per --config-dir. These are the
// same overrides app/scripts/opencode-gateway.mjs reads.
function gatewayStatePath() {
  const override = process.env.ATOOL_OPENCODE_GATEWAY_STATE?.trim()
  return override ? path.resolve(override) : path.join(os.homedir(), ".config", "opencode", "atool-opencode-gateway.json")
}

function antigravityConfigPath() {
  const override = process.env.ATOOL_ANTIGRAVITY_CONFIG?.trim()
  return override ? path.resolve(override) : path.join(os.homedir(), ".gemini", "config", "config.json")
}

function removeUserEnvVar(name) {
  if (!name) return
  try {
    if (IS_WIN) {
      spawnSync("reg", ["delete", "HKCU\\Environment", "/v", name, "/f"], { windowsHide: true, timeout: 5000 })
    } else if (process.platform === "darwin") {
      spawnSync("launchctl", ["unsetenv", name], { windowsHide: true, timeout: 5000 })
    } else if (process.platform === "linux") {
      const file = path.join(os.homedir(), ".config", "environment.d", "90-atool-opencode-gateway.conf")
      if (fs.existsSync(file)) {
        const kept = fs
          .readFileSync(file, "utf8")
          .split(/\r?\n/)
          .filter((line) => line.trim() && !line.startsWith(`${name}=`))
        if (kept.filter((line) => !line.startsWith("#")).length === 0) fs.rmSync(file, { force: true })
        else fs.writeFileSync(file, `${kept.join("\n")}\n`, { encoding: "utf8", mode: 0o600 })
      }
    }
  } catch {}
}

function scheduleDeferredRemoval(dir) {
  try {
    const script =
      "const fs=require('node:fs');const d=process.argv[1];let n=0;const t=setInterval(()=>{try{fs.rmSync(d,{recursive:true,force:true})}catch{}if(!fs.existsSync(d)||++n>1800){clearInterval(t)}},500);"
    const child = spawn(process.execPath, ["-e", script, dir], { detached: true, stdio: "ignore", windowsHide: true })
    child.unref()
  } catch {}
}

function removeAtoolBackupFiles(dir) {
  try {
    if (!fs.existsSync(dir)) return
    for (const entry of fs.readdirSync(dir)) {
      if (!/\.atool-\d{8}-\d{6}(?:-\d+)?\.bak$/.test(entry)) continue
      try {
        fs.rmSync(path.join(dir, entry), { force: true })
      } catch {}
    }
  } catch {}
}

function setAtoolHeaderEnv(value) {
  const name = "AGY_LLM_GATEWAY_HEADERS"
  try {
    if (IS_WIN) {
      spawnSync("reg", ["add", "HKCU\\Environment", "/v", name, "/t", "REG_SZ", "/d", String(value), "/f"], {
        windowsHide: true,
        timeout: 5000,
      })
    } else if (process.platform === "darwin") {
      spawnSync("launchctl", ["setenv", name, String(value)], { windowsHide: true, timeout: 5000 })
    } else if (process.platform === "linux") {
      const file = path.join(os.homedir(), ".config", "environment.d", "90-atool-opencode-gateway.conf")
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      const kept = fs.existsSync(file)
        ? fs.readFileSync(file, "utf8").split(/\r?\n/).filter((line) => line.trim() && !line.startsWith(`${name}=`))
        : []
      if (!kept.includes("# Managed by ATool direct mode")) kept.unshift("# Managed by ATool direct mode")
      kept.push(`${name}='${String(value).replace(/'/g, "'\\''")}'`)
      fs.writeFileSync(file, `${kept.join("\n")}\n`, { encoding: "utf8", mode: 0o600 })
    }
  } catch {}
}

function removeAtoolHeaderEnv() {
  const name = "AGY_LLM_GATEWAY_HEADERS"
  try {
    if (IS_WIN) {
      spawnSync("reg", ["delete", "HKCU\\Environment", "/v", name, "/f"], { windowsHide: true, timeout: 5000 })
    } else if (process.platform === "darwin") {
      spawnSync("launchctl", ["unsetenv", name], { windowsHide: true, timeout: 5000 })
    } else if (process.platform === "linux") {
      fs.rmSync(path.join(os.homedir(), ".config", "environment.d", "90-atool-opencode-gateway.conf"), { force: true })
    }
  } catch {}
}

// Restore Claude Code settings modified by --direct-claude before removing ATool.
function removeAtoolClaudeDirectSettings() {
  const statePath = gatewayStatePath()
  let state
  try {
    state = JSON.parse(fs.readFileSync(statePath, "utf8"))
  } catch {
    return false
  }
  const info = state?.claudeDirect
  if (!info || typeof info !== "object" || !Array.isArray(info.envKeys) || info.envKeys.length === 0) return false
  const settingsPath = path.join(os.homedir(), ".claude", "settings.json")
  if (!fs.existsSync(settingsPath)) return false
  let settings
  try {
    const raw = fs.readFileSync(settingsPath, "utf8").replace(/^\uFEFF/, "")
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false
    settings = parsed
  } catch {
    return false
  }
  const env = settings.env && typeof settings.env === "object" && !Array.isArray(settings.env) ? settings.env : {}
  const previous = info.previous && typeof info.previous === "object" ? info.previous : {}
  let changed = false
  for (const key of info.envKeys) {
    if (!Object.prototype.hasOwnProperty.call(env, key)) continue
    if (Object.prototype.hasOwnProperty.call(previous, key)) {
      if (previous[key] === null) delete env[key]
      else env[key] = previous[key]
    } else {
      delete env[key]
    }
    changed = true
  }
  if (!changed) return false
  backupConfig(settingsPath, "atool-uninstall")
  const next = { ...settings }
  if (Object.keys(env).length > 0) next.env = env
  else delete next.env
  writeJson(settingsPath, next)
  delete state.claudeDirect
  delete state.claudeDirectSessionId
  try {
    writeJson(statePath, state)
  } catch {}
  return true
}

// Remove the Antigravity gateway/models blocks only when they point to ATool's
// local OpenCode gateway or ATool's direct remote config (verified by the token
// saved in gateway state), so uninstalling does not leave Antigravity stuck.
function removeAtoolAntigravityGatewayConfig() {
  const configPath = antigravityConfigPath()
  if (!fs.existsSync(configPath)) return false
  let config
  try {
    const raw = fs.readFileSync(configPath, "utf8").replace(/^\uFEFF/, "")
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false
    config = parsed
  } catch {
    return false
  }
  const gateway = config.gateway
  if (
    !gateway ||
    typeof gateway !== "object" ||
    gateway.enabled !== true ||
    typeof gateway.url !== "string"
  ) {
    return false
  }
  const statePath = gatewayStatePath()
  let state = {}
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, "utf8"))
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) state = parsed
  } catch {}
  const stateToken = typeof state.token === "string" && state.token.trim() ? state.token : undefined
  const apiKey = typeof gateway.apiKey === "string" ? gateway.apiKey : ""
  const matchesDirectToken =
    apiKey.length > 0 &&
    ((typeof state.directTokenHash === "string" &&
      state.directTokenHash &&
      crypto.createHash("sha256").update(apiKey).digest("hex").slice(0, 16) === state.directTokenHash) ||
      (typeof state.directToken === "string" && state.directToken && apiKey === state.directToken))
  const isDirect = state.mode === "direct" && state.directUrl === gateway.url && matchesDirectToken
  const isLocal =
    isLoopbackGatewayUrl(gateway.url) && (stateToken ? apiKey === stateToken : apiKey.startsWith("atool-oc-"))
  if (!isDirect && !isLocal) return false
  backupConfig(configPath, "atool-uninstall")
  delete config.gateway
  delete config.models
  writeJson(configPath, config)
  if (isDirect) {
    if (state.directEnvManaged) {
      const previous = typeof state.directEnvPrevious === "string" && state.directEnvPrevious ? state.directEnvPrevious : ""
      if (previous) setAtoolHeaderEnv(previous)
      else removeAtoolHeaderEnv()
    }
    const next = { ...state }
    delete next.mode
    delete next.directUrl
    delete next.directHeaders
    delete next.directSessionId
    delete next.directToken
    delete next.directEnvManaged
    delete next.directEnvPrevious
    if (Object.keys(next).some((key) => key !== "updatedAt")) {
      try {
        writeJson(statePath, next)
      } catch {}
    } else {
      try {
        fs.rmSync(statePath, { force: true })
      } catch {}
    }
  } else {
    try {
      fs.rmSync(statePath, { force: true })
    } catch {}
  }
  return true
}

/** Strip // and /* comments plus trailing commas so OpenCode JSONC configs can be read. */
export function stripJsonc(text) {
  let withoutComments = ""
  let inString = false
  let escape = false
  let lineComment = false
  let blockComment = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    const next = i + 1 < text.length ? text[i + 1] : ""
    if (lineComment) {
      if (ch === "\n" || ch === "\r") {
        lineComment = false
        withoutComments += ch
      }
      continue
    }
    if (blockComment) {
      if (ch === "*" && next === "/") {
        blockComment = false
        i++
      }
      continue
    }
    if (inString) {
      withoutComments += ch
      if (escape) escape = false
      else if (ch === "\\") escape = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      withoutComments += ch
      continue
    }
    if (ch === "/" && next === "/") {
      lineComment = true
      i++
      continue
    }
    if (ch === "/" && next === "*") {
      blockComment = true
      i++
      continue
    }
    withoutComments += ch
  }

  let out = ""
  inString = false
  escape = false
  for (let i = 0; i < withoutComments.length; i++) {
    const ch = withoutComments[i]
    if (inString) {
      out += ch
      if (escape) escape = false
      else if (ch === "\\") escape = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      continue
    }
    if (ch === ",") {
      let j = i + 1
      while (j < withoutComments.length && /\s/.test(withoutComments[j])) j++
      if (withoutComments[j] === "}" || withoutComments[j] === "]") continue
    }
    out += ch
  }
  return out
}

function readConfigFile(filePath) {
  const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "")
  if (!raw.trim()) return {}
  const parsed = JSON.parse(stripJsonc(raw))
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Top-level JSON value must be an object")
  }
  return parsed
}

function resolveConfigDir(flagValue) {
  const fromFlag = typeof flagValue === "string" && flagValue ? flagValue : undefined
  const fromEnv =
    process.env.OPENCODE_CONFIG_DIR || process.env.ATOOL_CONFIG_DIR || undefined
  return path.resolve(fromFlag || fromEnv || path.join(os.homedir(), ".config", "opencode"))
}

function detectConfigPath(configDir) {
  const json = path.join(configDir, "opencode.json")
  const jsonc = path.join(configDir, "opencode.jsonc")
  if (fs.existsSync(json)) return json
  if (fs.existsSync(jsonc)) return jsonc
  return json
}

function backupConfig(configPath, label) {
  const stamp = timestamp()
  const dated = `${configPath}.${label}-${stamp}.bak`
  const latest = `${configPath}.${label}.bak`
  for (const file of [dated, latest]) {
    fs.copyFileSync(configPath, file)
    if (process.platform !== "win32") {
      try {
        fs.chmodSync(file, 0o600)
      } catch {}
    }
  }
  return dated
}

function entryPackage(entry) {
  if (typeof entry === "string") return entry
  if (entry && typeof entry === "object" && typeof entry.package === "string") return entry.package
  return undefined
}

function normalizePackage(value) {
  return String(value ?? "").replace(/\\/g, "/").toLowerCase()
}

function isInstalledPlugin(pkg) {
  const normalized = normalizePackage(pkg)
  return (
    normalized.includes("opencode-antigravity-local") ||
    /\/antigravity-local\/?$/.test(normalized) ||
    normalized === "opencode-antigravity-acp"
  )
}

function isRemovablePluginOnInstall(pkg) {
  const normalized = normalizePackage(pkg)
  return (
    /^opencode-antigravity-auth(@|\/|$)/.test(normalized) || isInstalledPlugin(normalized)
  )
}

function readTransport(entry) {
  if (!entry || typeof entry !== "object") return undefined
  const raw = entry.options?.transport
  if (typeof raw !== "string") return undefined
  const normalized = raw.trim().toLowerCase()
  return normalized === "acp" || normalized === "direct" ? normalized : undefined
}

function normalizeTransport(value) {
  if (typeof value !== "string") return undefined
  const normalized = value.trim().toLowerCase()
  if (normalized === "acp") return "acp"
  if (normalized === "direct" || normalized === "native") return "direct"
  return undefined
}

function readTransportState(configDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(configDir, "antigravity-transport.json"), "utf8"))
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined
    const transport = normalizeTransport(parsed.transport)
    if (!transport) return undefined
    return { transport, configTransport: normalizeTransport(parsed.configTransport) ?? null }
  } catch {
    return undefined
  }
}

function cliHasTuiPlugin(configDir) {
  const cliPath = path.join(configDir, "cli.json")
  if (!fs.existsSync(cliPath)) return false
  try {
    const cli = readConfigFile(cliPath)
    return (Array.isArray(cli.plugins) ? cli.plugins : []).some((entry) => {
      const pkg = entryPackage(entry)
      return pkg && isInstalledPlugin(pkg)
    })
  } catch {
    return false
  }
}

function syncTuiCliPlugin(configDir, target, mode) {
  const cliPath = path.join(configDir, "cli.json")
  const exists = fs.existsSync(cliPath)
  let cli = {}
  if (exists) {
    try {
      cli = readConfigFile(cliPath)
    } catch (error) {
      console.log(
        `[!] Could not read ${cliPath}; TUI plugin registration was not updated: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      return false
    }
  }
  const current = Array.isArray(cli.plugins) ? cli.plugins : []
  const matching = current.find((entry) => {
    const pkg = entryPackage(entry)
    return pkg && isInstalledPlugin(pkg)
  })
  const kept = current.filter((entry) => {
    const pkg = entryPackage(entry)
    return !(pkg && isInstalledPlugin(pkg))
  })
  if (mode === "install") {
    const targetPosix = target.split(path.sep).join("/")
    const nextEntry =
      matching && typeof matching === "object" && matching.options && typeof matching.options === "object"
        ? { ...matching, package: targetPosix }
        : targetPosix
    kept.push(nextEntry)
    if (JSON.stringify(kept) === JSON.stringify(current) && exists) return false
    if (exists) backupConfig(cliPath, "atool")
    if (!exists) cli = { $schema: "https://opencode.ai/v2/cli.json", ...cli }
    cli.plugins = kept
    writeJson(cliPath, cli)
    console.log(`[OK] TUI plugin registered in ${cliPath}.`)
    return true
  }
  if (!matching) return false
  cli.plugins = kept
  backupConfig(cliPath, "atool-uninstall")
  writeJson(cliPath, cli)
  console.log(`[OK] TUI plugin removed from ${cliPath}.`)
  return true
}

function quotePowerShell(value) {
  return `'${String(value).replace(/'/g, "''")}'`
}

function resolveWindowsCommand(command) {
  if (fs.existsSync(command)) return command
  const where = spawnSync("where.exe", [command], { encoding: "utf8", windowsHide: true })
  if (where.error || !where.stdout) return undefined
  const candidates = where.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => /\.(exe|cmd|bat|com|ps1)$/i.test(line))
  const priority = [".exe", ".cmd", ".bat", ".com", ".ps1"]
  for (const ext of priority) {
    const match = candidates.find((line) => line.toLowerCase().endsWith(ext))
    if (match) return match
  }
  return candidates[0]
}

function runCommand(command, args, options = {}) {
  let result
  if (IS_WIN) {
    const executable = resolveWindowsCommand(command)
    if (!executable) {
      return { ok: false, notFound: true, status: null, stdout: "", stderr: "", error: new Error("not found") }
    }
    // Resolve explicit .exe/.cmd/.ps1 shims via PowerShell; this avoids shell argument interpolation warnings.
    const script = `$global:LASTEXITCODE = 0; & ${quotePowerShell(executable)} ${args
      .map(quotePowerShell)
      .join(" ")}; exit $LASTEXITCODE`
    result = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      {
        encoding: "utf8",
        timeout: options.timeoutMs ?? 15_000,
        windowsHide: true,
        stdio: options.stdio ?? ["ignore", "pipe", "pipe"],
      },
    )
  } else {
    result = spawnSync(command, args, {
      encoding: "utf8",
      timeout: options.timeoutMs ?? 15_000,
      stdio: options.stdio ?? ["ignore", "pipe", "pipe"],
    })
  }
  const stdout = typeof result.stdout === "string" ? result.stdout : ""
  const stderr = typeof result.stderr === "string" ? result.stderr : ""
  return {
    ok: !result.error && result.status === 0,
    notFound: Boolean(result.error && result.error.code === "ENOENT"),
    status: result.status,
    stdout,
    stderr,
    error: result.error,
  }
}

function checkOpenCodeAndAgy(noReload) {
  let opencodeFound = false
  const opencode = resolveOpenCodeCli()
  if (opencode) {
    opencodeFound = true
    console.log(`[OK] OpenCode detected: ${opencode.version || "found"}${opencode.desktop ? " (bundled with OpenCode Desktop)" : ""}`)
    if (/^v?1\./.test(opencode.version)) {
      console.log("[!] OpenCode V2 is recommended (tested on 2.6.5).")
    }
    if (!noReload) {
      const reload = runCommand(opencode.command, ["reload"], { timeoutMs: 30_000 })
      if (reload.ok) console.log("[OK] OpenCode reloaded.")
      else console.log("[!] Could not run 'opencode reload'; restart OpenCode.")
    }
  } else {
    console.log("[i] OpenCode CLI was not found in PATH (optional for installing). Files are ready for OpenCode Desktop or a later OpenCode V2 install.")
  }

  const agy = runCommand("agy", ["--version"])
  const agyFound = agy.ok
  if (agyFound) {
    console.log(`[OK] Antigravity CLI (agy) detected: ${agy.stdout.trim().split(/\r?\n/).at(-1) || "found"}`)
  } else {
    console.log("[i] Antigravity CLI (agy) is not installed (optional). Everything else works without it: OpenCode, Claude Code, the Claude app, Codex, the Codex app, and the ATool panel, conversations and /use in Antigravity 2.0/IDE. Only Antigravity's own models in other apps need agy.")
  }
  return { opencodeFound, agyFound }
}

function ensureAppSource() {
  const pkg = path.join(APP_SOURCE, "package.json")
  const provider = path.join(APP_SOURCE, PROVIDER_REL)
  if (!fs.existsSync(pkg) || !fs.existsSync(provider)) {
    throw new Error(
      `App content not found in ${APP_SOURCE}. Extract the complete ATool archive/repository first.`,
    )
  }
}

function cliBinDir(env = process.env) {
  const home = env.USERPROFILE || env.HOME || os.homedir()
  if (process.platform === "win32") {
    const appData = env.APPDATA || path.join(home, "AppData", "Roaming")
    const npmBin = path.join(appData, "npm")
    if (fs.existsSync(npmBin)) return npmBin
    const localAppData = env.LOCALAPPDATA || path.join(home, "AppData", "Local")
    return path.join(localAppData, "Programs", "ATool", "bin")
  }
  return path.join(home, ".local", "bin")
}

const UNIX_PATH_MARKER = "# Added by ATool"

function shellRcFiles(env = process.env) {
  const home = env.USERPROFILE || env.HOME || os.homedir()
  const shell = path.basename(String(env.SHELL || "")).toLowerCase()
  if (shell.includes("fish")) return [path.join(home, ".config", "fish", "config.fish")]
  if (shell.includes("zsh")) return [path.join(home, ".zshrc")]
  if (shell.includes("bash")) {
    return process.platform === "darwin"
      ? [path.join(home, ".bash_profile"), path.join(home, ".bashrc")]
      : [path.join(home, ".bashrc")]
  }
  return process.platform === "darwin"
    ? [path.join(home, ".zshrc"), path.join(home, ".bash_profile")]
    : [path.join(home, ".bashrc"), path.join(home, ".profile")]
}

function unixPathLine(dir, rcFile) {
  const escaped = String(dir).replace(/["$`\\]/g, "\\$&")
  return rcFile.endsWith("config.fish") ? `set -x PATH "${escaped}" $PATH` : `export PATH="${escaped}:$PATH"`
}

/** Adds `dir` to PATH in the user's shell rc file (Linux/macOS), once. Best effort. */
function ensureUnixPath(dir, env = process.env) {
  if (process.platform === "win32" || env.ATOOL_NO_PATH_UPDATE === "1") return { added: false }
  try {
    const [rcFile] = shellRcFiles(env)
    if (!rcFile) return { added: false }
    const current = fs.existsSync(rcFile) ? fs.readFileSync(rcFile, "utf8") : ""
    // Already present (e.g. from an earlier install): still report ownership
    // so uninstall can remove the line again.
    if (current.includes(dir) && current.includes("PATH")) return { added: true, file: rcFile, already: true }
    fs.mkdirSync(path.dirname(rcFile), { recursive: true })
    const separator = current && !current.endsWith("\n") ? "\n" : ""
    fs.appendFileSync(rcFile, `${separator}${UNIX_PATH_MARKER}\n${unixPathLine(dir, rcFile)}\n`, "utf8")
    return { added: true, file: rcFile }
  } catch {
    return { added: false }
  }
}

function removeUnixPath(dir, env = process.env) {
  if (process.platform === "win32") return
  for (const rcFile of shellRcFiles(env)) {
    try {
      if (!fs.existsSync(rcFile)) continue
      const lines = fs.readFileSync(rcFile, "utf8").split("\n")
      const kept = lines.filter((line) => line.trim() !== UNIX_PATH_MARKER && !(line.includes(dir) && line.includes("PATH")))
      if (kept.length !== lines.length) fs.writeFileSync(rcFile, kept.join("\n"), "utf8")
    } catch {}
  }
}

function isDirOnPath(dir, env = process.env) {
  const normalize = (value) => {
    const resolved = path.resolve(String(value).replace(/^"|"$/g, ""))
    return process.platform === "win32" ? resolved.toLowerCase() : resolved
  }
  const wanted = normalize(dir)
  return String(env.PATH ?? env.Path ?? "")
    .split(path.delimiter)
    .filter(Boolean)
    .some((entry) => normalize(entry) === wanted)
}

/**
 * Reads the user PATH from a `reg.exe export` of HKCU\Environment. Unlike
 * `reg.exe query`, whose output loses characters outside the console code page,
 * the export is UTF-16. Returns { type, value }, with an empty value when the
 * user has no PATH, or undefined when it cannot be read with certainty.
 */
export function parseUserPathExport(text) {
  if (!/^\uFEFF?Windows Registry Editor Version 5\.00\r?\n/.test(text)) return undefined
  // Long hex values continue on the next line after a backslash.
  const lines = text.replace(/,\\\r?\n\s*/g, ",").split(/\r?\n/)
  const start = lines.findIndex((line) => line.startsWith("["))
  if (start < 0) return undefined
  const length = lines.slice(start + 1).findIndex((line) => line.startsWith("["))
  const line = lines
    .slice(start + 1, length < 0 ? undefined : start + 1 + length)
    .find((item) => /^"path"=/i.test(item))
  if (!line) return { type: "REG_EXPAND_SZ", value: "" }
  const data = line.slice(line.indexOf("=") + 1).trim()
  const quoted = /^"((?:[^"\\]|\\["\\])*)"$/.exec(data)
  if (quoted) return { type: "REG_SZ", value: quoted[1].replace(/\\(["\\])/g, "$1") }
  const hex = /^hex\(2\):((?:[0-9a-f]{2}(?:,|$))*)$/i.exec(data)
  if (!hex) return undefined
  const bytes = Buffer.from(hex[1].replace(/,/g, ""), "hex")
  if (bytes.length % 2) return undefined
  return { type: "REG_EXPAND_SZ", value: bytes.toString("utf16le").replace(/\0+$/, "") }
}

// Appends a directory to the user PATH on Windows. Existing entries are kept as
// they are; if they cannot be read, nothing is written.
export function addWindowsUserPath(dir, env = process.env, key = "HKCU\\Environment") {
  if (process.platform !== "win32" || env.ATOOL_NO_PATH_UPDATE === "1") return false
  let work
  try {
    work = fs.mkdtempSync(path.join(os.tmpdir(), "atool-path-"))
    const file = path.join(work, "environment.reg")
    const exported = spawnSync("reg.exe", ["export", key, file, "/y"], { windowsHide: true, timeout: 5000, env })
    if (exported.status !== 0) return false
    const current = parseUserPathExport(fs.readFileSync(file, "utf16le"))
    if (!current) return false
    const normalize = (entry) => entry.trim().replace(/^"|"$/g, "").replace(/\\+$/, "").toLowerCase()
    const target = path.resolve(dir)
    if (current.value.split(";").some((entry) => normalize(entry) === normalize(target))) return true
    const kept = current.value.replace(/[;\s]+$/, "")
    const next = kept ? `${kept};${target}` : target
    if (next.length > 30000) return false
    const add = spawnSync("reg.exe", ["add", key, "/v", "Path", "/t", current.type, "/d", next, "/f"], {
      windowsHide: true,
      timeout: 5000,
      env,
    })
    if (add.status !== 0) return false
    // Broadcast WM_SETTINGCHANGE so already-open Explorer windows and apps
    // pick up the new PATH without a sign-out. Best effort only.
    try {
      const systemRoot = env.SystemRoot || env.windir || "C:\\Windows"
      const powershell = path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
      const script =
        "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; " +
        "public static class Win32 { [DllImport(\"user32.dll\", SetLastError=true, CharSet=CharSet.Auto)] " +
        "public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, IntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out IntPtr lResult); }'; " +
        "$r = [IntPtr]::Zero; [void][Win32]::SendMessageTimeout([IntPtr]0xffff, 0x001A, [IntPtr]::Zero, 'Environment', 2, 5000, [ref]$r)"
      spawnSync(fs.existsSync(powershell) ? powershell : "powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
        windowsHide: true,
        timeout: 8000,
        env,
      })
    } catch {}
    return true
  } catch {
    return false
  } finally {
    if (work) fs.rmSync(work, { recursive: true, force: true })
  }
}

/** Contents of the "atool" command that starts `script` with `node`. */
export function cliShimContent(shimDir, node, script, win = process.platform === "win32") {
  if (!win) {
    const quote = (value) => `'${value.replace(/'/g, "'\\''")}'`
    return `#!/bin/sh\nexec ${quote(node)} ${quote(script)} "$@"\n`
  }
  // cmd.exe reads batch files in the console code page, so a user folder such as
  // C:\Users\Example breaks when written out. %~dp0 is that folder without spelling it.
  const reference = (file) => {
    const relative = path.win32.relative(shimDir, file)
    const useRelative = /[^\x20-\x7e]/.test(file) && !path.win32.isAbsolute(relative)
    return `"${useRelative ? "%~dp0" : ""}${(useRelative ? relative : file).replace(/%/g, "%%")}"`
  }
  return `@echo off\r\nset "ATOOL_SHIM=%~f0"\r\n${reference(node)} ${reference(script)} %*\r\n`
}

function installCliLink(target, configDir, options = {}) {
  if (options.noCliLink || process.env.ATOOL_NO_CLI_LINK === "1") return { skipped: true }
  const script = path.join(target, "scripts", "atool.mjs")
  if (!fs.existsSync(script)) return { ok: false, error: `CLI script not found at ${script}` }
  try {
    const dir = cliBinDir()
    fs.mkdirSync(dir, { recursive: true })
    const win = process.platform === "win32"
    const shim = path.join(dir, win ? "atool.cmd" : "atool")
    const scriptPath = path.resolve(script)
    const nodePath = path.resolve(process.execPath)
    const content = cliShimContent(dir, nodePath, scriptPath, win)
    fs.writeFileSync(shim, content, { encoding: "utf8", mode: win ? undefined : 0o755 })
    if (!win) {
      try {
        fs.chmodSync(shim, 0o755)
      } catch {}
    }
    let onPath = isDirOnPath(dir)
    let addedPath = false
    let shellRc
    if (!onPath && win) {
      addedPath = addWindowsUserPath(dir)
      onPath = addedPath
    } else if (!onPath) {
      const ensured = ensureUnixPath(dir)
      addedPath = ensured.added
      shellRc = ensured.file
      onPath = isDirOnPath(dir)
    }
    const stateFile = path.join(configDir, CLI_LINK_STATE_FILE)
    fs.writeFileSync(
      stateFile,
      `${JSON.stringify({ version: 1, command: shim, binDir: dir, script: scriptPath, target: path.resolve(target), addedToPath: addedPath, ...(shellRc ? { shellRc } : {}) }, null, 2)}\n`,
      "utf8",
    )
    return { ok: true, path: shim, binDir: dir, onPath, addedPath, stateFile }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

function removeCliLink(configDir) {
  const removed = []
  const stateFile = path.join(configDir, CLI_LINK_STATE_FILE)
  let state
  try {
    state = JSON.parse(fs.readFileSync(stateFile, "utf8"))
  } catch {}
  const candidates = []
  if (state && typeof state.command === "string") candidates.push(state.command)
  candidates.push(path.join(cliBinDir(), process.platform === "win32" ? "atool.cmd" : "atool"))
  for (const candidate of new Set(candidates)) {
    const base = path.basename(candidate)
    if (base !== "atool" && base !== "atool.cmd") continue
    try {
      if (!fs.existsSync(candidate)) continue
      const text = fs.readFileSync(candidate, "utf8")
      if (!/atool\.mjs/i.test(text)) continue
      const runningShim = process.platform === "win32" && process.env.ATOOL_SHIM &&
        path.resolve(process.env.ATOOL_SHIM).toLowerCase() === path.resolve(candidate).toLowerCase()
      if (runningShim) {
        // cmd.exe is still reading this .cmd. Removing it right now makes cmd
        // report "The batch file cannot be found" and exit with code 1 even
        // though uninstall succeeded, so a detached Node process removes it
        // a moment after cmd exits.
        try {
          const cleaner = [
            "const fs=require('node:fs');",
            "const file=process.argv[1],parent=Number(process.argv[2]);",
            "const alive=()=>{try{process.kill(parent,0);return true}catch{return false}};",
            "const timer=setInterval(()=>{",
            "if(alive())return;clearInterval(timer);",
            "setTimeout(()=>{try{fs.rmSync(file,{force:true})}catch{}},350);",
            "},120);",
          ].join("")
          spawn(process.execPath, ["-e", cleaner, candidate, String(process.ppid)], {
            detached: true,
            stdio: "ignore",
            windowsHide: true,
          }).unref()
        } catch {}
      } else {
        fs.rmSync(candidate, { force: true })
      }
      removed.push(candidate)
    } catch {}
  }
  try {
    fs.rmSync(stateFile, { force: true })
  } catch {}
  if (state?.addedToPath && process.platform !== "win32") {
    removeUnixPath(typeof state.binDir === "string" ? state.binDir : cliBinDir())
  }
  return removed
}

function linkCli(options) {
  const configDir = resolveConfigDir(options.configDir)
  const target = path.join(configDir, "antigravity-local")
  if (!fs.existsSync(path.join(target, "scripts", "atool.mjs"))) {
    throw new Error(`ATool is not installed at ${target}. Run install first.`)
  }
  const result = installCliLink(target, configDir, options)
  if (result.skipped) {
    console.log("[--] CLI command skipped (ATOOL_NO_CLI_LINK=1 or --no-cli-link).")
    return
  }
  if (!result.ok) throw new Error(`Could not create the atool command: ${result.error}`)
  console.log(`[OK] atool command: ${result.path}`)
  if (result.addedPath) {
    console.log(`[OK] Added ${result.binDir} to your user PATH. Open a new terminal to use "atool".`)
  } else if (!result.onPath) {
    console.log(`[!] Add ${result.binDir} to PATH to run "atool" from any terminal.`)
  }
}

function resolveOpenCodeCli() {
  const direct = runCommand("opencode", ["--version"])
  if (direct.ok) return { command: "opencode", version: direct.stdout.trim().split(/\r?\n/).at(-1) || "found", desktop: false }
  const home = process.env.USERPROFILE || process.env.HOME || os.homedir()
  const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local")
  const bundledCandidates =
    process.platform === "win32"
      ? [path.join(localAppData, "Programs", "ai.opencode.desktop", "opencode-cli.exe")]
      : process.platform === "darwin"
        ? ["/Applications/OpenCode.app/Contents/MacOS/opencode-cli", "/Applications/OpenCode.app/Contents/Resources/opencode-cli"]
        : [path.join(home, ".local", "bin", "opencode"), "/usr/local/bin/opencode", "/opt/opencode/opencode"]
  for (const bundled of bundledCandidates) {
    if (!fs.existsSync(bundled)) continue
    const result = runCommand(bundled, ["--version"])
    if (result.ok) {
      return {
        command: bundled,
        version: result.stdout.trim().split(/\r?\n/).at(-1) || "found",
        desktop: process.platform === "win32" && /ai\.opencode\.desktop/i.test(bundled),
      }
    }
  }
  return undefined
}

function install(options) {
  ensureAppSource()
  const configDir = resolveConfigDir(options.configDir)
  const configPath = detectConfigPath(configDir)
  const target = path.join(configDir, "antigravity-local")

  console.log("== ATool - Antigravity for OpenCode (provider + companion plugin) ==")

  let config = {}
  let backupPath
  if (fs.existsSync(configPath)) {
    backupPath = backupConfig(configPath, "atool")
    try {
      config = readConfigFile(configPath)
    } catch (error) {
      throw new Error(
        `Could not read ${configPath} as JSON/JSONC: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  fs.mkdirSync(configDir, { recursive: true })
  // The welcome intro is shown once ever and its marker is kept across
  // installs, updates and uninstalls.
  try {
    removeGuiPackageLink(configDir)
  } catch {}
  if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true })
  fs.cpSync(APP_SOURCE, target, { recursive: true })
  try {
    // Lets the installed CLI run check/link/uninstall through this same installer.
    fs.copyFileSync(fileURLToPath(import.meta.url), path.join(target, "install.mjs"))
  } catch {}

  const providerPath = path.join(target, PROVIDER_REL)
  if (!fs.existsSync(providerPath)) throw new Error(`The provider was not copied to ${providerPath}`)
  console.log(`[OK] App installed at ${target}`)
  runCodexApp(target, "--refresh")

  // Create the GUI package link before writing opencode.json so a live config
  // reload already sees the Rune ./gui-experimental manifest.
  const guiLink = linkGuiPackage(configDir, target)
  if (guiLink.ok) {
    console.log(`[OK] Desktop GUI plugin linked: ${guiLink.path}`)
  } else {
    const reason = guiLink.error instanceof Error ? guiLink.error.message : String(guiLink.error)
    console.log(
      `[!] Could not link the Desktop GUI plugin (${reason}). The TUI and server parts still work; OpenCode Desktop needs this link to discover ATool.`,
    )
  }

  if (options.nativeOnly) {
    try {
      removeAgyBridgePlugin()
    } catch {}
    try {
      removeClaudeBridgePlugin()
    } catch {}
    try {
      removeCodexBridgePlugin()
    } catch {}
    console.log("[OK] Native-only install: optional Antigravity/Claude Code/Codex bridge plugins and skills are not installed.")
  } else {
    try {
      const bridgePlugin = installAgyBridgePlugin(target)
      console.log(`[OK] Antigravity bridge installed: ${bridgePlugin.path}`)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      console.log(
        `[!] Could not install the Antigravity bridge (${reason}). OpenCode -> Antigravity delegation still works; Antigravity -> OpenCode/Claude Code needs this bridge.`,
      )
    }

    try {
      const claudeBridge = installClaudeBridgePlugin(target)
      console.log(`[OK] Claude Code bridge installed: ${claudeBridge.path}`)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      console.log(
        `[!] Could not install the Claude Code bridge (${reason}). OpenCode/Antigravity -> Claude Code delegation needs this bridge.`,
      )
    }

    try {
      const codexBridge = installCodexBridgePlugin(target)
      console.log(`[OK] Codex bridge installed: ${codexBridge.path} (${codexBridge.skills.length} skills)`)
      if (codexBridge.skipped.length > 0) {
        console.log(`[!] Kept existing non-ATool Codex skills: ${codexBridge.skipped.join(", ")}`)
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      console.log(
        `[!] Could not install the Codex bridge (${reason}). OpenCode/Antigravity/Claude Code -> Codex delegation needs this bridge.`,
      )
    }
  }

  if (!config.providers || typeof config.providers !== "object" || Array.isArray(config.providers)) {
    config.providers = {}
  }
  // Migrate old `file:///.../provider.mjs` entries to the AI SDK provider id.
  // The plugin hooks `sdk`/`language` for this id so OpenCode's native error
  // classification, retry and auto-compaction run on Direct-mode failures.
  config.providers.antigravity = {
    name: "Antigravity",
    package: PROVIDER_PACKAGE,
    settings: {
      autoApprovePermissions: true,
      idleTimeoutMs: 900000,
    },
    models: {},
  }

  let existingTransport = normalizeTransport(options.transport) ?? "acp"
  let existingPluginOptions
  const keptPlugins = []
  const plugins = Array.isArray(config.plugins) ? config.plugins : []
  for (const entry of plugins) {
    const pkg = entryPackage(entry)
    if (pkg && isRemovablePluginOnInstall(pkg)) {
      const candidate = readTransport(entry)
      if (candidate && !options.transport) existingTransport = candidate
      if (
        /antigravity-local/i.test(normalizePackage(pkg)) &&
        entry &&
        typeof entry === "object" &&
        entry.options &&
        typeof entry.options === "object" &&
        !Array.isArray(entry.options)
      ) {
        existingPluginOptions = { ...entry.options }
      }
      continue
    }
    keptPlugins.push(entry)
  }
  const targetPosix = target.split(path.sep).join("/")
  keptPlugins.push({
    package: targetPosix,
    options: {
      ...(existingPluginOptions ?? {}),
      companionOnly: true,
      models: typeof existingPluginOptions?.models === "string" ? existingPluginOptions.models : "all",
      idleTimeoutMs:
        typeof existingPluginOptions?.idleTimeoutMs === "number"
          ? existingPluginOptions.idleTimeoutMs
          : 900000,
      transport: existingTransport,
    },
  })
  config.plugins = keptPlugins

  writeJson(configPath, config)
  if (options.transport) {
    // An explicit --transport choice wins over the live mode sidecar.
    try {
      fs.rmSync(path.join(configDir, "antigravity-transport.json"), { force: true })
    } catch {}
  }
  console.log(
    `[OK] Configuration merged into ${configPath} (backup: ${backupPath ? path.basename(backupPath) : "new"}).`,
  )
  syncTuiCliPlugin(configDir, target, "install")

  const cliLink = installCliLink(target, configDir, options)
  if (cliLink.ok) {
    console.log(`[OK] atool command: ${cliLink.path}`)
    if (cliLink.addedPath) console.log(`[OK] Added ${cliLink.binDir} to your user PATH. Open a new terminal to use "atool".`)
    else if (!cliLink.onPath) console.log(`[!] Add ${cliLink.binDir} to PATH to run "atool" from any terminal.`)
  } else if (cliLink.error) {
    console.log(`[!] Could not create the atool command (${cliLink.error}). Run "node install.mjs link" to retry.`)
  }

  const detected = checkOpenCodeAndAgy(options.noReload)
  restoreLegacyCodexBase(target)
  autoConnectHarnesses(target, options)

  console.log("")
  console.log("Done. ATool is installed for OpenCode, Antigravity, Claude Code/Claude app, Codex/Codex app, Hermes Agent, OpenClaw and Pi.")
  console.log("  - OpenCode: provider, companion plugin and Desktop GUI (approve ATool once in Desktop)")
  console.log("  - Other apps: /use in Claude Code, the Claude app and Antigravity chat; shared conversations across all four apps")
  console.log("  - Harnesses: connected by default when detected (Codex app/CLI, Hermes Agent, OpenClaw and Pi); use --no-connect to skip")
  if (options.nativeOnly) console.log("  - Native-only: Antigravity/Claude Code/Codex bridge plugins and automatic harness connections were skipped")
  console.log("  - Commands: /atool-mode, /atool-usage, /atool-update, /atool-status, /atool-ui  (old /agy-* names still work)")
  console.log('  - Diagnostics: /atool-status  (or "node install.mjs check" from the repository/archive)')
  if (detected.agyFound) {
    console.log("  - Antigravity models: opencode models -> antigravity/...  (login: /connect -> Antigravity -> Sign in with Google, or agy login)")
  } else {
    console.log("  - Antigravity's own models in OpenCode/Claude/Codex need the optional agy CLI: https://antigravity.google/download")
    console.log("    Without it, OpenCode's models work in every app, including /use inside Antigravity 2.0/IDE.")
  }
}

// Disconnects ATool's own ChatGPT sign-in and its OpenCode provider while the
// installed gateway script still exists.
function removeChatGptPlan(target, configPath) {
  const script = path.join(target, "scripts", "opencode-gateway.mjs")
  if (!fs.existsSync(path.join(target, "scripts", "chatgpt-plan.mjs")) || !fs.existsSync(script)) return
  for (const flag of ["--remove-opencode-chatgpt", "--chatgpt-logout"]) {
    const result = spawnSync(process.execPath, [script, flag], {
      encoding: "utf8",
      timeout: 60_000,
      windowsHide: true,
      env: { ...process.env, ATOOL_OPENCODE_CONFIG: configPath },
    })
    if (result.status !== 0) {
      console.log(`[!] ChatGPT plan cleanup (${flag}) failed: ${String(result.stderr || result.error?.message || "").trim()}`)
    } else if (!/^(No ATool|ChatGPT plan was not)/.test(result.stdout)) {
      console.log(`[OK] ${result.stdout.trim()}`)
    }
  }
}

// The launcher stays outside the install folder, so it works while ATool is updated.
function runCodexApp(target, action) {
  const script = path.join(target, "scripts", "codex-app.mjs")
  if (process.platform !== "win32" || !fs.existsSync(script)) return { stdout: "" }
  return runCommand(process.execPath, [script, action])
}

const HARNESS_APPS = [
  { app: "hermes", label: "Hermes Agent", stateKey: "hermesProvider" },
  { app: "openclaw", label: "OpenClaw", stateKey: "openclawProvider" },
  { app: "pi", label: "Pi", stateKey: "piProvider" },
]

function commandAvailableOnPath(name, env = process.env) {
  const pathValue = env.PATH || env.Path || ""
  if (!pathValue) return false
  const dirs = pathValue
    .split(path.delimiter)
    .map((dir) => dir.trim().replace(/^"|"$/g, ""))
    .filter(Boolean)
  const extensions = IS_WIN
    ? [...new Set([...(env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";"), ".PS1"])]
        .map((ext) => ext.trim().toLowerCase())
        .filter(Boolean)
    : [""]
  for (const dir of dirs) {
    for (const extension of extensions) {
      try {
        const candidate = path.join(dir, IS_WIN ? name.toLowerCase() + extension : name)
        if (fs.existsSync(candidate)) return true
      } catch {}
    }
  }
  return false
}

function agentAppPresent(app, env = process.env) {
  const home = env.HOME || env.USERPROFILE || os.homedir()
  const localAppData = env.LOCALAPPDATA || path.join(home, "AppData", "Local")
  const hasDir = (dir) => {
    try {
      return Boolean(dir) && fs.existsSync(dir)
    } catch {
      return false
    }
  }
  if (app === "hermes") {
    if (env.ATOOL_HERMES_CONFIG?.trim()) return true
    const hermesHome = env.HERMES_HOME?.trim()
      ? path.resolve(env.HERMES_HOME.trim())
      : IS_WIN
        ? path.join(localAppData, "hermes")
        : path.join(home, ".hermes")
    return hasDir(hermesHome) || commandAvailableOnPath("hermes", env)
  }
  if (app === "openclaw") {
    if (env.ATOOL_OPENCLAW_CONFIG?.trim() || env.OPENCLAW_CONFIG_PATH?.trim() || env.OPENCLAW_STATE_DIR?.trim()) return true
    return hasDir(path.join(home, ".openclaw")) || commandAvailableOnPath("openclaw", env)
  }
  if (app === "pi") {
    if (env.ATOOL_PI_AGENT_DIR?.trim() || env.PI_CODING_AGENT_DIR?.trim()) return true
    return hasDir(path.join(home, ".pi", "agent")) || hasDir(path.join(home, ".pi")) || commandAvailableOnPath("pi", env)
  }
  return false
}

function readGatewayStateForInstall() {
  try {
    const parsed = JSON.parse(fs.readFileSync(gatewayStatePath(), "utf8"))
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function firstLine(text) {
  return String(text || "")
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean) || ""
}

// v0.6.5 temporarily patched ~/.codex/config.toml to force plain Codex onto ATool.
// v0.6.6 restores Codex's own config so plain `codex` shows only Codex's native models.
function restoreLegacyCodexBase(target) {
  const script = path.join(target, "scripts", "opencode-gateway.mjs")
  if (!fs.existsSync(script)) return
  const result = spawnSync(process.execPath, [script, "--restore-codex-base"], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 60_000,
    env: process.env,
    maxBuffer: 1024 * 1024,
  })
  const output = firstLine(result.stdout || result.stderr)
  if (result.status === 0 && /^Restored Codex base config/.test(output)) console.log(`[OK] ${output}`)
}

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, ms))
  } catch {}
}

function describeCommandFailure(result) {
  const detail = firstLine(result?.stderr || result?.stdout || result?.error?.message)
  if (detail) return detail
  const parts = []
  if (result?.error?.code) parts.push(result.error.code)
  if (result?.signal) parts.push(`signal ${result.signal}`)
  if (result?.status !== null && result?.status !== undefined) parts.push(`exit ${result.status}`)
  return parts.length > 0 ? parts.join(", ") : "unknown error"
}

function runGatewayConnectorStep(script, args, { retries = 1 } = {}) {
  let result
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    result = spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 120_000,
      env: process.env,
      maxBuffer: 4 * 1024 * 1024,
    })
    if (result.status === 0) return result
    const transient =
      !firstLine(result.stderr || result.stdout) ||
      /ECONNREFUSED|ECONNRESET|ETIMEDOUT|not running|reloading|fetch failed/i.test(`${result.stderr || ""} ${result.stdout || ""}`)
    if (attempt < retries && transient) {
      sleepSync(1500)
      continue
    }
    break
  }
  return result
}

// Default install behavior: connect the seven harnesses ATool supports. Missing apps are
// skipped, credentials are read from OpenCode, and a failure never breaks the install.
function autoConnectHarnesses(target, options) {
  if (options.nativeOnly) return
  if (options.noConnect || process.env.ATOOL_NO_CONNECT === "1") {
    console.log("")
    console.log("[i] Automatic harness connections skipped (--no-connect).")
    return
  }
  const script = path.join(target, "scripts", "opencode-gateway.mjs")
  if (!fs.existsSync(script)) return
  console.log("")
  console.log("Connecting harnesses (default):")
  let state = readGatewayStateForInstall()

  if (IS_WIN) {
    const connected = runCodexApp(target, "--connect")
    if (connected.status === 0) {
      console.log("[OK] Codex app connected (restart it completely to see ATool's models in the menu).")
    } else {
      const reason = describeCommandFailure(connected)
      if (/not found|could not find/i.test(reason)) console.log("[i] Codex app not detected; skipped.")
      else console.log(`[!] Could not connect the Codex app: ${reason}`)
    }
  }

  if (commandAvailableOnPath("codex", process.env) || state.codexProfile) {
    const result = runGatewayConnectorStep(script, ["--direct-codex"])
    if (result.status === 0) {
      const lines = String(result.stdout || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      const models = lines.find((line) => /^Models:/.test(line))
      console.log(
        `[OK] Codex CLI profile connected directly (no localhost): codex -p atool-opencode${models ? ` (${models})` : ""}`,
      )
      console.log("     plain codex keeps its own native models; the atool-opencode profile is opt-in")
    } else {
      const reason = describeCommandFailure(result)
      console.log(`[!] Codex CLI profile not connected: ${reason}`)
      console.log("    Sign in to OpenCode, then run: atool gateway --direct-codex")
    }
  } else {
    console.log("[i] Codex CLI not detected; skipped.")
  }

  for (const { app, label, stateKey } of HARNESS_APPS) {
    const previous = state[stateKey] && typeof state[stateKey] === "object" ? state[stateKey] : undefined
    if (!previous && !agentAppPresent(app, process.env)) {
      console.log(`[i] ${label} not detected; skipped.`)
      continue
    }
    const args = previous ? [`--refresh-${app}`] : [`--direct-${app}`, "--delegate"]
    const result = runGatewayConnectorStep(script, args)
    if (result.status === 0) {
      const lines = String(result.stdout || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      console.log(`[OK] ${lines[0] || `${label}: ${previous ? "up to date" : "connected"}`}`)
      for (const line of lines.slice(1, 5)) console.log(`     ${line}`)
      state = readGatewayStateForInstall()
    } else {
      const reason = describeCommandFailure(result)
      console.log(`[!] Could not connect ${label}: ${reason}`)
      console.log(`    Sign in to OpenCode, then run: atool connect ${app} --direct --delegate`)
    }
  }
}

function removeConnectedHarnesses(target) {
  const script = path.join(target, "scripts", "opencode-gateway.mjs")
  if (!fs.existsSync(script)) return
  for (const { app, label } of HARNESS_APPS) {
    const result = spawnSync(process.execPath, [script, `--remove-${app}`], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 60_000,
      env: process.env,
      maxBuffer: 4 * 1024 * 1024,
    })
    const output = firstLine(result.stdout || result.stderr)
    if (result.status === 0 && output && !/^No ATool /.test(output)) console.log(`[OK] ${label}: ${output}`)
  }
  const codex = spawnSync(process.execPath, [script, "--remove-codex"], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 60_000,
    env: process.env,
    maxBuffer: 4 * 1024 * 1024,
  })
  const codexOutput = firstLine(codex.stdout || codex.stderr)
  if (codex.status === 0 && codexOutput && !/^No ATool|^No Codex/.test(codexOutput)) {
    console.log(`[OK] Codex: ${codexOutput}`)
  }
  const stopped = spawnSync(process.execPath, [script, "--stop-background"], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 30_000,
    env: process.env,
    maxBuffer: 1024 * 1024,
  })
  const stoppedOutput = firstLine(stopped.stdout || "")
  if (stopped.status === 0 && /^ATool gateway stopped/.test(stoppedOutput)) {
    console.log(`[OK] ${stoppedOutput}`)
  }
}

function conversationsStateDir() {
  return process.env.ATOOL_CONVERSATIONS_DIR?.trim() || path.join(os.homedir(), ".config", "opencode", "atool-conversations")
}

const realPath = (file) => {
  try {
    return fs.realpathSync(file)
  } catch {
    return path.resolve(file)
  }
}

/** True when `dir` is `child` or one of the folders that contain it. */
function containsPath(dir, child) {
  const relative = path.relative(realPath(dir), realPath(child))
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

// ATool's own folders are removed whole. A folder chosen with an environment
// variable may hold the user's files, so only what ATool creates there goes.
function removeStateFolder(override, defaultDir, configDir, removeOwned) {
  const dir = path.resolve(override?.trim() || defaultDir)
  if (!fs.existsSync(dir)) return false
  if (!override?.trim() || realPath(dir) === realPath(defaultDir)) {
    fs.rmSync(dir, { recursive: true, force: true })
    return true
  }
  const geminiDir = path.dirname(path.dirname(antigravityConfigPath()))
  if ([os.homedir(), configDir, geminiDir].some((item) => containsPath(dir, item))) {
    console.log(`[!] ${dir} also holds other files, so ATool's data there was not removed.`)
    return false
  }
  const removed = removeOwned(dir)
  removeEmptyDir(dir)
  return removed
}

function removeOwnedConversationsState(dir) {
  const files = fs.readdirSync(dir).filter((name) => ["links.json", "messages.json"].includes(name) || name.endsWith(".lock"))
  if (!files.some((name) => name.endsWith(".json")) && !fs.existsSync(path.join(dir, "claude", "listening"))) return false
  for (const name of files) fs.rmSync(path.join(dir, name), { force: true })
  for (const [app, names] of [
    ["claude", ["messages", "synced", "listening", "models.json"]],
    ["antigravity", ["requests", "answers", "steps", "panel.json", "models", "recent-models.json"]],
  ]) {
    for (const name of names) fs.rmSync(path.join(dir, app, name), { recursive: true, force: true })
    removeEmptyDir(path.join(dir, app))
  }
  return true
}

function removeOwnedGoogleDir(dir) {
  const isLink = (file) => fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() ?? false
  // ATool links this folder; a real one is Antigravity's own data.
  if (!isLink(path.join(dir, "antigravity-cli"))) return false
  fs.unlinkSync(path.join(dir, "antigravity-cli"))
  const config = path.join(dir, "config")
  for (const name of fs.existsSync(config) ? fs.readdirSync(config) : []) {
    if (isLink(path.join(config, name))) fs.unlinkSync(path.join(config, name))
  }
  for (const file of [path.join(config, "config.json"), path.join(config, "mcp_config.json"), path.join(dir, "GEMINI.md"), path.join(dir, "AGENTS.md")]) {
    fs.rmSync(file, { force: true })
  }
  removeEmptyDir(config)
  return true
}

function uninstall(options) {
  const configDir = resolveConfigDir(options.configDir)
  const configPath = detectConfigPath(configDir)
  const target = path.join(configDir, "antigravity-local")
  let savedGatewayState = {}
  try {
    const parsed = JSON.parse(fs.readFileSync(gatewayStatePath(), "utf8"))
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) savedGatewayState = parsed
  } catch {}

  console.log("== ATool - Uninstall Antigravity from OpenCode ==")
  const removedCli = removeCliLink(configDir)
  if (removedCli.length > 0) console.log(`[OK] atool command removed: ${removedCli.join(", ")}`)
  removeChatGptPlan(target, configPath)
  removeConnectedHarnesses(target)
  try {
    // In case a connector removal did not clean its own key variable, use the state snapshot
    // read before anything changed (variables owned by the user are kept).
    for (const [name, info] of Object.entries(savedGatewayState.directApiKeyEnvs || {})) {
      if (!info || info.owned !== false) removeUserEnvVar(name)
    }
    if (savedGatewayState.directEnvManaged) {
      const previous =
        typeof savedGatewayState.directEnvPrevious === "string" && savedGatewayState.directEnvPrevious
          ? savedGatewayState.directEnvPrevious
          : ""
      if (previous) setAtoolHeaderEnv(previous)
      else removeAtoolHeaderEnv()
    }
  } catch {}
  if (runCodexApp(target, "--disconnect").stdout.startsWith("The Codex app uses")) console.log("[OK] The Codex app uses only its own models again.")

  if (fs.existsSync(configPath)) {
    backupConfig(configPath, "atool-uninstall")
    let config
    try {
      config = readConfigFile(configPath)
    } catch (error) {
      throw new Error(
        `Could not read ${configPath} as JSON/JSONC: ${error instanceof Error ? error.message : String(error)}`,
      )
    }

    if (Array.isArray(config.plugins)) {
      config.plugins = config.plugins.filter((entry) => {
        const pkg = entryPackage(entry)
        return !pkg || !isInstalledPlugin(pkg)
      })
    }

    let codexProviderCleanup = { changed: false, restored: false }
    if (
      config.providers &&
      typeof config.providers === "object" &&
      !Array.isArray(config.providers)
    ) {
      const provider = config.providers.antigravity
      if (provider && typeof provider === "object") {
        const pkg = String(provider.package ?? "")
        if (
          /antigravity-local/i.test(pkg) ||
          /provider\.mjs/i.test(pkg) ||
          pkg === ""
        ) {
          delete config.providers.antigravity
        }
      }
      codexProviderCleanup = removeAtoolOpenCodeCodexProvider(config.providers, configDir)
      if (Object.keys(config.providers).length === 0) delete config.providers
    }

    writeJson(configPath, config)
    console.log("[OK] Configuration updated (backup .atool-uninstall.bak).")
    if (codexProviderCleanup.changed) {
      console.log(
        codexProviderCleanup.restored
          ? "[OK] OpenCode previous Codex provider restored."
          : "[OK] OpenCode Codex provider removed.",
      )
    }
  }

  try {
    if (removeGuiPackageLink(configDir)) console.log("[OK] Desktop GUI package link removed.")
  } catch (error) {
    console.log(
      `[!] Could not remove Desktop GUI package link: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  try {
    if (removeAgyBridgePlugin()) console.log("[OK] Antigravity bridge plugin removed.")
  } catch (error) {
    console.log(
      `[!] Could not remove Antigravity bridge plugin: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  try {
    if (removeClaudeBridgePlugin()) console.log("[OK] Claude Code bridge plugin removed.")
  } catch (error) {
    console.log(
      `[!] Could not remove Claude Code bridge plugin: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  try {
    if (removeCodexBridgePlugin()) console.log("[OK] Codex bridge skills removed.")
  } catch (error) {
    console.log(
      `[!] Could not remove Codex bridge skills: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  try {
    if (removeAtoolCodexProfile()) console.log("[OK] Codex ATool gateway profile removed.")
  } catch (error) {
    console.log(
      `[!] Could not remove Codex ATool gateway profile: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  try {
    if (removeAtoolClaudeDirectSettings()) {
      console.log("[OK] Claude Code direct Native Mode settings restored.")
    }
  } catch (error) {
    console.log(
      `[!] Could not restore Claude Code direct settings: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  try {
    if (removeAtoolAntigravityGatewayConfig()) {
      console.log("[OK] Antigravity gateway config removed (normal sign-in restored).")
    }
  } catch (error) {
    console.log(
      `[!] Could not remove Antigravity gateway config: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (fs.existsSync(target)) {
    fs.rmSync(target, { recursive: true, force: true })
    console.log(`[OK] Installed folder removed: ${target}`)
  }
  // Links to the user's Antigravity data plus a config copy; only the links go.
  removeStateFolder(
    process.env.ATOOL_ANTIGRAVITY_GOOGLE_DIR,
    path.join(os.homedir(), ".local", "share", "atool", "antigravity-google"),
    configDir,
    removeOwnedGoogleDir,
  )
  fs.rmSync(path.join(path.dirname(gatewayStatePath()), "atool-codex-turns"), { recursive: true, force: true })
  // Which copies belong together and what is synced. The conversations stay in their apps.
  if (
    removeStateFolder(
      process.env.ATOOL_CONVERSATIONS_DIR,
      path.join(os.homedir(), ".config", "opencode", "atool-conversations"),
      configDir,
      removeOwnedConversationsState,
    )
  ) {
    console.log("[OK] Conversation sync stopped. Your conversations and their copies stay in each app.")
  }
  if (process.platform === "win32" && process.env.APPDATA) {
    for (const name of ["Claude Code + ATool", "Codex + ATool"]) {
      const link = path.join(process.env.APPDATA, "Microsoft", "Windows", "Start Menu", "Programs", `${name}.lnk`)
      // Only this installation's shortcuts; another config directory may own them.
      if (fs.existsSync(link) && fs.readFileSync(link).includes(Buffer.from(target, "utf16le"))) fs.rmSync(link, { force: true })
    }
  }
  syncTuiCliPlugin(configDir, target, "uninstall")

  try {
    const stateFiles = new Set([
      "antigravity-provider-sessions.json",
      "antigravity-update-check.json",
      "antigravity-update-state.json",
      "antigravity-transport.json",
      "antigravity-task-transport.json",
      "antigravity-ui.json",
      "antigravity-model-catalog.json",
      "antigravity-provider-stats.json",
      "antigravity-quota-baselines.json",
      "antigravity-update-stage.json",
      "antigravity-update.log",
      "atool-codex-cli.json",
      "atool-opencode-gateway-catalog.json",
      "atool-opencode-gateway.json",
      "atool-opencode-gateway.log",
    ])
    for (const entry of fs.readdirSync(configDir)) {
      const full = path.join(configDir, entry)
      // antigravity-intro.json records the one-time intro and is intentionally kept.
      if (
        stateFiles.has(entry) ||
        /^antigravity-permission-bridge-.*\.json$/.test(entry) ||
        /^(?:opencode|cli)\.json(?:\..*)?\.atool.*\.bak$/i.test(entry)
      ) {
        fs.rmSync(full, { recursive: true, force: true })
      }
    }
    for (const dirName of [
      "antigravity-local-backups",
      "antigravity-update-cache",
      "atool-gateway",
      "atool-codex-app",
      "atool-codex-turns",
      "atool-conversations",
    ]) {
      fs.rmSync(path.join(configDir, dirName), { recursive: true, force: true })
    }
  } catch {}

  // Backups that connector/delegation writers left next to each app's config, plus the
  // CODEX_CLI_PATH snapshot entry that Codex itself copied from the environment.
  try {
    const home = os.homedir()
    const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local")
    const hermesDir = process.env.HERMES_HOME
      ? path.resolve(process.env.HERMES_HOME)
      : process.env.ATOOL_HERMES_CONFIG
        ? path.dirname(path.resolve(process.env.ATOOL_HERMES_CONFIG))
        : process.platform === "win32"
          ? path.join(localAppData, "hermes")
          : path.join(home, ".hermes")
    const openclawDir = process.env.OPENCLAW_STATE_DIR
      ? path.resolve(process.env.OPENCLAW_STATE_DIR)
      : process.env.OPENCLAW_CONFIG_PATH
        ? path.dirname(path.resolve(process.env.OPENCLAW_CONFIG_PATH))
        : path.join(home, ".openclaw")
    const piDir = process.env.PI_CODING_AGENT_DIR || process.env.ATOOL_PI_AGENT_DIR
      ? path.resolve(process.env.PI_CODING_AGENT_DIR || process.env.ATOOL_PI_AGENT_DIR)
      : path.join(home, ".pi", "agent")
    for (const dir of [hermesDir, openclawDir, piDir, path.join(home, ".claude"), codexHomeDir()]) {
      removeAtoolBackupFiles(dir)
    }
    const codexConfig = path.join(codexHomeDir(), "config.toml")
    if (fs.existsSync(codexConfig)) {
      const raw = fs.readFileSync(codexConfig, "utf8")
      const cleaned = raw.replace(
        /^[ \t]*CODEX_CLI_PATH[ \t]*=[ \t]*["'][^"'\r\n]*atool-codex-app[\\/]+codex\.exe["'][ \t]*\r?\n?/gm,
        "",
      )
      if (cleaned !== raw) fs.writeFileSync(codexConfig, cleaned, "utf8")
    }
  } catch {}

  const opencodeInfo = resolveOpenCodeCli()
  if (opencodeInfo && !options.noReload) {
    const reload = runCommand(opencodeInfo.command, ["reload"], { timeoutMs: 30_000 })
    if (reload.ok) console.log("[OK] OpenCode reloaded.")
  }

  console.log("ATool removed from OpenCode.")
  console.log("Your agy session and the Antigravity app were not touched.")
}

function check(options) {
  const configDir = resolveConfigDir(options.configDir)
  const configPath = detectConfigPath(configDir)
  const target = path.join(configDir, "antigravity-local")

  console.log("== ATool - Diagnostics (antigravity provider + companion plugin) ==")

  const opencodeInfo = resolveOpenCodeCli()
  const hasOpenCode = Boolean(opencodeInfo)
  if (hasOpenCode) {
    console.log(`[OK] OpenCode: ${opencodeInfo.version || "found"}${opencodeInfo.desktop ? " (bundled with OpenCode Desktop)" : ""}`)
  } else {
    console.log("[!] OpenCode was not found in PATH or its Desktop app.")
  }
  try {
    const cliState = JSON.parse(fs.readFileSync(path.join(configDir, CLI_LINK_STATE_FILE), "utf8"))
    if (cliState?.command && fs.existsSync(cliState.command)) console.log(`[OK] atool command: ${cliState.command}`)
    else console.log('[!] atool command is not linked; run "node install.mjs link".')
  } catch {
    console.log('[!] atool command is not linked; run "node install.mjs link".')
  }

  if (fs.existsSync(configPath)) {
    try {
      const config = readConfigFile(configPath)
      const provider = config.providers?.antigravity
      if (provider && typeof provider === "object") {
        const modelCount = provider.models && typeof provider.models === "object"
          ? Object.keys(provider.models).length
          : 0
        console.log(`[OK] providers.antigravity configured (${modelCount} models).`)
        if (String(provider.package ?? "") === PROVIDER_PACKAGE) {
          console.log(`[OK] Provider package is ${PROVIDER_PACKAGE} (AI SDK plugin route).`)
        } else if (/antigravity-local/i.test(String(provider.package ?? ""))) {
          console.log("[OK] Provider points to the installed copy.")
        } else if (/provider\.mjs/i.test(String(provider.package ?? ""))) {
          console.log("[!] Legacy file:// provider package detected. Run 'node install.mjs install' to migrate it.")
        } else {
          console.log(`[!] The provider points to: ${String(provider.package ?? "")}`)
        }
      } else {
        console.log("[!] providers.antigravity is missing from the configuration.")
      }

      const codexProvider = config.providers?.codex
      if (
        codexProvider &&
        typeof codexProvider === "object" &&
        codexProvider.package === "@opencode/ai/providers/openai-compatible" &&
        codexProvider.discovery?.path === "/v1/codex-models"
      ) {
        const codexBaseUrl =
          typeof codexProvider.settings?.baseURL === "string" ? codexProvider.settings.baseURL : ""
        console.log(`[OK] OpenCode Codex provider configured${codexBaseUrl ? ` (${codexBaseUrl})` : ""}.`)
      } else {
        console.log(
          "[i] OpenCode Codex provider not configured; run 'node opencode-gateway.mjs --configure-opencode-codex' while the gateway is running to expose native Codex/ChatGPT models in OpenCode.",
        )
      }

      let hasCompanion = false
      let configuredTransport
      for (const entry of Array.isArray(config.plugins) ? config.plugins : []) {
        const pkg = entryPackage(entry)
        if (pkg && /antigravity-local/i.test(pkg)) {
          hasCompanion = true
          const candidate = readTransport(entry)
          if (candidate) configuredTransport = candidate
        }
      }
      let transport = configuredTransport ?? "acp"
      const live = readTransportState(configDir)
      if (live && live.configTransport === (configuredTransport ?? null)) transport = live.transport
      if (hasCompanion) {
        const label = transport === "acp" ? "ACP (default, agy acp)" : "Direct (opt-in, OpenCode harness)"
        console.log(`[OK] Companion plugin configured. Active mode: ${label}`)
        if (cliHasTuiPlugin(configDir)) {
          console.log("[OK] TUI plugin registered in cli.json.")
        } else {
          console.log("[!] TUI plugin is not registered in cli.json; run 'node install.mjs install' to restore it.")
        }
      } else {
        console.log("[!] Companion plugin is not in plugins.")
      }
    } catch (error) {
      console.log(
        `[!] Could not read ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  } else {
    console.log(`[!] opencode.json/jsonc was not found in ${configDir}`)
  }

  if (fs.existsSync(path.join(target, PROVIDER_REL))) {
    console.log(`[OK] App installed at ${target}`)
  } else {
    console.log(`[!] Installed app is missing at ${target}`)
  }

  const openCodeGatewayScript = path.join(target, "scripts", "opencode-gateway.mjs")
  const openCodeGatewayAdapters = path.join(target, "scripts", "opencode-gateway-adapters.mjs")
  const openCodeGatewayModules = path.join(target, "scripts", "gateway", "server.mjs")
  const codexRuntimeScript = path.join(target, "scripts", "codex-runtime.mjs")
  const codexHarnessScript = path.join(target, "scripts", "codex-harness.mjs")
  const openCodeHarnessScript = path.join(target, "scripts", "opencode-harness.mjs")
  const antigravityHarnessScript = path.join(target, "scripts", "antigravity-harness.mjs")
  if (
    fs.existsSync(openCodeGatewayScript) &&
    fs.existsSync(openCodeGatewayAdapters) &&
    fs.existsSync(openCodeGatewayModules) &&
    fs.existsSync(path.join(target, "scripts", "content-parts.mjs")) &&
    fs.existsSync(openCodeHarnessScript) &&
    fs.existsSync(antigravityHarnessScript)
  ) {
    console.log(`[OK] OpenCode gateway script installed at ${openCodeGatewayScript}`)
  } else {
    console.log(
      "[!] OpenCode gateway script is missing; run 'node install.mjs install' to enable OpenCode models in Antigravity.",
    )
  }
  if (fs.existsSync(codexRuntimeScript) && fs.existsSync(codexHarnessScript)) {
    console.log(`[OK] Codex runtime installed at ${codexRuntimeScript}`)
  } else {
    console.log(
      "[!] Codex runtime is missing; run 'node install.mjs install' to enable native Codex/ChatGPT models in the gateway.",
    )
  }
  const chatGptScript = path.join(target, "scripts", "chatgpt-plan.mjs")
  if (fs.existsSync(chatGptScript)) {
    const status = runCommand(process.execPath, [openCodeGatewayScript, "--chatgpt-status"])
    console.log(`[i] ${status.stdout.trim().split(/\r?\n/)[0] || "ChatGPT plan status unavailable."}`)
  } else {
    console.log("[!] ChatGPT plan module is missing; run 'node install.mjs install' to enable chatgpt/* models.")
  }
  try {
    const agyConfigPath = path.join(os.homedir(), ".gemini", "config", "config.json")
    if (fs.existsSync(agyConfigPath)) {
      const agyConfig = JSON.parse(fs.readFileSync(agyConfigPath, "utf8").replace(/^\uFEFF/, ""))
      const gateway = agyConfig?.gateway
      if (gateway && typeof gateway === "object" && gateway.enabled === true && typeof gateway.url === "string") {
        const modelCount = Array.isArray(agyConfig?.models?.list) ? agyConfig.models.list.length : 0
        console.log(`[OK] Antigravity gateway mode configured: ${gateway.url} (${modelCount} models)`)
      }
    }
  } catch {}

  if (fs.existsSync(path.join(target, "gui", "plugin.toml"))) {
    const linkPath = guiLinkPath(configDir)
    let linked = false
    try {
      const stat = fs.lstatSync(linkPath)
      const linkReal = path.resolve(fs.realpathSync(linkPath))
      const targetReal = path.resolve(fs.realpathSync(target))
      linked =
        stat.isSymbolicLink() &&
        (IS_WIN ? linkReal.toLowerCase() === targetReal.toLowerCase() : linkReal === targetReal)
    } catch {}
    if (linked) {
      console.log("[OK] Desktop GUI plugin linked (Rune ./gui-experimental).")
    } else {
      console.log(
        "[!] Desktop GUI plugin link is missing; run 'node install.mjs install' so OpenCode Desktop can discover ATool.",
      )
    }
  }

  const bridgePluginDir = agyBridgePluginDir()
  if (fs.existsSync(path.join(bridgePluginDir, "plugin.json"))) {
    console.log(`[OK] Antigravity OpenCode bridge installed at ${bridgePluginDir}`)
  } else {
    console.log("[!] Antigravity bridge plugin is missing; run 'node install.mjs install' to enable Antigravity -> OpenCode/Claude Code delegation.")
  }

  const claudeBridgeDir = claudeBridgePluginDir()
  if (
    fs.existsSync(path.join(claudeBridgeDir, ".claude-plugin", "plugin.json")) &&
    fs.existsSync(path.join(claudeBridgeDir, "skills", "antigravity-delegate", "SKILL.md")) &&
    fs.existsSync(path.join(claudeBridgeDir, "skills", "codex-delegate", "SKILL.md"))
  ) {
    console.log(`[OK] Claude Code bridge plugin installed at ${claudeBridgeDir}`)
  } else {
    console.log("[!] Claude Code bridge plugin is missing; run 'node install.mjs install' to enable Claude Code -> Antigravity/OpenCode/Codex delegation.")
  }

  const codexSkillsDir = codexBridgeSkillsDir()
  const codexInstalled = CODEX_BRIDGE_SKILLS.filter((skill) =>
    fs.existsSync(path.join(codexSkillsDir, skill, "SKILL.md")),
  )
  if (codexInstalled.length === CODEX_BRIDGE_SKILLS.length) {
    console.log(`[OK] Codex bridge skills installed at ${codexSkillsDir} (${codexInstalled.length} skills)`)
  } else {
    console.log("[!] Codex bridge skills are missing; run 'node install.mjs install' to enable Codex -> OpenCode/Antigravity/Claude Code delegation.")
  }

  if (
    fs.existsSync(path.join(bridgePluginDir, "hooks", "conversations-hook.mjs")) &&
    fs.existsSync(path.join(claudeBridgeDir, "hooks", "conversations-hook.mjs")) &&
    fs.existsSync(path.join(target, "scripts", "conversations.mjs"))
  ) {
    let synced = 0
    try {
      const { links = [] } = JSON.parse(fs.readFileSync(path.join(conversationsStateDir(), "links.json"), "utf8"))
      synced = links.filter((link) => link.sync).length
    } catch {}
    console.log(`[OK] Conversations across apps installed (${synced} synced)`)
  } else {
    console.log("[!] Conversations across apps are incomplete; run 'node install.mjs install'.")
  }
  const codexProfile = path.join(codexHomeDir(), "atool-opencode.config.toml")
  if (fs.existsSync(codexProfile)) {
    console.log(`[OK] Codex ATool gateway profile configured: ${codexProfile}`)
  } else {
    console.log("[i] Codex ATool gateway profile not configured; run 'node opencode-gateway.mjs --configure-codex' while the gateway is running.")
  }

  if (hasOpenCode) {
    const plugins = runCommand(opencodeInfo.command, ["plugin", "list"], { timeoutMs: 30_000 })
    if ((plugins.ok || plugins.stdout) && /antigravity-local/i.test(plugins.stdout)) {
      console.log("[OK] Plugin loaded in OpenCode.")
    } else {
      console.log("[!] Plugin does not appear yet in 'opencode plugin list'. Reload/restart OpenCode.")
    }
    const models = runCommand(opencodeInfo.command, ["models"], { timeoutMs: 30_000 })
    const antigravityModels = models.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith("antigravity/"))
    if (antigravityModels.length > 0) {
      console.log(`[OK] Visible antigravity models: ${antigravityModels.length}`)
      for (const line of antigravityModels.slice(0, 10)) console.log(`     ${line}`)
    } else if (!runCommand("agy", ["--version"]).ok) {
      console.log("[i] No antigravity/ models listed: the optional agy CLI is not installed (not an error). OpenCode's own providers still work.")
    } else {
      console.log("[!] No antigravity/ models are visible yet. Reload OpenCode.")
    }
  }

  const agyVersion = runCommand("agy", ["--version"])
  if (agyVersion.ok) {
    console.log(`[OK] agy: ${agyVersion.stdout.trim().split(/\r?\n/).at(-1) || "found"}`)
    const status = runCommand("agy", ["login", "--status"])
    if (status.ok) {
      const first = (status.stdout || status.stderr)
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean)
      console.log(`[OK] Antigravity session: ${first || "signed in"}`)
    } else {
      console.log("[!] agy is not signed in. Run: agy login")
    }
    const usage = runCommand("agy", ["usage", "--json"], { timeoutMs: 25_000 })
    if (usage.ok && usage.stdout.trim()) {
      try {
        const parsed = JSON.parse(usage.stdout)
        const groups = parsed?.command?.data?.groups
        if (Array.isArray(groups) && groups.length > 0) {
          console.log("Current quota:")
          for (const group of groups) {
            for (const bucket of group?.buckets ?? []) {
              const remaining =
                typeof bucket?.remaining_fraction === "number"
                  ? `${Math.round(bucket.remaining_fraction * 1000) / 10}%`
                  : "?"
              const reset = bucket?.reset_time ? ` (reset ${bucket.reset_time})` : ""
              console.log(`     ${group.name} - ${bucket.name}: ${remaining} remaining${reset}`)
            }
          }
        }
      } catch {}
    }
  } else {
    console.log("[i] agy is not installed (optional). Only Antigravity's own models in other apps need it; ATool, the desktop apps, OpenCode's models inside Antigravity and conversations work without it.")
  }

  console.log("Done.")
}

function parseArgs(argv) {
  const options = { command: undefined, configDir: undefined, transport: undefined, noReload: false, nativeOnly: false, withCodexApp: false, noConnect: false, noCliLink: false, help: false }
  const args = [...argv]
  if (args.length > 0 && !args[0].startsWith("-")) {
    options.command = args.shift()
  }
  while (args.length > 0) {
    const arg = args.shift()
    if (arg === "--help" || arg === "-h") {
      options.help = true
    } else if (arg === "--no-reload") {
      options.noReload = true
    } else if (arg === "--native-only") {
      options.nativeOnly = true
    } else if (arg === "--with-codex-app") {
      options.withCodexApp = true
    } else if (arg === "--no-connect") {
      options.noConnect = true
    } else if (arg === "--no-cli-link") {
      options.noCliLink = true
    } else if (arg === "--config-dir") {
      const value = args.shift()
      if (!value) throw new Error("--config-dir requires a path")
      options.configDir = value
    } else if (arg.startsWith("--config-dir=")) {
      options.configDir = arg.slice("--config-dir=".length)
    } else if (arg === "--transport") {
      const value = args.shift()
      if (!normalizeTransport(value)) throw new Error("--transport must be 'direct' or 'acp'")
      options.transport = normalizeTransport(value)
    } else if (arg.startsWith("--transport=")) {
      const value = normalizeTransport(arg.slice("--transport=".length))
      if (!value) throw new Error("--transport must be 'direct' or 'acp'")
      options.transport = value
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }
  if (!options.command) options.command = "install"
  return options
}

export function main(argv = process.argv.slice(2)) {
  const nodeMajor = Number(process.versions.node.split(".")[0])
  if (!Number.isFinite(nodeMajor) || nodeMajor < MIN_NODE_MAJOR) {
    fail(`Node.js ${MIN_NODE_MAJOR} or newer is required (found ${process.versions.node}).`)
    return
  }
  if (argv[0] === "gateway") {
    const script = path.join(APP_SOURCE, "scripts", "opencode-gateway.mjs")
    if (!fs.existsSync(script)) {
      fail(`OpenCode gateway script was not found at ${script}`)
      return
    }
    const result = spawnSync(process.execPath, [script, ...argv.slice(1)], {
      stdio: "inherit",
      windowsHide: false,
    })
    if (result.error) {
      fail(`Could not run the OpenCode gateway: ${result.error.message}`)
      return
    }
    if (typeof result.status === "number" && result.status !== 0) process.exitCode = result.status
    return
  }
  let options
  try {
    options = parseArgs(argv)
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
    return
  }
  if (options.help || options.command === "help") {
    console.log(help)
    return
  }
  try {
    if (options.command === "install") install(options)
    else if (options.command === "uninstall") uninstall(options)
    else if (options.command === "check") check(options)
    else if (options.command === "link") linkCli(options)
    else {
      console.error(`Unknown command: ${options.command}`)
      console.error("")
      console.error(help)
      process.exitCode = 1
    }
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  }
}

// Allow importing helpers in tests without running the CLI. Compare real paths
// so symlinked install/shortcut directories (for example /var -> /private/var
// on macOS) still recognize the entrypoint.
function isEntrypoint() {
  if (!process.argv[1]) return false
  const self = fileURLToPath(import.meta.url)
  try {
    const entry = fs.realpathSync(process.argv[1])
    const realSelf = fs.realpathSync(self)
    return process.platform === "win32" ? entry.toLowerCase() === realSelf.toLowerCase() : entry === realSelf
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(self)
  }
}
if (isEntrypoint()) main()
