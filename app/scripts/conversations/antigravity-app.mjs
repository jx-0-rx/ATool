// Reaches the conversations of the running Antigravity app.
//
// Only a panel inside Antigravity may talk to its server. ATool's panel serves the
// four operations below; other processes ask it through private files, not a port.

import { execFile, spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { homeDir, isLocked, oneLine, readJson, sleep, stateDir, writeJson } from "./common.mjs"
import { antigravityDirs } from "./readers.mjs"
import { googleAgyArgs, withoutAtoolGatewayEnv } from "../agy-google-dir.mjs"
import { resolveAgyBinary } from "../atool-apps.mjs"
import { spawnPortable } from "../windows-shim.mjs"

const mailbox = () => path.join(stateDir(), "antigravity")
const heartbeatFile = () => path.join(mailbox(), "panel.json")
const HEARTBEAT_MS = 4000
const TAG = "atool"

let insidePanel = false

async function conversationService(method, body) {
  const base = String(process.env.ANTIGRAVITY_LS_ADDRESS || "")
  const token = process.env.ANTIGRAVITY_CSRF_TOKEN || ""
  const response = await fetch(`${/^https?:/.test(base) ? base : `http://${base}`}/product.v1.ConversationService/${method}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "connect-protocol-version": "1",
      "x-antigravity-csrf-token": token,
      "x-codeium-csrf-token": token,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  })
  const text = await response.text()
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {}
  if (!response.ok) throw new Error(`Antigravity answered ${response.status}: ${oneLine(parsed?.message || text, 200)}`)
  return parsed || {}
}

function agentApi(args) {
  return new Promise((resolve, reject) => {
    execFile(
      process.env.ANTIGRAVITY_AGENTAPI_EXE || "agentapi",
      ["agentapi", ...args],
      { encoding: "utf8", windowsHide: true, timeout: 60_000 },
      (error, stdout, stderr) => (error ? reject(new Error(`Antigravity did not accept the message: ${oneLine(stderr || stdout || error.message, 200)}`)) : resolve(stdout)),
    )
  })
}

const operations = {
  async create({ title, projectId }) {
    const body = { title, tags: [TAG], ...(projectId ? { projectId } : {}) }
    const created = await conversationService("CreateConversation", body)
    return { id: created.conversation.id }
  },
  async send({ id, text, model }) {
    await agentApi(["send-message", "--as-user", ...(model ? [`--model=${model}`] : []), id, text])
    return {}
  },
  async state({ id }) {
    const { state } = await conversationService("GetConversation", { conversationId: id })
    return { running: state?.runState !== "RUN_STATE_IDLE" }
  },
  // Only conversations that ATool created can be removed.
  async remove({ id }) {
    const { metadata } = await conversationService("GetConversation", { conversationId: id })
    if (!metadata?.tags?.includes(TAG)) throw new Error("ATool did not create that conversation, so it will not delete it.")
    await conversationService("DeleteConversation", { conversationId: id })
    return {}
  },
}

/** Called by ATool's panel. Answers requests from ATool's other processes. */
export function servePanel() {
  insidePanel = true
  const requests = path.join(mailbox(), "requests")
  fs.rmSync(requests, { recursive: true, force: true })
  fs.mkdirSync(requests, { recursive: true, mode: 0o700 })
  const beat = () => {
    try {
      if (!fs.existsSync(fileURLToPath(import.meta.url))) return // ATool was uninstalled.
      writeJson(heartbeatFile(), { pid: process.pid, at: Date.now() })
    } catch {}
  }
  beat()
  const heartbeat = setInterval(beat, HEARTBEAT_MS)
  const poll = setInterval(() => {
    let names = []
    try {
      names = fs.readdirSync(requests).filter((name) => /^[\w-]+\.json$/.test(name))
    } catch {}
    for (const name of names) {
      const file = path.join(requests, name)
      const request = readJson(file, undefined)
      fs.rmSync(file, { force: true })
      if (!request || !Object.hasOwn(operations, request.operation)) continue
      operations[request.operation](request.input || {})
        .then((value) => ({ value }), (error) => ({ error: error instanceof Error ? error.message : String(error) }))
        .then((answer) => writeJson(path.join(mailbox(), "answers", name), answer))
        .catch(() => {})
    }
  }, 250)
  return () => {
    clearInterval(heartbeat)
    clearInterval(poll)
  }
}

export function antigravityAppIsOpen() {
  return insidePanel || Date.now() - Number(readJson(heartbeatFile(), {}).at || 0) < HEARTBEAT_MS * 4
}

export async function antigravityApp(operation, input) {
  if (insidePanel) return operations[operation](input)
  if (!antigravityAppIsOpen()) throw new Error("The Antigravity app is not open. Open it and try again.")
  const name = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.json`
  const answer = path.join(mailbox(), "answers", name)
  writeJson(path.join(mailbox(), "requests", name), { operation, input })
  for (let waited = 0; waited < 70_000; waited += 200) {
    await sleep(200)
    if (!fs.existsSync(answer)) continue
    const result = readJson(answer, undefined)
    if (!result) continue
    fs.rmSync(answer, { force: true })
    if (result.error) throw new Error(result.error)
    return result.value
  }
  throw new Error("The Antigravity app did not answer. Reopen ATool Providers in it and try again.")
}

export const antigravityCliIsOpen = (id) => isLocked(path.join(antigravityDirs().cli, "presence", `${id}.lock`))

/** Runs one message in an Antigravity CLI conversation that no terminal has open. */
export function antigravityCli({ id, text, directory, signal }) {
  const args = [...googleAgyArgs(process.env), "--conversation", id, "--output-format", "json", `--print=${text}`]
  const cwd = directory && fs.existsSync(directory) ? directory : homeDir()
  return new Promise((resolve) => {
    const env = withoutAtoolGatewayEnv(process.env)
    // API-key env vars would override the user's Google sign-in inside agy.
    const colliding = ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS"]
    for (const key of Object.keys(env)) {
      if (colliding.includes(process.platform === "win32" ? key.toUpperCase() : key)) delete env[key]
    }
    const child = spawnPortable(resolveAgyBinary(process.env), args, { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] })
    let output = ""
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (chunk) => { output = (output + chunk).slice(-20_000) })
    child.on("error", (error) => resolve({ code: 1, output: error.message }))
    child.on("close", (code) => resolve({ code: code ?? 1, output }))
    signal?.addEventListener("abort", () => child.kill(), { once: true })
  })
}

/**
 * Leaves steps for ATool's Antigravity hook, which adds them when the next message
 * that starts with `match` arrives. With `stop`, no model runs, so no quota is used.
 */
export function prepareSteps(id, { match, steps, stop }) {
  const file = path.join(mailbox(), "steps", `${id}.json`)
  writeJson(file, { match, injectSteps: steps, terminationBehavior: stop ? "terminate" : "", expires: Date.now() + 120_000 })
  return {
    used: () => !fs.existsSync(file),
    cancel: () => fs.rmSync(file, { force: true }),
  }
}
