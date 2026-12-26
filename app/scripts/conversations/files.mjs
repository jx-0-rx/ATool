// Export to and import from files.

import fs from "node:fs"
import path from "node:path"
import { HARNESS_NAMES, homeDir, newTurn, replyText, userText } from "./common.mjs"
import { readConversation } from "./readers.mjs"
import { writers } from "./writers.mjs"

const FORMAT = "atool-conversation"

export function toMarkdown(conversation) {
  const app = HARNESS_NAMES[conversation.harness]
  const facts = [app, conversation.model, conversation.directory, conversation.updatedAt && new Date(conversation.updatedAt).toISOString()]
  const turns = conversation.turns.map((turn) => {
    const pending = turn.done ? "" : "\n\n_(Still answering)_"
    return `## User\n\n${userText(turn)}\n\n## ${HARNESS_NAMES[turn.from] || app}\n\n${replyText(turn)}${pending}`
  })
  return `# ${conversation.title}\n\n${facts.filter(Boolean).join(" · ")}\n\n${turns.join("\n\n")}\n`
}

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i
function fileName(title) {
  const name = title.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80).replace(/[. ]+$/, "")
  return !name || RESERVED.test(name) ? `conversation ${name}`.trim() : name
}

/** Saves a conversation and returns the path. Never replaces an existing file unless `out` names it. */
export async function exportFile(reference, { format = "md", out = "" } = {}) {
  if (!["md", "json"].includes(format)) throw new Error("Export to md or json.")
  const conversation = await readConversation(reference)
  let file = out ? path.resolve(out) : ""
  if (!file) {
    const downloads = path.join(homeDir(), "Downloads")
    const folder = fs.existsSync(downloads) ? downloads : homeDir()
    for (let number = 1; !file || fs.existsSync(file); number += 1) {
      file = path.join(folder, `${fileName(conversation.title)}${number > 1 ? ` ${number}` : ""}.${format}`)
    }
  }
  const text = format === "json" ? `${JSON.stringify({ format: FORMAT, version: 1, ...conversation }, null, 2)}\n` : toMarkdown(conversation)
  fs.writeFileSync(file, text, "utf8")
  return file
}

export function parseExport(text) {
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error("That file is not a conversation exported by ATool as JSON.")
  }
  if (data?.format !== FORMAT || !Array.isArray(data.turns)) throw new Error("That file is not a conversation exported by ATool as JSON.")
  const turns = data.turns
    .filter((turn) => turn && turn.done !== false && (turn.user || turn.reply))
    .map((turn, index) => ({
      ...newTurn(`f${index}`, turn.at, turn.user),
      reply: String(turn.reply || ""),
      tools: (Array.isArray(turn.tools) ? turn.tools : []).map((tool) => ({ name: String(tool?.name || "tool"), detail: String(tool?.detail || "") })),
      images: (Array.isArray(turn.images) ? turn.images : [])
        .filter((image) => /^image\/[\w.+-]+$/.test(image?.mime || "") && typeof image.data === "string")
        .map(({ mime, data: bytes }) => ({ mime, data: bytes })),
      model: String(turn.model || ""),
      from: HARNESS_NAMES[turn.from] ? turn.from : HARNESS_NAMES[data.harness] ? data.harness : undefined,
      done: true,
    }))
  if (!turns.length) throw new Error("That file has no finished replies.")
  return { title: String(data.title || "Imported conversation"), directory: String(data.directory || ""), turns }
}

export async function importFile(file, harness, { directory = "" } = {}) {
  const conversation = parseExport(fs.readFileSync(path.resolve(file), "utf8"))
  return writers[harness].create({ title: conversation.title, directory: directory || conversation.directory, turns: conversation.turns })
}
