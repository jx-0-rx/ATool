// Offline regression checks for security, streaming and process hardening.
// Runs with Node.js 24 (TypeScript sources are imported directly).
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const src = (relative) => new URL(`../../${relative}`, import.meta.url).href
const work = fs.mkdtempSync(path.join(os.tmpdir(), "atool-hardening-"))
process.env.ANTIGRAVITY_PROVIDER_STATS_FILE = path.join(work, "stats.json")

const { isBlockedRemoteAddress, fetchRemoteMedia } = await import(src("app/src/remote-media.ts"))
const update = await import(src("app/src/update.ts"))
const adapters = await import(src("app/scripts/opencode-gateway-adapters.mjs"))
const { InProcessSseResponse } = await import(src("app/src/inprocess-chat-model.ts"))
const { readProviderStats } = await import(src("app/src/usage.ts"))
const { AcpProcess } = await import(src("app/src/acp.ts"))
const codexRuntime = await import(src("app/scripts/codex-runtime.mjs"))

const pending = []
const test = (name, run) => pending.push({ name, run })
let passed = 0

test("blocks IPv6 IPv4-mapped and compatible forms without blocking public IPv4", async () => {
  for (const address of [
    "0:0:0:0:0:ffff:127.0.0.1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::127.0.0.1",
    "::1",
    "0:0:0:0:0:ffff:10.0.0.1",
  ]) {
    assert.equal(isBlockedRemoteAddress(address), true, address)
  }
  for (const address of ["8.8.8.8", "2606:4700:4700::1111"]) assert.equal(isBlockedRemoteAddress(address), false, address)

  // Default download path pins the validated address, follows a redirect and reports its media type.
  const server = http.createServer((req, res) => {
    if (req.url === "/redirect") {
      res.writeHead(302, { location: "/ok" })
      res.end()
    } else {
      res.writeHead(200, { "content-type": "text/plain" })
      res.end("PINNED_OK")
    }
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  try {
    const got = await fetchRemoteMedia(`http://127.0.0.1:${server.address().port}/redirect`, { allowPrivate: true })
    assert.equal(Buffer.from(got.data).toString(), "PINNED_OK")
    assert.equal(got.mediaType, "text/plain")
  } finally {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
})

test("updater validates redirects, staging paths, rollback backups and prerelease ordering", async () => {
  assert.equal(update.compareVersions("1.0.0-1", "1.0.0--a"), -1)
  assert.equal(update.compareVersions("1.0.0-beta.11", "1.0.0-beta.2"), 1)
  const releaseJson = JSON.stringify({ tag_name: "v9.9.9", name: "v9.9.9", assets: [], body: "" })
  const calls = []
  const response = (status, headers, body = "") => {
    const buffer = Buffer.from(body)
    return {
      status,
      ok: status >= 200 && status < 300,
      headers: new Headers(headers),
      body: { cancel: async () => {} },
      arrayBuffer: async () => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
    }
  }
  const fetchMock = async (url, init) => {
    const text = String(url)
    calls.push({ url: text, auth: init.headers.Authorization || "", redirect: init.redirect })
    if (text.includes("api.github.com")) return response(302, { location: "https://objects.githubusercontent.com/release.json" })
    return response(200, { "content-type": "application/json" }, releaseJson)
  }
  const checked = await update.checkForUpdate({
    fetch: fetchMock,
    env: { GITHUB_TOKEN: "SECRET_TOKEN" },
    currentVersion: "0.1.0",
    releaseApiUrl: "https://api.github.com/repos/x/y/releases/latest",
  })
  assert.equal(checked.latestVersion, "9.9.9")
  assert.equal(calls[0].redirect, "manual")
  assert.equal(calls[0].auth, "Bearer SECRET_TOKEN")
  assert.equal(new URL(calls[1].url).host, "objects.githubusercontent.com")
  assert.equal(calls[1].auth, "", "Authorization must not cross origins")
  const badFetch = async () => response(302, { location: "http://evil.example/x" })
  await assert.rejects(
    () => update.checkForUpdate({ fetch: badFetch, env: {}, currentVersion: "0.1.0", releaseApiUrl: "https://api.github.com/repos/x/y/releases/latest" }),
    /HTTPS/,
  )

  const stageDir = path.join(work, "stage")
  fs.mkdirSync(stageDir, { recursive: true })
  const archive = path.join(stageDir, "ATool.zip")
  const outsideFile = path.join(work, "outside.zip")
  fs.writeFileSync(archive, "hello")
  fs.writeFileSync(outsideFile, "hello")
  const staged = { version: "0.6.0", tag: "v0.6.0", archiveName: "ATool.zip", archivePath: archive, size: 5, sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824" }
  assert.equal(update.verifyStagedUpdate(staged, { stageDir }), true)
  assert.equal(update.verifyStagedUpdate({ ...staged, archiveName: "outside.zip", archivePath: outsideFile }, { stageDir }), false)

  const backupRoot = path.join(work, "backups")
  fs.mkdirSync(backupRoot)
  const outsideDir = path.join(work, "outside-backup")
  fs.mkdirSync(outsideDir)
  fs.writeFileSync(path.join(outsideDir, "package.json"), JSON.stringify({ version: "0.5.0" }))
  const stateFile = path.join(work, "state.json")
  fs.writeFileSync(stateFile, JSON.stringify({ version: 1, currentVersion: "0.6.0", previousVersion: "0.5.0", previousBackup: outsideDir, updatedAt: Date.now() }))
  const installDir = path.join(work, "install")
  fs.mkdirSync(installDir)
  fs.writeFileSync(path.join(installDir, "package.json"), JSON.stringify({ version: "0.6.0" }))
  assert.throws(() => update.rollbackUpdate({ stateFile, backupDir: backupRoot, installDir, platform: process.platform }), /No previous ATool update backup/)
  assert.equal(fs.existsSync(path.join(outsideDir, "package.json")), true, "a folder outside the backup directory must never be deleted")
})

test("SSE relays return a real 502 before the first frame and valid SSE errors afterwards", async () => {
  const encoder = new TextEncoder()
  const chunksThenError = (parts) => {
    let index = 0
    return new ReadableStream({
      pull(controller) {
        if (index < parts.length) controller.enqueue(encoder.encode(parts[index++]))
        else controller.error(new Error("stream broke"))
      },
    })
  }
  const upstreamFor = (body) => ({ ok: true, status: 200, headers: new Headers(), body })
  const server = http.createServer(async (req, res) => {
    const controller = new AbortController()
    const anthropic = { protocol: "anthropic-messages", id: "test-model" }
    const gemini = { protocol: "google-gemini", id: "test-model" }
    const relay = (descriptor, body) =>
      adapters.relayUpstreamResponse({ descriptor, requestBody: { stream: true }, upstream: upstreamFor(body), res, controller })
    if (req.url === "/anthropic-before") await relay(anthropic, chunksThenError([]))
    else if (req.url === "/gemini-before") await relay(gemini, chunksThenError([]))
    else if (req.url === "/anthropic-after") {
      await relay(anthropic, chunksThenError([
        'event: message_start\ndata: {"type":"message_start","message":{"id":"m1","usage":{"input_tokens":1}}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n',
      ]))
    } else if (req.url === "/gemini-after") {
      await relay(gemini, chunksThenError(['data: {"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}\n\n']))
    }
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    for (const [route, status, contentType, body] of [
      ["/anthropic-before", 502, /application\/json/, /upstream_error/],
      ["/gemini-before", 502, /application\/json/, /stream broke/],
      ["/anthropic-after", 200, /text\/event-stream/, /"upstream_error"[\s\S]*\[DONE\]/],
      ["/gemini-after", 200, /text\/event-stream/, /"upstream_error"[\s\S]*\[DONE\]/],
    ]) {
      const res = await fetch(base + route)
      const text = await res.text()
      assert.equal(res.status, status, route)
      assert.match(String(res.headers.get("content-type")), contentType, route)
      assert.match(text, body, route)
    }
  } finally {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
  const huge = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(9 * 1024 * 1024).fill(65)); controller.close() } })
  await assert.rejects(async () => {
    for await (const _frame of adapters.readSseFrames(huge)) {}
  }, /buffer limit/)
})

test("in-process SSE keeps multibyte UTF-8 intact across chunks", () => {
  const parts = []
  const res = new InProcessSseResponse((part) => parts.push(part))
  res.writeHead(200, { "content-type": "text/event-stream" })
  const full = Buffer.from('data: {"choices":[{"delta":{"content":"hola 😀 café"}}]}\n\ndata: [DONE]\n\n', "utf8")
  const cut = full.indexOf(Buffer.from("😀")) + 2
  res.write(full.subarray(0, cut))
  res.write(full.subarray(cut))
  res.end()
  assert.equal(parts.filter((part) => part.type === "text-delta").map((part) => part.delta).join(""), "hola 😀 café")
})

test("npm programs run with Node.js, also from inside OpenCode", async () => {
  if (process.platform !== "win32") return
  const { resolveSpawnTarget } = await import("../../app/scripts/windows-shim.mjs")
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atool-shim-"))
  const real = process.execPath
  try {
    fs.writeFileSync(path.join(dir, "tool.js"), "")
    fs.writeFileSync(path.join(dir, "tool.cmd"), '@"node" "%~dp0\\tool.js" %*\r\n')
    process.execPath = path.join(dir, "opencode.exe")
    const target = resolveSpawnTarget(path.join(dir, "tool.cmd"), ["x"], { env: { PATH: path.dirname(real) } })
    assert.equal(path.basename(target.command).toLowerCase(), "node.exe")
    assert.deepEqual(target.args, [path.join(dir, "tool.js"), "x"])
  } finally {
    process.execPath = real
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("legacy cumulative costs do not apply the single-turn long-context tier", () => {
  fs.writeFileSync(process.env.ANTIGRAVITY_PROVIDER_STATS_FILE, JSON.stringify({
    sessions: [{
      sessionID: "legacy",
      modelID: "gemini-3.1-pro-preview",
      updatedAt: 1798272000000,
      turns: 3,
      cumulative: { turns: 3, inputTokens: 300000, nonCachedInputTokens: 300000, cacheReadInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningTokens: 0, totalTokens: 300000 },
    }],
  }))
  assert.equal(readProviderStats()[0].cumulative.costUsd, 0.6)
})

test("Codex model discovery follows the JSON-RPC handshake and survives an immediate stdin close", async () => {
  const fakeBinary = (name, source) => {
    const script = path.join(work, `${name}.cjs`)
    fs.writeFileSync(script, source)
    if (process.platform === "win32") {
      const wrapper = path.join(work, `${name}.cmd`)
      fs.writeFileSync(wrapper, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`)
      return wrapper
    }
    const wrapper = path.join(work, name)
    fs.writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 })
    return wrapper
  }
  const goodSource = `const readline=require("readline"); let responded=false; const rl=readline.createInterface({input:process.stdin});
rl.on("line",(line)=>{const m=JSON.parse(line);
 if(m.id===1){ if(m.method!=="initialize") process.exit(3); setTimeout(()=>{ responded=true; console.log(JSON.stringify({jsonrpc:"2.0",id:1,result:{}})) }, 50); }
 if(m.method==="initialized" && !responded) process.exit(4);
 if(m.id===2){ if(!responded) process.exit(5); console.log(JSON.stringify({jsonrpc:"2.0",id:2,result:{data:[{id:"fake-model",displayName:"Fake"}]}})); setTimeout(()=>process.exit(0),20); }
});`
  const models = await codexRuntime.discoverCodexModels({
    env: { ...process.env, ATOOL_CODEX_BIN: fakeBinary("good-codex", goodSource), CODEX_HOME: path.join(work, "empty-codex") },
    timeoutMs: 5000,
  })
  assert.deepEqual(models.map((model) => model.id), ["fake-model"])
  await assert.rejects(() => codexRuntime.discoverCodexModels({
    env: { ...process.env, ATOOL_CODEX_BIN: fakeBinary("dead-codex", "process.stdin.destroy(); setTimeout(()=>process.exit(1), 10)"), CODEX_HOME: path.join(work, "empty-codex-2") },
    timeoutMs: 5000,
  }))
})

test("lines from agy that are JSON but not messages do not stop OpenCode", () => {
  const updates = []
  const target = { pending: new Map(), options: { onUpdate: (id, update) => updates.push([id, update]) } }
  for (const line of ["null", "5", '"text"', "[1]", "{}", "{nope", '{"method":"session/update"}']) AcpProcess.prototype.handleLine.call(target, line)
  AcpProcess.prototype.handleLine.call(target, '{"method":"session/update","params":{"sessionId":"s","update":{"a":1}}}')
  assert.deepEqual(updates, [["s", { a: 1 }]])
})

test("agy never starts in a WSL network path on Windows", async () => {
  const { agyProcessCwd } = await import(src("app/scripts/agy-google-dir.mjs"))
  const env = { USERPROFILE: "C:\\Users\\x", HOME: "/home/x" }
  const home = process.platform === "win32" ? env.USERPROFILE : env.HOME
  for (const cwd of ["\\\\wsl.localhost\\Ubuntu\\home\\x", "\\\\wsl$\\Ubuntu\\tmp", "//server/share"]) assert.equal(agyProcessCwd(cwd, env, "win32"), home)
  assert.equal(agyProcessCwd("C:\\work", env, "win32"), "C:\\work")
  assert.equal(agyProcessCwd("//tmp", env, "linux"), "//tmp")
})

test("Windows command shims are resolved without a shell", () => {
  if (process.platform !== "win32") return
  const shim = path.join(work, "fake-shim.cmd")
  const script = path.join(work, "echo-args.cjs")
  fs.writeFileSync(script, "console.log(JSON.stringify(process.argv.slice(2)))")
  fs.writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`)
  const result = spawnSync(process.execPath, [
    "--input-type=module",
    "-e",
    `import { spawnSyncPortable } from ${JSON.stringify(new URL("../../app/scripts/windows-shim.mjs", import.meta.url).href)}; console.log(spawnSyncPortable(${JSON.stringify(shim)}, ["a b", "%PATH% & calc"], { encoding: "utf8" }).stdout.trim())`,
  ], { encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), ["a b", "%PATH% & calc"])
})

test("npm shims with a node.exe next to them still run their script", async () => {
  if (process.platform !== "win32") return
  const { resolveSpawnTarget } = await import(src("app/scripts/windows-shim.mjs"))
  const dir = path.join(work, "npm shim")
  const cli = path.join(dir, "node_modules", "tool", "cli.js")
  fs.mkdirSync(path.dirname(cli), { recursive: true })
  fs.writeFileSync(path.join(dir, "node.exe"), "")
  fs.writeFileSync(cli, "")
  const shim = path.join(dir, "tool.cmd")
  // What npm's cmd-shim writes.
  fs.writeFileSync(shim, [
    "@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b", ":start", "SETLOCAL", "CALL :find_dp0", "",
    'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ") ELSE (", '  SET "_prog=node"', "  SET PATHEXT=%PATHEXT:;.JS;=;%", ")", "",
    'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\tool\\cli.js" %*', "",
  ].join("\r\n"))
  assert.deepEqual(resolveSpawnTarget(shim, ["--version"]), { command: process.execPath, args: [cli, "--version"] })
})

test("updates stop reading oversized chunked responses and honor the requested tag", async () => {
  let sent = 0
  const urls = []
  const endless = async () => new Response(new ReadableStream({
    pull(controller) {
      sent += 1024 * 1024
      controller.enqueue(new Uint8Array(1024 * 1024))
    },
  }))
  await assert.rejects(() => update.checkForUpdate({ fetch: endless, env: {}, currentVersion: "0.1.0" }), /exceeds \d+ bytes/)
  assert.ok(sent < 64 * 1024 * 1024, `read ${sent} bytes`)
  const other = async (url) => {
    urls.push(String(url))
    return Response.json({ tag_name: "v0.2.0", assets: [] })
  }
  await assert.rejects(
    () => update.checkForUpdate({ fetch: other, env: { ATOOL_RELEASE_API_URL: "https://mirror.test/releases/latest" }, currentVersion: "0.1.0", releaseTag: "0.1.5" }),
    /returned v0\.2\.0 instead of the requested v0\.1\.5/,
  )
  assert.deepEqual(urls, ["https://mirror.test/releases/tags/v0.1.5"])
})

test("the Claude Code hook leaves no claimed file behind and ignores empty notices", () => {
  const state = path.join(work, "hook-state")
  const synced = path.join(state, "claude", "synced")
  fs.mkdirSync(synced, { recursive: true })
  const run = (action, input) => spawnSync(process.execPath, [path.join(repo, "app/claude-code-plugin/hooks/conversations-hook.mjs"), action], {
    input: JSON.stringify(input), encoding: "utf8", env: { ...process.env, ATOOL_CONVERSATIONS_DIR: state },
  })
  const file = path.join(synced, "abc.json")
  fs.writeFileSync(file, '{"turns":[]}')
  assert.equal(run("notice", { session_id: "abc", file_path: file }).stdout, "")
  fs.writeFileSync(file, "{broken")
  assert.equal(run("prompt", { session_id: "abc" }).stdout, "")
  assert.deepEqual(fs.readdirSync(synced), [])
})

try {
  for (const { name, run } of pending) {
    await run()
    passed += 1
    console.log(`ok - ${name}`)
  }
  console.log(`Hardening: ${passed} checks passed`)
} finally {
  fs.rmSync(work, { recursive: true, force: true })
}
