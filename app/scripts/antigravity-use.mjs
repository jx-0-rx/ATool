// `/use <model>` in Antigravity: another provider's model answers in the conversation.
//
// Antigravity's model picker holds either Google's models or a gateway's, never both, and
// a gateway also turns off the Google account and Remote. This leaves all of that alone.
// ATool's PreInvocation hook runs before Antigravity calls Google. When the user chose
// another model for the conversation, OpenCode answers with it, the hook adds the reply
// and ends the turn. Nothing listens on a port and no Google quota is used.
//
// OpenCode runs the whole task with its own prompt, tools and permissions. That is also
// the only way its free models work: its server refuses them in other programs.

import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { resolveOpenCodeBinary } from "./atool-apps.mjs"
import { atoolIntroMarkdown } from "./atool-intro.mjs"
import { copiedReplyHeader, describeTool, homeDir, isAlive, isSafeConversationId, oneLine, readJson, replyText, sleep, stateDir, userText, writeJson } from "./conversations/common.mjs"
import { openCodeRequest, readAntigravityTranscript, readers } from "./conversations/readers.mjs"
import { spawnPortable } from "./windows-shim.mjs"

const GOOGLE = /^(google|gemini|antigravity|off)$/i
const MAX_CONTEXT = 40_000
// Antigravity ends the hook after an hour (see hooks.json).
const MAX_RUN_MS = 55 * 60_000
// What fits on a phone. `/use all` lists the rest.
const SHORT_LIST = 12
const RECENT = 4

const choiceFile = (id) => path.join(stateDir(), "antigravity", "models", `${id}.json`)
const recentFile = () => path.join(stateDir(), "antigravity", "recent-models.json")
const recentModels = () => [readJson(recentFile(), [])].flat().filter((ref) => typeof ref === "string")

export function parseUse(text) {
  const match = /^\s*\/use(?:\s+(\S+))?(?:\s+([\s\S]*))?$/i.exec(String(text || ""))
  return match ? { query: match[1] || "", task: (match[2] || "").trim() } : undefined
}

const plain = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "")

/** The models that `query` can mean: a number of the list `shown`, an ID or a part of a name. */
export function findModels(models, query, shown = []) {
  if (/^\d+$/.test(query)) return models.filter((model) => model.ref === shown[Number(query) - 1])
  const wanted = query.toLowerCase()
  for (const matches of [
    (model) => model.ref.toLowerCase() === wanted,
    (model) => model.id.toLowerCase() === wanted,
    (model) => plain(model.id) === plain(query) || plain(model.name) === plain(query),
    (model) => plain(query) && plain(`${model.ref} ${model.name}`).includes(plain(query)),
  ]) {
    const found = models.filter(matches)
    if (found.length) return found
  }
  return []
}

function runOpenCode(args, { input = "", cwd, timeoutMs, onStart }) {
  const binary = resolveOpenCodeBinary()
  if (!binary) throw new Error("OpenCode is not installed on this computer.")
  return new Promise((resolve, reject) => {
    const child = spawnPortable(binary, args, { cwd, env: process.env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] })
    let stdout = ""
    let stderr = ""
    let timedOut = false
    const stop = () => {
      if (child.exitCode !== null) return
      if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" })
      else child.kill()
    }
    const timer = setTimeout(() => {
      timedOut = true
      stop()
    }, timeoutMs)
    onStart?.(stop)
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk })
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr = (stderr + chunk).slice(-8000) })
    child.stdin.on("error", () => {})
    child.stdin.end(input)
    child.on("error", reject)
    child.on("close", (code) => {
      clearTimeout(timer)
      resolve({ code: code ?? 1, stdout, stderr, timedOut })
    })
  })
}

// Antigravity's Stop button only ends the shell that started the hook, so OpenCode would
// keep working and changing files. This runs OpenCode in a process of its own that stops
// the session as soon as one of the processes in `watch` is gone.
async function runWatched({ args, input, cwd, session, watch }) {
  let stopped = false
  let stop = () => {}
  const timer = setInterval(() => {
    if (stopped || watch.every(isAlive)) return
    stopped = true
    openCodeRequest("POST", `/api/session/${encodeURIComponent(session)}/interrupt`, {}, { timeoutMs: 5000 }).catch(() => {}).finally(() => stop())
  }, 400)
  try {
    const run = await runOpenCode(args, { input, cwd, timeoutMs: MAX_RUN_MS, onStart: (value) => { stop = value } })
    if (run.timedOut) await openCodeRequest("POST", `/api/session/${encodeURIComponent(session)}/interrupt`, {}).catch(() => {})
    return { ...run, stopped }
  } finally {
    clearInterval(timer)
  }
}

function startWatched(task) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--run"], { detached: process.platform !== "win32", windowsHide: true, stdio: ["pipe", "pipe", "ignore"] })
    let output = ""
    child.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk })
    child.stdin.on("error", () => {})
    child.stdin.end(JSON.stringify({ ...task, watch: [process.pid, process.ppid] }))
    child.on("error", reject)
    child.on("close", () => {
      try {
        resolve(JSON.parse(output))
      } catch {
        reject(new Error("OpenCode ended unexpectedly."))
      }
    })
  })
}

/** OpenCode may be closed. Its background server is enough; no window opens. */
export async function withOpenCode(task) {
  try {
    return await task()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const unreachable =
      error?.code === "ENOENT" ||
      /could not read|could not reach|descriptor|fetch failed|ECONNREFUSED|ECONNRESET|ETIMEDOUT|network|socket hang up/i.test(
        message,
      )
    if (!unreachable) throw error
    await runOpenCode(["service", "start"], { cwd: homeDir(), timeoutMs: 30_000 })
    return task()
  }
}

export async function listModels() {
  const answers = await withOpenCode(() => Promise.all([openCodeRequest("GET", "/api/model"), openCodeRequest("GET", "/api/provider")]))
  const [models, providers] = answers.map((answer) => answer?.data || [])
  const names = new Map(providers.map((provider) => [provider.id, provider.name || provider.id]))
  return models
    // Antigravity's own models are already in its picker.
    .filter((model) => model.enabled !== false && (!model.type || model.type === "chat") && !/^antigravity/.test(model.providerID))
    .map((model) => ({ ref: `${model.providerID}/${model.id}`, id: model.id, name: model.name || model.id, provider: names.get(model.providerID) || model.providerID }))
}

/** The models used last, then as many of each provider as fit, in the order of `models`. */
export function shortList(models, recent = []) {
  if (models.length <= SHORT_LIST) return models
  const picked = new Set(recent.map((ref) => models.find((model) => model.ref === ref)).filter(Boolean).slice(0, RECENT))
  const providers = [...new Set(models.map((model) => model.provider))].map((name) => models.filter((model) => model.provider === name))
  for (let index = 0; picked.size < SHORT_LIST && index < models.length; index += 1) {
    for (const group of providers) if (group[index] && picked.size < SHORT_LIST) picked.add(group[index])
  }
  return models.filter((model) => picked.has(model))
}

function modelList(models) {
  const lines = []
  let provider
  for (const [index, model] of models.entries()) {
    if (model.provider !== provider) lines.push("", `**${(provider = model.provider)}**`, "")
    lines.push(`- \`${index + 1}\` ${model.name} (\`${model.id}\`)`)
  }
  return lines.join("\n").trim()
}

/** Reads `opencode run --format json`: the last message is the answer. */
export function readRun(stdout) {
  const result = { reply: "", tools: [], error: "" }
  let message
  for (const line of stdout.split(/\r?\n/)) {
    let event
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    const part = event?.part
    if (event?.type === "text" && part?.text) {
      if (part.messageID !== message) result.reply = ""
      message = part.messageID
      result.reply += part.text
    } else if (event?.type === "tool_use" && part) {
      result.tools.push(describeTool(part.tool, part.state?.input))
    } else if (event?.type === "error") {
      result.error = String(event.error?.data?.message || event.error?.message || event.message || JSON.stringify(event.error || "")).slice(0, 600)
    }
  }
  result.reply = result.reply.trim()
  return result
}

// What was said in the conversation since this model last answered.
function missedTurns(turns, choice) {
  const from = turns.findIndex((turn) => turn.id === choice.lastTurn)
  // ATool's own answers to /use (the list, "answers from now on") say nothing useful.
  const missed = turns.slice(from + 1, -1).filter((turn) => !(turn.from && parseUse(turn.user)) && (turn.reply || turn.user))
  const parts = []
  let size = 0
  for (const turn of missed.reverse()) {
    const text = `User:\n${userText(turn)}\n\nAssistant:\n${replyText(turn)}`
    size += text.length
    if (size > MAX_CONTEXT) break
    parts.unshift(text)
  }
  return parts.join("\n\n")
}

const say = (markdown, text = markdown) => ({
  injectSteps: [{ systemMessage: { systemMessage: `${copiedReplyHeader("opencode")}\n${text}`, metadata: { user_markdown: markdown } } }],
  terminationBehavior: "terminate",
})
const fail = (text) => ({ injectSteps: [{ errorMessage: { userMessage: text } }], terminationBehavior: "terminate" })

function sessionExists(id) {
  return openCodeRequest("GET", `/api/session/${encodeURIComponent(id)}`).then(() => true, (error) => {
    if (error.code === "GONE") return false
    throw error
  })
}

function workingDirectory(input) {
  const options = [input.cwd, input.workspacePaths?.[0], input.artifactDirectoryPath]
  return options.find((dir) => dir && path.isAbsolute(dir) && fs.existsSync(dir)) || homeDir()
}

/** The answer of ATool's hook, or {} to let Antigravity call its own model. */
export async function answerWithChosenModel(input) {
  if (/^\s*\/atool-intro\s*$/i.test(String(input.lastUserInput || ""))) {
    if (input.invocationNum) return { terminationBehavior: "terminate" }
    return {
      injectSteps: [{ systemMessage: { systemMessage: "", metadata: { user_markdown: atoolIntroMarkdown() } } }],
      terminationBehavior: "terminate",
    }
  }
  const id = String(input.conversationId || "")
  if (!isSafeConversationId(id)) return {}
  const file = choiceFile(id)
  const asked = parseUse(input.lastUserInput)
  let choice = readJson(file, undefined)
  if (!asked && !choice?.model) return {}
  try {
    // Antigravity can wake up without a new message, for example when a command ends.
    // The transcript can also be a moment behind: wait for the message, and if it never
    // shows up, treat this as the new turn instead of mistaking the previous reply for it.
    let turns = []
    let matched = false
    for (let tries = 0; tries < 20; tries += 1) {
      turns = await (input.transcriptPath ? readAntigravityTranscript(input.transcriptPath) : readers.antigravity.read(id).then((conversation) => conversation.turns)).catch(() => [])
      if (turns.length && oneLine(turns.at(-1).user, 60) === oneLine(input.lastUserInput, 60)) {
        matched = true
        break
      }
      await sleep(150)
    }
    const turn = matched ? turns.at(-1) : undefined
    if (turn && (turn.id === choice?.handled || turn.from)) return asked ? { terminationBehavior: "terminate" } : {}
    const save = (changes) => writeJson(file, (choice = { ...choice, ...changes, handled: turn?.id }))

    if (asked && GOOGLE.test(asked.query)) {
      save({ model: "" })
      if (asked.task) return { injectSteps: [{ userMessage: asked.task }] }
      return say("Antigravity's own models answer again in this conversation.")
    }

    let task = input.lastUserInput
    if (asked) {
      const models = await listModels()
      const [query, variant] = asked.query.split("#")
      const all = /^all$/i.test(asked.query)
      const found = asked.query && !all ? findModels(models, query, choice?.shown) : []
      if (found.length !== 1) {
        const listed = found.length ? found : all ? models : shortList(models, recentModels())
        save({ shown: listed.map((model) => model.ref) })
        const now = choice.model ? `**${choice.name}** is answering in this conversation.` : "Antigravity's own models are answering in this conversation."
        const intro = !asked.query || all ? now : found.length ? `Several models match "${oneLine(query, 60)}". Choose one:` : `No model matches "${oneLine(query, 60)}".`
        const more = !found.length && listed.length < models.length ? ` \`/use all\` lists all ${models.length} models.` : ""
        const help = `Write \`/use\` and a number or a name to choose one, with a task after it if you want.${more} \`/use google\` goes back.`
        const list = `${intro}\n\n${modelList(listed) || "Connect a provider in OpenCode first."}\n\n${help}`
        return say(list, `${intro.replace(/:$/, ".")} The user was shown ATool's list of models.`)
      }
      const [model] = found
      save({ model: model.ref + (variant ? `#${variant}` : ""), name: model.name })
      writeJson(recentFile(), [model.ref, ...recentModels().filter((ref) => ref !== model.ref)].slice(0, RECENT))
      if (!asked.task) {
        return say(`**${model.name}** answers from now on in this conversation, through OpenCode on this computer. Write \`/use google\` to go back.`)
      }
      task = asked.task
    } else {
      save({})
    }

    const missed = missedTurns(turns, choice)
    const prompt = missed ? `Earlier in this conversation, in Antigravity:\n\n<conversation>\n${missed}\n</conversation>\n\nThe user's new message:\n\n${task}` : task
    const title = oneLine(turns.find((item) => !parseUse(item.user))?.user || task, 60)
    const cwd = workingDirectory(input)
    if (!choice.session || !(await withOpenCode(() => sessionExists(choice.session)))) {
      const created = await withOpenCode(() => openCodeRequest("POST", "/api/session", { title, location: { directory: cwd } }))
      save({ session: created.data.id })
    }
    const args = ["run", "--format", "json", "--model", choice.model, "--session", choice.session]
    const run = await startWatched({ args, input: prompt, cwd, session: choice.session })
    if (run.stopped) return { terminationBehavior: "terminate" }
    const result = readRun(run.stdout)
    if (run.timedOut) return fail(`${choice.name} was still working after 55 minutes, so ATool stopped it. Its work is in OpenCode.`)
    if (!result.reply && (run.code || result.error)) {
      return fail(`${choice.name} could not answer: ${result.error || oneLine(run.stderr, 400) || `OpenCode ended with code ${run.code}`}. Write /use to choose another model, or /use google to go back.`)
    }
    save({ lastTurn: turn?.id })
    const reply = replyText(result)
    return say(`**${choice.name}**\n\n${reply}`, reply)
  } catch (error) {
    return fail(`ATool could not use the other model: ${error instanceof Error ? error.message : String(error)}`)
  }
}

if (process.argv[2] === "--run" && process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const result = await runWatched(JSON.parse(fs.readFileSync(0, "utf8")))
  process.stdout.write(JSON.stringify(result))
}
