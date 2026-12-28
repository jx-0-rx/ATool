// Runs before every model call in Antigravity, so it does almost nothing unless ATool
// left steps for this conversation (see scripts/conversations/antigravity-app.mjs) or
// the user chose another model for it with /use (see scripts/antigravity-use.mjs).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"

let output = {}
try {
  const input = JSON.parse(fs.readFileSync(0, "utf8"))
  const id = String(input.conversationId || "")
  const root =
    process.env.ATOOL_CONVERSATIONS_DIR ||
    path.join(process.env.USERPROFILE || process.env.HOME || os.homedir(), ".config", "opencode", "atool-conversations")
  const file = path.join(root, "antigravity", "steps", `${id}.json`)
  if (/^[\w-]+$/.test(id) && !input.invocationNum) {
    const plain = (text) => String(text || "").replace(/\s+/g, " ").trim().slice(0, 80)
    let used = false
    if (fs.existsSync(file)) {
      const { match, expires, ...steps } = JSON.parse(fs.readFileSync(file, "utf8"))
      if (expires < Date.now()) fs.rmSync(file, { force: true })
      else if (plain(input.lastUserInput).startsWith(plain(match).slice(0, 60))) {
        fs.rmSync(file, { force: true })
        output = steps
        used = true
      }
    }
    const subagent = input.rootConversationId && input.rootConversationId !== id
    const chosen = () => fs.existsSync(path.join(root, "antigravity", "models", `${id}.json`))
    const askedIntro = /^\s*\/atool-intro\s*$/i.test(input.lastUserInput || "")
    if (!used && !subagent && process.argv[2] && (askedIntro || /^\s*\/use(\s|$)/i.test(input.lastUserInput) || chosen())) {
      const { answerWithChosenModel } = await import(pathToFileURL(process.argv[2]).href)
      output = await answerWithChosenModel(input)
    }
  }
} catch {}
process.stdout.write(JSON.stringify(output))
