// Direct mode must find the session that `agy login` saved on any computer: each
// system keyring, both account slots and the file used by WSL, SSH and containers.
// Offline, with synthetic credentials. Runs with Node.js 24.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"

const { AntigravityRenewalUnavailableError, AntigravitySignedOutError, checkDirectCredential, DirectTokenProvider, readAntigravityCredential } = await import(new URL("../../app/src/agy-auth.ts", import.meta.url).href)
const work = fs.mkdtempSync(path.join(os.tmpdir(), "atool-direct-auth-"))
let passed = 0
let homes = 0

const HOUR = 3_600_000
const credential = (name, hours = 1) =>
  JSON.stringify({
    token: { access_token: `token-${name}`, refresh_token: `refresh-${name}`, expiry: new Date(Date.now() + hours * HOUR).toISOString() },
    auth_method: "consumer",
  })

/** A home folder with the given files under ~/.gemini. */
function home(files = {}) {
  const dir = path.join(work, `home-${++homes}`)
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(dir, ".gemini", name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }
  return dir
}

/** A keyring that only answers to the names go-keyring really uses. */
function keyring(platform, entries) {
  return async (command, args) => {
    if (platform === "win32") {
      const target = /::Read\("([^"]+)"\)/.exec(args.at(-1))?.[1]
      const value = entries[target?.replace(/^gemini:/, "")]
      return target?.startsWith("gemini:") && value ? Buffer.from(value).toString("base64") : ""
    }
    const option = (name) => args[args.indexOf(name) + 1]
    if (platform === "darwin") {
      assert.equal(command, "/usr/bin/security")
      const value = option("-s") === "gemini" ? entries[option("-a")] : undefined
      if (!value) throw Object.assign(new Error("not found"), { code: 44, stderr: "could not be found in the keychain." })
      return `go-keyring-base64:${Buffer.from(value).toString("base64")}`
    }
    assert.equal(command, "secret-tool")
    const value = option("service") === "gemini" ? entries[option("username")] : undefined
    if (!value) throw Object.assign(new Error("not found"), { code: 1, stderr: "" })
    return value
  }
}

const desktop = { DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" }
const MARKER = "antigravity-unified-session"
const FILE = "antigravity-cli/antigravity-oauth-token"
const read = async (options) => (await readAntigravityCredential({ env: desktop, isolatedLinux: false, ...options })).accessToken
async function test(name, run) {
  await run()
  passed += 1
  console.log(`ok - ${name}`)
}

try {
  for (const platform of ["win32", "darwin", "linux"]) {
    await test(`${platform}: unified and legacy keyring sessions`, async () => {
      const both = { "antigravity-unified": credential("unified"), antigravity: credential("legacy") }
      assert.equal(await read({ platform, homeDir: home({ [MARKER]: "" }), run: keyring(platform, both) }), "token-unified")
      assert.equal(await read({ platform, homeDir: home(), run: keyring(platform, { antigravity: both.antigravity }) }), "token-legacy")
      assert.equal(await read({ platform, homeDir: home(), run: keyring(platform, { "antigravity-unified": both["antigravity-unified"] }) }), "token-unified")
    })
  }

  await test("without a marker the session that is still being refreshed wins", async () => {
    const run = keyring("win32", { "antigravity-unified": credential("unified", -48), antigravity: credential("legacy", 1) })
    assert.equal(await read({ platform: "win32", homeDir: home(), run }), "token-legacy")
  })

  await test("with a marker, a session from an older sign-in is never used", async () => {
    const run = keyring("win32", { antigravity: credential("other-account") })
    await assert.rejects(() => read({ platform: "win32", homeDir: home({ [MARKER]: "" }), run }), /agy login/)
  })

  await test("WSL, SSH, containers and forced file storage read agy's file first", async () => {
    const run = keyring("linux", { "antigravity-unified": credential("keyring") })
    const homeDir = home({ [`${FILE}-unified`]: credential("file"), [`${FILE}-unified-session`]: "" })
    for (const options of [
      { env: { ...desktop, WSL_DISTRO_NAME: "Ubuntu" } },
      { env: { ...desktop, SSH_CONNECTION: "1" } },
      { env: { ...desktop, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "true" } },
      { isolatedLinux: true },
      { env: { XDG_RUNTIME_DIR: path.join(work, "no-bus") } },
    ]) {
      assert.equal(await read({ platform: "linux", homeDir, run, ...options }), "token-file")
    }
    assert.equal(await read({ platform: "linux", homeDir, run }), "token-keyring")
  })

  await test("a missing secret-tool still finds the file, and explains itself when there is none", async () => {
    const run = async () => {
      throw Object.assign(new Error("spawn secret-tool ENOENT"), { code: "ENOENT" })
    }
    assert.equal(await read({ platform: "linux", homeDir: home({ [FILE]: credential("file") }), run }), "token-file")
    await assert.rejects(() => read({ platform: "linux", homeDir: home(), run }), /secret-tool \(libsecret-tools/)
    // agy does not use the keyring on WSL, so installing secret-tool would not help.
    const wsl = await checkDirectCredential({ platform: "linux", env: { WSL_DISTRO_NAME: "Ubuntu" }, homeDir: home(), run })
    assert.match(wsl.error, /No saved session was found\. Run .agy login/)
  })

  await test("errors never contain the script or the credential", async () => {
    const run = async (_command, args) => {
      throw Object.assign(new Error(`Command failed: ${args.join(" ")}`), { code: 1, stderr: "Add-Type is not allowed\nat line 1" })
    }
    const blocked = await checkDirectCredential({ platform: "win32", env: {}, homeDir: home(), run })
    assert.equal(blocked.ok, false)
    assert.match(blocked.error, /Add-Type is not allowed/)
    assert.doesNotMatch(blocked.error, /DllImport/)
    const broken = await checkDirectCredential({
      platform: "win32", env: {}, homeDir: home({ [FILE]: 'secret-value{"token"' }), run: async () => "",
    })
    assert.match(broken.error, /invalid JSON/)
    assert.doesNotMatch(broken.error, /secret-value/)
    const good = await checkDirectCredential({ platform: "win32", env: {}, homeDir: home(), run: keyring("win32", { antigravity: credential("x") }) })
    assert.doesNotMatch(JSON.stringify(good), /token-x|refresh-x/)
  })

  // A session that worked and has to be renewed two hours later.
  const renewal = async ({ read = (_n, saved) => saved, google }) => {
    let now = Date.now()
    const calls = { reads: 0, google: [] }
    const saved = { accessToken: "first", refreshToken: "refresh-1", expiresAt: now + HOUR }
    const provider = new DirectTokenProvider({
      now: () => now,
      sleep: async () => {},
      readCredential: async () => read(++calls.reads, saved),
      fetch: async (_url, init) => {
        calls.google.push(new URLSearchParams(init.body).get("refresh_token"))
        return google(calls.google.length)
      },
    })
    assert.equal(await provider.getAccessToken(), "first")
    now += 2 * HOUR
    return { provider, calls, wait: (hours) => (now += hours * HOUR) }
  }
  const renewed = () => Response.json({ access_token: "renewed", expires_in: 3600 })
  const rejected = () => Response.json({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, { status: 400 })

  await test("a credential store that fails for a moment does not end the session", async () => {
    const once = await renewal({ google: renewed, read: (n, saved) => { if (n === 2) throw new AntigravitySignedOutError("empty"); return saved } })
    assert.equal(await once.provider.getAccessToken(), "renewed")
    // Unreadable for good (blocked PowerShell, full disk): the session in memory keeps working.
    const blocked = await renewal({ google: renewed, read: (n, saved) => { if (n > 1) throw new Error("timed out"); return saved } })
    assert.equal(await blocked.provider.getAccessToken(), "renewed")
    blocked.wait(2)
    assert.equal(await blocked.provider.getAccessToken(), "renewed")
    assert.deepEqual(blocked.calls.google, ["refresh-1", "refresh-1"])
  })

  await test("signing out stops using the session kept in memory", async () => {
    const out = await renewal({ google: renewed, read: (n, saved) => { if (n > 1) throw new AntigravitySignedOutError("empty"); return saved } })
    await assert.rejects(() => out.provider.getAccessToken(), AntigravitySignedOutError)
    await assert.rejects(() => out.provider.getAccessToken(), AntigravitySignedOutError)
    assert.equal(out.calls.google.length, 0)
  })

  await test("network failures while renewing are repeated and never ask to sign in", async () => {
    const failures = [
      () => { throw new TypeError("fetch failed") },
      () => new Response("busy", { status: 503 }),
      () => Response.json({ error: "rate_limited" }, { status: 429 }),
      () => new Response("<html>Wi-Fi sign-in</html>", { status: 200 }),
    ]
    for (const fail of failures) {
      const back = await renewal({ google: (n) => (n <= 3 ? fail() : renewed()) })
      assert.equal(await back.provider.getAccessToken(), "renewed")
      const down = await renewal({ google: fail })
      await assert.rejects(() => down.provider.getAccessToken(), (error) => error instanceof AntigravityRenewalUnavailableError && !/agy login/.test(error.message))
    }
  })

  await test("a rejected session is not repeated, and a new sign-in is picked up", async () => {
    const revoked = await renewal({ google: rejected })
    await assert.rejects(() => revoked.provider.getAccessToken(), /no longer accepts.*agy login/)
    assert.equal(revoked.calls.google.length, 1)
    const again = await renewal({
      google: (n) => (n === 1 ? rejected() : renewed()),
      read: (n, saved) => (n > 2 ? { ...saved, accessToken: "second", refreshToken: "refresh-2" } : saved),
    })
    assert.equal(await again.provider.getAccessToken(), "renewed")
    assert.deepEqual(again.calls.google, ["refresh-1", "refresh-2"])
  })

  await test("simultaneous requests renew the session once", async () => {
    const many = await renewal({ google: renewed })
    const tokens = await Promise.all(Array.from({ length: 8 }, () => many.provider.getAccessToken()))
    assert.deepEqual(new Set(tokens), new Set(["renewed"]))
    assert.equal(many.calls.google.length, 1)
  })

  await test("the published bundle uses the file session in a real Direct request", async () => {
    let authorization
    const server = http.createServer((req, res) => {
      authorization = req.headers.authorization
      req.resume()
      res.writeHead(200, { "content-type": "text/event-stream" })
      res.end(`data: ${JSON.stringify({ response: { candidates: [{ content: { role: "model", parts: [{ text: "DIRECT_OK" }] }, finishReason: "STOP" }] } })}\n\n`)
    })
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
    const homeDir = home({ [`${FILE}-unified`]: credential("bundle"), [`${FILE}-unified-session`]: "" })
    const script = `
      const { getDirectManager } = await import(${JSON.stringify(new URL("../../app/provider/provider.mjs", import.meta.url).href)})
      let text = ""
      const request = { messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }], tools: [] }
      for await (const event of getDirectManager().stream({ modelID: "gemini-test", request })) if (event.text) text += event.text
      process.stdout.write(text)`
    const env = {
      ...process.env,
      HOME: homeDir,
      USERPROFILE: homeDir,
      AGY_BIN: process.execPath,
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "true",
      ANTIGRAVITY_DIRECT_ENDPOINT: `http://127.0.0.1:${server.address().port}/`,
      ANTIGRAVITY_PROVIDER_STATS_FILE: path.join(work, "stats.json"),
    }
    delete env.ANTIGRAVITY_ACCESS_TOKEN
    delete env.ANTIGRAVITY_CREDENTIAL_JSON
    try {
      const output = await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ["--input-type=module", "-e", script], { env, windowsHide: true })
        let out = ""
        child.stdout.on("data", (chunk) => (out += chunk))
        child.stderr.on("data", (chunk) => (out += chunk))
        child.on("error", reject)
        child.on("close", () => resolve(out))
      })
      assert.match(output, /DIRECT_OK/)
      assert.equal(authorization, "Bearer token-bundle")
    } finally {
      server.closeAllConnections?.()
      server.close()
    }
  })

  await test("release archives keep LF line endings", () => {
    const attributes = new URL("../../.gitattributes", import.meta.url)
    assert.match(fs.readFileSync(attributes, "utf8"), /^\* text=auto eol=lf$/m)
    for (const name of ["install.sh", "check.sh", "uninstall.sh"]) {
      assert.ok(!fs.readFileSync(new URL(`../../${name}`, import.meta.url)).includes(13), `${name} has CRLF line endings`)
    }
  })

  console.log(`Direct sign-in: ${passed} checks passed`)
} finally {
  fs.rmSync(work, { recursive: true, force: true })
}
