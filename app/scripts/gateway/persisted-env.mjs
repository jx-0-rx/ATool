// Persisted user environment variables (Windows registry, launchd, environment.d) and settings paths.

import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { homeDir } from "./state.mjs"

function claudeSettingsFile() {
  return process.env.ATOOL_CLAUDE_SETTINGS?.trim()
    ? path.resolve(process.env.ATOOL_CLAUDE_SETTINGS.trim())
    : path.join(homeDir(), ".claude", "settings.json")
}

function environmentDFile() {
  return path.join(homeDir(), ".config", "environment.d", "90-atool-opencode-gateway.conf")
}

function readPersistedUserEnv(name) {
  if (process.env.ATOOL_DIRECT_NO_USER_ENV === "1") return undefined
  try {
    if (process.platform === "win32") {
      const result = spawnSync("reg", ["query", "HKCU\\Environment", "/v", name], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 5000,
      })
      if (result.status !== 0) return undefined
      const line = String(result.stdout || "")
        .split(/\r?\n/)
        .find((entry) => entry.trim().startsWith(name))
      if (!line) return undefined
      const match = /(?:REG_EXPAND_SZ|REG_SZ|REG_MULTI_SZ)\s+(.*)$/.exec(line)
      return match ? match[1].trim() : ""
    }
    if (process.platform === "darwin") {
      const result = spawnSync("launchctl", ["getenv", name], { encoding: "utf8", timeout: 5000 })
      if (result.status !== 0) return undefined
      const value = String(result.stdout || "").trim()
      return value || undefined
    }
    if (process.platform === "linux") {
      const file = environmentDFile()
      if (!fs.existsSync(file)) return undefined
      const line = fs
        .readFileSync(file, "utf8")
        .split(/\r?\n/)
        .find((entry) => entry.startsWith(`${name}=`))
      if (!line) return undefined
      let value = line.slice(name.length + 1).trim()
      if (value.startsWith("'") && value.endsWith("'")) {
        value = value.slice(1, -1).replace(/'\\''/g, "'")
      } else if (value.startsWith('"') && value.endsWith('"')) {
        value = value.slice(1, -1)
      }
      return value || undefined
    }
  } catch {}
  return undefined
}

function setPersistedUserEnv(name, value) {
  if (process.env.ATOOL_DIRECT_NO_USER_ENV === "1") {
    return { ok: true, skipped: true, message: "skipped by ATOOL_DIRECT_NO_USER_ENV=1" }
  }
  try {
    if (process.platform === "win32") {
      // Keep the secret out of process command lines: PowerShell reads the name/value from its environment.
      const systemRoot = process.env.SystemRoot || process.env.windir || "C:\\Windows"
      const powershell = path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
      const shell = fs.existsSync(powershell) ? powershell : "powershell.exe"
      const ps = spawnSync(
        shell,
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "[Environment]::SetEnvironmentVariable($env:ATOOL_PERSIST_NAME, $env:ATOOL_PERSIST_VALUE, 'User')",
        ],
        {
          windowsHide: true,
          encoding: "utf8",
          timeout: 8000,
          env: { ...process.env, ATOOL_PERSIST_NAME: name, ATOOL_PERSIST_VALUE: String(value) },
        },
      )
      if (ps.status === 0) return { ok: true, message: "stored in Windows user environment (new processes)" }
      return { ok: false, message: "PowerShell SetEnvironmentVariable failed; set the variable manually" }
    }
    if (process.platform === "darwin") {
      // Keep the value out of the argv (visible in `ps`): pass it via the environment.
      const result = spawnSync("/bin/sh", ["-c", 'launchctl setenv "$ATOOL_PERSIST_NAME" "$ATOOL_PERSIST_VALUE"'], {
        windowsHide: true,
        timeout: 5000,
        env: { ...process.env, ATOOL_PERSIST_NAME: name, ATOOL_PERSIST_VALUE: String(value) },
      })
      return result.status === 0
        ? { ok: true, message: "set via launchctl for the current GUI session (re-export after reboot)" }
        : { ok: false, message: "launchctl setenv failed" }
    }
    if (process.platform === "linux") {
      if (/[\r\n]/.test(String(value))) {
        return { ok: false, message: "value contains a newline; refusing to write environment.d entry" }
      }
      const file = environmentDFile()
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      const current = fs.existsSync(file)
        ? fs.readFileSync(file, "utf8").split(/\r?\n/).filter((line) => line.trim() && !line.startsWith(`${name}=`))
        : []
      if (!current.includes("# Managed by ATool direct mode")) current.unshift("# Managed by ATool direct mode")
      const escaped = String(value).replace(/'/g, "'\\''")
      current.push(`${name}='${escaped}'`)
      fs.writeFileSync(file, `${current.join("\n")}\n`, { encoding: "utf8", mode: 0o600 })
      try {
        fs.chmodSync(file, 0o600)
      } catch {}
      return { ok: true, message: `written to ${file} (relogin for user session env)` }
    }
  } catch {}
  return { ok: false, message: "unsupported platform; set the variable manually" }
}

function removePersistedUserEnv(name) {
  if (process.env.ATOOL_DIRECT_NO_USER_ENV === "1") {
    return { ok: true, skipped: true, message: "skipped by ATOOL_DIRECT_NO_USER_ENV=1" }
  }
  try {
    if (process.platform === "win32") {
      const result = spawnSync("reg", ["delete", "HKCU\\Environment", "/v", name, "/f"], {
        windowsHide: true,
        encoding: "utf8",
        timeout: 5000,
      })
      return { ok: result.status === 0, message: result.status === 0 ? "removed from Windows user environment" : "not set" }
    }
    if (process.platform === "darwin") {
      const result = spawnSync("launchctl", ["unsetenv", name], { windowsHide: true, timeout: 5000 })
      return { ok: result.status === 0, message: "removed from launchctl session" }
    }
    if (process.platform === "linux") {
      const file = environmentDFile()
      if (fs.existsSync(file)) {
        const kept = fs
          .readFileSync(file, "utf8")
          .split(/\r?\n/)
          .filter((line) => line.trim() && !line.startsWith(`${name}=`))
        const variables = kept.filter((line) => !line.startsWith("#"))
        if (variables.length === 0) {
          fs.rmSync(file, { force: true })
        } else {
          fs.writeFileSync(file, `${kept.join("\n")}\n`, { encoding: "utf8", mode: 0o600 })
          try {
            fs.chmodSync(file, 0o600)
          } catch {}
        }
      }
      return { ok: true, message: "removed environment.d entry" }
    }
  } catch {}
  return { ok: false, message: "unsupported platform" }
}

function effectiveUserEnv(name) {
  return process.env[name] || readPersistedUserEnv(name) || ""
}

function readJsonFileSafe(file) {
  if (!fs.existsSync(file)) return { value: {}, exists: false, error: undefined }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""))
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { value: undefined, exists: true, error: "expected a JSON object" }
    }
    return { value: parsed, exists: true, error: undefined }
  } catch (error) {
    return { value: undefined, exists: true, error: error instanceof Error ? error.message : String(error) }
  }
}

export {
  claudeSettingsFile,
  environmentDFile,
  readPersistedUserEnv,
  setPersistedUserEnv,
  removePersistedUserEnv,
  effectiveUserEnv,
  readJsonFileSafe,
}
