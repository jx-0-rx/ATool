import { execFile } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const HOME = process.env.USERPROFILE || process.env.HOME || os.homedir()
const DIRECT_SOURCES = ["opencode-go", "opencode"]

function resolveGatewayScript() {
  const fromEnv = String(process.env.ATOOL_GATEWAY_SCRIPT || "").trim()
  if (fromEnv && !fromEnv.includes("{{") && fs.existsSync(fromEnv)) return fromEnv
  const candidates = [
    path.join(HOME, ".config", "opencode", "antigravity-local", "scripts", "opencode-gateway.mjs"),
    path.resolve(__dirname, "..", "..", "..", "scripts", "opencode-gateway.mjs"),
  ]
  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0]
}

function runGateway(args, timeoutMs = 60_000) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [resolveGatewayScript(), ...args],
      { encoding: "utf8", windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => resolve({ ok: !error, stdout: String(stdout || ""), stderr: String(stderr || "") }),
    )
  })
}

function parseJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

// What Antigravity will really load on its next start.
function readAntigravityConfig() {
  const file = process.env.ATOOL_ANTIGRAVITY_CONFIG?.trim() || path.join(HOME, ".gemini", "config", "config.json")
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) || {}
  } catch {
    return {}
  }
}

async function readState() {
  const [doctorRes, directRes] = await Promise.all([
    runGateway(["--doctor", "--json"]),
    runGateway(["--direct-models", "--json"]),
  ])
  const doctor = parseJson(doctorRes.stdout)
  const direct = parseJson(directRes.stdout)
  const agy = doctor?.antigravity || {}
  const config = readAntigravityConfig()
  let mode = "google"
  if (agy.configured) {
    mode = agy.mode === "direct-remote" ? (String(agy.url || "").includes("/go/") ? "opencode-go" : "opencode") : "other"
  }
  return {
    mode,
    active: mode === "google" ? [] : (config.models?.list || []).map((model) => String(model.modelId)),
    limit: direct?.limit || 32,
    sources: direct?.providers || [],
    canRestart: process.platform === "win32",
    error: doctor && direct ? "" : (doctorRes.stderr || directRes.stderr || "ATool's gateway script did not answer.").trim(),
  }
}

// Antigravity reads its model setup when its language server starts. Its Restart
// call keeps the window open but is refused on Windows, where ATool's helper does
// the same. This panel is a child of the server, so it closes with it.
async function reloadModels() {
  const asked = await requestServerRestart()
  if (asked.ok || process.platform !== "win32") return asked
  const result = await runGateway(["--reload-antigravity"])
  return { ok: result.ok, error: result.ok ? "" : (result.stderr || result.stdout).trim() }
}

async function requestServerRestart() {
  const base = String(process.env.ANTIGRAVITY_LS_ADDRESS || "").trim()
  if (!base) return { ok: false, error: "Antigravity did not provide its language server address." }
  const url = `${/^https?:/.test(base) ? base : `http://${base}`}/exa.language_server_pb.LanguageServerService/Restart`
  let response
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "connect-protocol-version": "1",
        "x-codeium-csrf-token": process.env.ANTIGRAVITY_CSRF_TOKEN || "",
      },
      body: "{}",
      signal: AbortSignal.timeout(10_000),
    })
  } catch (error) {
    const lost = /ECONNRESET|UND_ERR_SOCKET/.test(String(error?.cause?.code))
    return { ok: lost, error: lost ? "" : String(error?.cause?.message || error) }
  }
  return { ok: response.ok, error: response.ok ? "" : `Antigravity answered ${response.status}: ${(await response.text()).slice(0, 200)}` }
}

// Phones do not open sidecar:// links, so they get a small widget instead. It only
// builds a delegation message: models run in OpenCode while Antigravity stays on Google.
async function renderMobileWidget() {
  const [state, visibleRes] = await Promise.all([readState(), runGateway(["--visible-models", "--json"])])
  const groups = (parseJson(visibleRes.stdout)?.providers || [])
    .map((provider) => ({ name: provider.name, ids: (provider.models || []).map((model) => model.id) }))
    .filter((group) => group.ids.length > 0)
  if (groups.length === 0) throw new Error((visibleRes.stderr || "OpenCode returned no models. Is it running?").trim())
  const data = JSON.stringify({ mode: state.mode, groups }).replace(/</g, "\\u003c")
  return fs.readFileSync(path.join(__dirname, "mobile.html"), "utf8").replace("__ATOOL_DATA__", () => data)
}

const renderIndex = process.argv.indexOf("--render-mobile")
if (renderIndex >= 0) {
  try {
    const html = await renderMobileWidget()
    const target = process.argv[renderIndex + 1]
    if (target) fs.writeFileSync(path.resolve(target), html, "utf8")
    else process.stdout.write(html)
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
} else {
  const { SidecarApp, Response } = await import("sidecar_sdk")
  const app = new SidecarApp()

  app.page("/", () => {
    const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8")
    return new Response(html, { contentType: "text/html; charset=utf-8" })
  })

  app.page("/conversations", () => {
    const html = fs.readFileSync(path.join(__dirname, "conversations.html"), "utf8")
    return new Response(html, { contentType: "text/html; charset=utf-8" })
  })

  app.api("/api/state", readState, "GET")

  const validModels = (models) => models.length > 0 && models.every((id) => /^[\w.:/@-]+$/.test(id))

  // Opens Antigravity CLI with OpenCode models. The app keeps Google and is not restarted.
  app.api("/api/open-cli", async (data) => {
    const source = String(data?.source || "")
    const models = Array.isArray(data?.models) ? data.models.map(String) : []
    if (!DIRECT_SOURCES.includes(source) || !validModels(models)) {
      return { ok: false, error: "Choose OpenCode Go or Console and at least one model." }
    }
    const result = await runGateway(["--direct-antigravity", "--provider", source, "--models", models.join(","), "--launch-agy", "--new-window"])
    return { ok: result.ok, error: result.ok ? "" : (result.stderr || result.stdout).trim() }
  })

  app.api("/api/apply", async (data) => {
    const source = String(data?.source || "")
    const models = Array.isArray(data?.models) ? data.models.map(String) : []
    let args
    if (source === "google") {
      args = ["--remove-antigravity-config"]
    } else if (DIRECT_SOURCES.includes(source) && validModels(models)) {
      args = ["--direct-antigravity", "--provider", source, "--models", models.join(",")]
    } else {
      return { ok: false, error: "Choose a source and at least one model.", state: await readState() }
    }
    const result = await runGateway(args)
    const state = await readState()
    const ok = result.ok && state.mode === source
    return { ok, error: ok ? "" : (result.stderr || result.stdout || "Antigravity's config did not change.").trim(), state }
  })

  app.api("/api/reload", reloadModels)

  app.api("/api/restart", async () => {
    const result = await runGateway(["--restart-antigravity"])
    return { ok: result.ok, error: result.ok ? "" : (result.stderr || result.stdout).trim() }
  })

  const load = (name) => import(pathToFileURL(path.join(path.dirname(resolveGatewayScript()), "conversations", name)).href)
  const [{ servePanel }, { listConversations, readConversation, readers }, links, { sendMessage }, { exportFile, importFile }, { openConversation }, { parseReference }] = await Promise.all(
    ["antigravity-app.mjs", "readers.mjs", "links.mjs", "messages.mjs", "files.mjs", "open.mjs", "common.mjs"].map(load),
  )
  servePanel()

  // Copies new turns between the synced conversations while Antigravity is open.
  const syncLoop = async () => {
    let failures = 0
    for (;;) {
      try {
        await links.syncOnce()
        failures = 0
      } catch (error) {
        failures += 1
        if (failures === 1) console.error(`ATool sync: ${error instanceof Error ? error.message : String(error)}`)
      }
      await new Promise((resolve) => setTimeout(resolve, failures ? 15_000 : 2000))
    }
  }
  void syncLoop()

  const answer = (task) => async (data) => {
    try {
      return { ok: true, ...(await task(data || {})) }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  const linkOf = (reference) => {
    const link = links.linkFor(reference)
    if (!link) return undefined
    const members = Object.entries(link.members).map(([harness, member]) => ({ harness, id: member.id, waiting: member.waiting.length, error: member.error }))
    return { id: link.id, sync: link.sync, members }
  }

  app.api("/api/conversations", answer(async ({ app: only, search, folder }) => {
    const { conversations, errors } = await listConversations({
      ...(only ? { harnesses: [String(only)] } : {}),
      limit: only || search ? 100 : 30,
      query: String(search || ""),
      directory: String(folder || ""),
    })
    return { conversations: conversations.map((item) => ({ ...item, link: linkOf(item) })), errors, syncAll: Boolean(links.readLinks().syncAll) }
  }))

  app.api("/api/conversation", answer(async ({ reference, last, revision: known }) => {
    const target = parseReference(reference)
    const revision = `${await readers[target.harness].revision(target.id)}/${last}`
    const link = linkOf(target)
    if (revision === known) return { unchanged: true, link }
    const conversation = await readConversation(target, { last: Math.min(200, Math.max(1, Math.trunc(Number(last)) || 20)) })
    return { ...conversation, link, revision, turns: conversation.turns.map((turn) => ({ ...turn, images: turn.images.length })) }
  }))

  app.api("/api/copy", answer(({ reference, to }) => links.copyConversation(parseReference(reference), parseReference(`${to}:x`).harness)))

  app.api("/api/sync", answer(async ({ reference, enabled }) => {
    if (!enabled) return links.stopSync(parseReference(reference))
    const { errors } = await links.startSync(parseReference(reference))
    return { errors }
  }))

  app.api("/api/sync-all", answer(({ enabled }) => links.setSyncAll(Boolean(enabled))))

  app.api("/api/export", answer(async ({ reference, format }) => ({ file: await exportFile(parseReference(reference), { format }) })))

  app.api("/api/open", answer(({ reference }) => openConversation(parseReference(reference))))

  app.api("/api/import-file", answer(async ({ text, to }) => {
    const file = path.join(os.tmpdir(), `atool-import-${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString("hex")}.json`)
    fs.writeFileSync(file, String(text || ""), { encoding: "utf8", mode: 0o600 })
    try {
      return { id: await importFile(file, parseReference(`${to}:x`).harness) }
    } finally {
      fs.rmSync(file, { force: true })
    }
  }))

  // The panel shows the answer by reading the conversation, so it does not wait here.
  app.api("/api/send", answer(async ({ reference, text }) => {
    const to = parseReference(reference)
    const sending = sendMessage({ to, from: { harness: "antigravity", id: "panel" }, text, asUser: true })
    let timer
    try {
      const early = await Promise.race([
        sending.then(() => undefined, (error) => error),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(undefined), 4000)
        }),
      ])
      if (early) throw early
      return {}
    } finally {
      clearTimeout(timer)
    }
  }))

  await app.run()
}
