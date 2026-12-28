#!/usr/bin/env node
// Launch the OpenAI Codex CLI with ATool's Codex profile (`atool-opencode`)
// while resolving the Codex binary from env/path/Store install. Any arguments
// are forwarded to Codex, e.g.:
//   node codex-atool.mjs
//   node codex-atool.mjs exec --json "Responde exactamente: OK"
//   node codex-atool.mjs -m opencode-go/deepseek-v4.1-flash

import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { isAtoolCodexLauncher } from "./atool-apps.mjs"
import { spawnPortable } from "./windows-shim.mjs"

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

function codexHome(env = process.env) {
  return env.CODEX_HOME?.trim()
    ? path.resolve(env.CODEX_HOME.trim())
    : path.join(env.USERPROFILE || env.HOME || os.homedir(), ".codex")
}

function codexCliPathFromConfig(env = process.env) {
  try {
    const text = fs.readFileSync(path.join(codexHome(env), "config.toml"), "utf8")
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

function resolveCodexBinary(env = process.env) {
  const override = env.ATOOL_CODEX_BIN?.trim()
  if (override && isExecutable(override)) return override
  const fromEnv = env.CODEX_CLI_PATH?.trim()
  if (fromEnv && !isAtoolCodexLauncher(fromEnv) && isExecutable(fromEnv)) return fromEnv
  const fromConfig = codexCliPathFromConfig(env)
  if (fromConfig) return fromConfig
  const names = process.platform === "win32" ? ["codex.exe", "codex.cmd", "codex.bat", "codex"] : ["codex"]
  const pathValue = env.PATH ?? env.Path ?? ""
  for (const dir of pathValue.split(path.delimiter).filter(Boolean)) {
    for (const name of names) {
      const candidate = path.join(dir, name)
      if (isExecutable(candidate)) return candidate
    }
  }
  const fromStore = windowsStoreCodexPath()
  if (fromStore) return fromStore
  return process.platform === "win32" ? "codex.cmd" : "codex"
}

const args = process.argv.slice(2)
const hasProfile = args.some(
  (arg) => arg === "-p" || arg === "--profile" || arg.startsWith("--profile="),
)
const profile = process.env.ATOOL_CODEX_PROFILE?.trim() || "atool-opencode"
const forwarded = hasProfile ? args : ["-p", profile, ...args]
const binary = resolveCodexBinary(process.env)
const child = spawnPortable(binary, forwarded, { stdio: "inherit", env: process.env, windowsHide: false })

child.on("error", (error) => {
  process.stderr.write(`codex-atool: could not start Codex (${binary}): ${error.message}\n`)
  process.exitCode = 1
})
child.on("close", (code) => {
  process.exitCode = code ?? 1
})
