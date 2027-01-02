#!/usr/bin/env node
// ATool CLI: one command to install, update, inspect and use ATool and its
// connections across OpenCode, Antigravity, Claude Code and Codex.

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { discoverApps, probeVersion } from "./atool-apps.mjs"
import { resolveSpawnTarget } from "./windows-shim.mjs"
import {
  checkForCliUpdate,
  homeDir,
  installRelease,
  listBackups,
  readPackageVersion,
  resolveConfigDir,
  resolveInstallDir,
  rollbackRelease,
} from "./atool-update.mjs"

const SCRIPT_FILE = fileURLToPath(import.meta.url)
const SCRIPTS_DIR = path.dirname(SCRIPT_FILE)
const APP_ROOT = path.resolve(SCRIPTS_DIR, "..")
const VERSION = readPackageVersion(APP_ROOT) || "0.0.0"

const help = `ATool CLI v${VERSION}

Usage:
  atool <command> [options]

Setup and maintenance:
  install [options]              Install or repair ATool (same options as install.mjs)
  update [--check] [--tag TAG] [--force] [--config-dir PATH]
                                 Download, verify and install a GitHub release (no PowerShell)
  rollback [--list]              Restore the latest backup or list backups
  uninstall [options]            Remove ATool, its plugins and the "atool" command
  link                           Create or refresh the "atool" command shortcut

Connections:
  status [--json]                Show detected apps, connections and what is optional
  doctor                         Run status and the detailed installer checks
  launch <app> [args...]         Launch opencode | antigravity | ide | claude | codex | codex-app | agy
  codex [codex args...]          Open Codex with its own official models plus OpenCode, Claude Agent and Antigravity
                                 (plain codex stays native; no config.toml or model catalog is changed)
  connect codex-app              Add Antigravity's and OpenCode's models to the Codex app's menu (Windows)
  disconnect codex-app           Leave the Codex app with its own models
  connect <app> [options]        Add every ATool gateway model to Hermes, OpenClaw or Pi (all = all three)
                                 Add --direct to use any compatible provider over HTTPS with no localhost
                                 (default opencode-go; pick another with --provider ID)
                                 Add --hybrid for direct models + gateway harness models together
                                 Add --delegate to install ATool's delegation tools (MCP)
                                 Use --mcp-roots DIRS to allow extra MCP delegation folders
  disconnect <app>               Remove ATool from those apps and restore their previous configuration
  refresh [app|all]              Re-read OpenCode models/key and update configured apps (and restart gateway)
  undelegate [app|all]           Remove ATool's delegation MCP server from the apps
  gateway [args...]              Provider, model, gateway and login commands
  gateway start|stop|status      Start, stop or inspect the background all-provider gateway (gateway-mode apps and the opt-in codex -p atool-opencode profile)
  conversations [args...]        List/read/copy/send/sync conversations across the four apps
  models [args...]               Show the models visible in each app (--json supported)
  login <agy|chatgpt>            Sign in to Antigravity CLI or connect a ChatGPT plan

Global:
  version | --version            Print the ATool version
  help | --help                  Show this help

Examples:
  atool status
  atool update --check
  atool launch claude
  atool codex
  atool connect codex-app
  atool connect all
  atool connect all --hybrid --delegate
  atool connect hermes --direct --provider opencode-go
  atool refresh all
  atool gateway start
  atool gateway --connect-antigravity
  atool gateway --visible-models
`

function fail(message) {
  console.error(`[X] ${message}`)
  return 1
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"))
  } catch {
    return undefined
  }
}

function readStatus(text) {
  try {
    return JSON.parse(text) || {}
  } catch {
    return {}
  }
}

function findInstaller() {
  const candidates = [path.join(APP_ROOT, "install.mjs"), path.resolve(SCRIPTS_DIR, "..", "..", "install.mjs")]
  return candidates.find(isFile) || ""
}

function isRepoCheckout() {
  const repo = path.resolve(SCRIPTS_DIR, "..", "..")
  return isFile(path.join(repo, "install.mjs")) && isFile(path.join(repo, "app", "package.json"))
}

function runNode(script, args, { env = process.env, capture = false } = {}) {
  const result = spawnSync(process.execPath, [script, ...args], {
    env,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    windowsHide: false,
  })
  if (result.error) throw new Error(`Could not start ${path.basename(script)}: ${result.error.message}`)
  return { code: result.status ?? 1, stdout: result.stdout || "", stderr: result.stderr || "" }
}

function runBinary(binary, args, env = process.env) {
  const target = resolveSpawnTarget(binary, args, { env })
  const result = spawnSync(target.command, target.args, { stdio: "inherit", env, windowsHide: false })
  if (result.error) throw new Error(`Could not start ${binary}: ${result.error.message}`)
  return result.status ?? 1
}

function quiet(binary, args, env = process.env) {
  if (!binary) return { ok: false, out: "" }
  try {
    const target = resolveSpawnTarget(binary, args, { env })
    const result = spawnSync(target.command, target.args, {
      encoding: "utf8",
      timeout: 8000,
      windowsHide: true,
      env,
    })
    return { ok: !result.error && result.status === 0, out: String(result.stdout || result.stderr || "").trim() }
  } catch {
    return { ok: false, out: "" }
  }
}

/** Environment that lets the gateway and wrappers find desktop-bundled CLIs. */
function envWithApps(env = process.env, apps = discoverApps(env)) {
  const next = { ...env }
  if (!next.ATOOL_OPENCODE_BIN && apps.opencode.cli) next.ATOOL_OPENCODE_BIN = apps.opencode.cli
  if (!next.ATOOL_CLAUDE_BIN && apps.claude.cli) next.ATOOL_CLAUDE_BIN = apps.claude.cli
  if (!next.ATOOL_CODEX_BIN && apps.codex.cli) next.ATOOL_CODEX_BIN = apps.codex.cli
  if (!next.AGY_BIN && apps.antigravity.cli) next.AGY_BIN = apps.antigravity.cli
  return next
}

function gatewayScript() {
  return path.join(SCRIPTS_DIR, "opencode-gateway.mjs")
}

function conversationsScript() {
  return path.join(SCRIPTS_DIR, "conversations.mjs")
}

function codexAppScript() {
  return path.join(SCRIPTS_DIR, "codex-app.mjs")
}

function codexBridgeScript() {
  return path.join(SCRIPTS_DIR, "atool-codex.mjs")
}

function runGateway(args, env = process.env) {
  return runNode(gatewayScript(), args, { env: envWithApps(env) })
}

function formatVersionLine(label, installed, version) {
  const padded = label.padEnd(22) + (label.length >= 22 ? " " : "")
  return `${installed ? "[OK]" : "[--]"} ${padded}${installed ? version || "detected" : "not found"}`
}

export function buildStatus({ env = process.env, configDir: configDirOption } = {}) {
  const configDir = resolveConfigDir(env, configDirOption)
  const installDir = resolveInstallDir(configDir)
  const installedVersion = readPackageVersion(installDir)
  const home = homeDir(env)
  const apps = discoverApps(env)
  const versions = {
    opencode: probeVersion(apps.opencode.cli, ["--version"], env),
    claude: probeVersion(apps.claude.cli, ["--version"], env),
    codex: probeVersion(apps.codex.cli, ["--version"], env),
    agy: probeVersion(apps.antigravity.cli, ["--version"], env),
  }
  const logins = {
    agy: apps.antigravity.cli ? quiet(apps.antigravity.cli, ["login", "--status"], env).ok : false,
    codex: apps.codex.cli ? quiet(apps.codex.cli, ["login", "status"], env).ok : false,
  }
  const codexHome = env.CODEX_HOME?.trim() || path.join(home, ".codex")
  const bridges = {
    antigravity: isFile(path.join(home, ".gemini", "config", "plugins", "atool-opencode-bridge", "plugin.json")),
    claude: isFile(path.join(home, ".claude", "skills", "atool-bridge", ".claude-plugin", "plugin.json")),
    codex: isFile(path.join(codexHome, "skills", "opencode-delegate", "SKILL.md")),
  }
  const conversationsDir = env.ATOOL_CONVERSATIONS_DIR?.trim()
    ? path.resolve(env.ATOOL_CONVERSATIONS_DIR.trim())
    : path.join(home, ".config", "opencode", "atool-conversations")
  const links = readJson(path.join(conversationsDir, "links.json"))
  const linksList = Array.isArray(links?.links) ? links.links : []
  const conversations = {
    links: linksList.length,
    synced: linksList.filter((link) => link?.sync === true).length,
    syncAll: Boolean(links?.syncAll),
  }
  const gatewayStateFile = env.ATOOL_OPENCODE_GATEWAY_STATE?.trim()
    ? path.resolve(env.ATOOL_OPENCODE_GATEWAY_STATE.trim())
    : path.join(home, ".config", "opencode", "atool-opencode-gateway.json")
  const gatewayState = readJson(gatewayStateFile) || {}
  const antigravityConfigFile = env.ATOOL_ANTIGRAVITY_CONFIG?.trim()
    ? path.resolve(env.ATOOL_ANTIGRAVITY_CONFIG.trim())
    : path.join(home, ".gemini", "config", "config.json")
  const antigravityConfig = readJson(antigravityConfigFile) || {}
  const codexApp = isFile(codexAppScript()) && apps.codex.desktop ? readStatus(quiet(process.execPath, [codexAppScript(), "--status"], env).out) : {}
  const cliLink = readJson(path.join(configDir, "antigravity-cli.json"))
  const transportState = readJson(path.join(configDir, "antigravity-transport.json"))
  const openCodeConfig = readJson(path.join(configDir, "opencode.json")) || {}
  const pluginEntry = (Array.isArray(openCodeConfig.plugins) ? openCodeConfig.plugins : []).find((entry) => {
    const pkg = typeof entry === "string" ? entry : entry?.package
    return typeof pkg === "string" && /antigravity-local/.test(pkg)
  })
  const pluginTransport =
    pluginEntry && typeof pluginEntry === "object" ? pluginEntry.options?.transport : undefined
  const transport =
    transportState?.transport === "direct" || transportState?.transport === "acp"
      ? transportState.transport
      : pluginTransport === "direct" || pluginTransport === "acp"
        ? pluginTransport
        : "acp"

  const connectorStatus = (stateKey) => {
    const info = gatewayState[stateKey] && typeof gatewayState[stateKey] === "object" ? gatewayState[stateKey] : null
    const files = info
      ? Array.isArray(info.files) && info.files.length > 0
        ? info.files.map(String)
        : info.file
          ? [String(info.file)]
          : []
      : []
    const file = info?.file || files[0] || ""
    const mode = !info ? "none" : info.hybrid ? "hybrid" : info.direct ? "direct" : "gateway"
    const harnesses = info?.harnesses && typeof info.harnesses === "object" && !Array.isArray(info.harnesses) ? info.harnesses : {}
    const harnessEntries = Object.entries(harnesses).filter(([, value]) => value && typeof value === "object")
    const harnessOwners = [
      ...new Set(harnessEntries.map(([, value]) => String(value.owner || "")).filter(Boolean)),
    ]
    const delegatedModels = harnessEntries
      .filter(([, value]) => value.owner !== "host" || value.toolsPreserved === false)
      .map(([modelId]) => modelId)
    return {
      configured: Boolean(info),
      configPresent: Boolean(file && isFile(file)),
      mode,
      direct: Boolean(info?.direct),
      hybrid: Boolean(info?.hybrid),
      delegated: Boolean(info?.delegated),
      gatewayModels: Array.isArray(info?.gateway?.models) ? info.gateway.models.length : 0,
      provider: typeof info?.provider === "string" ? info.provider : "",
      apiKeyEnv: typeof info?.apiKeyEnv === "string" ? info.apiKeyEnv : "",
      files,
      file,
      model: info?.model || "",
      models: Array.isArray(info?.models) ? info.models.length : 0,
      harnesses,
      harnessOwners,
      delegatedModels,
    }
  }
  const connectors = {
    hermes: connectorStatus("hermesProvider"),
    openclaw: connectorStatus("openclawProvider"),
    pi: connectorStatus("piProvider"),
  }

  const antigravityModelOnly = env.ATOOL_ANTIGRAVITY_MODEL_ONLY === "1"
  const harness = {
    antigravityInOpenCode:
      transport === "direct"
        ? { owner: "host", mode: "direct-native", promptPreserved: true, toolsPreserved: true, permissions: "host" }
        : { owner: "antigravity", mode: "delegated-harness", promptPreserved: false, toolsPreserved: false, permissions: "provider-mode" },
    antigravityInGateway: antigravityModelOnly
      ? { owner: "host", mode: "model-only-bridge", promptPreserved: true, toolsPreserved: true, permissions: "host" }
      : { owner: "antigravity", mode: "delegated-harness", promptPreserved: false, toolsPreserved: false, permissions: "provider-mode" },
    gatewayModels: { owner: "host", mode: "gateway-proxy", promptPreserved: true, toolsPreserved: true, permissions: "host" },
  }

  const capabilities = {
    antigravityModelsInOtherApps: Boolean(apps.antigravity.cli),
    antigravityDesktopPanel: Boolean(apps.antigravity.desktop || apps.antigravity.ide) && bridges.antigravity,
    antigravityDesktopUsesOpenCodeModels: Boolean(apps.antigravity.desktop || apps.antigravity.ide) && Boolean(apps.opencode.installed),
    opencodeProvider: Boolean(installedVersion) && Boolean(apps.opencode.installed),
    conversations: true,
  }

  return {
    cli: {
      version: VERSION,
      script: SCRIPT_FILE,
      installer: findInstaller(),
      configDir,
      installDir,
      installedVersion: installedVersion || "",
      installed: Boolean(installedVersion),
      command: cliLink?.command || "",
      commandExists: Boolean(cliLink?.command && isFile(cliLink.command)),
      node: process.versions.node,
      platform: process.platform,
      mode: isRepoCheckout() ? "repository" : "installed",
    },
    apps: {
      ...apps,
      versions,
      logins,
    },
    bridges,
    codexApp: { connected: Boolean(codexApp.connected) },
    conversations,
    transport,
    gateway: {
      configured: Boolean(gatewayState.token || gatewayState.mode) || Boolean(antigravityConfig?.gateway?.enabled),
      mode: gatewayState.mode || "",
      antigravityGateway: Boolean(antigravityConfig?.gateway?.enabled),
      antigravityModels: Array.isArray(antigravityConfig?.models?.list) ? antigravityConfig.models.list.length : 0,
      antigravityModelOnly,
    },
    harness,
    connectors,
    capabilities,
  }
}

function describeKind(kind) {
  return (
    {
      "desktop-bundled": "bundled with desktop app",
      cli: "CLI",
      desktop: "desktop app",
      ide: "IDE",
      missing: "not found",
    }[kind] || kind
  )
}

function printStatus(status) {
  const { cli, apps, bridges, conversations, gateway, connectors, capabilities } = status
  const mark = (value) => (value ? "[OK]" : "[--]")
  console.log(`ATool v${cli.version}${cli.installed ? ` (installed: v${cli.installedVersion} at ${cli.installDir})` : " (not installed)"}`)
  console.log(`Config: ${cli.configDir}`)
  console.log(`Node: v${cli.node} on ${cli.platform} · mode: ${cli.mode}`)
  console.log(`${mark(cli.commandExists)} atool command: ${cli.command || "not linked (run: atool link)"}`)
  console.log("")
  console.log("Apps:")
  const opencodeDetail = apps.versions.opencode || (apps.opencode.installed ? describeKind(apps.opencode.kind) : "")
  console.log(`  ${formatVersionLine("OpenCode", apps.opencode.installed, opencodeDetail)}`)
  if (apps.opencode.desktop) console.log(`         OpenCode Desktop: detected`)
  console.log(`  ${formatVersionLine("Claude Code", apps.claude.installed, apps.versions.claude || describeKind(apps.claude.kind))}`)
  if (apps.claude.desktop) console.log(`         Claude Desktop: detected`)
  console.log(`  ${formatVersionLine("Codex", apps.codex.installed, `${apps.versions.codex || describeKind(apps.codex.kind)}${apps.logins.codex ? " (signed in)" : ""}`.trim())}`)
  if (apps.codex.desktop) console.log(`         Codex App: detected${status.codexApp.connected ? ", with ATool's models in its menu" : cli.platform === "win32" ? " (add Antigravity's and OpenCode's models: atool connect codex-app)" : ""}`)
  console.log(`  ${formatVersionLine("Antigravity CLI (agy, optional)", Boolean(apps.antigravity.cli), `${apps.versions.agy || "detected"}${apps.logins.agy ? " (signed in)" : ""}`.trim())}`)
  console.log(`  ${formatVersionLine("Antigravity 2.0", Boolean(apps.antigravity.desktop), "detected")}`)
  console.log(`  ${formatVersionLine("Antigravity IDE", Boolean(apps.antigravity.ide), "detected")}`)
  console.log("")
  console.log("Connections:")
  console.log(`  ${mark(cli.installed)} ATool installed${cli.installed ? ` (v${cli.installedVersion})` : ""}; transport: ${status.transport}`)
  console.log(`  ${mark(status.gateway.configured)} Gateway config${status.gateway.configured ? ` (mode: ${status.gateway.mode || "yours"}${status.gateway.antigravityModels ? `, ${status.gateway.antigravityModels} models for Antigravity` : ""})` : " (not configured; use: atool gateway --help)"}`)
  const connectorRows = connectors
    ? [
        ["Hermes", connectors.hermes],
        ["OpenClaw", connectors.openclaw],
        ["Pi", connectors.pi],
      ]
    : []
  const connectedAgents = connectorRows.filter(([, info]) => info.configured).map(([name]) => name)
  console.log(
    `  ${mark(connectedAgents.length === connectorRows.length && connectorRows.length > 0)} Agent apps: ${
      connectorRows
        .map(([name, info]) => {
          if (!info.configured) return `${name} no`
          const mode = info.hybrid
            ? `hybrid, ${info.models} direct + ${info.gatewayModels} gateway`
            : info.direct
              ? `direct, ${info.models} models`
              : `gateway, ${info.models} models`
          const harnessNote = info.harnessOwners?.length
            ? ` [harness: ${info.harnessOwners.join(", ")}${info.delegatedModels?.length ? " (delegated tools)" : " (host tools preserved)"}]`
            : ""
          return `${name} yes (${mode}${info.delegated ? " + delegation" : ""}${info.configPresent === false ? ", config missing" : ""})${harnessNote}`
        })
        .join(" · ")
    }${connectedAgents.length === 0 ? " (use: atool connect hermes|openclaw|pi|all)" : ""}`,
  )
  const harness = status.harness
  if (harness) {
    const ownerLabel = (info) => (info.owner === "host" ? "host tools preserved" : `${info.owner} (delegated tools)`)
    console.log(
      `  Harness ownership: Antigravity in OpenCode -> ${ownerLabel(harness.antigravityInOpenCode)} · gateway antigravity/* -> ${ownerLabel(harness.antigravityInGateway)} · other gateway models -> ${ownerLabel(harness.gatewayModels)}`,
    )
  }
  console.log(`  ${mark(bridges.antigravity && bridges.claude && bridges.codex)} Bridge plugins: Antigravity ${bridges.antigravity ? "yes" : "no"} · Claude Code ${bridges.claude ? "yes" : "no"} · Codex ${bridges.codex ? "yes" : "no"}`)
  console.log(`  ${mark(conversations.links > 0)} Conversations: ${conversations.links} linked, ${conversations.synced} syncing${conversations.syncAll ? " (Sync all ON)" : ""}`)
  console.log("")
  console.log("What works:")
  if (capabilities.antigravityModelsInOtherApps) console.log("  [OK] Antigravity models in OpenCode, Claude Code and Codex (agy CLI detected)")
  else if (apps.antigravity.desktop || apps.antigravity.ide) {
    console.log("  [OK] Antigravity 2.0/IDE: panel, conversations and OpenCode models inside Antigravity")
    console.log("  [--] Antigravity models inside OpenCode/Claude/Codex need the official Antigravity CLI (agy acp)")
  } else console.log("  [--] Antigravity not detected (install Antigravity 2.0, IDE or the agy CLI)")
  if (apps.claude.installed) console.log(`  [OK] Claude Code models${apps.claude.cli && apps.claude.bundled && apps.claude.cli === apps.claude.bundled ? " (from Claude Desktop bundle)" : ""}`)
  if (apps.codex.installed) console.log("  [OK] Codex models (from CLI or the Codex App)")
  if (apps.opencode.installed) console.log("  [OK] OpenCode models and provider")
  console.log("  [OK] Conversations across OpenCode, Claude Code, Codex and Antigravity")
  if (!cli.installed) console.log("\nNext: run `atool install` to install ATool, then `atool status` again.")
  else if (!apps.opencode.installed && !apps.claude.installed && !apps.codex.installed && !apps.antigravity.installed) {
    console.log("\nNo supported app was detected yet. Install OpenCode, Antigravity, Claude Code or Codex and run `atool status`.")
  }
}

function status(options, rest) {
  const { flags, configDir } = parseForwarded(rest, ["--config-dir"])
  const json = flags.includes("--json")
  const statusData = buildStatus({ env: process.env, configDir })
  if (json) console.log(JSON.stringify(statusData, null, 2))
  else printStatus(statusData)
  return 0
}

function parseForwarded(args, valueFlags = ["--config-dir", "--tag"]) {
  const flags = []
  const positional = []
  let configDir
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (valueFlags.includes(arg)) {
      const value = args[index + 1]
      if (!value || value.startsWith("--")) throw new Error(`${arg} requires a value`)
      if (arg === "--config-dir") configDir = value
      else flags.push(arg, value)
      index += 1
    } else if (valueFlags.some((flag) => arg.startsWith(`${flag}=`))) {
      const [name, ...value] = arg.split("=")
      if (name === "--config-dir") configDir = value.join("=")
      else flags.push(arg)
    } else if (arg.startsWith("-")) {
      flags.push(arg)
    } else {
      positional.push(arg)
    }
  }
  return { flags, positional, configDir }
}

async function commandInstall(args) {
  if (isRepoCheckout()) {
    const installer = findInstaller()
    return runNode(installer, ["install", ...args]).code
  }
  // Installed CLI without a local source tree: reinstall from the latest release.
  const { flags, configDir } = parseForwarded(args, ["--config-dir", "--transport"])
  const result = await installRelease({
    env: process.env,
    configDir,
    force: true,
    installArgs: flags,
    log: (line) => console.log(line),
  })
  console.log(result.installed ? `ATool v${result.version} installed.` : "ATool is already up to date.")
  return 0
}

async function commandUpdate(args) {
  const options = parseForwarded(args, ["--config-dir", "--tag"])
  const check = options.flags.includes("--check")
  const force = options.flags.includes("--force")
  const json = options.flags.includes("--json")
  const tagIndex = options.flags.findIndex((flag) => flag === "--tag" || flag.startsWith("--tag="))
  let tag = ""
  if (tagIndex >= 0) tag = options.flags[tagIndex].includes("=") ? options.flags[tagIndex].split("=").slice(1).join("=") : options.flags[tagIndex + 1]
  if (check) {
    const info = await checkForCliUpdate({ env: process.env, configDir: options.configDir, tag, cliVersion: VERSION })
    if (json) console.log(JSON.stringify(info, null, 2))
    else if (info.updateAvailable) {
      console.log(`ATool CLI: installed v${info.currentVersion}, latest v${info.latestVersion}.`)
      console.log(`Update available (${info.tag}). Run: atool update`)
    } else {
      console.log(`ATool CLI is up to date (v${info.currentVersion}; latest v${info.latestVersion}).`)
    }
    return 0
  }
  const result = await installRelease({
    env: process.env,
    configDir: options.configDir,
    tag,
    force,
    log: (line) => console.log(line),
  })
  if (!result.installed) {
    console.log(`ATool is already up to date (v${result.version}). Use --force to reinstall or --tag TAG for another version.`)
    return 0
  }
  console.log(`ATool updated to v${result.version}${result.backup ? ` (backup: ${result.backup})` : ""}.`)
  console.log("Restart OpenCode or run `opencode reload` to load the new version.")
  return 0
}

function commandRollback(args) {
  const { configDir } = parseForwarded(args, ["--config-dir"])
  const dir = resolveConfigDir(process.env, configDir)
  if (args.includes("--list")) {
    const backups = listBackups(dir, process.env)
    if (backups.length === 0) {
      console.log("No ATool backups are available.")
      return 0
    }
    for (const backup of backups) {
      console.log(`v${backup.version}  ${new Date(backup.mtime).toISOString()}  ${backup.dir}`)
    }
    return 0
  }
  const result = rollbackRelease({ env: process.env, configDir, log: (line) => console.log(line) })
  if (!result.rolledBack) {
    console.log("Nothing was rolled back.")
    return 1
  }
  return 0
}

function commandUninstall(args) {
  const installer = findInstaller()
  if (!installer) return fail("ATool's installer was not found. Run `atool update` first or uninstall from the repository.")
  return runNode(installer, ["uninstall", ...args]).code
}

function commandLink(args) {
  const installer = findInstaller()
  if (!installer) return fail("ATool's installer was not found. Run `atool update` first.")
  return runNode(installer, ["link", ...args]).code
}

/** Direct mode reads agy's saved session itself, so it can fail on a computer where ACP works. */
async function printDirectCheck() {
  const { checkDirectCredential } = await import("../provider/antigravity-catalog.mjs")
  const result = await checkDirectCredential()
  console.log("")
  console.log("Antigravity Direct mode:")
  if (!result.ok) console.log(`  [X] ${result.error}`)
  else if (result.authMethod && result.authMethod !== "consumer") {
    console.log(`  [!] Session found in ${result.source}, but it uses '${result.authMethod}' sign-in. Direct mode is made for personal accounts; use ACP mode.`)
  } else console.log(`  [OK] Session found in ${result.source}`)
}

async function commandDoctor(args) {
  const statusCode = status({}, [...args])
  if (!args.includes("--json") && discoverApps(process.env).antigravity.cli) await printDirectCheck()
  const installer = findInstaller()
  if (!installer) return statusCode
  console.log("")
  console.log("== Detailed installer checks ==")
  const { configDir } = parseForwarded(args, ["--config-dir"])
  const code = runNode(installer, ["check", ...(configDir ? ["--config-dir", configDir] : [])]).code
  return code || statusCode
}

function commandLaunch(args) {
  const app = String(args[0] || "").toLowerCase()
  let rest = args.slice(1)
  if (rest[0] === "--") rest = rest.slice(1)
  if (!app) return fail("Usage: atool launch <opencode|antigravity|ide|claude|codex|codex-app|agy> [args...]")
  const env = envWithApps(process.env)
  const apps = discoverApps(process.env)
  if (app === "opencode") {
    if (!apps.opencode.cli && apps.opencode.desktop) return runBinary(apps.opencode.desktop, rest, env)
    if (!apps.opencode.cli) return fail("OpenCode was not found. Install OpenCode or OpenCode Desktop.")
    return runBinary(apps.opencode.cli, rest, env)
  }
  if (app === "antigravity" || app === "antigravity-2.0" || app === "2.0") {
    if (!apps.antigravity.desktop) {
      return fail("Antigravity 2.0 was not found. Install Antigravity 2.0 or use `atool launch agy` with the Antigravity CLI.")
    }
    return runBinary(apps.antigravity.desktop, rest, env)
  }
  if (app === "antigravity-ide" || app === "ide") {
    if (!apps.antigravity.ide) return fail("Antigravity IDE was not found.")
    return runBinary(apps.antigravity.ide, rest, env)
  }
  if (app === "claude") {
    if (!apps.claude.cli && !apps.claude.desktop) return fail("Claude Code was not found. Install Claude Code or Claude Desktop.")
    return runGateway(["--launch-claude", "--", ...rest], env).code
  }
  if (app === "codex") {
    if (!apps.codex.cli && !apps.codex.desktop) return fail("Codex was not found. Install Codex CLI or the Codex App.")
    return runGateway(["--launch-codex", "--", ...rest], env).code
  }
  if (app === "codex-app") return runNode(codexAppScript(), ["--open"]).code
  if (app === "agy") {
    if (!apps.antigravity.cli) {
      return fail("The Antigravity CLI (agy) was not found. Antigravity 2.0/IDE can still use the panel and OpenCode models; Antigravity models in other apps need agy.")
    }
    return runGateway(["--direct-antigravity", "--launch-agy", "--", ...rest], env).code
  }
  return fail(`Unknown app "${app}". Use opencode, antigravity, ide, claude, codex, codex-app or agy.`)
}

const AGENT_CONNECT_TARGETS = ["hermes", "openclaw", "pi"]
const AGENT_CONNECT_ALIASES = { agents: AGENT_CONNECT_TARGETS, all: AGENT_CONNECT_TARGETS }

function commandConnect(command, args) {
  const target = String(args[0] || "").toLowerCase()
  if (target === "codex-app") return runNode(codexAppScript(), [`--${command}`]).code
  const expanded =
    AGENT_CONNECT_ALIASES[target] ||
    target
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
  if (expanded.length > 0 && expanded.every((app) => AGENT_CONNECT_TARGETS.includes(app))) {
    const rest = args.slice(1)
    const direct = rest.includes("--direct")
    const hybrid = rest.includes("--hybrid")
    if (direct && hybrid) return fail("Use --direct or --hybrid, not both in one command.")
    const noStart = rest.includes("--no-start") || rest.includes("--no-serve")
    const forwarded = rest.filter(
      (arg) => arg !== "--no-start" && arg !== "--no-serve" && arg !== "--direct" && arg !== "--hybrid",
    )
    const env = envWithApps(process.env)
    if (command === "disconnect") {
      let code = 0
      for (const app of expanded) {
        const result = runGateway([`--remove-${app}`, ...forwarded], env)
        if (result.code && !code) code = result.code
      }
      return code
    }
    for (const app of expanded) {
      const flag = hybrid ? "--hybrid" : direct ? "--direct" : "--configure"
      const result = runGateway([`${flag}-${app}`, ...forwarded], env)
      if (result.code) return result.code
    }
    if (direct) return 0
    if (noStart) {
      console.log("Gateway not started (--no-start). Start it with: atool gateway start")
      return 0
    }
    return runGateway(["--serve-background"], env).code
  }
  return fail(`Usage: atool ${command} <hermes|openclaw|pi|all|codex-app>`)
}

function commandRefresh(args) {
  const forwarded = Array.isArray(args) && String(args[0] || "").startsWith("-") ? args : args.slice(1)
  const raw = String(args[0] && !String(args[0]).startsWith("-") ? args[0] : "all").toLowerCase()
  const expanded = AGENT_CONNECT_ALIASES[raw] || raw.split(",").map((item) => item.trim()).filter(Boolean)
  if (expanded.length === 0 || !expanded.every((app) => AGENT_CONNECT_TARGETS.includes(app))) {
    return fail("Usage: atool refresh [hermes|openclaw|pi|all]")
  }
  const env = envWithApps(process.env)
  for (const app of expanded) {
    const result = runGateway([`--refresh-${app}`, ...forwarded], env)
    if (result.code) return result.code
  }
  const stateFile = env.ATOOL_OPENCODE_GATEWAY_STATE?.trim()
    ? path.resolve(env.ATOOL_OPENCODE_GATEWAY_STATE.trim())
    : path.join(env.HOME || env.USERPROFILE || os.homedir(), ".config", "opencode", "atool-opencode-gateway.json")
  const state = readJson(stateFile) || {}
  const usesGateway = expanded.some((app) => {
    const key = { hermes: "hermesProvider", openclaw: "openclawProvider", pi: "piProvider" }[app]
    const info = state[key]
    return Boolean(info && (!info.direct || info.hybrid))
  })
  if (usesGateway) {
    const status = runNode(gatewayScript(), ["--background-status"], { env, capture: true })
    if (status.code === 0) {
      if (!/background pid \d+/.test(status.stdout)) {
        console.log("Gateway is running outside ATool background mode; restart it to load refreshed models.")
      } else {
        const stopped = runGateway(["--stop-background"], env)
        if (stopped.code) return stopped.code
        const started = runGateway(["--serve-background"], env)
        if (started.code) return started.code
        console.log("Background gateway restarted to load the refreshed models.")
      }
    }
  }
  return 0
}

function commandUndelegate(args) {
  const raw = String(args[0] && !String(args[0]).startsWith("-") ? args[0] : "all").toLowerCase()
  const expanded = AGENT_CONNECT_ALIASES[raw] || raw.split(",").map((item) => item.trim()).filter(Boolean)
  if (expanded.length === 0 || !expanded.every((app) => AGENT_CONNECT_TARGETS.includes(app))) {
    return fail("Usage: atool undelegate [hermes|openclaw|pi|all]")
  }
  const env = envWithApps(process.env)
  let code = 0
  for (const app of expanded) {
    const result = runGateway([`--undelegate-${app}`], env)
    if (result.code && !code) code = result.code
  }
  return code
}

function commandLogin(args) {
  const target = String(args[0] || "").toLowerCase()
  const env = envWithApps(process.env)
  if (target === "agy") {
    const apps = discoverApps(process.env)
    if (!apps.antigravity.cli) return fail("The Antigravity CLI (agy) was not found. Install it first.")
    return runBinary(apps.antigravity.cli, ["login", ...args.slice(1)], env)
  }
  if (target === "chatgpt") return runGateway(["--chatgpt-login", ...args.slice(1)], env).code
  return fail("Usage: atool login <agy|chatgpt>")
}

export async function main(argv = process.argv.slice(2)) {
  const args = [...argv]
  const command = (args.shift() || "help").toLowerCase()
  try {
    if (command === "help" || command === "--help" || command === "-h") {
      console.log(help)
      return 0
    }
    if (command === "version" || command === "--version" || command === "-v") {
      console.log(`ATool CLI v${VERSION}`)
      return 0
    }
    // These act at once, so asking for help must never run them. The others show their own.
    const acts = ["install", "update", "upgrade", "rollback", "uninstall", "remove", "link", "status", "info", "doctor", "check", "login", "connect", "disconnect", "refresh", "undelegate"]
    const asked = acts.includes(command) ? args : command === "launch" || command === "run" ? args.slice(0, 1) : []
    if (asked.includes("--help") || asked.includes("-h")) {
      console.log(help)
      return 0
    }
    if (command === "install") return await commandInstall(args)
    if (command === "update" || command === "upgrade") return await commandUpdate(args)
    if (command === "rollback") return commandRollback(args)
    if (command === "uninstall" || command === "remove") return commandUninstall(args)
    if (command === "link") return commandLink(args)
    if (command === "status" || command === "info") return status({}, args)
    if (command === "doctor" || command === "check") return commandDoctor(args)
    if (command === "launch" || command === "run") return commandLaunch(args)
    if (command === "codex") {
      const script = codexBridgeScript()
      if (!isFile(script)) return fail("ATool's Codex session bridge was not found. Reinstall ATool with `atool update`.")
      return runNode(script, args, { env: envWithApps(process.env) }).code
    }
    if (command === "connect" || command === "disconnect") return commandConnect(command, args)
    if (command === "refresh") return commandRefresh(args)
    if (command === "undelegate") return commandUndelegate(args)
    if (command === "gateway") {
      const sub = String(args[0] || "").toLowerCase()
      if (sub === "start") return runGateway(["--serve-background", ...args.slice(1)]).code
      if (sub === "stop") return runGateway(["--stop-background", ...args.slice(1)]).code
      if (sub === "status") return runGateway(["--background-status", ...args.slice(1)]).code
      return runGateway(args).code
    }
    if (command === "conversations" || command === "conv") return runNode(conversationsScript(), args, { env: envWithApps(process.env) }).code
    if (command === "models") return runGateway(["--visible-models", ...args]).code
    if (command === "login") return commandLogin(args)
    if (command === "gateway-start") return runGateway(args).code
    console.error(`Unknown command: ${command}\n`)
    console.log(help)
    return 1
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error))
  }
}

function isEntrypoint() {
  if (!process.argv[1]) return false
  try {
    const entry = fs.realpathSync(process.argv[1])
    const self = fs.realpathSync(SCRIPT_FILE)
    return process.platform === "win32" ? entry.toLowerCase() === self.toLowerCase() : entry === self
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(SCRIPT_FILE)
  }
}
if (isEntrypoint()) {
  main().then((code) => {
    if (typeof code === "number" && code !== 0) process.exitCode = code
  })
}
