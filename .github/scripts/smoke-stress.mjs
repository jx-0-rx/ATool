// Tries to break the gateway inside the isolated lab: hostile bodies, broken
// upstreams, impatient and slow clients, crashed agents, concurrency and leaks.
import assert from "node:assert/strict"
import http from "node:http"
import net from "node:net"
import { MODELS, sseEvents, startLab } from "./harness-lab.mjs"

const only = process.argv[2]
const report = process.env.LAB_REPORT === "1"
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const lab = await startLab()
const pending = []
const test = (name, run) => pending.push({ name, run })
const session = () => ({ "x-opencode-session": `ses_${Math.random().toString(36).slice(2)}` })
const chat = (model, text, extra = {}) => ["/v1/chat/completions", { model, messages: [{ role: "user", content: text }], ...extra }]
const messages = (model, text, extra = {}) => ["/v1/messages", { model, max_tokens: 100, messages: [{ role: "user", content: text }], ...extra }]
const responses = (model, text, extra = {}) => ["/v1/responses", { model, input: text, ...extra }]
const ROUTES = { chat, messages, responses }
const send = (route, model, text, extra, options) => lab.request(...ROUTES[route](model, text, extra), { headers: session(), signal: AbortSignal.timeout(30_000), ...options })

async function alive() {
  assert.equal(lab.exited, undefined, `the gateway died: ${lab.output.slice(-1500)}`)
  const response = await fetch(`${lab.url}/health`)
  assert.equal(response.status, 200)
}

/** Whether a finished stream told its client that something went wrong. */
function streamFailed(route, events) {
  if (route === "chat") return events.some((event) => event?.error)
  if (route === "messages") return events.some((event) => event.type === "error")
  return events.some((event) => event.type === "response.failed")
}

test("malformed and hostile bodies get a clean error or answer", async () => {
  const deep = `${"[".repeat(20_000)}${"]".repeat(20_000)}`
  const bodies = ["", "{", "[]", "null", '"text"', "5", "\u0000", `{"model":${deep}}`]
  const junk = [null, 5, "text", {}, [], [null], [5, "x", null, {}], [{ role: null }], [{ role: "user", content: [null, 5, "x", {}, { type: "text" }, { type: "image_url" }, { type: "file" }, { type: "image" }] }],
    [{ role: "tool" }], [{ role: "assistant", tool_calls: [null, {}, { function: null }] }], [{ type: "function_call" }], [{ type: "message", content: { a: 1 } }]]
  for (const path of ["/v1/chat/completions", "/v1/messages", "/v1/responses", "/v1/messages/count_tokens"]) {
    for (const body of bodies) {
      const response = await lab.request(path, body)
      await response.text()
      assert.ok(response.status >= 400 && response.status < 500, `${path} ${body.slice(0, 20)}: ${response.status}`)
    }
    for (const model of Object.values(MODELS)) {
      for (const value of junk) {
        const response = await lab.request(path, { model, messages: value, input: value, tools: value, tool_choice: value, max_tokens: "x" }, { headers: session() })
        const text = await response.text()
        assert.notEqual(response.status, 500, `${path} ${model} ${JSON.stringify(value)}: ${text.slice(0, 300)}`)
      }
    }
  }
  await alive()
})

test("a body over the limit gets 413 and is not kept in memory", async () => {
  const before = await lab.stats()
  const status = await new Promise((resolve, reject) => {
    const target = new URL(lab.url)
    const request = http.request({ host: target.hostname, port: target.port, path: "/v1/messages", method: "POST", headers: { authorization: `Bearer ${lab.token}` } }, (response) => {
      response.resume()
      resolve(response.statusCode)
    })
    request.on("error", reject)
    const chunk = Buffer.alloc(1024 * 1024, 97)
    let sent = 0
    const write = () => {
      while (sent < 80 && !request.destroyed) {
        sent += 1
        if (!request.write(chunk)) return request.once("drain", write)
      }
      request.end()
    }
    write()
  })
  assert.equal(status, 413)
  await sleep(200)
  const after = await lab.stats()
  assert.ok(after.buffers - before.buffers < 8 * 1024 * 1024, `kept ${(after.buffers - before.buffers) / 1e6} MB`)
})

test("raw socket garbage does not stop the server", async () => {
  const target = new URL(lab.url)
  for (const bytes of ["\x16\x03\x01garbage", "POST /v1/messages HTTP/1.1\r\nContent-Length: 999999\r\n\r\n{", "GET //// HTTP/1.1\r\nHost: x\r\n\r\n", "POST http://[::bad HTTP/1.1\r\n\r\n"]) {
    await new Promise((resolve) => {
      const socket = net.connect(target.port, target.hostname, () => socket.write(bytes))
      socket.on("error", resolve)
      socket.on("close", resolve)
      setTimeout(() => socket.destroy(), 150)
    })
  }
  await alive()
})

test("broken upstreams are reported as errors, never as a finished answer", async () => {
  const cases = {
    chat: ["html", "error", "crash", "truncated", "reset"],
    anthropic: ["html", "error", "crash", "truncated", "reset"],
    gemini: ["html", "error", "crash", "truncated", "reset", "blocked"],
    opencode: ["error", "crash", "truncated"],
    codex: ["error", "crash"],
    antigravity: ["error", "crash"],
  }
  const wrong = []
  for (const [backend, modes] of Object.entries(cases)) {
    for (const mode of modes) {
      for (const route of Object.keys(ROUTES)) {
        // The Chat Completions route relays compatible providers byte by byte.
        if (backend === "chat" && route === "chat" && mode === "truncated") continue
        const response = await send(route, MODELS[backend], `MODE:${mode}`, { stream: true })
        const text = await response.text().catch(() => "CONNECTION_ERROR")
        const failed = !response.ok || text === "CONNECTION_ERROR" || streamFailed(route, sseEvents(text))
        if (!failed) wrong.push(`${route} -> ${backend} ${mode}`)
      }
    }
  }
  assert.deepEqual(wrong, [])
  await alive()
})

test("garbage inside a stream is skipped and the answer survives", async () => {
  for (const backend of ["chat", "anthropic", "gemini", "codex", "antigravity"]) {
    for (const route of ["messages", "responses"]) {
      // Messages providers are relayed byte by byte to Messages clients.
      if (backend === "anthropic" && route === "messages") continue
      const response = await send(route, MODELS[backend], "MODE:garbage", { stream: true })
      const events = sseEvents(await response.text())
      assert.equal(streamFailed(route, events), false, `${route} ${backend}: ${JSON.stringify(events.at(-1))}`)
      assert.match(JSON.stringify(events), /LAB_OK/, `${route} ${backend}`)
    }
  }
})

test("a client that does not read cannot fill the gateway's memory", async () => {
  const target = new URL(lab.url)
  for (const backend of ["chat", "anthropic", "gemini"]) {
    for (const route of Object.keys(ROUTES)) {
      const before = await lab.stats()
      const [path, body] = ROUTES[route](MODELS[backend], "MODE:firehose", { stream: true })
      const request = http.request({ host: target.hostname, port: target.port, path, method: "POST", headers: { authorization: `Bearer ${lab.token}`, "content-type": "application/json", ...session() } })
      request.on("error", () => {})
      const response = await new Promise((resolve) => {
        request.on("response", resolve)
        request.end(JSON.stringify(body))
      })
      response.pause()
      await sleep(900)
      const during = await lab.stats()
      request.destroy()
      const grown = (during.heap + during.buffers - before.heap - before.buffers) / 1e6
      if (report) console.log(`  ${route} -> ${backend}: ${grown.toFixed(1)} MB held for a stalled client`)
      assert.ok(grown < 12, `${route} -> ${backend} held ${grown.toFixed(1)} MB`)
      await sleep(100)
    }
  }
})

test("simultaneous requests of one session do not cancel each other", async () => {
  for (const backend of ["codex", "opencode", "antigravity", "chat"]) {
    const headers = session()
    const texts = await Promise.all(Array.from({ length: 6 }, async (_, index) => {
      const response = await lab.request(...messages(MODELS[backend], `question ${index}`), { headers })
      return response.text()
    }))
    for (const text of texts) assert.match(text, /LAB_OK/, `${backend}: ${text}`)
  }
  // A side request that starts while the main answer is still being written.
  const headers = session()
  const main = lab.request(...messages(MODELS.codex, "main task MODE:slow"), { headers }).then((response) => response.text())
  await sleep(350)
  const side = await (await lab.request(...messages(MODELS.codex, "write a title"), { headers })).text()
  assert.match(side, /LAB_OK/)
  assert.match(await main, /LAB_OK/, "the side request cancelled the main one")
  // Every thread is a process: none may be lost outside the pool.
  let left = Infinity
  for (let i = 0; i < 25 && left > 7; i++) {
    await sleep(200)
    left = (await lab.stats()).handles.ProcessWrap || 0
  }
  assert.ok(left <= 7, `agent processes left: ${left}`)
})

test("two Codex conversations never share a thread", async () => {
  const headers = session()
  const ask = async (list) => JSON.parse(await (await lab.request("/v1/chat/completions", { model: MODELS.codex, messages: list }, { headers })).text()).choices[0].message.content
  const first = await ask([{ role: "user", content: "conversation A" }])
  const other = await ask([{ role: "user", content: "conversation B" }, { role: "assistant", content: "another answer" }, { role: "user", content: "B again" }])
  assert.notEqual(other.match(/pid=(\d+)/)[1], first.match(/pid=(\d+)/)[1], "a different history must start its own thread")
  const next = await ask([{ role: "user", content: "conversation B" }, { role: "assistant", content: "another answer" }, { role: "user", content: "B again" }, { role: "assistant", content: other }, { role: "user", content: "B once more" }])
  assert.equal(next.match(/pid=(\d+)/)[1], other.match(/pid=(\d+)/)[1], "the same history must keep its thread")
})

test("cancelled requests release their work", async () => {
  for (const backend of ["chat", "anthropic", "gemini", "opencode", "codex", "antigravity"]) {
    for (const route of Object.keys(ROUTES)) {
      const controller = new AbortController()
      const request = send(route, MODELS[backend], "MODE:hang", { stream: true }, { signal: controller.signal }).then((response) => response.text())
      setTimeout(() => controller.abort(), 250)
      await assert.rejects(request)
    }
  }
  for (let i = 0; i < 40 && (lab.sessions.size > 0 || lab.eventClients.size > 0); i++) await sleep(100)
  assert.equal(lab.sessions.size, 0, "temporary OpenCode sessions left behind")
  assert.equal(lab.eventClients.size, 0, "OpenCode event streams left open")
  // The same Antigravity runtime must still answer.
  const response = await send("messages", MODELS.antigravity, "still there?")
  assert.match(await response.text(), /LAB_OK/)
})

test("hundreds of requests leave no memory, handles or processes behind", async () => {
  const round = async (count) => {
    const headers = session()
    for (let i = 0; i < count; i++) {
      const jobs = []
      for (const backend of ["chat", "anthropic", "gemini", "opencode"]) {
        for (const route of Object.keys(ROUTES)) {
          jobs.push(send(route, MODELS[backend], `${"filler ".repeat(500)} ${i} MODE:${i % 3 === 0 ? "tools" : "ok"}`, { stream: i % 2 === 0 }).then((response) => response.text()))
        }
      }
      jobs.push(lab.request(...messages(MODELS.antigravity, `same conversation ${i}`), { headers }).then((response) => response.text()))
      jobs.push(lab.request(...messages(MODELS.codex, `one-off ${i}`), { headers }).then((response) => response.text()))
      await Promise.all(jobs)
    }
    await sleep(400)
    return lab.stats()
  }
  await round(15)
  const before = await round(15)
  const after = await round(60)
  const grown = (after.heap + after.buffers - before.heap - before.buffers) / 1e6
  if (report) console.log(`  heap ${(before.heap / 1e6).toFixed(1)} -> ${(after.heap / 1e6).toFixed(1)} MB, handles ${JSON.stringify(before.handles)} -> ${JSON.stringify(after.handles)}`)
  assert.ok(grown < 3, `memory grew ${grown.toFixed(1)} MB in 840 requests`)
  assert.ok((after.handles.ProcessWrap || 0) <= 8, `child processes left: ${JSON.stringify(after.handles)}`)
  assert.equal(lab.sessions.size, 0)
})

let failed = 0
try {
  for (const { name, run } of pending) {
    if (only && !name.includes(only)) continue
    try {
      await run()
      console.log(`ok - ${name}`)
    } catch (error) {
      failed += 1
      console.log(`FAIL - ${name}\n  ${String(error?.message || error).slice(0, 1800)}`)
      await sleep(100)
      if (lab.exited) {
        console.log(`The gateway died (${JSON.stringify(lab.exited)}):\n${lab.output.slice(-3000)}`)
        break
      }
    }
  }
} finally {
  await lab.stop()
}
if (failed > 0) {
  console.error(`Stress: ${failed} checks failed`)
  process.exit(1)
}
console.log("Stress: all checks passed")
