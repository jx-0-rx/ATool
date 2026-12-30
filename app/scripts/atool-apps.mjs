// Finds the installed coding apps and their runnable binaries. Desktop builds
// often bundle a CLI that is not on PATH (OpenCode Desktop ships opencode-cli,
// Claude Desktop downloads claude.exe, the Codex Store app ships codex.exe), so
// ATool looks there before reporting an app as missing.

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { resolveSpawnTarget } from "./windows-shim.mjs"

const isWindows = process.platform === "win32"
const isMac = process.platform === "darwin"

function homeOf(env) {
  return env.USERPROFILE || env.HOME || os.homedir()
}

function isFile(file) {
  try {
    return Boolean(file) && fs.statSync(file).isFile()
  } catch {
    return false
  }
}

function isDir(dir) {
  try {
    return Boolean(dir) && fs.statSync(dir).isDirectory()
  } catch {
    return false
  }
}

// Desktop/Store app markers may be execution-alias symlinks whose target in
// WindowsApps cannot be stat'ed by a normal user; lstat is enough to detect them.
function existsPath(file) {
  try {
    return Boolean(file) && Boolean(fs.lstatSync(file))
  } catch {
    return false
  }
}

function firstFile(candidates) {
  for (const candidate of candidates) if (isFile(candidate)) return candidate
  return ""
}

function firstExisting(candidates) {
  for (const candidate of candidates) if (existsPath(candidate)) return candidate
  return ""
}

function pathDirs(env) {
  return String(env.PATH ?? env.Path ?? "")
    .split(path.delimiter)
    .filter(Boolean)
}

function findOnPath(names, env) {
  for (const dir of pathDirs(env)) {
    for (const name of names) {
      const candidate = path.join(dir, name)
      if (isFile(candidate)) return candidate
    }
  }
  return ""
}

function envPath(env, key, ...rest) {
  const value = env[key]?.trim()
  return value ? path.resolve(value, ...rest) : ""
}

// --------------------------------------------------------------- OpenCode

function openCodeBundledPath(env) {
  const home = homeOf(env)
  const localAppData = env.LOCALAPPDATA || path.join(home, "AppData", "Local")
  return firstFile(
    isWindows
      ? [path.join(localAppData, "Programs", "ai.opencode.desktop", "opencode-cli.exe")]
      : isMac
        ? [
            "/Applications/OpenCode.app/Contents/MacOS/opencode-cli",
            "/Applications/OpenCode.app/Contents/Resources/opencode-cli",
          ]
        : [],
  )
}

export function resolveOpenCodeBinary(env = process.env) {
  const home = homeOf(env)
  return firstFile([
    envPath(env, "ATOOL_OPENCODE_BIN"),
    findOnPath(isWindows ? ["opencode.exe", "opencode.cmd", "opencode.bat", "opencode"] : ["opencode"], env),
    openCodeBundledPath(env),
    ...(isWindows
      ? []
      : isMac
        ? [
            path.join(home, ".local", "bin", "opencode"),
            "/opt/homebrew/bin/opencode",
            "/usr/local/bin/opencode",
          ]
        : [path.join(home, ".local", "bin", "opencode"), "/usr/local/bin/opencode", "/opt/opencode/opencode"]),
  ])
}

export function openCodeDesktopPath(env = process.env) {
  const home = homeOf(env)
  const localAppData = env.LOCALAPPDATA || path.join(home, "AppData", "Local")
  return firstFile([
    ...(isWindows ? [path.join(localAppData, "Programs", "ai.opencode.desktop", "opencode-desktop.exe")] : []),
    "/Applications/OpenCode.app/Contents/MacOS/OpenCode",
    "/Applications/OpenCode.app/Contents/MacOS/opencode",
  ])
}

// --------------------------------------------------------------- Claude

function newestClaudeDesktopBinary(base) {
  if (!isDir(base)) return ""
  let versions = []
  try {
    versions = fs
      .readdirSync(base, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^\d+(?:\.\d+)*$/.test(entry.name))
      .map((entry) => entry.name)
  } catch {
    return ""
  }
  versions.sort((a, b) => {
    const left = a.split(".").map(Number)
    const right = b.split(".").map(Number)
    for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
      const difference = (left[index] || 0) - (right[index] || 0)
      if (difference) return difference
    }
    return 0
  })
  const binaryNames = isWindows ? ["claude.exe", "claude.cmd"] : ["claude"]
  for (const version of versions.reverse()) {
    const versionDir = path.join(base, version)
    let hashes = []
    try {
      hashes = fs
        .readdirSync(versionDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
    } catch {}
    for (const hash of hashes) {
      for (const name of binaryNames) {
        const candidate = path.join(versionDir, hash, name)
        if (isFile(candidate)) return candidate
      }
    }
  }
  return ""
}

export function resolveClaudeBinary(env = process.env) {
  const home = homeOf(env)
  const localAppData = env.LOCALAPPDATA || path.join(home, "AppData", "Local")
  const appData = env.APPDATA || path.join(home, "AppData", "Roaming")
  const configRoot = env.XDG_CONFIG_HOME || path.join(home, ".config")
  const bundledBases = isWindows
    ? [path.join(appData, "Claude", "claude-code"), path.join(localAppData, "Claude", "claude-code")]
    : isMac
      ? [path.join(home, "Library", "Application Support", "Claude", "claude-code")]
      : [path.join(configRoot, "Claude", "claude-code")]
  const bundled = bundledBases.map(newestClaudeDesktopBinary).find(Boolean) || ""
  return firstFile([
    envPath(env, "ATOOL_CLAUDE_BIN"),
    findOnPath(isWindows ? ["claude.exe", "claude.cmd", "claude.bat", "claude"] : ["claude"], env),
    ...(isWindows ? [path.join(home, ".local", "bin", "claude.exe")] : [path.join(home, ".local", "bin", "claude")]),
    bundled,
  ])
}

export function claudeDesktopPath(env = process.env) {
  const home = homeOf(env)
  const localAppData = env.LOCALAPPDATA || path.join(home, "AppData", "Local")
  const appData = env.APPDATA || path.join(home, "AppData", "Roaming")
  return firstExisting([
    ...(isWindows
      ? [
          path.join(localAppData, "Microsoft", "WindowsApps", "claude-desktop.exe"),
          path.join(localAppData, "Claude"),
          path.join(appData, "Claude"),
        ]
      : []),
    "/Applications/Claude.app/Contents/MacOS/Claude",
  ])
}

// --------------------------------------------------------------- Codex

let cachedStoreCodex

/** ATool's own launcher for the Codex app (see codex-app.mjs) is not a Codex to run. */
export const isAtoolCodexLauncher = (file) => /[\\/]atool-codex-app[\\/]codex\.exe$/i.test(String(file ?? "").trim())

function codexCliPath(env) {
  const file = envPath(env, "CODEX_CLI_PATH")
  return isAtoolCodexLauncher(file) ? "" : file
}

export function windowsStoreCodexPath(env = process.env) {
  if (!isWindows) return ""
  if (cachedStoreCodex !== undefined && env === process.env) return cachedStoreCodex
  let found = ""
  try {
    const powershell = path.join(env.SystemRoot || env.windir || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    const result = spawnSync(
      fs.existsSync(powershell) ? powershell : "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "(Get-AppxPackage -Name 'OpenAI.Codex' | Sort-Object Version -Descending | Select-Object -First 1 -ExpandProperty InstallLocation)",
      ],
      { encoding: "utf8", windowsHide: true, timeout: 10_000, env },
    )
    const location = String(result.stdout || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .at(-1)
    if (location) {
      const exe = path.join(location, "app", "resources", "codex.exe")
      if (isFile(exe)) found = exe
    }
  } catch {}
  if (env === process.env) cachedStoreCodex = found
  return found
}

export function resolveCodexBinary(env = process.env) {
  const home = homeOf(env)
  const localAppData = env.LOCALAPPDATA || path.join(home, "AppData", "Local")
  const pathMatch = firstFile([
    envPath(env, "ATOOL_CODEX_BIN"),
    codexCliPath(env),
    findOnPath(isWindows ? ["codex.exe", "codex.cmd", "codex.bat", "codex"] : ["codex"], env),
  ])
  if (pathMatch) return pathMatch
  const bundled = firstFile([
    ...(isWindows
      ? [
          path.join(localAppData, "Microsoft", "WindowsApps", "codex.exe"),
          path.join(localAppData, "Programs", "Codex", "codex.exe"),
        ]
      : isMac
        ? ["/Applications/Codex.app/Contents/Resources/codex", "/Applications/Codex.app/Contents/MacOS/codex"]
        : []),
  ])
  if (bundled) return bundled
  if (!isWindows) {
    const fallback = firstFile([path.join(home, ".local", "bin", "codex"), "/usr/local/bin/codex"])
    if (fallback) return fallback
  }
  return windowsStoreCodexPath(env)
}

export function codexDesktopPath(env = process.env) {
  const home = homeOf(env)
  const localAppData = env.LOCALAPPDATA || path.join(home, "AppData", "Local")
  return firstExisting([
    ...(isWindows
      ? [
          path.join(localAppData, "Microsoft", "WindowsApps", "OpenAI.Codex_2p2nqsd0c76g0", "chatgpt-desktop.exe"),
          path.join(localAppData, "Microsoft", "WindowsApps", "OpenAI.Codex_2p2nqsd0c76g0"),
          path.join(localAppData, "Programs", "Codex", "Codex.exe"),
        ]
      : isMac
        ? ["/Applications/Codex.app/Contents/MacOS/Codex", "/Applications/Codex.app/Contents/MacOS/ChatGPT"]
        : []),
  ])
}

// --------------------------------------------------------------- Antigravity

function antigravityBinaries(env = process.env) {
  const home = homeOf(env)
  const localAppData = env.LOCALAPPDATA || path.join(home, "AppData", "Local")
  const agyCandidates = isWindows
    ? [
        envPath(env, "AGY_BIN"),
        envPath(env, "ATOOL_ANTIGRAVITY_ACP_BIN"),
        findOnPath(["agy.exe", "agy.cmd", "agy.bat", "agy"], env),
        path.join(localAppData, "agy", "bin", "agy.exe"),
        path.join(localAppData, "Programs", "Antigravity", "bin", "agy.exe"),
        path.join(home, ".local", "bin", "agy.exe"),
      ]
    : [
        envPath(env, "AGY_BIN"),
        envPath(env, "ATOOL_ANTIGRAVITY_ACP_BIN"),
        findOnPath(["agy"], env),
        path.join(home, ".local", "bin", "agy"),
        path.join(home, "bin", "agy"),
        "/opt/homebrew/bin/agy",
        "/usr/local/bin/agy",
        "/opt/Antigravity/bin/agy",
        "/usr/bin/agy",
      ]
  const desktopCandidates = isWindows
    ? [
        path.join(localAppData, "Programs", "antigravity", "Antigravity.exe"),
        path.join(localAppData, "Programs", "Antigravity", "Antigravity.exe"),
      ]
    : isMac
      ? ["/Applications/Antigravity.app/Contents/MacOS/Antigravity"]
      : [
          path.join(home, ".local", "share", "antigravity", "antigravity"),
          "/opt/antigravity/antigravity",
        ]
  const ideCandidates = isWindows
    ? [
        path.join(localAppData, "Programs", "Antigravity IDE", "Antigravity IDE.exe"),
        path.join(localAppData, "Programs", "Antigravity IDE", "bin", "antigravity-ide.cmd"),
      ]
    : isMac
      ? ["/Applications/Antigravity IDE.app/Contents/MacOS/Antigravity IDE"]
      : [
          findOnPath(["antigravity-ide"], env),
          "/usr/share/antigravity-ide/antigravity-ide",
          "/opt/antigravity-ide/antigravity-ide",
        ]
  return {
    agy: firstFile(agyCandidates),
    desktop: firstFile(desktopCandidates),
    ide: firstFile(ideCandidates),
    desktopHelper: isWindows
      ? firstFile([path.join(localAppData, "Programs", "antigravity", "resources", "bin", "language_server.exe")])
      : "",
  }
}

export function resolveAgyBinary(env = process.env) {
  return antigravityBinaries(env).agy
}

// --------------------------------------------------------------- summary

/**
 * Returns what is installed for every app, including bundled binaries found
 * inside desktop apps. `installed` is true when any variant exists.
 */
export function discoverApps(env = process.env) {
  const home = homeOf(env)
  const opencode = resolveOpenCodeBinary(env)
  const opencodeDesktop = openCodeDesktopPath(env)
  const claude = resolveClaudeBinary(env)
  const claudeDesktop = claudeDesktopPath(env)
  const codex = resolveCodexBinary(env)
  const codexDesktop = codexDesktopPath(env)
  const antigravity = antigravityBinaries(env)

  const claudeBundled = (() => {
    const appData = env.APPDATA || path.join(home, "AppData", "Roaming")
    const localAppData = env.LOCALAPPDATA || path.join(home, "AppData", "Local")
    const configRoot = env.XDG_CONFIG_HOME || path.join(home, ".config")
    const bases = isWindows
      ? [path.join(appData, "Claude", "claude-code"), path.join(localAppData, "Claude", "claude-code")]
      : isMac
        ? [path.join(home, "Library", "Application Support", "Claude", "claude-code")]
        : [path.join(configRoot, "Claude", "claude-code")]
    return bases.map(newestClaudeDesktopBinary).find(Boolean) || ""
  })()

  const opencodeDirect = firstFile([
    envPath(env, "ATOOL_OPENCODE_BIN"),
    findOnPath(isWindows ? ["opencode.exe", "opencode.cmd", "opencode.bat", "opencode"] : ["opencode"], env),
  ])
  const opencodeBundled = openCodeBundledPath(env)
  const claudeDirect = firstFile([
    envPath(env, "ATOOL_CLAUDE_BIN"),
    findOnPath(isWindows ? ["claude.exe", "claude.cmd", "claude.bat", "claude"] : ["claude"], env),
  ])
  const codexDirect = firstFile([
    envPath(env, "ATOOL_CODEX_BIN"),
    codexCliPath(env),
    findOnPath(isWindows ? ["codex.exe", "codex.cmd", "codex.bat", "codex"] : ["codex"], env),
  ])
  const localAppData = env.LOCALAPPDATA || path.join(home, "AppData", "Local")
  const codexBundled =
    codex && !codexDirect &&
    ((isWindows &&
      (codex === path.join(localAppData, "Microsoft", "WindowsApps", "codex.exe") ||
        codex === path.join(localAppData, "Programs", "Codex", "codex.exe") ||
        codex === windowsStoreCodexPath(env))) ||
      (isMac && codex.startsWith("/Applications/Codex.app/")))
      ? codex
      : ""
  const antigravityCli = antigravity.agy
  const antigravityDesktop = antigravity.desktop || antigravity.desktopHelper
  const antigravityIde = antigravity.ide

  return {
    opencode: {
      installed: Boolean(opencode || opencodeDesktop),
      cli: opencode,
      desktop: opencodeDesktop,
      bundled: opencode && opencodeBundled && opencode === opencodeBundled && !opencodeDirect ? opencode : "",
      kind: opencodeDirect
        ? "cli"
        : opencode && opencodeBundled && opencode === opencodeBundled
          ? "desktop-bundled"
          : opencode
            ? "cli"
            : opencodeDesktop
              ? "desktop"
              : "missing",
    },
    claude: {
      installed: Boolean(claude || claudeDesktop),
      cli: claude,
      desktop: claudeDesktop,
      bundled: claudeBundled || "",
      kind: claude && claudeBundled && claude === claudeBundled && !claudeDirect ? "desktop-bundled" : claude ? "cli" : claudeDesktop ? "desktop" : "missing",
    },
    codex: {
      installed: Boolean(codex || codexDesktop),
      cli: codex,
      desktop: codexDesktop,
      bundled: codexBundled,
      kind: codexDirect
        ? "cli"
        : codexBundled
          ? "desktop-bundled"
          : codex
            ? "cli"
            : codexDesktop
              ? "desktop"
              : "missing",
    },
    antigravity: {
      installed: Boolean(antigravityCli || antigravityDesktop || antigravityIde),
      cli: antigravityCli,
      desktop: antigravityDesktop,
      ide: antigravityIde,
      desktopHelper: antigravity.desktopHelper,
      kind: antigravityCli ? "cli" : antigravityDesktop ? "desktop" : antigravityIde ? "ide" : "missing",
      // Antigravity models in other apps go through the official `agy acp` CLI.
      // The desktop/IDE apps do not ship that binary.
      modelsWithoutCli: Boolean(antigravityDesktop || antigravityIde) && !antigravityCli,
    },
  }
}

/** Runs `<binary> --version` safely; returns the first useful output line or "". */
export function probeVersion(binary, args = ["--version"], env = process.env) {
  if (!binary) return ""
  try {
    const target = resolveSpawnTarget(binary, args, { env })
    const result = spawnSync(target.command, target.args, {
      encoding: "utf8",
      timeout: 8000,
      windowsHide: true,
      env,
    })
    if (result.error || result.status !== 0) return ""
    return String(result.stdout || result.stderr || "")
      .trim()
      .split(/\r?\n/)
      .at(-1)
      .trim()
  } catch {
    return ""
  }
}
