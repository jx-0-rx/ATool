// Safe launching of Windows command shims (.cmd / .bat) without a shell.
//
// CreateProcess cannot run batch files directly, and Node's `shell: true` /
// `cmd.exe /c` expand %VAR% and treat quotes and metacharacters differently,
// so arguments controlled by a model or the environment must never pass
// through cmd.exe. Instead, resolve the shim to the real .exe or Node script
// it starts (the layout npm uses for global packages and the wrappers tests
// create) and spawn that directly.

import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

const WINDOWS = process.platform === "win32"

function isFile(file) {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

function pathDirs(env) {
  const value = env?.PATH ?? env?.Path ?? (WINDOWS ? "" : process.env.PATH ?? "")
  return String(value || "").split(path.delimiter).filter(Boolean)
}

function locateOnPath(command, env, cwd) {
  if (!WINDOWS) return command
  if (path.isAbsolute(command) || command.includes("/") || command.includes("\\")) {
    if (!path.isAbsolute(command) && cwd) return path.resolve(cwd, command)
    return command
  }
  const extensions = path.extname(command) ? [""] : [".exe", ".com", ".cmd", ".bat", ""]
  for (const dir of pathDirs(env)) {
    for (const extension of extensions) {
      const candidate = path.join(dir, command + extension)
      if (isFile(candidate)) return candidate
    }
  }
  return command
}

/** Inside OpenCode this process is opencode.exe, which would open OpenCode instead of the script. */
function nodeBinary(env) {
  if (/^node(?:\.exe)?$/i.test(path.basename(process.execPath))) return process.execPath
  const programs = env?.ProgramFiles || process.env.ProgramFiles
  const found = [...pathDirs(env), ...pathDirs(process.env), ...(programs ? [path.join(programs, "nodejs")] : [])]
    .map((dir) => path.join(dir, "node.exe"))
    .find(isFile)
  if (!found) throw new Error("Node.js was not found. Install Node.js 18 or newer, which this program needs to run.")
  return found
}

function nodeTarget(script, args, env) {
  return { command: nodeBinary(env), args: [script, ...args] }
}

function parseShim(file, args, depth, env) {
  let text
  try {
    text = fs.readFileSync(file, "utf8")
  } catch {
    return null
  }
  const dir = path.dirname(file)
  const candidates = []
  const add = (raw) => {
    const cleaned = String(raw || "").trim().replace(/^["']|["']$/g, "")
    if (!cleaned) return
    const resolved = path.isAbsolute(cleaned) ? cleaned : path.resolve(dir, cleaned)
    if (!candidates.includes(resolved)) candidates.push(resolved)
  }
  // npm shims point to their target with %~dp0 / %dp0%.
  for (const match of text.matchAll(/(?:%~?dp0%?)[\\/]([^"\r\n]+)/gi)) {
    add(match[1].replace(/%\*.*$/, "").replace(/%dp0%.*$/i, ""))
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith(":") || /^@?echo\b/i.test(line)) continue
    if (/^(?:set|if|goto|call|exit|endlocal|title)\b/i.test(line)) continue
    const quoted = [...line.matchAll(/"([^"]+)"/g)].map((match) => match[1].trim()).filter(Boolean)
    // Wrappers such as `"node.exe" "script.js" %*` (including test fakes).
    if (
      quoted.length >= 2 &&
      /^node(?:\.exe)?$/i.test(path.basename(quoted[0])) &&
      /\.(?:js|cjs|mjs)$/i.test(quoted[1])
    ) {
      const script = path.isAbsolute(quoted[1]) ? quoted[1] : path.resolve(dir, quoted[1])
      if (isFile(script)) return nodeTarget(script, args, env)
    }
    const unquoted = /^@?node(?:\.exe)?\s+["']?([^"'\s]+\.(?:js|cjs|mjs))["']?\s+%\*/i.exec(line)
    if (unquoted) {
      const script = path.isAbsolute(unquoted[1]) ? unquoted[1] : path.resolve(dir, unquoted[1])
      if (isFile(script)) return nodeTarget(script, args, env)
    }
    if (/%\*|%~/.test(line) && quoted.length > 0) {
      for (const token of quoted) {
        const candidate = path.isAbsolute(token) ? token : path.resolve(dir, token)
        if (isFile(candidate) && /\.(?:exe|com|cmd|bat)$/i.test(candidate)) add(candidate)
      }
    }
  }
  for (const candidate of candidates) {
    if (!isFile(candidate)) continue
    // npm shims mention a node.exe next to them before the script it runs.
    // That is the interpreter, never the target.
    if (/^node\.exe$/i.test(path.basename(candidate))) continue
    if (/\.(?:exe|com)$/i.test(candidate)) return { command: candidate, args }
    if (/\.(?:js|cjs|mjs)$/i.test(candidate)) return nodeTarget(candidate, args, env)
    if (/\.(?:cmd|bat)$/i.test(candidate) && depth < 4) {
      const nested = parseShim(candidate, args, depth + 1, env)
      if (nested) return nested
    }
  }
  return null
}

/**
 * Returns the executable and argument list to pass to spawn/spawnSync without
 * a shell. On Windows, `.cmd` / `.bat` files are resolved to the real
 * executable or Node script they launch. Throws when a shim cannot be resolved
 * safely, instead of passing untrusted arguments through cmd.exe.
 */
export function resolveSpawnTarget(command, args = [], options = {}) {
  if (!WINDOWS) return { command, args }
  const env = options.env ?? process.env
  let file = String(command)
  file = locateOnPath(file, env, options.cwd)
  if (!/\.(?:cmd|bat)$/i.test(file)) return { command: file, args }
  if (!isFile(file)) return { command: file, args }
  const target = parseShim(file, args, 0, env)
  if (target) return target
  throw new Error(
    `Cannot start "${file}" safely: ATool could not resolve the batch file to an executable or Node script. ` +
      `Set ATOOL_CODEX_BIN / ATOOL_CLAUDE_BIN / ATOOL_OPENCODE_BIN / AGY_BIN to the real executable instead.`,
  )
}

/** Like child_process.spawn, but resolves Windows command shims safely. */
export function spawnPortable(command, args = [], options = {}) {
  const target = resolveSpawnTarget(command, args, options)
  return spawn(target.command, target.args, options)
}

/** Like child_process.spawnSync, but resolves Windows command shims safely. */
export function spawnSyncPortable(command, args = [], options = {}) {
  const target = resolveSpawnTarget(command, args, options)
  return spawnSync(target.command, target.args, options)
}

/** Terminates a spawned child process and (on Windows) its entire process tree. */
export function killTree(child) {
  if (!child || child.exitCode !== null) return
  try {
    if (WINDOWS && child.pid) {
      spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" })
    } else {
      child.kill("SIGTERM")
    }
  } catch {}
}
