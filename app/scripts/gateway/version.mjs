// Single source for the ATool version string used in clientInfo / User-Agent / doctor output.

import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

function readVersion() {
  try {
    const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json")
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"))
    return typeof parsed?.version === "string" && parsed.version.trim() ? parsed.version.trim() : "0.0.0"
  } catch {
    return "0.0.0"
  }
}

export const ATOOL_VERSION = readVersion()
