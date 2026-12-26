// Runs before every model call in Antigravity, so it does almost nothing unless
// ATool left steps for this conversation (see scripts/conversations/antigravity-app.mjs).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

let output = {}
try {
  const input = JSON.parse(fs.readFileSync(0, "utf8"))
  const id = String(input.conversationId || "")
  const root =
    process.env.ATOOL_CONVERSATIONS_DIR ||
    path.join(process.env.USERPROFILE || process.env.HOME || os.homedir(), ".config", "opencode", "atool-conversations")
  const file = path.join(root, "antigravity", "steps", `${id}.json`)
  if (/^[\w-]+$/.test(id) && !input.invocationNum && fs.existsSync(file)) {
    const { match, expires, ...steps } = JSON.parse(fs.readFileSync(file, "utf8"))
    const plain = (text) => String(text || "").replace(/\s+/g, " ").trim().slice(0, 80)
    if (expires < Date.now()) fs.rmSync(file, { force: true })
    else if (plain(input.lastUserInput).startsWith(plain(match).slice(0, 60))) {
      fs.rmSync(file, { force: true })
      output = steps
    }
  }
} catch {}
process.stdout.write(JSON.stringify(output))
