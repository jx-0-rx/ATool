import fs from "node:fs"
import path from "node:path"

export function findInPath(names: readonly string[]): string | undefined {
  const pathValue = process.env.PATH ?? process.env.Path ?? ""
  for (const dir of pathValue.split(path.delimiter).filter(Boolean)) {
    for (const name of names) {
      const candidate = path.join(dir, name)
      try {
        if (fs.statSync(candidate).isFile()) return candidate
      } catch {}
    }
  }
  return undefined
}

export function resolveNodeBinary(): string | undefined {
  const names = process.platform === "win32" ? ["node.exe", "node.cmd", "node"] : ["node"]
  const fromPath = findInPath(names)
  if (fromPath) return fromPath
  const fallbacks =
    process.platform === "win32"
      ? [
          path.join(process.env.ProgramFiles ?? "C:\\Program Files", "nodejs", "node.exe"),
          ...(process.env.LOCALAPPDATA?.trim()
            ? [path.join(process.env.LOCALAPPDATA, "Programs", "nodejs", "node.exe")]
            : []),
        ]
      : ["/usr/local/bin/node", "/usr/bin/node", "/opt/homebrew/bin/node"]
  for (const candidate of fallbacks) {
    try {
      if (candidate && fs.statSync(candidate).isFile()) return candidate
    } catch {}
  }
  return undefined
}

export function resolvePowerShell(): string | undefined {
  if (process.platform !== "win32") return undefined
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows"
  const candidates = [
    path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    path.join(process.env.ProgramFiles ?? "C:\\Program Files", "PowerShell", "7", "pwsh.exe"),
    findInPath(["pwsh.exe", "powershell.exe"]),
  ]
  for (const candidate of candidates) {
    if (!candidate) continue
    try {
      if (fs.statSync(candidate).isFile()) return candidate
    } catch {}
  }
  return undefined
}
