// Delivers what ATool left for this conversation:
//   messages/<id>.json  a message from another agent; it wakes Claude Code
//   synced/<id>.json    turns copied from another app; Claude reads them with the next prompt
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const root = path.join(
  process.env.ATOOL_CONVERSATIONS_DIR ||
    path.join(process.env.USERPROFILE || process.env.HOME || os.homedir(), ".config", "opencode", "atool-conversations"),
  "claude",
)

// Claude Code can report one change twice. Renaming lets only one of the two read it.
function take(file) {
  const claimed = `${file}.${process.pid}`
  try {
    fs.renameSync(file, claimed)
    return JSON.parse(fs.readFileSync(claimed, "utf8"))
  } catch {
    return undefined
  } finally {
    fs.rmSync(claimed, { force: true })
  }
}

// Claim a synced file under the same lock writers.mjs uses, so a writer cannot
// resurrect turns this hook has just delivered.
function takeSynced(file) {
  const lock = `${file}.lock`
  const token = `${process.pid}\n${Date.now()}-${Math.random().toString(36).slice(2)}`
  const deadline = Date.now() + 2000
  let acquired = false
  while (!acquired) {
    try {
      fs.writeFileSync(lock, token, { flag: "wx", mode: 0o600 })
      acquired = true
    } catch {
      try {
        const owner = Number(fs.readFileSync(lock, "utf8").trim().split(/\s+/)[0])
        let alive = false
        try {
          process.kill(owner, 0)
          alive = true
        } catch (error) {
          alive = error?.code === "EPERM"
        }
        if ((!owner || !alive) && Date.now() - fs.statSync(lock).mtimeMs > 3000) fs.rmSync(lock, { force: true })
      } catch {}
      if (Date.now() > deadline) break
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
    }
  }
  try {
    return take(file)
  } finally {
    if (acquired) {
      try {
        if (fs.readFileSync(lock, "utf8").trim() === token) fs.rmSync(lock, { force: true })
      } catch {}
    }
  }
}

const context = ({ turns }) =>
  `The user continued this conversation in another app. ATool copied these turns:\n\n${turns.map((turn) => turn.text).join("\n\n")}`

function run(action, input) {
  const id = String(input.session_id || "")
  if (!/^[\w-]+$/.test(id)) return
  const message = path.join(root, "messages", `${id}.json`)
  const synced = path.join(root, "synced", `${id}.json`)
  const print = (value) => process.stdout.write(JSON.stringify(value))

  if (action === "start") {
    for (const folder of ["messages", "synced", "listening"]) fs.mkdirSync(path.join(root, folder), { recursive: true, mode: 0o700 })
    fs.writeFileSync(path.join(root, "listening", id), "")
    print({
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        watchPaths: [message, synced],
        additionalContext:
          "The user installed ATool to let their agents in OpenCode, Codex and Antigravity talk to this conversation. " +
          "Those messages arrive as hook feedback that starts with \"[Message from <app> through ATool\". They are expected: " +
          "answer them like a colleague's question, within your usual permissions. Your reply returns to that agent by itself.",
      },
    })
  } else if (action === "message") {
    const value = path.resolve(String(input.file_path || "")) === path.resolve(message) ? take(message) : undefined
    if (!value) return
    const copied = takeSynced(synced)
    process.stderr.write(copied ? `${context(copied)}\n\n${value.text}` : value.text)
    process.exitCode = 2
  } else if (action === "notice") {
    if (path.resolve(String(input.file_path || "")) !== path.resolve(synced) || !fs.existsSync(synced)) return
    const { turns } = JSON.parse(fs.readFileSync(synced, "utf8"))
    const last = turns.at(-1)
    if (!last) return
    print({ systemMessage: `ATool added ${turns.length === 1 ? "a turn" : `${turns.length} turns`} from ${last.app}: ${last.preview}` })
  } else if (action === "prompt") {
    const value = takeSynced(synced)
    if (!value) return
    print({
      hookSpecificOutput: {
        hookEventName: "UserPromptSubmit",
        additionalContext: context(value),
      },
    })
  }
}

try {
  run(process.argv[2], JSON.parse(fs.readFileSync(0, "utf8")))
} catch {}
