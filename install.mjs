#!/usr/bin/env node
// ATool cross-platform installer CLI (Windows, Linux, macOS).
// Usage: node install.mjs [install|uninstall|check] [options]

import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const APP_SOURCE = path.join(SCRIPT_DIR, "app")
const PROVIDER_REL = path.join("provider", "provider.mjs")
/** Provider identifier handled by this plugin's OpenCode AI SDK hooks. */
const PROVIDER_PACKAGE = "aisdk:antigravity-local"
const IS_WIN = process.platform === "win32"
const MIN_NODE_MAJOR = 18

const help = `ATool cross-platform installer

Usage:
  node install.mjs install   [--config-dir PATH] [--transport direct|acp] [--no-reload]
  node install.mjs uninstall [--config-dir PATH] [--no-reload]
  node install.mjs check     [--config-dir PATH]
  node install.mjs help

Options:
  --config-dir PATH   OpenCode config directory (default: $OPENCODE_CONFIG_DIR, $ATOOL_CONFIG_DIR, or ~/.config/opencode)
  --transport MODE    Set transport mode: direct (default) or acp; preserves an existing mode when omitted
  --no-reload         Do not run "opencode reload" after install/uninstall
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
  fs.copyFileSync(configPath, dated)
  fs.copyFileSync(configPath, `${configPath}.${label}.bak`)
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
  const opencode = runCommand("opencode", ["--version"])
  if (opencode.ok) {
    const version = opencode.stdout.trim().split(/\r?\n/).at(-1) || ""
    console.log(`[OK] OpenCode detected: ${version || "found"}`)
    if (/^v?1\./.test(version)) {
      console.log("[!] OpenCode V2 is recommended (tested on 2.6.5).")
    }
    if (!noReload) {
      const reload = runCommand("opencode", ["reload"], { timeoutMs: 30_000 })
      if (reload.ok) console.log("[OK] OpenCode reloaded.")
      else console.log("[!] Could not run 'opencode reload'; restart OpenCode.")
    }
  } else {
    console.log("[!] 'opencode' was not found in PATH.")
  }

  const agy = runCommand("agy", ["--version"])
  if (agy.ok) {
    console.log(`[OK] agy detected: ${agy.stdout.trim().split(/\r?\n/).at(-1) || "found"}`)
  } else {
    console.log("[!] 'agy' was not found in PATH; install Antigravity CLI and sign in.")
  }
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
  if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true })
  fs.cpSync(APP_SOURCE, target, { recursive: true })

  const providerPath = path.join(target, PROVIDER_REL)
  if (!fs.existsSync(providerPath)) throw new Error(`The provider was not copied to ${providerPath}`)
  console.log(`[OK] App installed at ${target}`)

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

  let existingTransport = normalizeTransport(options.transport) ?? "direct"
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

  checkOpenCodeAndAgy(options.noReload)

  console.log("")
  console.log("Done. ATool restored the 'antigravity' provider and its companion plugin.")
  console.log("  - Models:  opencode models  ->  antigravity/...")
  console.log('  - Usage:   /models  or  opencode run -m "antigravity/gemini-helium" "your prompt"')
  console.log("  - Mode:    /agy-mode  (Direct = OpenCode harness; ACP = fallback agy acp)")
  console.log("  - Quota:   /agy-usage  (RPC antigravity-local/usage)")
  console.log("  - Login:   /connect -> Antigravity -> Sign in with Google (uses the agy session)")
  console.log('  - Diagnostics: /agy-status  (or "node install.mjs check" from the repository/archive)')
}

function uninstall(options) {
  const configDir = resolveConfigDir(options.configDir)
  const configPath = detectConfigPath(configDir)
  const target = path.join(configDir, "antigravity-local")

  console.log("== ATool - Uninstall Antigravity from OpenCode ==")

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
      if (Object.keys(config.providers).length === 0) delete config.providers
    }

    writeJson(configPath, config)
    console.log("[OK] Configuration updated (backup .atool-uninstall.bak).")
  }

  if (fs.existsSync(target)) {
    fs.rmSync(target, { recursive: true, force: true })
    console.log(`[OK] Installed folder removed: ${target}`)
  }
  syncTuiCliPlugin(configDir, target, "uninstall")

  try {
    for (const entry of fs.readdirSync(configDir)) {
      if (
        entry === "antigravity-provider-sessions.json" ||
          entry === "antigravity-update-check.json" ||
          entry === "antigravity-update-state.json" ||
          entry === "antigravity-transport.json" ||
          entry === "antigravity-task-transport.json" ||
          entry === "antigravity-ui.json" ||
          /^antigravity-permission-bridge-.*\.json$/.test(entry)
      ) {
        fs.rmSync(path.join(configDir, entry), { force: true })
      }
    }
  } catch {}

  const opencode = runCommand("opencode", ["--version"])
  if ((opencode.ok || opencode.stdout.trim()) && !options.noReload) {
    const reload = runCommand("opencode", ["reload"], { timeoutMs: 30_000 })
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

  const opencodeVersion = runCommand("opencode", ["--version"])
  const hasOpenCode = opencodeVersion.ok
  if (hasOpenCode) {
    console.log(`[OK] OpenCode: ${opencodeVersion.stdout.trim().split(/\r?\n/).at(-1) || "found"}`)
  } else {
    console.log("[!] opencode is not in PATH.")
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
      let transport = configuredTransport ?? "direct"
      const live = readTransportState(configDir)
      if (live && live.configTransport === (configuredTransport ?? null)) transport = live.transport
      if (hasCompanion) {
        const label = transport === "acp" ? "ACP (agy acp, fallback)" : "Direct (OpenCode harness)"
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

  if (hasOpenCode) {
    const plugins = runCommand("opencode", ["plugin", "list"], { timeoutMs: 30_000 })
    if ((plugins.ok || plugins.stdout) && /antigravity-local/i.test(plugins.stdout)) {
      console.log("[OK] Plugin loaded in OpenCode.")
    } else {
      console.log("[!] Plugin does not appear yet in 'opencode plugin list'. Reload/restart OpenCode.")
    }
    const models = runCommand("opencode", ["models"], { timeoutMs: 30_000 })
    const antigravityModels = models.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith("antigravity/"))
    if (antigravityModels.length > 0) {
      console.log(`[OK] Visible antigravity models: ${antigravityModels.length}`)
      for (const line of antigravityModels.slice(0, 10)) console.log(`     ${line}`)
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
    console.log("[!] 'agy' was not found in PATH.")
  }

  console.log("Done.")
}

function parseArgs(argv) {
  const options = { command: undefined, configDir: undefined, transport: undefined, noReload: false, help: false }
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

// Allow importing helpers in tests without running the CLI.
const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
if (invokedDirectly) main()
