// Opens a conversation in its own app, in a new terminal window.

import { spawn } from "node:child_process"
import fs from "node:fs"
import { resolveAgyBinary, resolveOpenCodeBinary } from "../atool-apps.mjs"
import { googleAgyArgs } from "../agy-google-dir.mjs"
import { resolveClaudeBinary } from "../claude-launch.mjs"
import { resolveCodexBinary } from "../codex-runtime.mjs"
import { homeDir, isSafeConversationId } from "./common.mjs"
import { readers } from "./readers.mjs"

function commandsFor(harness, id) {
  switch (harness) {
    case "opencode":
      return [resolveOpenCodeBinary(), "--session", id]
    case "claude":
      return [resolveClaudeBinary(), "--resume", id]
    case "codex":
      return [resolveCodexBinary(), "resume", id]
    case "antigravity":
      return [resolveAgyBinary(), ...googleAgyArgs(), "--conversation", id]
    default:
      return []
  }
}

const quoteArg = (arg) => (/\s/.test(arg) ? `"${String(arg).replace(/"/g, "")}"` : arg)

/** Returns {} when a window opened, or { command } for the user to run. */
export async function openConversation({ harness, id }) {
  if (!readers[harness] || !isSafeConversationId(id)) throw new Error("Invalid conversation reference.")
  const { directory } = await readers[harness].summary(id)
  const command = commandsFor(harness, id)
  if (command.length === 0 || !command[0]) {
    throw new Error(`Could not find the ${harness} CLI to open this conversation.`)
  }
  if (process.platform !== "win32") return { command: command.map(quoteArg).join(" ") }
  const env = { ...process.env }
  // The new window must not think it runs inside this panel or another agent.
  for (const key of Object.keys(env)) if (/^(ANTIGRAVITY_|CLAUDECODE$|CLAUDE_CODE_|ELECTRON_RUN_AS_NODE$)/.test(key)) delete env[key]
  await new Promise((resolve, reject) => {
    // `start` takes its first quoted text as the title, so the quotes must arrive as they are.
    // `id` only has letters, digits, "_", "." and "-", see parseReference().
    const child = spawn("cmd.exe", ["/d", "/c", `start "ATool" cmd.exe /k ${command.map(quoteArg).join(" ")}`], {
      cwd: directory && fs.existsSync(directory) ? directory : homeDir(),
      env,
      stdio: "ignore",
      windowsHide: true,
      windowsVerbatimArguments: true,
    })
    child.on("error", reject)
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error("Could not open a terminal window."))))
  })
  return {}
}
