// Offline checks for the unified `atool` CLI: pure-JS archive extraction,
// desktop-app discovery, install, update, checksum verification, rollback,
// bootstrap and uninstall. No network access: the release feed is a local mock.
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import zlib from "node:zlib"
import { fileURLToPath } from "node:url"

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const moduleUrl = (relative) => new URL(`../../${relative}`, import.meta.url).href
const { extractArchive, MAX_ARCHIVE_BYTES } = await import(moduleUrl("app/scripts/atool-archive.mjs"))
const { compareVersions, fetchRelease, parseChecksum } = await import(moduleUrl("app/scripts/atool-update.mjs"))
const { discoverApps } = await import(moduleUrl("app/scripts/atool-apps.mjs"))
const { addWindowsUserPath, cliShimContent, parseUserPathExport } = await import(moduleUrl("install.mjs"))

const repoVersion = JSON.parse(fs.readFileSync(path.join(repo, "app", "package.json"), "utf8")).version
const nextVersion = (() => {
  const parts = String(repoVersion).split(".")
  return parts.length === 3 ? `${parts[0]}.${parts[1]}.${Number(parts[2]) + 1}` : `${repoVersion}.1`
})()
const work = fs.mkdtempSync(path.join(os.tmpdir(), "atool-cli-smoke-"))
const pending = []
const test = (name, run) => pending.push({ name, run })
let passed = 0

function touch(file, content = "", mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content, { mode })
  return file
}

// ------------------------------------------------------------------ archives

function crc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) {
    let value = (crc ^ byte) & 0xff
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    crc = (crc >>> 8) ^ value
  }
  return (crc ^ 0xffffffff) >>> 0
}

function createZip(entries) {
  const locals = []
  const central = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8")
    const data = Buffer.from(entry.content ?? "")
    const method = entry.method ?? 8
    const compressed = method === 8 ? zlib.deflateRawSync(data) : data
    const crc = crc32(data)
    const mode = entry.mode ?? 0o100644
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x800, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    const localRecord = Buffer.concat([local, name, compressed])
    locals.push(localRecord)
    const directory = Buffer.alloc(46)
    directory.writeUInt32LE(0x02014b50, 0)
    directory.writeUInt16LE(20, 4)
    directory.writeUInt16LE(20, 6)
    directory.writeUInt16LE(0x800, 8)
    directory.writeUInt16LE(method, 10)
    directory.writeUInt32LE(crc, 16)
    directory.writeUInt32LE(compressed.length, 20)
    directory.writeUInt32LE(data.length, 24)
    directory.writeUInt16LE(name.length, 28)
    directory.writeUInt32LE((mode << 16) >>> 0, 38)
    directory.writeUInt32LE(offset, 42)
    central.push(Buffer.concat([directory, name]))
    offset += localRecord.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

function createTarGz(entries) {
  const blocks = []
  for (const entry of entries) {
    const data = Buffer.from(entry.content ?? "")
    const header = Buffer.alloc(512)
    header.write(String(entry.name).slice(0, 100), 0, 100, "utf8")
    header.write(`${(entry.mode ?? 0o644).toString(8).padStart(7, "0")}\0`, 100, 8, "ascii")
    header.write("0000000\0", 108, 8, "ascii")
    header.write("0000000\0", 116, 8, "ascii")
    header.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii")
    header.write("00000000000\0", 136, 12, "ascii")
    header.fill(0x20, 148, 156)
    header.write(entry.type ?? "0", 156, 1, "ascii")
    header.write("ustar\0", 257, 6, "ascii")
    header.write("00", 263, 2, "ascii")
    let checksum = 0
    for (const byte of header) checksum += byte
    header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii")
    const padding = Buffer.alloc((512 - (data.length % 512)) % 512)
    blocks.push(header, data, padding)
  }
  blocks.push(Buffer.alloc(1024))
  return zlib.gzipSync(Buffer.concat(blocks))
}

test("pure-JS archive extraction handles ZIP and TAR.GZ and rejects escapes and links", () => {
  const zipPath = touch(path.join(work, "archives", "sample.zip"), createZip([
    { name: "stored.txt", content: "STORED", method: 0 },
    { name: "nested/deflated.txt", content: "DEFLATED" },
  ]))
  const zipOut = path.join(work, "archives", "zip-out")
  assert.equal(extractArchive(zipPath, zipOut), 2)
  assert.equal(fs.readFileSync(path.join(zipOut, "stored.txt"), "utf8"), "STORED")
  assert.equal(fs.readFileSync(path.join(zipOut, "nested", "deflated.txt"), "utf8"), "DEFLATED")

  const tarPath = touch(path.join(work, "archives", "sample.tar.gz"), createTarGz([
    { name: "from-tar.txt", content: "TAR_OK", mode: 0o755 },
    { name: "folder", type: "5", mode: 0o755 },
  ]))
  const tarOut = path.join(work, "archives", "tar-out")
  assert.equal(extractArchive(tarPath, tarOut), 1)
  assert.equal(fs.readFileSync(path.join(tarOut, "from-tar.txt"), "utf8"), "TAR_OK")

  const escapingZip = touch(path.join(work, "archives", "escape.zip"), createZip([{ name: "../escaped.txt", content: "NO" }]))
  assert.throws(() => extractArchive(escapingZip, path.join(work, "archives", "escape-out")), /escapes the destination/)
  assert.equal(fs.existsSync(path.join(work, "archives", "escaped.txt")), false)

  const linkZip = touch(path.join(work, "archives", "link.zip"), createZip([{ name: "link", content: "target", method: 0, mode: 0o120777 }]))
  assert.throws(() => extractArchive(linkZip, path.join(work, "archives", "link-out")), /symbolic link/)

  const escapingTar = touch(path.join(work, "archives", "escape.tar.gz"), createTarGz([{ name: "../escaped-tar.txt", content: "NO" }]))
  assert.throws(() => extractArchive(escapingTar, path.join(work, "archives", "escape-tar-out")), /escapes the destination|symlink|link/)
  assert.equal(fs.existsSync(path.join(work, "archives", "escaped-tar.txt")), false)

  // An entry that declares fewer bytes than it holds, down to zero.
  for (const declared of [0, 4]) {
    const lying = createZip([{ name: "lying.txt", content: "MORE THAN DECLARED" }])
    lying.writeUInt32LE(declared, lying.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 24)
    const lyingZip = touch(path.join(work, "archives", `lying-${declared}.zip`), lying)
    assert.throws(() => extractArchive(lyingZip, path.join(work, "archives", "lying-out")), /unexpected size/)
  }
  assert.equal(extractArchive(touch(path.join(work, "archives", "empty.zip"), createZip([{ name: "empty.txt" }])), path.join(work, "archives", "empty-out")), 1)
  // Too large on disk: refused before it is read, whatever its extension. The file is sparse.
  const hugeTar = touch(path.join(work, "archives", "huge.tar.gz"))
  fs.truncateSync(hugeTar, MAX_ARCHIVE_BYTES + 1)
  assert.throws(() => extractArchive(hugeTar, path.join(work, "archives", "huge-out")), /larger than/)
  fs.rmSync(hugeTar)

  const linkTar = touch(path.join(work, "archives", "link.tar.gz"), createTarGz([{ name: "link", type: "2" }]))
  assert.throws(() => extractArchive(linkTar, path.join(work, "archives", "link-tar-out")), /link entry/)

  // Windows-built ZIPs mark directories with a trailing backslash (`dir\`).
  const backslashZip = touch(path.join(work, "archives", "backslash.zip"), createZip([
    { name: "winfolder\\", content: "" },
    { name: "winfolder\\inside.txt", content: "INSIDE" },
  ]))
  const backslashOut = path.join(work, "archives", "backslash-out")
  extractArchive(backslashZip, backslashOut)
  assert.ok(fs.statSync(path.join(backslashOut, "winfolder")).isDirectory(), "backslash directory entry is a directory")
  assert.equal(fs.readFileSync(path.join(backslashOut, "winfolder", "inside.txt"), "utf8"), "INSIDE")
})

test("release version and checksum helpers behave correctly", () => {
  assert.equal(compareVersions("0.6.1", "0.6.0"), 1)
  assert.equal(compareVersions("v0.6.0", "0.6.0"), 0)
  assert.equal(compareVersions("0.6.0", "0.6.0-beta.1"), 1)
  const zipSha = "a".repeat(64)
  const tarSha = "b".repeat(64)
  const text = `${zipSha}  ATool.zip\n${tarSha}  ATool.tar.gz\n`
  assert.equal(parseChecksum(text, "ATool.zip"), zipSha)
  assert.equal(parseChecksum(text, "ATool.tar.gz"), tarSha)
  assert.equal(parseChecksum(text, "other.zip"), undefined)
})

test("app discovery finds CLIs bundled inside installed desktop apps", () => {
  if (process.platform === "darwin") return
  const home = path.join(work, "discovery-home")
  const appData = path.join(home, "AppData", "Roaming")
  const localAppData = path.join(home, "AppData", "Local")
  if (process.platform === "win32") {
    touch(path.join(localAppData, "Programs", "ai.opencode.desktop", "opencode-cli.exe"))
    touch(path.join(appData, "Claude", "claude-code", "2.1.358", "abcdef", "claude.exe"))
    touch(path.join(localAppData, "Programs", "Codex", "codex.exe"))
    touch(path.join(localAppData, "Programs", "antigravity", "Antigravity.exe"))
    touch(path.join(localAppData, "Programs", "antigravity", "resources", "bin", "language_server.exe"))
    touch(path.join(localAppData, "Programs", "Antigravity IDE", "Antigravity IDE.exe"))
  } else {
    touch(path.join(home, ".local", "bin", "opencode"))
    touch(path.join(home, ".config", "Claude", "claude-code", "2.1.358", "abcdef", "claude"))
    touch(path.join(home, ".local", "bin", "codex"))
    touch(path.join(home, ".local", "share", "antigravity", "antigravity"))
  }
  const env = {
    HOME: home,
    USERPROFILE: home,
    APPDATA: appData,
    LOCALAPPDATA: localAppData,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    PATH: "",
    Path: "",
    SystemRoot: process.env.SystemRoot || "C:\\Windows",
    windir: process.env.windir || process.env.SystemRoot || "C:\\Windows",
    PATHEXT: process.env.PATHEXT || "",
  }
  const apps = discoverApps(env)
  assert.equal(apps.opencode.installed, true)
  assert.equal(apps.opencode.kind, process.platform === "win32" ? "desktop-bundled" : "cli")
  assert.ok(apps.opencode.cli)
  assert.equal(apps.claude.installed, true)
  assert.equal(apps.claude.kind, "desktop-bundled")
  assert.ok(apps.claude.cli)
  assert.equal(apps.codex.installed, true)
  assert.ok(apps.codex.cli)
  assert.ok(apps.antigravity.desktop)
  assert.equal(apps.antigravity.cli, "")
  assert.equal(apps.antigravity.modelsWithoutCli, true)
  if (process.platform === "win32") assert.ok(apps.antigravity.ide)
})

test("every manifest has the package version", () => {
  for (const file of ["app/claude-code-plugin/.claude-plugin/plugin.json", "app/antigravity-plugin/plugin.json"]) {
    assert.equal(JSON.parse(fs.readFileSync(path.join(repo, file), "utf8")).version, repoVersion, file)
  }
  assert.equal(/^version = "(.+)"$/m.exec(fs.readFileSync(path.join(repo, "app", "gui", "plugin.toml"), "utf8"))?.[1], repoVersion)
})

test("adding the command folder to the Windows PATH keeps every entry or writes nothing", () => {
  const header = "Windows Registry Editor Version 5.00\r\n\r\n[HKEY_CURRENT_USER\\Environment]\r\n"
  assert.deepEqual(parseUserPathExport(`${header}"TEMP"="x"\r\n`), { type: "REG_EXPAND_SZ", value: "" })
  assert.deepEqual(parseUserPathExport(`${header}"PATH"="C:\\\\a;\\"C:\\\\b\\""\r\n`), { type: "REG_SZ", value: 'C:\\a;"C:\\b"' })
  assert.deepEqual(parseUserPathExport(`${header}"path"=hex(2):43,00,3a,00,\\\r\n  5c,00,a9,03,00,00\r\n`), { type: "REG_EXPAND_SZ", value: "C:\\Ω" })
  for (const bad of ["", "not a registry file", `${header}"Path"=dword:00000001\r\n`, `${header}"Path"=hex(2):43,00,3\r\n`]) {
    assert.equal(parseUserPathExport(bad), undefined, JSON.stringify(bad))
  }
  if (process.platform !== "win32") return

  // The real reg.exe, on a key of its own.
  const key = `HKCU\\Software\\AToolSmoke-${process.pid}`
  const reg = (...args) => spawnSync("reg.exe", args, { windowsHide: true })
  const env = { ...process.env, ATOOL_NO_PATH_UPDATE: "" }
  const read = () => {
    const file = path.join(work, "check.reg")
    assert.equal(reg("export", key, file, "/y").status, 0)
    return parseUserPathExport(fs.readFileSync(file, "utf16le"))
  }
  try {
    assert.equal(addWindowsUserPath("C:\\ATool\\bin", env, key), false, "an unreadable key is not a missing PATH")
    assert.notEqual(reg("query", key).status, 0, "nothing was written")
    for (const name of ["PATH", "path", "Path"]) {
      const before = '%USERPROFILE%\\bin;C:\\José;C:\\Ωmega;C:\\日本\\bin;"C:\\a b";D:\\'
      reg("delete", key, "/f")
      assert.equal(reg("add", key, "/v", name, "/t", "REG_EXPAND_SZ", "/d", before, "/f").status, 0)
      assert.equal(addWindowsUserPath("C:\\ATool\\bin", env, key), true)
      assert.deepEqual(read(), { type: "REG_EXPAND_SZ", value: `${before};C:\\ATool\\bin` }, name)
      assert.equal(addWindowsUserPath("c:\\atool\\BIN\\", env, key), true)
      assert.deepEqual(read(), { type: "REG_EXPAND_SZ", value: `${before};C:\\ATool\\bin` }, "not added twice")
    }
    reg("delete", key, "/f")
    reg("add", key, "/f")
    assert.equal(addWindowsUserPath("C:\\ATool\\bin", env, key), true)
    assert.deepEqual(read(), { type: "REG_EXPAND_SZ", value: "C:\\ATool\\bin" })
  } finally {
    reg("delete", key, "/f")
  }
})

test("the atool command runs from folders with accents and shell characters", () => {
  const folder = path.join(work, process.platform === "win32" ? "José Ω & 100% $HOME" : "José \"q\" 'x' $HOME `id`")
  const script = touch(path.join(folder, "lib", "atool.mjs"), "console.log(JSON.stringify(process.argv.slice(2)))")
  const shim = path.join(folder, "bin", process.platform === "win32" ? "atool.cmd" : "atool")
  touch(shim, cliShimContent(path.dirname(shim), process.execPath, script), 0o755)
  const result = runShim(shim, ["one", "two"], process.env)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), ["one", "two"])
})

test("release downloads stop at their size limit and custom feeds serve the requested tag", async () => {
  let sent = 0
  const chunk = Buffer.alloc(1024 * 1024)
  const seen = []
  const server = http.createServer((req, res) => {
    seen.push(req.url)
    if (req.url === "/endless") {
      const more = () => {
        while (!res.destroyed) {
          sent += chunk.length
          if (!res.write(chunk)) return res.once("drain", more)
        }
      }
      return more()
    }
    res.end(JSON.stringify({ tag_name: "v9.9.9", assets: [] }))
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    await assert.rejects(() => fetchRelease({ env: { ATOOL_RELEASE_API_URL: `${base}/endless` } }), /exceeds \d+ bytes/)
    assert.ok(sent < 64 * 1024 * 1024, `the server sent ${sent} bytes`)
    const env = { ATOOL_RELEASE_API_URL: `${base}/releases/latest` }
    assert.equal((await fetchRelease({ env, tag: "9.9.9" })).tag, "v9.9.9")
    assert.equal(seen.at(-1), "/releases/tags/v9.9.9")
    await assert.rejects(() => fetchRelease({ env, tag: "v1.0.0" }), /instead of the requested v1\.0\.0/)
  } finally {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
})

// --------------------------------------------------------------- end-to-end

function collectFiles(root, relative = "") {
  const entries = []
  const here = path.join(root, relative)
  for (const entry of fs.readdirSync(here, { withFileTypes: true })) {
    const next = path.join(relative, entry.name)
    if (entry.isDirectory()) entries.push(...collectFiles(root, next))
    else if (entry.isFile()) entries.push(next.replace(/\\/g, "/"))
  }
  return entries
}

const spawnEnv = (extra) => ({ ...process.env, ...extra })
const cliEnv = (home) => {
  const appData = path.join(home, "AppData", "Roaming")
  const localAppData = path.join(home, "AppData", "Local")
  const systemRoot = process.env.SystemRoot || "C:\\Windows"
  const keepPath = process.platform === "win32"
    ? [path.join(systemRoot, "System32"), systemRoot].join(path.delimiter)
    : "/usr/bin:/bin"
  return spawnEnv({
    HOME: home,
    USERPROFILE: home,
    APPDATA: appData,
    LOCALAPPDATA: localAppData,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    CODEX_HOME: path.join(home, ".codex"),
    PATH: keepPath,
    Path: keepPath,
    ATOOL_NO_PATH_UPDATE: "1",
    ATOOL_NO_CONNECT: "1",
  })
}

function runProcess(executable, args, env, timeoutMs = 90_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd: repo, env })
    let stdout = ""
    let stderr = ""
    child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk))
    child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk))
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`Timed out: ${executable} ${args.join(" ")}`))
    }, timeoutMs)
    child.on("error", reject)
    child.on("close", (status) => {
      clearTimeout(timer)
      resolve({ status, stdout, stderr, output: stdout + stderr })
    })
  })
}

function runCli(args, env) {
  return runProcess(process.execPath, args, env)
}

function runShim(shim, args, env) {
  if (process.platform === "win32") {
    const command = path.join(env.SystemRoot || "C:\\Windows", "System32", "cmd.exe")
    const line = `""${shim}" ${args.join(" ")}"`
    return spawnSync(command, ["/d", "/s", "/c", line], {
      env,
      encoding: "utf8",
      timeout: 30_000,
      windowsVerbatimArguments: true,
    })
  }
  return spawnSync(shim, args, { env, encoding: "utf8", timeout: 30_000 })
}

test("atool installs, links, updates, rolls back, bootstraps and uninstalls offline", async () => {
  const home = path.join(work, "home")
  const appData = path.join(home, "AppData", "Roaming")
  const localAppData = path.join(home, "AppData", "Local")
  const cfg = path.join(work, "config")
  for (const dir of [home, appData, localAppData, path.join(appData, "npm"), cfg]) fs.mkdirSync(dir, { recursive: true })
  // Fake desktop apps keep the test offline and deterministic: no Store lookup,
  // and Antigravity 2.0/IDE detection can be checked without the agy CLI.
  if (process.platform === "win32") {
    touch(path.join(localAppData, "Programs", "antigravity", "Antigravity.exe"))
    touch(path.join(localAppData, "Programs", "antigravity", "resources", "bin", "language_server.exe"))
    touch(path.join(localAppData, "Programs", "Codex", "codex.exe"))
  } else if (process.platform !== "darwin") {
    touch(path.join(home, ".local", "share", "antigravity", "antigravity"))
  }
  const env = cliEnv(home)
  env.OPENCODE_CONFIG_DIR = cfg
  const binDir = process.platform === "win32" ? path.join(appData, "npm") : path.join(home, ".local", "bin")
  env.PATH = `${binDir}${path.delimiter}${env.PATH}`
  env.Path = env.PATH
  const shim = path.join(binDir, process.platform === "win32" ? "atool.cmd" : "atool")
  const target = path.join(cfg, "antigravity-local")

  let result = await runCli([path.join(repo, "atool.mjs"), "install", "--config-dir", cfg, "--transport", "acp", "--no-reload"], env)
  assert.equal(result.status, 0, result.output)
  assert.match(result.stdout, /atool command:/)
  assert.ok(fs.existsSync(path.join(target, "scripts", "atool.mjs")))
  assert.ok(fs.existsSync(path.join(target, "install.mjs")))
  assert.ok(fs.existsSync(path.join(target, "provider", "provider.mjs")))
  assert.ok(fs.existsSync(shim), `missing CLI shim at ${shim}`)
  assert.match(fs.readFileSync(shim, "utf8"), /atool\.mjs/)
  if (process.platform === "win32") assert.match(fs.readFileSync(shim, "utf8"), /atool\.cmd|\.mjs/i)

  // The shortcut can be refreshed by the installed CLI itself.
  fs.rmSync(shim, { force: true })
  result = await runCli([path.join(target, "scripts", "atool.mjs"), "link", "--config-dir", cfg], env)
  assert.equal(result.status, 0, result.output)
  assert.ok(fs.existsSync(shim), `link did not recreate the CLI shim at ${shim}:\n${result.output}`)
  // Entrypoints invoked through a symlinked directory must still run (macOS
  // /var -> /private/var, symlinked config folders, etc.).
  if (process.platform !== "win32") {
    const linkedCfg = path.join(work, "config-link")
    fs.symlinkSync(cfg, linkedCfg, "dir")
    result = await runCli([path.join(linkedCfg, "antigravity-local", "scripts", "atool.mjs"), "version"], env)
    assert.equal(result.status, 0, result.output)
    assert.ok(result.stdout.includes(`ATool CLI v${repoVersion}`), result.output)
  }
  result = runShim(shim, ["version"], env)
  assert.equal(result.status, 0, result.stderr)
  assert.ok(result.stdout.includes(`ATool CLI v${repoVersion}`), result.stdout)
  result = runShim(shim, ["status", "--json"], env)
  assert.equal(result.status, 0, result.stderr)
  const status = JSON.parse(result.stdout)
  assert.equal(status.cli.installed, true)
  assert.equal(status.cli.commandExists, true)
  assert.equal(status.cli.installDir, target)
  assert.equal(status.harness.antigravityInOpenCode.owner, "antigravity", "ACP default uses Antigravity harness")
  assert.equal(status.harness.antigravityInOpenCode.toolsPreserved, false)
  assert.equal(status.harness.antigravityInGateway.owner, "antigravity")
  assert.equal(status.harness.gatewayModels.owner, "host")
  assert.equal(status.harness.gatewayModels.toolsPreserved, true)
  assert.equal(status.gateway.antigravityModelOnly, false)
  result = runShim(shim, ["status"], env)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Harness ownership: Antigravity in OpenCode/)
  assert.match(result.stdout, /antigravity \(delegated tools\)|antigravity.*delegated tools/)
  if (process.platform !== "darwin") {
    assert.match(result.stdout, /Antigravity 2\.0\s+detected|Antigravity IDE\s+detected/)
    assert.match(result.stdout, /Antigravity models inside OpenCode\/Claude\/Codex need the official Antigravity CLI/)
  }

  // --config-dir=PATH works, and a missing value is an error instead of the next flag.
  result = await runCli([path.join(target, "scripts", "atool.mjs"), "status", `--config-dir=${cfg}`, "--json"], { ...env, OPENCODE_CONFIG_DIR: "" })
  assert.equal(result.status, 0, result.output)
  assert.equal(JSON.parse(result.stdout).cli.installDir, target)
  result = await runCli([path.join(target, "scripts", "atool.mjs"), "status", "--config-dir", "--json"], env)
  assert.equal(result.status, 1)
  assert.match(result.output, /--config-dir requires a value/)

  // Launching an app returns that app's exit code.
  if (process.platform !== "darwin") {
    const fakeCodex = touch(path.join(work, "fake-codex.cjs"), "process.exit(7)")
    const wrapper = process.platform === "win32"
      ? touch(path.join(work, "fake-codex.cmd"), `@echo off\r\n"${process.execPath}" "${fakeCodex}" %*\r\n`)
      : touch(path.join(work, "fake-codex"), `#!/bin/sh\nexec "${process.execPath}" "${fakeCodex}" "$@"\n`, 0o755)
    result = await runCli([path.join(target, "scripts", "atool.mjs"), "launch", "codex"], { ...env, ATOOL_CODEX_BIN: wrapper })
    assert.notEqual(result.status, 0, result.output)

    // `atool codex` forwards to the native-first Codex session bridge and preserves its exit code.
    const bridge = path.join(target, "scripts", "atool-codex.mjs")
    const originalBridge = fs.readFileSync(bridge)
    try {
      fs.writeFileSync(bridge, 'console.log("BRIDGE " + JSON.stringify(process.argv.slice(2))); process.exit(9)\n')
      result = await runCli([path.join(target, "scripts", "atool.mjs"), "codex", "--", "exec", "hi"], env)
      assert.equal(result.status, 9, result.output)
      assert.match(result.stdout, /BRIDGE \["--","exec","hi"\]/)
    } finally {
      fs.writeFileSync(bridge, originalBridge)
    }
  }

  // Installed copy can run the detailed diagnostics against its own app files.
  result = await runCli([path.join(target, "scripts", "atool.mjs"), "doctor", "--config-dir", cfg], env)
  assert.equal(result.status, 0, result.output)
  assert.match(result.stdout, /Detailed installer checks/)
  assert.match(result.stdout, /antigravity-local/)

  // Build a mock next-version release with both archive formats.
  const pkg = JSON.parse(fs.readFileSync(path.join(repo, "app", "package.json"), "utf8"))
  pkg.version = nextVersion
  const archiveEntries = [
    { name: "install.mjs", content: fs.readFileSync(path.join(repo, "install.mjs")) },
    { name: "app/package.json", content: JSON.stringify(pkg, null, 2) },
    { name: "app/provider/provider.mjs", content: fs.readFileSync(path.join(repo, "app", "provider", "provider.mjs")) },
  ]
  for (const relative of collectFiles(path.join(repo, "app", "scripts"))) {
    archiveEntries.push({ name: `app/scripts/${relative}`, content: fs.readFileSync(path.join(repo, "app", "scripts", relative)) })
  }
  const zip = createZip(archiveEntries.map((entry) => ({ name: entry.name, content: entry.content })))
  const tarGz = createTarGz(archiveEntries)
  const zipSha = crypto.createHash("sha256").update(zip).digest("hex")
  const tarSha = crypto.createHash("sha256").update(tarGz).digest("hex")

  let corruptChecksum = false
  let server = null
  server = http.createServer((req, res) => {
    const base = `http://127.0.0.1:${server.address().port}`
    if (req.url === "/latest") {
      const body = JSON.stringify({
        tag_name: `v${nextVersion}`,
        name: `Mock ATool v${nextVersion}`,
        html_url: `https://example.test/releases/v${nextVersion}`,
        assets: [
          { name: "ATool.zip", browser_download_url: `${base}/ATool.zip`, size: zip.length },
          { name: "ATool.tar.gz", browser_download_url: `${base}/ATool.tar.gz`, size: tarGz.length },
          { name: `ATool-v${nextVersion}.sha256`, browser_download_url: `${base}/sha`, size: 0 },
        ],
      })
      res.writeHead(200, { "content-type": "application/json" })
      res.end(body)
    } else if (req.url === "/ATool.zip") {
      res.writeHead(200, { "content-type": "application/zip", "content-length": zip.length })
      res.end(zip)
    } else if (req.url === "/ATool.tar.gz") {
      res.writeHead(200, { "content-type": "application/gzip", "content-length": tarGz.length })
      res.end(tarGz)
    } else if (req.url === "/sha") {
      const body = corruptChecksum
        ? `${"0".repeat(64)}  ATool.zip\n${"0".repeat(64)}  ATool.tar.gz\n`
        : `${zipSha}  ATool.zip\n${tarSha}  ATool.tar.gz\n`
      res.writeHead(200, { "content-type": "text/plain" })
      res.end(body)
    } else {
      res.writeHead(404)
      res.end()
    }
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  try {
    const releaseEnv = { ...env, ATOOL_RELEASE_API_URL: `http://127.0.0.1:${server.address().port}/latest` }

    result = await runCli([path.join(repo, "atool.mjs"), "update", "--check", "--config-dir", cfg], releaseEnv)
    assert.equal(result.status, 0, result.output)
    assert.ok(result.stdout.includes(`Update available (v${nextVersion})`), result.stdout)

    result = await runCli([path.join(repo, "atool.mjs"), "update", "--config-dir", cfg], releaseEnv)
    assert.equal(result.status, 0, result.output)
    assert.ok(result.stdout.includes(`ATool updated to v${nextVersion}`), result.stdout)
    assert.equal(JSON.parse(fs.readFileSync(path.join(target, "package.json"), "utf8")).version, nextVersion)
    assert.ok(fs.existsSync(path.join(target, "scripts", "gateway", "server.mjs")), "updated release includes gateway modules")
    assert.equal(fs.readdirSync(path.join(cfg, "antigravity-local-backups")).length, 1)
    result = runShim(shim, ["version"], releaseEnv)
    assert.equal(result.status, 0, result.stderr)
    assert.ok(result.stdout.includes(`ATool CLI v${nextVersion}`), result.stdout)

    result = await runCli([path.join(repo, "atool.mjs"), "rollback", "--config-dir", cfg], env)
    assert.equal(result.status, 0, result.output)
    assert.ok(result.stdout.includes(`Rolled back ATool to v${repoVersion}`), result.stdout)
    assert.equal(JSON.parse(fs.readFileSync(path.join(target, "package.json"), "utf8")).version, repoVersion)
    assert.equal(fs.readdirSync(path.join(cfg, "antigravity-local-backups")).length, 0)
    result = runShim(shim, ["version"], env)
    assert.equal(result.status, 0, result.stderr)
    assert.ok(result.stdout.includes(`ATool CLI v${repoVersion}`), result.stdout)

    // The installed CLI reinstalls from the release and passes the transport on.
    result = await runCli([path.join(target, "scripts", "atool.mjs"), "install", "--transport", "direct", "--no-reload", "--config-dir", cfg], releaseEnv)
    assert.equal(result.status, 0, result.output)
    const plugins = JSON.parse(fs.readFileSync(path.join(cfg, "opencode.json"), "utf8")).plugins
    assert.ok(plugins.some((plugin) => plugin?.options?.transport === "direct"), JSON.stringify(plugins))
    result = await runCli([path.join(repo, "atool.mjs"), "rollback", "--config-dir", cfg], env)
    assert.equal(result.status, 0, result.output)

    corruptChecksum = true
    result = await runCli([path.join(repo, "atool.mjs"), "update", "--config-dir", cfg], releaseEnv)
    assert.notEqual(result.status, 0)
    assert.match(result.output, /Checksum mismatch/)
    assert.equal(JSON.parse(fs.readFileSync(path.join(target, "package.json"), "utf8")).version, repoVersion)
    assert.equal(fs.readdirSync(path.join(cfg, "antigravity-local-backups")).length, 0)
    corruptChecksum = false

    const cfg2 = path.join(work, "config2")
    fs.mkdirSync(cfg2, { recursive: true })
    const env2 = { ...releaseEnv, OPENCODE_CONFIG_DIR: cfg2 }
    result = await runCli([path.join(repo, "docs", "atool-bootstrap.mjs"), "--config-dir", cfg2, "--no-reload"], env2)
    assert.equal(result.status, 0, result.output)
    assert.ok(result.stdout.includes(`ATool v${nextVersion} installed.`), result.stdout)
    const target2 = path.join(cfg2, "antigravity-local")
    assert.equal(JSON.parse(fs.readFileSync(path.join(target2, "package.json"), "utf8")).version, nextVersion)
    assert.ok(fs.existsSync(path.join(target2, "scripts", "gateway", "server.mjs")), "bootstrap install includes gateway modules")
    result = runShim(shim, ["version"], env2)
    assert.equal(result.status, 0, result.stderr)
    assert.ok(result.stdout.includes(`ATool CLI v${nextVersion}`), result.stdout)

    result = await runCli([path.join(target2, "scripts", "atool.mjs"), "uninstall", "--config-dir", cfg2, "--no-reload"], env2)
    assert.equal(result.status, 0, result.output)
    assert.equal(fs.existsSync(target2), false)
    assert.equal(fs.existsSync(shim), false, "uninstall must remove the atool command")
  } finally {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
})

test("--help never runs the command", async () => {
  for (const command of ["install", "update", "rollback", "uninstall", "link", "status", "doctor", "login", "launch"]) {
    for (const flag of ["--help", "-h"]) {
      const cfg = path.join(work, `help-${command}`)
      const result = await runCli([path.join(repo, "atool.mjs"), command, flag], { ...process.env, HOME: cfg, USERPROFILE: cfg, OPENCODE_CONFIG_DIR: cfg })
      assert.equal(result.status, 0, result.output)
      assert.match(result.stdout, /Usage:\s+atool <command>/)
      assert.equal(fs.existsSync(cfg), false, `${command} ${flag} must not write anything`)
    }
  }
  const rootHelp = await runCli([path.join(repo, "atool.mjs"), "help"], process.env)
  assert.match(rootHelp.stdout, /codex \[codex args\.\.\.\]/)
})

try {
  for (const { name, run } of pending) {
    await run()
    passed += 1
    console.log(`ok - ${name}`)
  }
  console.log(`CLI: ${passed} checks passed`)
} finally {
  fs.rmSync(work, { recursive: true, force: true })
}
