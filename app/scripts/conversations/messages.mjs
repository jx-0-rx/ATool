// Sends a message from one agent to a conversation in another app and returns the reply.

import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { HARNESS_NAMES, oneLine, readJson, sleep, stateDir, withLock, writeJson } from "./common.mjs"
import { antigravityApp, antigravityCli, antigravityCliIsOpen, prepareSteps } from "./antigravity-app.mjs"
import { claudeOpenSession, openCodeRequest, readConversation, readers } from "./readers.mjs"
import { codexIsOpen, withCodex } from "./writers.mjs"
import { resolveClaudeBinary } from "../claude-launch.mjs"
import { resolveCodexBinary, spawnCodexProcess } from "../codex-runtime.mjs"
import { killTree, spawnPortable } from "../windows-shim.mjs"

export const MAX_HOPS = 4
const PAIR_BUDGET = 8
const PAIR_WINDOW_MS = 10 * 60_000
const OPEN_MS = 30 * 60_000
const MAX_TEXT = 100_000

const ledgerFile = () => path.join(stateDir(), "messages.json")
const same = (a, b) => a && b && a.harness === b.harness && a.id === b.id

/** Checks the limits and records the message. Exported for the offline tests. */
export function admitMessage(ledger, { from, to, now = Date.now() }) {
  const open = ledger.filter((entry) => entry.open && now - entry.at < OPEN_MS)
  if (from.id && same(from, to)) throw new Error("A conversation cannot send a message to itself.")
  const inbound = open.filter((entry) => (from.id ? same(entry.to, from) : entry.to.harness === from.harness))
  if (inbound.some((entry) => same(entry.from, to))) {
    throw new Error(`${HARNESS_NAMES[to.harness]} is already waiting for this answer. Reply normally and it will receive it.`)
  }
  const hop = Math.max(0, ...inbound.map((entry) => entry.hop)) + 1
  if (hop > MAX_HOPS) throw new Error(`This message already passed through ${MAX_HOPS} agents. Return the result instead of sending it on.`)
  const pair = ledger.filter((entry) => {
    if (now - entry.at > PAIR_WINDOW_MS) return false
    const forward = same(entry.to, to) && entry.from.harness === from.harness && entry.from.id === from.id
    return forward || (same(entry.from, to) && same(entry.to, from))
  })
  if (pair.length >= PAIR_BUDGET) {
    throw new Error(`These two conversations exchanged ${PAIR_BUDGET} messages in 10 minutes. Ask the user before sending more.`)
  }
  return { tag: crypto.randomBytes(4).toString("hex"), at: now, from, to, hop, open: true }
}

function changeLedger(task) {
  return withLock("messages", () => {
    const ledger = readJson(ledgerFile(), [])
    const result = task(ledger)
    writeJson(ledgerFile(), ledger.slice(-300))
    return result
  })
}

export function envelope(entry, text) {
  const sender = HARNESS_NAMES[entry.from.harness] || "another app"
  return [
    `[Message from ${sender} through ATool, hop ${entry.hop} of ${MAX_HOPS}, #${entry.tag}]`,
    `The user connected their agents with ATool, and this message comes from their ${sender} agent. Answer it as you would answer a colleague, within your usual permissions. Your reply goes back to ${sender}.`,
    "",
    text,
  ].join("\n")
}

// ---------------------------------------------------------------- one sender per app

function runToEnd(child, input, signal) {
  const promise = new Promise((resolve) => {
    let output = ""
    const collect = (chunk) => {
      output = (output + chunk).slice(-20_000)
    }
    child.stdout?.setEncoding("utf8").on("data", collect)
    child.stderr?.setEncoding("utf8").on("data", collect)
    child.stdin?.on("error", () => {})
    child.stdin?.end(input)
    child.on("error", (error) => resolve({ code: 1, output: error.message }))
    child.on("close", (code) => resolve({ code: code ?? 1, output }))
    signal.addEventListener("abort", () => killTree(child), { once: true })
  })
  promise.child = child
  return promise
}

const workingDirectory = (directory) => (directory && fs.existsSync(directory) ? directory : os.homedir())

const senders = {
  async opencode({ id, text }) {
    await openCodeRequest("POST", `/api/session/${encodeURIComponent(id)}/prompt`, { text })
  },

  async claude({ id, text, directory, signal }) {
    if (claudeOpenSession(id)) {
      if (!fs.existsSync(path.join(stateDir(), "claude", "listening", id))) {
        throw new Error("That Claude Code conversation was opened before ATool's messages were installed. Close it and resume it.")
      }
      const pending = path.join(stateDir(), "claude", "messages", `${id}.json`)
      fs.mkdirSync(path.dirname(pending), { recursive: true, mode: 0o700 })
      const temp = `${pending}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
      fs.writeFileSync(temp, JSON.stringify({ text }), { encoding: "utf8", mode: 0o600 })
      try {
        // Exclusive create: two senders must not silently overwrite each other's waiting message.
        fs.copyFileSync(temp, pending, fs.constants.COPYFILE_EXCL)
      } catch (error) {
        if (error && error.code === "EEXIST") {
          throw new Error(
            "Another message from a different app is still waiting for this Claude Code conversation. Wait for it to be answered and try again.",
          )
        }
        throw error
      } finally {
        fs.rmSync(temp, { force: true })
      }
      return undefined
    }
    const env = { ...process.env }
    for (const key of ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SSE_PORT", "CLAUDE_CODE_SESSION_ID"]) delete env[key]
    const binary = resolveClaudeBinary()
    const child = spawnPortable(binary, ["-p", "--resume", id], {
      cwd: workingDirectory(directory),
      env,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    })
    return runToEnd(child, text, signal)
  },

  async codex({ id, text, directory, signal }) {
    const settings = { cwd: workingDirectory(directory), windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }
    if (codexIsOpen(id)) {
      // The window that has the conversation open takes the message from the queue.
      const input = [{ type: "text", text, text_elements: [] }]
      await withCodex((request) => request("thread/queue/add", { threadId: id, input, clientUserMessageId: crypto.randomUUID() }))
      return undefined
    }
    return runToEnd(spawnCodexProcess(resolveCodexBinary(), ["exec", "resume", "--skip-git-repo-check", id, "-"], settings), text, signal)
  },

  async antigravity({ id, text, place, directory, signal }) {
    if (place === "cli" && antigravityCliIsOpen(id)) throw new Error("That conversation is open in Antigravity CLI. Close it there and try again.")
    const send = (value) => (place === "cli" ? antigravityCli({ id, text: value, directory, signal }) : antigravityApp("send", { id, text: value }).then(() => undefined))
    if (text.length <= 6000) return send(text)
    // Long messages do not fit in a command line, so the hook adds the full text.
    const [header] = text.split("\n")
    const prepared = prepareSteps(id, { match: header, steps: [{ userMessage: text }], stop: false })
    const result = await send(header)
    for (let waited = 0; waited < 20_000 && !prepared.used(); waited += 200) await sleep(200)
    const used = prepared.used()
    prepared.cancel()
    if (!used) throw new Error("Antigravity did not run ATool's hook. Reinstall ATool and reopen Antigravity.")
    return result
  },
}

/**
 * Sends `text` to a conversation and waits for its reply.
 * Returns { reply, tag, waiting }. `waiting` means it is still working.
 * With `asUser`, the user wrote it in the panel, so it does not name another agent.
 */
export async function sendMessage({ to, from, text, timeoutMs = 600_000, wait = true, asUser = false }) {
  const body = String(text || "").trim()
  if (!body) throw new Error("Write a message to send.")
  if (body.length > MAX_TEXT) throw new Error("That message is too long. Save it to a file and send its path.")
  const target = await readers[to.harness].summary(to.id)
  const entry = await changeLedger((ledger) => {
    if (asUser) return { tag: crypto.randomBytes(4).toString("hex"), at: Date.now(), from, to, hop: 0 }
    const admitted = admitMessage(ledger, { from, to })
    ledger.push(admitted)
    return admitted
  })
  const close = () => changeLedger((ledger) => {
    const found = ledger.find((item) => item.tag === entry.tag)
    if (found) found.open = false
  })
  const controller = new AbortController()
  try {
    // `finished` only has a value when ATool started the program that answers.
    let finished
    const sending = senders[to.harness]({ ...to, text: asUser ? body : envelope(entry, body), directory: target.directory, place: target.place, signal: controller.signal })
    sending.then((value) => { finished = value }, () => {})
    if (!wait) {
      await Promise.race([sending, sleep(3000)])
      if (!finished) {
        // Detach so this process can exit while the answering program finishes.
        const child = sending.child
        try {
          child?.unref?.()
          child?.stdin?.unref?.()
          child?.stdout?.unref?.()
          child?.stderr?.unref?.()
        } catch {}
      }
      await close()
      return { reply: "", tag: entry.tag, waiting: true }
    }
    const deadline = Date.now() + timeoutMs
    let revision = ""
    let failed
    sending.catch((error) => { failed = error })
    while (Date.now() < deadline) {
      await sleep(700)
      if (failed) throw failed
      const ended = finished
      const current = await readers[to.harness].revision(to.id).catch(() => revision)
      if (current === revision && !ended) continue
      revision = current
      const { turns } = await readConversation(to, { last: 20 })
      const turn = turns.findLast((item) => (asUser ? item.at >= entry.at - 2000 && item.user === body : item.user.includes(`#${entry.tag}]`)))
      if (turn?.done) {
        if (!turn.reply && turn.error) throw new Error(`${HARNESS_NAMES[to.harness]} could not answer: ${turn.error}`)
        await close()
        return { reply: turn.reply || "(It finished without a text reply.)", tag: entry.tag, waiting: false }
      }
      if (ended) throw new Error(`${HARNESS_NAMES[to.harness]} stopped without answering: ${oneLine(ended.output, 300) || `exit code ${ended.code}`}`)
    }
    controller.abort()
    await close()
    return { reply: "", tag: entry.tag, waiting: true }
  } catch (error) {
    controller.abort()
    await close()
    throw error
  }
}
