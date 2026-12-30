// Offline test for ChatGPT plan models: a fake OpenAI (OAuth, JWKS, models and
// Responses) behind the real gateway process. No network or real account.

import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { chatGptModelsCacheFile, readCachedChatGptModels } from "../../app/scripts/chatgpt-plan.mjs"
import { listenOnSafePort } from "../../app/scripts/opencode-gateway-adapters.mjs"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const GATEWAY = path.join(ROOT, "app", "scripts", "opencode-gateway.mjs")
const work = fs.mkdtempSync(path.join(os.tmpdir(), "atool-chatgpt-"))
const credentialsFile = path.join(work, "credentials", "chatgpt.json")
const openCodeConfig = path.join(work, "opencode.json")
const TOKEN = "gateway-token"

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 })
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url")
const fake = {
  base: "",
  authorize: undefined,
  requests: [],
  refreshes: 0,
  revoked: [],
  validToken: "",
  tamperIdToken: false,
  rejectCodes: 0,
  scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
}

function idToken(nonce) {
  const now = Math.floor(Date.now() / 1000)
  const head = b64({ alg: "RS256", kid: "k1" })
  const body = b64({ iss: fake.base, aud: "oaiapp_test", sub: "user-1", email: "user@example.com", nonce, iat: now, exp: now + 3600 })
  const signature = crypto.sign("RSA-SHA256", Buffer.from(`${head}.${body}`), privateKey).toString("base64url")
  return `${head}.${fake.tamperIdToken ? b64({ sub: "attacker" }) : body}.${signature}`
}

function sse(res, events) {
  res.writeHead(200, { "content-type": "text/event-stream" })
  for (const event of events) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
  res.end()
}

function responsesFor(body, res) {
  const last = JSON.stringify(body.input.at(-1))
  const usage = { input_tokens: 10, output_tokens: 4, total_tokens: 14, input_tokens_details: { cached_tokens: 6 } }
  if (last.includes("LIMIT")) {
    return sse(res, [
      { type: "response.created", response: {} },
      {
        type: "response.failed",
        response: { error: { code: "subscription_sharing_usage_limit_exceeded", message: "limit" } },
      },
    ])
  }
  if (last.includes("CUT")) {
    return sse(res, [{ type: "response.output_text.delta", output_index: 0, delta: "partial" }])
  }
  if (last.includes("READ_FILE")) {
    const item = { type: "function_call", call_id: "call_1", namespace: "client", name: "Read" }
    return sse(res, [
      { type: "response.output_item.done", output_index: 0, item: { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "ENC" } },
      { type: "response.output_item.added", output_index: 1, item: { ...item, arguments: "" } },
      { type: "response.function_call_arguments.delta", output_index: 1, delta: '{"path":' },
      { type: "response.function_call_arguments.delta", output_index: 1, delta: '"a.txt"}' },
      { type: "response.output_item.done", output_index: 1, item: { ...item, arguments: '{"path":"a.txt"}' } },
      { type: "response.completed", response: { usage } },
    ])
  }
  return sse(res, [
    { type: "response.output_text.delta", output_index: 0, delta: "PLAN_" },
    { type: "response.output_text.delta", output_index: 0, delta: "OK" },
    { type: "response.completed", response: { usage } },
  ])
}

const server = http.createServer(async (req, res) => {
  const chunks = []
  for await (const part of req) chunks.push(part)
  const raw = Buffer.concat(chunks).toString("utf8")
  const url = new URL(req.url, "http://127.0.0.1")
  const json = (status, body) => {
    res.writeHead(status, { "content-type": "application/json" })
    res.end(JSON.stringify(body))
  }
  if (url.pathname === "/.well-known/jwks.json") {
    return json(200, { keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256" }] })
  }
  if (url.pathname === "/api/accounts/oauth/token") {
    const form = new URLSearchParams(raw)
    assert.equal(form.get("client_id"), "oaiapp_test")
    assert.equal(form.get("resource"), "https://api.openai.com/v1")
    if (form.get("grant_type") === "authorization_code") {
      const challenge = crypto.createHash("sha256").update(form.get("code_verifier")).digest("base64url")
      assert.equal(challenge, fake.authorize.get("code_challenge"), "PKCE verifier matches")
      assert.equal(form.get("redirect_uri"), fake.authorize.get("redirect_uri"))
      if (fake.rejectCodes > 0) {
        fake.rejectCodes -= 1
        return json(400, { error: "invalid_grant", error_description: "code rejected" })
      }
      fake.validToken = "access-0"
      return json(200, {
        access_token: "access-0",
        refresh_token: "refresh-0",
        id_token: idToken(fake.authorize.get("nonce")),
        expires_in: 3600,
        scope: fake.scope,
      })
    }
    if (form.get("refresh_token") !== `refresh-${fake.refreshes}`) return json(400, { error: "refresh_token_reused" })
    fake.refreshes += 1
    fake.validToken = `access-${fake.refreshes}`
    return json(200, { access_token: fake.validToken, refresh_token: `refresh-${fake.refreshes}`, expires_in: 3600 })
  }
  if (url.pathname === "/api/accounts/oauth/revoke") {
    fake.revoked.push(new URLSearchParams(raw).get("token"))
    res.writeHead(200)
    return res.end()
  }
  if (req.headers.authorization !== `Bearer ${fake.validToken}`) return json(401, { detail: "bad token" })
  if (url.pathname === "/v1/models") {
    return json(200, {
      models: [
        { slug: "gpt-6-luna", display_name: "GPT-6 Luna", visibility: "list", context_window: 400000 },
        { slug: "internal", display_name: "Hidden", visibility: "hide" },
      ],
    })
  }
  if (url.pathname === "/v1/responses") {
    const body = JSON.parse(raw)
    fake.requests.push(body)
    return responsesFor(body, res)
  }
  json(404, {})
})

function env(overrides = {}) {
  return {
    ...process.env,
    HOME: work,
    USERPROFILE: work,
    ATOOL_CHATGPT_AUTH_URL: fake.base,
    ATOOL_CHATGPT_API_URL: `${fake.base}/v1`,
    ATOOL_CHATGPT_CREDENTIALS: credentialsFile,
    ATOOL_CHATGPT_NO_BROWSER: "1",
    ATOOL_OPENCODE_GATEWAY_STATE: path.join(work, "state.json"),
    ATOOL_ANTIGRAVITY_CONFIG: path.join(work, "antigravity.json"),
    ATOOL_OPENCODE_CONFIG: openCodeConfig,
    ...overrides,
  }
}

function start(args, overrides) {
  const child = spawn(process.execPath, [GATEWAY, ...args], { env: env(overrides), windowsHide: true })
  const run = { child, output: "" }
  child.stdout.on("data", (part) => (run.output += part))
  child.stderr.on("data", (part) => (run.output += part))
  run.done = new Promise((resolve) => child.on("close", resolve))
  run.waitFor = async (pattern) => {
    for (let i = 0; i < 300; i++) {
      const match = run.output.match(pattern)
      if (match) return match
      if (child.exitCode !== null) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw new Error(`did not see ${pattern} in:\n${run.output}`)
  }
  return run
}

async function command(args, expected = 0, overrides) {
  const run = start(args, overrides)
  const status = await run.done
  assert.equal(status, expected, `${args.join(" ")} exited ${status}:\n${run.output}`)
  return run.output
}

// Plays the user approving (or declining) in the browser.
async function login(result = { code: "code-1", client_id: "oaiapp_test" }) {
  const run = start(["--chatgpt-login"])
  const [link] = await run.waitFor(/http:\/\/127\.0\.0\.1:\d+\/api\/accounts\/authorize\S+/)
  fake.authorize = new URL(link).searchParams
  const callback = new URL(fake.authorize.get("redirect_uri"))
  callback.search = new URLSearchParams({ state: "forged", ...result }).toString()
  assert.equal((await fetch(callback)).status, 400, "forged state is rejected")
  callback.searchParams.set("state", fake.authorize.get("state"))
  await fetch(callback)
  return { status: await run.done, output: run.output }
}

const readCredentials = () => JSON.parse(fs.readFileSync(credentialsFile, "utf8"))
const tools = [{ type: "function", function: { name: "Read", description: "Read a file", parameters: { type: "object" } } }]
let gateway

try {
  fake.base = `http://127.0.0.1:${await listenOnSafePort(server)}`

  // Sign-in: declined, tampered identity, remote override, then approved.
  assert.match(await command(["--chatgpt-status"]), /not connected/)
  assert.match(await command(["--provider", "chatgpt", "--list-models"], 1), /atool login chatgpt/)
  const declined = await login({ error: "access_denied" })
  assert.equal(declined.status, 1)
  assert.match(declined.output, /declined/)
  fake.tamperIdToken = true
  const tampered = await login()
  assert.equal(tampered.status, 1)
  assert.match(tampered.output, /signature is invalid/)
  assert.equal(readCredentials().access_token, undefined, "failed sign-in stores no tokens")
  fake.tamperIdToken = false
  assert.match(
    await command(["--chatgpt-login"], 1, { ATOOL_CHATGPT_AUTH_URL: "https://evil.example" }),
    /only accepts http:\/\/127\.0\.0\.1/,
  )
  const hostId = readCredentials().ext_agent_host_id

  // A rejected code is retried once with the client ID that was just issued.
  fake.rejectCodes = 1
  const retried = start(["--chatgpt-login"])
  const approve = async (pattern) => {
    const [, link] = await retried.waitFor(pattern)
    fake.authorize = new URL(link).searchParams
    const callback = new URL(fake.authorize.get("redirect_uri"))
    callback.search = new URLSearchParams({ state: fake.authorize.get("state"), code: "c", client_id: "oaiapp_test" }).toString()
    await fetch(callback)
  }
  await approve(/(http:\S+authorize\S+)/)
  await approve(/code rejected[\s\S]*?(http:\S+authorize\S+)/)
  assert.equal(await retried.done, 0, retried.output)
  assert.equal(fake.authorize.get("client_id"), "oaiapp_test")
  assert.equal(fake.authorize.get("agent_name_hint"), null)
  await command(["--chatgpt-logout", "--forget"])
  fake.revoked.length = 0
  const approved = await login()
  assert.equal(approved.status, 0, approved.output)
  assert.match(approved.output, /You're using your ChatGPT plan/)
  assert.doesNotMatch(approved.output, /access-0|refresh-0/, "tokens are never printed")
  assert.equal(fake.authorize.get("client_id"), "dynamic_agent_client")
  assert.equal(fake.authorize.get("agent_name_hint"), "ATool")
  assert.equal(fake.authorize.get("ext_agent_host_id"), hostId, "host ID is stable")
  assert.equal(readCredentials().client_id, "oaiapp_test")
  if (process.platform !== "win32") assert.equal(fs.statSync(credentialsFile).mode & 0o777, 0o600)

  const listed = await command(["--provider", "chatgpt", "--list-models"])
  assert.match(listed, /chatgpt\/gpt-6-luna/)
  assert.doesNotMatch(listed, /internal/)

  gateway = start(["--provider", "chatgpt", "--port", "0", "--token", TOKEN])
  const [, base] = await gateway.waitFor(/listening on (http:\/\/127\.0\.0\.1:\d+)/)
  const call = (pathname, body) =>
    fetch(`${base}${pathname}`, {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify({ model: "chatgpt/gpt-6-luna", ...body }) } : {}),
    })

  const discovery = await (await call("/v1/chatgpt-models")).json()
  assert.deepEqual(discovery.data.map((model) => model.id), ["gpt-6-luna"])

  // The calling harness's system prompt and settings reach the model unchanged.
  const plain = await (
    await call("/v1/chat/completions", {
      messages: [{ role: "system", content: "HARNESS PROMPT" }, { role: "user", content: "hi" }],
      temperature: 0.2,
      max_tokens: 50,
      stop: ["x"],
    })
  ).json()
  assert.equal(plain.choices[0].message.content, "PLAN_OK")
  assert.equal(plain.usage.prompt_tokens_details.cached_tokens, 6)
  const sent = fake.requests.at(-1)
  assert.equal(sent.instructions, "HARNESS PROMPT")
  assert.equal(sent.model, "gpt-6-luna")
  assert.equal(sent.store, false)
  assert.equal(sent.stream, true)
  for (const field of ["temperature", "max_tokens", "max_output_tokens", "stop"]) assert.equal(field in sent, false, field)

  // Tool round trip as Antigravity/OpenCode do it (Chat Completions stream).
  const user = { role: "user", content: "READ_FILE" }
  const streamed = await (await call("/v1/chat/completions", { stream: true, messages: [user], tools })).text()
  const deltas = streamed
    .split("\n")
    .filter((line) => line.startsWith("data: {"))
    .map((line) => JSON.parse(line.slice(6)))
  const toolDeltas = deltas.flatMap((item) => item.choices[0].delta.tool_calls || [])
  assert.equal(toolDeltas[0].id, "call_1")
  assert.equal(toolDeltas[0].function.name, "Read")
  assert.equal(toolDeltas.map((item) => item.function.arguments).join(""), '{"path":"a.txt"}')
  assert.equal(deltas.at(-1).choices[0].finish_reason, "tool_calls")
  assert.match(streamed, /data: \[DONE\]/)
  assert.equal(fake.requests.at(-1).tools[0].type, "namespace")
  assert.equal(fake.requests.at(-1).tools[0].tools[0].name, "Read")

  const followUp = await call("/v1/chat/completions", {
    messages: [
      user,
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "call_1", type: "function", function: { name: "Read", arguments: '{"path":"a.txt"}' } }],
      },
      { role: "tool", tool_call_id: "call_1", content: "file text" },
    ],
    tools,
  })
  assert.equal(followUp.status, 200)
  const replayed = fake.requests.at(-1).input
  assert.deepEqual(replayed.map((item) => item.type), ["message", "reasoning", "function_call", "function_call_output"])
  assert.equal(replayed[1].encrypted_content, "ENC", "reasoning returns with its tool result")
  assert.equal(replayed[2].namespace, "client")
  assert.equal(replayed[3].output, "file text")

  // Forced tools are expressed without relying on a namespaced tool_choice.
  await call("/v1/chat/completions", {
    messages: [{ role: "user", content: "hi" }],
    tools: [...tools, { type: "function", function: { name: "Other" } }],
    tool_choice: { type: "function", function: { name: "Other" } },
  })
  assert.equal(fake.requests.at(-1).tool_choice, "required")
  assert.deepEqual(fake.requests.at(-1).tools[0].tools.map((tool) => tool.name), ["Other"])

  // Claude Code: Anthropic Messages with its own system prompt and tools.
  const anthropic = await (
    await call("/v1/messages", {
      max_tokens: 100,
      system: "CLAUDE CODE PROMPT",
      messages: [{ role: "user", content: "READ_FILE" }],
      tools: [{ name: "Read", input_schema: { type: "object" } }],
    })
  ).json()
  assert.equal(anthropic.stop_reason, "tool_use")
  assert.deepEqual(anthropic.content[0], { type: "tool_use", id: "call_1", name: "Read", input: { path: "a.txt" } })
  assert.equal(fake.requests.at(-1).instructions, "CLAUDE CODE PROMPT")

  // Usage limits keep their status and point to ChatGPT settings.
  for (const stream of [true, false]) {
    const limited = await call("/v1/chat/completions", { stream, messages: [{ role: "user", content: "LIMIT" }] })
    assert.equal(limited.status, 429)
    assert.match((await limited.json()).error.message, /chatgpt\.com\/settings\/usage/)
  }
  // A truncated stream must not look like a finished answer.
  const cut = await (await call("/v1/chat/completions", { stream: true, messages: [{ role: "user", content: "CUT" }] })).text()
  assert.match(cut, /ended before it was complete/)
  assert.doesNotMatch(cut, /"finish_reason":"stop"/)
  const cutAnthropic = await (
    await call("/v1/messages", { stream: true, max_tokens: 9, messages: [{ role: "user", content: "CUT" }] })
  ).text()
  assert.match(cutAnthropic, /event: error/)
  assert.doesNotMatch(cutAnthropic, /message_stop/)

  // Concurrent requests with a rejected token renew it exactly once.
  fake.validToken = "rotated-elsewhere"
  const hello = { messages: [{ role: "user", content: "hi" }] }
  const parallel = await Promise.all([1, 2, 3].map(() => call("/v1/chat/completions", hello)))
  assert.deepEqual(parallel.map((response) => response.status), [200, 200, 200])
  assert.equal(fake.refreshes, 1)
  assert.equal(readCredentials().refresh_token, "refresh-1", "rotated refresh token is saved")

  // OpenCode provider: configure, then restore exactly.
  const original = { plugins: ["keep"], providers: { other: { name: "Other" } } }
  fs.writeFileSync(openCodeConfig, JSON.stringify(original))
  await command(["--configure-opencode-chatgpt", "--port", "8788", "--token", TOKEN])
  const configured = JSON.parse(fs.readFileSync(openCodeConfig, "utf8"))
  assert.equal(configured.providers.chatgpt.settings.baseURL, "http://127.0.0.1:8788/v1")
  assert.equal(configured.providers.chatgpt.discovery.path, "/v1/chatgpt-models")
  await command(["--remove-opencode-chatgpt"])
  assert.deepEqual(JSON.parse(fs.readFileSync(openCodeConfig, "utf8")), original)

  // Discovery writes a metadata-only model cache so cold OpenCode boots have models synchronously.
  const prevCredsEnv = process.env.ATOOL_CHATGPT_CREDENTIALS
  process.env.ATOOL_CHATGPT_CREDENTIALS = credentialsFile
  try {
    assert.ok(fs.existsSync(chatGptModelsCacheFile()), "ChatGPT model cache file written on discovery")
    const cachedModels = readCachedChatGptModels()
    assert.deepEqual(cachedModels.map((m) => m.id), ["gpt-6-luna"], "readCachedChatGptModels returns visible ChatGPT models")
  } finally {
    if (prevCredsEnv === undefined) delete process.env.ATOOL_CHATGPT_CREDENTIALS
    else process.env.ATOOL_CHATGPT_CREDENTIALS = prevCredsEnv
  }

  // Sign-out revokes, clears tokens and keeps the registration for next time.
  assert.match(await command(["--chatgpt-logout"]), /disconnected/)
  assert.deepEqual(fake.revoked, ["refresh-1"])
  assert.ok(!fs.existsSync(path.join(path.dirname(credentialsFile), "chatgpt-plan-models.json")), "logout clears ChatGPT model cache")
  const after = readCredentials()
  assert.equal(after.client_id, "oaiapp_test")
  for (const key of ["access_token", "refresh_token", "id_token"]) assert.equal(after[key], undefined)
  assert.equal((await call("/v1/chat/completions", hello)).status, 401)

  // Signing in without plan permission is not treated as connected.
  fake.scope = "openid profile email offline_access"
  const identityOnly = await login({ code: "code-2" })
  assert.equal(identityOnly.status, 1)
  assert.equal(fake.authorize.get("client_id"), "oaiapp_test", "returning sign-in reuses the client")
  assert.equal(fake.authorize.get("agent_name_hint"), null)
  assert.equal((await call("/v1/chat/completions", hello)).status, 403)

  console.log("SMOKE CHATGPT PLAN OK", process.platform)
} finally {
  gateway?.child.kill()
  await gateway?.done
  server.closeAllConnections()
  server.close()
  fs.rmSync(work, { recursive: true, force: true })
}
