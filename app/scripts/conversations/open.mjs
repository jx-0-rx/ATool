// Opens a conversation in its own app, in a new terminal window.

import { spawn } from "node:child_process"
import fs from "node:fs"
import { homeDir, isSafeConversationId } from "./common.mjs"
import { readers } from "./readers.mjs"

const COMMANDS = {
  opencode: (id) => ["opencode", "--session", id],
  claude: (id) => ["claude", "--resume", id],
  codex: (id) => ["codex", "resume", id],
  antigravity: (id) => ["agy", "--conversation", id],
}

/** Returns {} when a window opened, or { command } for the user to run. */
export async function openConversation({ harness, id }) {
  if (!readers[harness] || !isSafeConversationId(id)) throw new Error("Invalid conversation reference.")
  const { directory } = await readers[harness].summary(id)
  const command = COMMANDS[harness](id)
  if (process.platform !== "win32") return { command: command.join(" ") }
  const env = { ...process.env }
  // The new window must not think it runs inside this panel or another agent.
  for (const key of Object.keys(env)) if (/^(ANTIGRAVITY_|CLAUDECODE$|CLAUDE_CODE_|ELECTRON_RUN_AS_NODE$)/.test(key)) delete env[key]
  await new Promise((resolve, reject) => {
    // `start` takes its first quoted text as the title, so the quotes must arrive as they are.
    // `id` only has letters, digits, "_", "." and "-", see parseReference().
    const child = spawn("cmd.exe", ["/d", "/c", `start "ATool" cmd.exe /k ${command.join(" ")}`], {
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
