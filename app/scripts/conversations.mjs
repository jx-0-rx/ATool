#!/usr/bin/env node
// Lists, reads, copies, syncs and messages the conversations of OpenCode,
// Claude Code, Codex and Antigravity. The apps' own skills and tools call this.

import fs from "node:fs"
import path from "node:path"
import { HARNESSES, HARNESS_NAMES, parseReference, replyText, userText } from "./conversations/common.mjs"

process.removeAllListeners("warning") // node:sqlite prints an "experimental" notice.
process.on("warning", () => {})

const USAGE = `Usage: node conversations.mjs <command>

  list    [--app APP] [--search TEXT] [--folder DIR] [--limit N] [--all] [--json]
  read    <app:ID> [--last N] [--json]
  send    <app:ID> --from APP[:ID] [--timeout SEC] [--no-wait] [--text-file FILE] [--] <message>
  export  <app:ID> [--format md|json] [--out FILE]
  import  <app:ID | FILE.json> --to APP [--folder DIR]
  sync    <app:ID> [--to APP,APP]     Keep copies in the other apps up to date
  unsync  <app:ID>
  synced  [--json]                    Show what is being synced

APP is opencode, claude, codex or antigravity. Text can also come from stdin.`

function parseArgs(argv) {
  const options = { command: argv[0] || "help", rest: [] }
  const values = { "--app": "app", "--search": "search", "--folder": "folder", "--limit": "limit", "--last": "last", "--from": "from", "--timeout": "timeout", "--text-file": "textFile", "--format": "format", "--out": "out", "--to": "to" }
  const flags = { "--all": "all", "--json": "json", "--no-wait": "noWait" }
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === "--") {
      options.rest.push(...argv.slice(index + 1))
      break
    }
    if (values[arg]) options[values[arg]] = argv[(index += 1)] ?? ""
    else if (flags[arg]) options[flags[arg]] = true
    else if (arg === "--help" || arg === "-h") options.command = "help"
    else if (arg.startsWith("--")) throw new Error(`Unknown option ${arg}.\n\n${USAGE}`)
    else options.rest.push(arg)
  }
  return options
}

function apps(value) {
  const list = String(value || "").split(",").map((entry) => entry.trim()).filter(Boolean)
  const wrong = list.find((entry) => !HARNESSES.includes(entry))
  if (wrong) throw new Error(`"${wrong}" is not an app. Use ${HARNESSES.join(", ")}.`)
  return list
}

// Each app tells its commands which conversation they run in.
const CURRENT = { opencode: "OPENCODE_SESSION_ID", claude: "CLAUDE_CODE_SESSION_ID", codex: "CODEX_THREAD_ID", antigravity: "ANTIGRAVITY_CONVERSATION_ID" }
function sender(value) {
  if (String(value || "").includes(":")) return parseReference(value)
  const [harness] = apps(value)
  if (!harness) throw new Error("Say which app sends the message, for example --from codex.")
  return { harness, id: process.env[CURRENT[harness]] || "" }
}

async function readStdin() {
  if (process.stdin.isTTY) return ""
  let text = ""
  for await (const chunk of process.stdin.setEncoding("utf8")) text += chunk
  return text
}

const when = (time) => new Date(time).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })

async function run(options) {
  const { listConversations, readConversation } = await import("./conversations/readers.mjs")
  const [first, ...others] = options.rest
  switch (options.command) {
    case "list": {
      const { conversations, errors } = await listConversations({
        harnesses: options.app ? apps(options.app) : HARNESSES,
        limit: Math.max(1, Number(options.limit) || 20),
        query: options.search,
        directory: options.folder ? path.resolve(options.folder) : "",
        all: options.all,
      })
      if (options.json) return JSON.stringify({ conversations, errors }, null, 2)
      const lines = conversations.map((item) => `${item.harness}:${item.id}  ${when(item.updatedAt)}  ${item.title}${item.directory ? `  (${item.directory})` : ""}`)
      for (const [harness, message] of Object.entries(errors)) lines.push(`${HARNESS_NAMES[harness]}: ${message}`)
      return lines.join("\n") || "No conversations found."
    }
    case "read": {
      const shown = await readConversation(parseReference(first), { last: Math.max(0, Math.trunc(Number(options.last))) || 0 })
      const { toMarkdown } = await import("./conversations/files.mjs")
      return options.json ? JSON.stringify(shown, null, 2) : toMarkdown(shown)
    }
    case "send": {
      const { sendMessage } = await import("./conversations/messages.mjs")
      const text = others.join(" ") || (options.textFile ? fs.readFileSync(options.textFile, "utf8") : await readStdin())
      const result = await sendMessage({
        to: parseReference(first),
        from: sender(options.from),
        text,
        timeoutMs: Math.min(1800, Math.max(10, Number(options.timeout) || 600)) * 1000,
        wait: !options.noWait,
      })
      return result.waiting ? `Delivered. It has not answered yet; read ${first} later to see the reply.` : result.reply
    }
    case "export": {
      const { exportFile } = await import("./conversations/files.mjs")
      return `Saved to ${await exportFile(parseReference(first), { format: options.format || "md", out: options.out })}`
    }
    case "import": {
      const [harness] = apps(options.to)
      if (!harness) throw new Error("Choose where to import it, for example --to codex.")
      const directory = options.folder ? path.resolve(options.folder) : ""
      if (/\.json$/i.test(first || "")) {
        const { importFile } = await import("./conversations/files.mjs")
        const id = await importFile(first, harness, { directory })
        return `Imported into ${HARNESS_NAMES[harness]} as ${harness}:${id}`
      }
      const { copyConversation } = await import("./conversations/links.mjs")
      const result = await copyConversation(parseReference(first), harness, { directory })
      const name = `${harness}:${result.id}`
      if (result.created) return `Copied to ${HARNESS_NAMES[harness]} as ${name}`
      return result.added ? `Added ${result.added} new turn${result.added === 1 ? "" : "s"} to ${name}` : `${name} is already up to date`
    }
    case "sync": {
      const { startSync } = await import("./conversations/links.mjs")
      const { link, errors } = await startSync(parseReference(first), options.to ? apps(options.to) : HARNESSES)
      return [
        "Synced while Antigravity is open:",
        ...Object.entries(link.members).map(([harness, member]) => `  ${harness}:${member.id}`),
        ...Object.entries(errors).map(([harness, message]) => `  ${HARNESS_NAMES[harness]}: ${message}`),
      ].join("\n")
    }
    case "unsync": {
      const { stopSync } = await import("./conversations/links.mjs")
      const { stopped } = await stopSync(parseReference(first))
      return stopped ? "Sync stopped. The conversations stay in each app." : "That conversation was not being synced."
    }
    case "synced": {
      const { readLinks } = await import("./conversations/links.mjs")
      const links = readLinks().links.filter((link) => link.sync)
      if (options.json) return JSON.stringify(links, null, 2)
      return links.map((link) => `${link.title}\n${Object.entries(link.members).map(([harness, member]) => `  ${harness}:${member.id}${member.error ? `  ${member.error}` : ""}`).join("\n")}`).join("\n\n") || "Nothing is being synced."
    }
    case "help":
      return USAGE
    default:
      throw new Error(`Unknown command "${options.command}".\n\n${USAGE}`)
  }
}

try {
  process.stdout.write(`${await run(parseArgs(process.argv.slice(2)))}\n`)
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
}
