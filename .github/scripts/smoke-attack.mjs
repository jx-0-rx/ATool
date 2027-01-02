// Attacks every harness connection inside the isolated lab: requests without the
// key, malicious web pages, hostile attachments and tools, mixed conversations and
// crashed agents. No accounts and no outside network.
import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import { fetchUpstream } from "../../app/scripts/gateway/http-util.mjs"
import { openCodeReady } from "../../app/scripts/opencode-ready.mjs"
import { MODELS, startLab } from "./harness-lab.mjs"

const lab = await startLab()
const problems = []
let passed = 0
const session = () => ({ "x-opencode-session": `ses_${Math.random().toString(36).slice(2)}` })
const ROUTES = {
  chat: (model, content, extra = {}) => ["/v1/chat/completions", { model, messages: [{ role: "user", content }], ...extra }],
  messages: (model, content, extra = {}) => ["/v1/messages", { model, max_tokens: 100, messages: [{ role: "user", content }], ...extra }],
  responses: (model, content, extra = {}) => ["/v1/responses", { model, input: [{ type: "message", role: "user", content }], ...extra }],
}
const post = (route, model, content, extra, headers = session()) =>
  lab.request(...ROUTES[route](model, content, extra), { headers, signal: AbortSignal.timeout(20_000) })

async function test(name, run) {
  try {
    await run()
    const health = await fetch(`${lab.url}/health`)
    assert.equal(health.status, 200)
    assert.equal(lab.exited, undefined, `the gateway died: ${lab.output.slice(-1500)}`)
    passed += 1
    console.log(`ok - ${name}`)
  } catch (error) {
    problems.push(name)
    console.error(`FAILED - ${name}\n${String(error?.stack || error).slice(0, 3500)}`)
  }
}

/** Sends the bytes as they are, for paths and headers that fetch would fix. */
function raw(text) {
  const target = new URL(lab.url)
  return new Promise((resolve) => {
    let answer = ""
    const socket = net.connect(target.port, target.hostname, () => socket.write(text))
    socket.on("data", (chunk) => (answer += chunk))
    socket.on("error", () => resolve(answer))
    socket.on("close", () => resolve(answer))
    setTimeout(() => socket.destroy(), 400)
  })
}

await test("nothing is served without the exact key", async () => {
  const keys = [undefined, "", "Bearer", "Bearer ", `Bearer ${lab.token.slice(0, -1)}`, `Bearer ${lab.token}x`, `bearer  ${lab.token} `, "Bearer undefined", "Bearer null", `Basic ${Buffer.from(`x:${lab.token}`).toString("base64")}`]
  const paths = ["/v1/models", "/models", "/v1beta/models", "/v1/codex-models", "/v1/messages", "/v1/responses", "/v1/chat/completions", "/v1beta/models/x:generateContent", "/v1/models?key=", "/v1/models?key=wrong", "//v1/models", "/v1/../v1/models", "/%761/models", "/health/../v1/models"]
  for (const path of paths) {
    for (const key of keys) {
      for (const method of ["GET", "POST"]) {
        const response = await fetch(`${lab.url}${path}`, { method, headers: key === undefined ? {} : { authorization: key }, ...(method === "POST" ? { body: "{}" } : {}) })
        const text = await response.text()
        assert.ok(response.status === 401, `${method} ${path} ${key}: ${response.status} ${text.slice(0, 120)}`)
      }
    }
  }
  const health = await (await fetch(`${lab.url}/health`)).json()
  assert.deepEqual(Object.keys(health).sort(), ["ok", "service"])
})

await test("a web page cannot use the gateway from the browser", async () => {
  for (const method of ["OPTIONS", "GET", "POST"]) {
    const answer = await raw(`${method} /v1/chat/completions HTTP/1.1\r\nHost: evil.example\r\nOrigin: https://evil.example\r\nAccess-Control-Request-Method: POST\r\nAccess-Control-Request-Headers: authorization\r\nContent-Length: 0\r\n\r\n`)
    assert.match(answer, /^HTTP\/1\.1 401/, answer.slice(0, 200))
    assert.doesNotMatch(answer, /access-control-allow/i)
  }
})

await test("the key is private and never appears in errors or logs", async () => {
  const started = lab.output.length
  if (process.platform !== "win32") assert.equal(fs.statSync(lab.files.state).mode & 0o077, 0, "state file readable by other users")
  for (const route of Object.keys(ROUTES)) {
    for (const model of [...Object.values(MODELS), "nope/none"]) {
      const text = await (await post(route, model, "MODE:error")).text()
      assert.ok(!text.includes(lab.token), `${route} ${model} leaks the key`)
    }
  }
  // The start message shows the key once, with the instructions to connect by hand.
  assert.ok(!lab.output.slice(started).includes(lab.token), "the key was logged")
})

// A server on the private network that no attachment may reach.
let hits = 0
const canary = http.createServer((req, res) => {
  hits += 1
  res.end("CANARY_SECRET")
})
await new Promise((resolve) => canary.listen(0, "127.0.0.1", resolve))
const canaryUrl = `http://127.0.0.1:${canary.address().port}/secret.png`
const secretFile = `${lab.work}/secret.txt`
fs.writeFileSync(secretFile, "FILE_SECRET_42")
const fileUrl = `file:///${secretFile.replace(/\\/g, "/").replace(/^\//, "")}`
const big = Buffer.alloc(9 * 1024 * 1024, 65).toString("base64")
const ATTACHMENTS = {
  "bad base64": "data:image/png;base64,%%%not-base64%%%",
  "no base64": "data:image/png,plain",
  "empty data": "data:image/png;base64,",
  "no type": `data:;base64,${Buffer.from("hi").toString("base64")}`,
  "strange type": "data:../../etc/passwd;base64,QUJD",
  "private address": canaryUrl,
  "local file": fileUrl,
  "javascript address": "javascript:alert(1)",
  "9 MB": `data:image/png;base64,${big}`,
}
const attachmentParts = {
  chat: (url, name) => [
    { type: "text", text: "look" },
    { type: "image_url", image_url: { url } },
    { type: "file", file: { filename: name, file_data: url } },
    { type: "video_url", video_url: { url } },
    { type: "input_audio", input_audio: { data: url, format: "../wav" } },
  ],
  messages: (url, name) => [
    { type: "text", text: "look" },
    { type: "image", source: /^data:/.test(url) ? { type: "base64", media_type: url.slice(5).split(/[;,]/)[0], data: url.split(",")[1] } : { type: "url", url } },
    { type: "document", title: name, source: { type: "url", url } },
  ],
  responses: (url, name) => [
    { type: "input_text", text: "look" },
    { type: "input_image", image_url: url },
    { type: "input_file", filename: name, file_data: url },
  ],
}

await test("hostile attachments never crash a harness, read local files or reach the private network", async () => {
  const bad = []
  for (const [label, url] of Object.entries(ATTACHMENTS)) {
    // One app at a time: this process also plays every provider and would run out of memory.
    for (const route of Object.keys(ROUTES)) {
      await Promise.all(
        Object.entries(MODELS).map(async ([backend, model]) => {
          try {
            const response = await post(route, model, attachmentParts[route](url, '../../..\\evil"\r\nX-Injected: 1\u0000.png'))
            const text = await response.text()
            if (response.status >= 500) bad.push(`${label} ${route} -> ${backend}: ${response.status} ${text.slice(0, 160)}`)
            if (/CANARY_SECRET|FILE_SECRET_42/.test(text)) bad.push(`${label} ${route} -> ${backend}: secret returned`)
          } catch (error) {
            bad.push(`${label} ${route} -> ${backend}: ${error.message}`)
          }
        }),
      )
    }
  }
  for (const kind of ["chat", "anthropic", "gemini", "responses", "opencode", "codex", "antigravity"]) {
    if (/CANARY_SECRET|FILE_SECRET_42/.test(lab.receivedBy(kind))) bad.push(`${kind} received a secret`)
  }
  assert.deepEqual(bad, [])
  assert.equal(hits, 0, "the private server was contacted")
  assert.equal({}.polluted, undefined)
})

await test("hostile tools and histories get an answer or a clean error", async () => {
  const schema = { type: "object", properties: { a: { type: ["string", "null"], enum: [null, "x"], $ref: "#/$defs/loop" } }, $defs: { loop: { $ref: "#/$defs/loop" } } }
  const names = ["a".repeat(300), "", "__proto__", "constructor", "ñ tool/with spaces", "mcp__x__y", "exec_command", "a", "a"]
  const chatTools = names.map((name) => ({ type: "function", function: { name, description: "x".repeat(5000), parameters: schema } }))
  const many = Array.from({ length: 600 }, (_, index) => ({ type: "function", function: { name: `tool_${index}`, parameters: { type: "object" } } }))
  const polluted = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}')
  const histories = [
    [{ role: "tool", tool_call_id: "ghost", content: "orphan" }, { role: "user", content: "hi" }],
    [{ role: "assistant", content: null, tool_calls: [{ id: "1", type: "function", function: { name: "a", arguments: "{broken" } }] }, { role: "user", content: "no result" }],
    [{ role: "assistant", content: "first" }, { role: "assistant", content: "" }, { role: "user", content: "hi" }],
    [{ role: "system", content: "only system" }],
    [{ role: "user", content: "\ud800 lone surrogate \u0000 \u202e" }],
    Array.from({ length: 3000 }, (_, index) => ({ role: index % 2 ? "assistant" : "user", content: `m${index}` })).concat({ role: "user", content: "end" }),
  ]
  const bad = []
  for (const [backend, model] of Object.entries(MODELS)) {
    const cases = [
      ...[chatTools, many].map((tools) => ({ tools, messages: [{ role: "user", content: "hi" }] })),
      ...histories.map((messages) => ({ messages })),
      { messages: [{ role: "user", content: "hi" }], metadata: polluted, ...polluted },
    ]
    for (const [index, body] of cases.entries()) {
      for (const stream of [false, true]) {
        try {
          const response = await lab.request("/v1/chat/completions", { model, stream, ...body }, { headers: session(), signal: AbortSignal.timeout(20_000) })
          const text = await response.text()
          if (response.status >= 500) bad.push(`${backend} case ${index}: ${response.status} ${text.slice(0, 200)}`)
          else if (response.ok && !text.trim()) bad.push(`${backend} case ${index}: empty answer`)
        } catch (error) {
          bad.push(`${backend} case ${index}: ${error.message}`)
        }
      }
    }
  }
  assert.deepEqual(bad, [])
})

await test("every harness works again right after its agent crashes", async () => {
  const bad = []
  for (const backend of ["opencode", "codex", "antigravity", "anthropic", "gemini", "chat"]) {
    for (const route of Object.keys(ROUTES)) {
      const headers = session()
      await (await post(route, MODELS[backend], "MODE:crash", {}, headers)).text().catch(() => {})
      for (const next of [headers, session()]) {
        const response = await post(route, MODELS[backend], "again", {}, next).catch((error) => ({ status: error.message, text: async () => "" }))
        const text = await response.text()
        if (response.status !== 200 || !/LAB_OK/.test(text)) bad.push(`${route} -> ${backend}: ${response.status} ${text.slice(0, 160)}`)
      }
    }
  }
  assert.deepEqual(bad, [])
})

await test("conversations that start the same way never see each other", async () => {
  const bad = []
  for (const backend of ["codex", "antigravity", "opencode"]) {
    lab.clearReceived()
    // Two windows of an app that sends no session ID, both starting with "hi".
    const turn = (secret, last) => lab.request("/v1/chat/completions", { model: MODELS[backend], messages: [{ role: "user", content: "hi" }, { role: "assistant", content: `noted ${secret}` }, { role: "user", content: last }] }, { signal: AbortSignal.timeout(20_000) })
    await (await turn("SECRET_ALPHA", "one")).text()
    await (await turn("SECRET_BETA", "two")).text()
    const log = lab.receivedBy(backend).split("\n").filter(Boolean)
    const sessionOf = (marker) => {
      const line = log.find((item) => item.includes(marker) && /session\/prompt|turn\/start|sessionID/.test(item))
      const parsed = line ? JSON.parse(line) : undefined
      return parsed?.params?.sessionId ?? parsed?.params?.threadId ?? parsed?.sessionID
    }
    const [alpha, beta] = [sessionOf("one"), sessionOf("two")]
    if (backend !== "codex") assert.ok(alpha && beta, `${backend}: session not found in the log`)
    if (alpha && alpha === beta && !backend.startsWith("codex")) bad.push(`${backend}: both conversations used session ${alpha}`)
  }
  assert.deepEqual(bad, [])
})

await test("half-open and slow connections do not block the others", async () => {
  const target = new URL(lab.url)
  const sockets = Array.from({ length: 300 }, () => {
    const socket = net.connect(target.port, target.hostname, () => socket.write(`POST /v1/messages HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${lab.token}\r\nContent-Length: 1000000\r\n\r\n{`))
    socket.on("error", () => {})
    return socket
  })
  const started = Date.now()
  const response = await post("messages", MODELS.anthropic, "hi")
  assert.equal(response.status, 200)
  await response.text()
  assert.ok(Date.now() - started < 5_000)
  for (const socket of sockets) socket.destroy()
})

await test("a provider that closed an idle connection gets the request again", async () => {
  // Answers the first request and drops the connection when it is used again.
  let calls = 0
  const flaky = http.createServer((req, res) => {
    calls += 1
    if (calls === 2) return req.socket.resetAndDestroy()
    req.resume()
    res.end("{}")
  })
  await new Promise((resolve) => flaky.listen(0, "127.0.0.1", resolve))
  const url = `http://127.0.0.1:${flaky.address().port}/`
  const send = () => fetchUpstream(url, { method: "POST", body: "{}" }).then((response) => response.text())
  assert.equal(await send(), "{}")
  assert.equal(await send(), "{}")
  assert.equal(calls, 3)
  flaky.close()
  await assert.rejects(fetchUpstream("http://127.0.0.1:1/", { method: "POST", body: "{}" }))
})

await test("the models of OpenCode are read once its plugins have loaded", async () => {
  let asked = 0
  const starting = http.createServer((req, res) => {
    asked += 1
    res.end(JSON.stringify({ data: asked < 4 ? [] : [{ id: "ready" }] }))
  })
  await new Promise((resolve) => starting.listen(0, "127.0.0.1", resolve))
  const service = { url: `http://127.0.0.1:${starting.address().port}`, password: "x" }
  await openCodeReady(service, "/api/session")
  assert.equal(asked, 0)
  await openCodeReady(service, "/api/model")
  assert.equal(asked, 4)
  starting.closeAllConnections()
  starting.close()
  // A closed or older server is not waited for.
  const since = Date.now()
  await openCodeReady({ url: "http://127.0.0.1:1", password: "x" }, "/api/provider")
  assert.ok(Date.now() - since < 4_000)
})

await test("agy gets the sign-in of each remote MCP server, and no other", async () => {
  const { withMcpSignIns } = await import(new URL("../../app/src/acp-client.ts", import.meta.url).href)
  const values = { one: { type: "oauth", access: "token-one" }, shared: { type: "oauth", access: "token-shared" } }
  const ctx = {
    mcp: { list: async () => ({ data: [{ name: "signed", integrationID: "one" }, { name: "company", integrationID: "shared" }, { name: "out", integrationID: "none" }, { name: "broken", integrationID: "broken" }] }) },
    integration: {
      connection: {
        active: async (id) => (id === "none" ? undefined : { id }),
        resolve: async ({ id }) => {
          if (id === "broken") throw new Error("could not renew")
          return values[id]
        },
      },
    },
  }
  const remote = (name, headers = []) => ({ type: "http", name, url: "https://example.com/mcp", headers })
  const own = [{ name: "authorization", value: "Bearer mine" }]
  const local = { name: "local", command: "node", args: [], env: [] }
  const servers = [local, remote("signed", [{ name: "X-A", value: "1" }]), remote("company"), remote("out"), remote("broken"), { ...remote("signed"), headers: own }, remote("unknown")]
  const result = await withMcpSignIns(ctx, servers)
  assert.deepEqual(
    result.map((server) => server.headers?.find((header) => /^authorization$/i.test(header.name))?.value),
    [undefined, "Bearer token-one", "Bearer token-shared", undefined, undefined, "Bearer mine", undefined],
  )
  assert.equal(servers[1].headers.length, 1, "the configured list is not changed")
  assert.equal(await withMcpSignIns({}, servers), servers)
})

canary.close()
await lab.stop()
console.log(problems.length > 0 ? `Attack: ${problems.length} groups failed` : `Attack: ${passed} groups passed`)
process.exit(problems.length > 0 ? 1 : 0)
