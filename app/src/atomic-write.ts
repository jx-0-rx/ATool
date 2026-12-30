// Shared atomic file writer: write to a unique sibling temp file, then rename
// (falling back to copy where Windows locks the destination). Replaces the
// per-module copies that differed in temp naming, modes and error handling.

import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"

export function writeFileAtomic(file: string, content: string, options: { readonly mode?: number } = {}): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tempPath = `${file}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString("hex")}`
  try {
    fs.writeFileSync(tempPath, content, { encoding: "utf8", mode: options.mode ?? 0o600 })
    try {
      fs.renameSync(tempPath, file)
    } catch {
      fs.copyFileSync(tempPath, file)
      try {
        fs.unlinkSync(tempPath)
      } catch {}
    }
  } catch (error) {
    try {
      fs.unlinkSync(tempPath)
    } catch {}
    throw error
  }
}
