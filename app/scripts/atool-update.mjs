// Release download, verification and installation for the ATool CLI.
// Plain Node.js: no PowerShell, tar.exe or unzip. Works on Node 18+.

import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { extractArchive, MAX_ARCHIVE_BYTES } from "./atool-archive.mjs"

export const REPO = "jx-0-rx/ATool"
export const DEFAULT_RELEASE_API_URL = `https://api.github.com/repos/${REPO}/releases/latest`
const MAX_METADATA_BYTES = 4 * 1024 * 1024
const MAX_CHECKSUM_BYTES = 64 * 1024
const MAX_REDIRECTS = 5
const BACKUP_KEEP = 3
const BACKUP_DIR = "antigravity-local-backups"
const LOG_FILE = "antigravity-update.log"

export function homeDir(env = process.env) {
  return env.USERPROFILE || env.HOME || os.homedir()
}

export function resolveConfigDir(env = process.env, override) {
  const configured = override || env.OPENCODE_CONFIG_DIR?.trim() || env.ATOOL_CONFIG_DIR?.trim()
  return path.resolve(configured || path.join(homeDir(env), ".config", "opencode"))
}

export function resolveInstallDir(configDir) {
  return path.join(configDir, "antigravity-local")
}

export function resolveBackupDir(configDir, env = process.env) {
  return env.ATOOL_UPDATE_BACKUP_DIR?.trim()
    ? path.resolve(env.ATOOL_UPDATE_BACKUP_DIR.trim())
    : path.join(configDir, BACKUP_DIR)
}

export function resolveLogFile(configDir, env = process.env) {
  return env.ATOOL_UPDATE_LOG_FILE?.trim()
    ? path.resolve(env.ATOOL_UPDATE_LOG_FILE.trim())
    : path.join(configDir, LOG_FILE)
}

export function appendUpdateLog(configDir, env, { action, ok = true, version = "", message = "" }) {
  try {
    const file = resolveLogFile(configDir, env)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const stamp = new Date().toISOString()
    const line = `${stamp} [${action}] ${ok ? "OK" : "ERROR"}${version ? ` version=${version}` : ""}${message ? ` ${String(message).replace(/[\r\n]+/g, " ")}` : ""}\n`
    fs.appendFileSync(file, line, "utf8")
  } catch {}
}

export function readPackageVersion(directory) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(directory, "package.json"), "utf8"))
    return typeof parsed?.version === "string" && parsed.version.trim() ? parsed.version.trim() : ""
  } catch {
    return ""
  }
}

function parseSemver(value) {
  const raw = String(value ?? "").trim().replace(/^v/i, "").split("+", 1)[0]
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?$/.exec(raw)
  if (!match) return undefined
  return {
    parts: [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)],
    prerelease: (match[4] ?? "").split(".").filter(Boolean).map((part) => (/^\d+$/.test(part) ? Number(part) : part)),
  }
}

export function compareVersions(left, right) {
  const a = parseSemver(left)
  const b = parseSemver(right)
  if (!a || !b) throw new Error(`Invalid version comparison: ${String(left)} vs ${String(right)}`)
  for (let index = 0; index < 3; index += 1) {
    if (a.parts[index] !== b.parts[index]) return a.parts[index] > b.parts[index] ? 1 : -1
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1
  for (let index = 0; index < Math.max(a.prerelease.length, b.prerelease.length); index += 1) {
    const x = a.prerelease[index]
    const y = b.prerelease[index]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    if (typeof x === "number" && typeof y === "number") return x > y ? 1 : -1
    if (typeof x === "number") return -1
    if (typeof y === "number") return 1
    return String(x) > String(y) ? 1 : -1
  }
  return 0
}

function isLoopbackHost(hostname) {
  const host = String(hostname || "").replace(/^\[|\]$/g, "").toLowerCase()
  return host === "localhost" || host === "127.0.0.1" || host === "::1"
}

function assertSecureUrl(raw) {
  let url
  try {
    url = new URL(String(raw))
  } catch {
    throw new Error(`Invalid release URL: ${String(raw)}`)
  }
  if (url.username || url.password) throw new Error("Release URLs must not contain credentials")
  if (url.protocol === "https:") return url
  if (url.protocol === "http:" && isLoopbackHost(url.hostname)) return url
  throw new Error(`Release URLs must use HTTPS (got ${url.protocol}//${url.host})`)
}

function isGitHubHost(hostname) {
  return hostname === "github.com" || hostname === "api.github.com" || hostname.endsWith(".githubusercontent.com")
}

/** Reads a response body, stopping as soon as it exceeds maxBytes. */
export async function readLimitedBody(response, maxBytes, label = "Release response") {
  const reader = response.body?.getReader?.()
  if (!reader) {
    // No body, or a custom fetch without streams.
    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.length > maxBytes) throw new Error(`${label} exceeds ${maxBytes} bytes`)
    return buffer
  }
  const chunks = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return Buffer.concat(chunks, size)
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel().catch(() => {})
      throw new Error(`${label} exceeds ${maxBytes} bytes`)
    }
    chunks.push(value)
  }
}

async function fetchLimited(url, { env = process.env, maxBytes = MAX_METADATA_BYTES, headers = {}, timeoutMs = 60_000 } = {}) {
  if (typeof fetch !== "function") throw new Error("Node.js 18+ with fetch is required to download releases")
  let current = assertSecureUrl(url)
  let requestHeaders = { "User-Agent": "atool-cli", ...headers }
  for (let hop = 0; ; hop += 1) {
    const response = await fetch(current, {
      method: "GET",
      redirect: "manual",
      headers: requestHeaders,
      signal: AbortSignal.timeout(timeoutMs),
    })
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location")
      try {
        await response.body?.cancel()
      } catch {}
      if (!location) throw new Error(`Release request redirect (${response.status}) has no Location header`)
      if (hop >= MAX_REDIRECTS) throw new Error("Release request redirected too many times")
      const next = assertSecureUrl(new URL(location, current).toString())
      if (next.origin !== current.origin) {
        requestHeaders = { ...requestHeaders }
        delete requestHeaders.Authorization
      }
      current = next
      continue
    }
    const length = Number(response.headers.get("content-length") ?? "")
    if (Number.isFinite(length) && length > maxBytes) {
      try {
        await response.body?.cancel()
      } catch {}
      throw new Error(`Release response exceeds ${maxBytes} bytes`)
    }
    if (!response.ok) {
      const text = await readLimitedBody(response, MAX_CHECKSUM_BYTES).then(String, () => "")
      throw new Error(`Release request failed with HTTP ${response.status}${text ? `: ${text.slice(0, 200)}` : ""}`)
    }
    return await readLimitedBody(response, maxBytes)
  }
}

export async function fetchRelease({ env = process.env, tag = "", releaseApiUrl = "" } = {}) {
  const rawTag = String(tag || "").trim()
  const requestedTag = rawTag && !/^v/i.test(rawTag) ? `v${rawTag}` : rawTag
  const feed = String(releaseApiUrl || env.ATOOL_RELEASE_API_URL?.trim() || DEFAULT_RELEASE_API_URL).trim()
  // A ".../latest" feed, GitHub's or a custom one, has its tags next to it. Any
  // other feed serves one release, which must be the requested one (see below).
  const apiUrl = requestedTag ? feed.replace(/\/latest\/?$/, `/tags/${encodeURIComponent(requestedTag)}`) : feed
  const url = assertSecureUrl(apiUrl)
  const headers = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" }
  const token = env.GITHUB_TOKEN?.trim() || env.GH_TOKEN?.trim()
  if (token && isGitHubHost(url.hostname)) headers.Authorization = `Bearer ${token}`
  const body = await fetchLimited(url, { env, headers, maxBytes: MAX_METADATA_BYTES })
  let parsed
  try {
    parsed = JSON.parse(body.toString("utf8"))
  } catch {
    throw new Error("The ATool release feed returned invalid JSON")
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("The ATool release feed returned an invalid release")
  if (parsed.draft === true) throw new Error("The latest ATool release is a draft")
  const releaseTag = String(parsed.tag_name || "").trim()
  const version = releaseTag.replace(/^v/i, "")
  if (!releaseTag || !parseSemver(version)) throw new Error(`Release tag is not a valid version: ${releaseTag || "(missing)"}`)
  if (requestedTag && releaseTag.toLowerCase() !== requestedTag.toLowerCase()) {
    throw new Error(`The release feed returned ${releaseTag} instead of the requested ${requestedTag}`)
  }
  const assets = []
  for (const asset of Array.isArray(parsed.assets) ? parsed.assets : []) {
    const name = typeof asset?.name === "string" ? asset.name.trim() : ""
    const rawUrl = typeof asset?.browser_download_url === "string" ? asset.browser_download_url : ""
    if (!name || !rawUrl) continue
    let assetUrl
    try {
      assetUrl = assertSecureUrl(rawUrl).toString()
    } catch {
      continue
    }
    assets.push({
      name,
      url: assetUrl,
      size: typeof asset?.size === "number" && Number.isFinite(asset.size) && asset.size >= 0 ? asset.size : undefined,
    })
  }
  return {
    tag: releaseTag,
    version,
    name: typeof parsed.name === "string" ? parsed.name.trim() : "",
    url: typeof parsed.html_url === "string" ? parsed.html_url.trim() : "",
    notes: typeof parsed.body === "string" ? parsed.body.trim().slice(0, 8000) : "",
    publishedAt: typeof parsed.published_at === "string" ? parsed.published_at.trim() : "",
    assets,
  }
}

export function parseChecksum(text, archiveName) {
  const wanted = path.basename(archiveName).toLowerCase()
  for (const line of String(text || "").split(/\r?\n/)) {
    const match = /^([a-f0-9]{64})\s+\*?(.+?)\s*$/i.exec(line.trim())
    if (!match) continue
    const name = path.basename(match[2].replace(/\\/g, "/")).toLowerCase()
    if (name === wanted) return match[1].toLowerCase()
  }
  return undefined
}

function pickAssets(release, platform) {
  const preferred = platform === "win32" ? ["ATool.zip", "ATool.tar.gz"] : ["ATool.tar.gz", "ATool.zip"]
  const archive = preferred.map((name) => release.assets.find((asset) => asset.name === name)).find(Boolean)
  const checksum = [`ATool-${release.tag}.sha256`, `ATool-v${release.version}.sha256`]
    .map((name) => release.assets.find((asset) => asset.name === name))
    .find(Boolean)
  return { archive, checksum }
}

export async function checkForCliUpdate({
  env = process.env,
  configDir,
  currentVersion,
  cliVersion = "",
  tag = "",
  releaseApiUrl = "",
  platform = process.platform,
} = {}) {
  const dir = resolveConfigDir(env, configDir)
  const installedVersion = readPackageVersion(resolveInstallDir(dir))
  const version = currentVersion ?? (installedVersion || cliVersion || "")
  const release = await fetchRelease({ env, tag, releaseApiUrl })
  const { archive, checksum } = pickAssets(release, platform)
  let updateAvailable = false
  if (version) {
    try {
      updateAvailable = compareVersions(release.version, version) > 0
    } catch {
      // An unknown local version should be offered an update rather than look current.
      updateAvailable = true
    }
  }
  return {
    currentVersion: version || "not installed",
    latestVersion: release.version,
    updateAvailable,
    tag: release.tag,
    name: release.name,
    url: release.url,
    notes: release.notes,
    archiveName: archive?.name || "",
    checksumName: checksum?.name || "",
  }
}

function timestampCompact(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0")
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

function pruneBackups(root) {
  let entries = []
  try {
    entries = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory())
  } catch {
    return
  }
  const dirs = entries
    .map((entry) => {
      const dir = path.join(root, entry.name)
      let mtime = 0
      try {
        mtime = fs.statSync(dir).mtimeMs
      } catch {}
      return { dir, mtime }
    })
    .sort((a, b) => b.mtime - a.mtime)
  for (const stale of dirs.slice(BACKUP_KEEP)) {
    try {
      fs.rmSync(stale.dir, { recursive: true, force: true })
    } catch {}
  }
}

const BRIDGES_SNAPSHOT_DIR = ".atool-bridges"

function bridgeDestinations(env, target) {
  const home = homeDir(env)
  const codexHome = env.CODEX_HOME?.trim() ? path.resolve(env.CODEX_HOME.trim()) : path.join(home, ".codex")
  const entries = [
    { key: "gemini-bridge", dest: path.join(home, ".gemini", "config", "plugins", "atool-opencode-bridge") },
    { key: "claude-bridge", dest: path.join(home, ".claude", "skills", "atool-bridge") },
  ]
  try {
    for (const name of fs.readdirSync(path.join(target, "codex-plugin", "skills"))) {
      entries.push({ key: `codex-skill-${name}`, dest: path.join(codexHome, "skills", name) })
    }
  } catch {}
  return entries
}

function snapshotBridges(backup, target, env) {
  try {
    const root = path.join(backup, BRIDGES_SNAPSHOT_DIR)
    for (const entry of bridgeDestinations(env, target)) {
      if (!fs.existsSync(entry.dest)) continue
      fs.mkdirSync(root, { recursive: true })
      fs.cpSync(entry.dest, path.join(root, entry.key), { recursive: true })
    }
  } catch {}
}

function restoreBridges(backup, target, env) {
  const root = path.join(backup, BRIDGES_SNAPSHOT_DIR)
  if (!fs.existsSync(root)) return false
  let restored = false
  for (const entry of bridgeDestinations(env, target)) {
    const source = path.join(root, entry.key)
    if (!fs.existsSync(source)) continue
    fs.rmSync(entry.dest, { recursive: true, force: true })
    fs.mkdirSync(path.dirname(entry.dest), { recursive: true })
    fs.cpSync(source, entry.dest, { recursive: true })
    restored = true
  }
  return restored
}

function createInstallBackup(configDir, target, env = process.env) {
  if (!fs.existsSync(target)) return ""
  const version = readPackageVersion(target) || "unknown"
  const root = resolveBackupDir(configDir, env)
  fs.mkdirSync(root, { recursive: true })
  let backup = path.join(root, `v${version}-${timestampCompact()}`)
  let suffix = 1
  while (fs.existsSync(backup)) {
    backup = path.join(root, `v${version}-${timestampCompact()}-${suffix}`)
    suffix += 1
  }
  fs.cpSync(target, backup, { recursive: true })
  snapshotBridges(backup, target, env)
  pruneBackups(root)
  return backup
}

function runInstaller(extractDir, configDir, env, extraArgs = []) {
  const installer = path.join(extractDir, "install.mjs")
  if (!fs.existsSync(installer)) throw new Error("The downloaded release does not contain install.mjs")
  const result = spawnSync(process.execPath, [installer, "install", "--config-dir", configDir, ...extraArgs], {
    cwd: extractDir,
    env,
    stdio: "inherit",
    windowsHide: false,
  })
  if (result.error) throw new Error(`Could not run the ATool installer: ${result.error.message}`)
  if (result.status !== 0) throw new Error(`The ATool installer exited with code ${result.status}`)
}

/**
 * Downloads, verifies and installs a release into configDir. Returns
 * { installed, version, previousVersion, backup, archiveName, sha256, size }.
 */
export async function installRelease({
  env = process.env,
  configDir,
  tag = "",
  releaseApiUrl = "",
  platform = process.platform,
  force = false,
  installArgs = ["--no-reload"],
  log = () => {},
} = {}) {
  const dir = resolveConfigDir(env, configDir)
  const target = resolveInstallDir(dir)
  const currentVersion = readPackageVersion(target)
  const release = await fetchRelease({ env, tag, releaseApiUrl })
  if (!force && currentVersion) {
    let comparison
    try {
      comparison = compareVersions(release.version, currentVersion)
    } catch {
      comparison = 1
    }
    if (comparison <= 0 && !tag) {
      return { installed: false, version: currentVersion, latestVersion: release.version }
    }
  }
  const { archive, checksum } = pickAssets(release, platform)
  if (!archive) {
    throw new Error(`Release v${release.version} has no downloadable ATool archive for ${platform}`)
  }
  if (!checksum) {
    throw new Error(`Release v${release.version} is missing its SHA-256 checksum asset; refusing an unverified update`)
  }
  if (archive.size !== undefined && archive.size > MAX_ARCHIVE_BYTES) {
    throw new Error(`Release archive is larger than ${MAX_ARCHIVE_BYTES} bytes`)
  }
  log(`Downloading ${archive.name} (${release.tag})...`)
  const checksumText = (await fetchLimited(checksum.url, { env, maxBytes: MAX_CHECKSUM_BYTES, headers: { Accept: "text/plain" } })).toString("utf8")
  const expected = parseChecksum(checksumText, archive.name)
  if (!expected) throw new Error(`Checksum file does not contain an entry for ${archive.name}`)
  const archiveBuffer = await fetchLimited(archive.url, {
    env,
    maxBytes: MAX_ARCHIVE_BYTES,
    headers: { Accept: "application/octet-stream" },
    timeoutMs: 180_000,
  })
  const actual = crypto.createHash("sha256").update(archiveBuffer).digest("hex")
  if (actual !== expected) {
    throw new Error(`Checksum mismatch for ${archive.name}: expected ${expected}, got ${actual}`)
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "atool-update-"))
  const archivePath = path.join(work, archive.name)
  const extractDir = path.join(work, "extracted")
  let backup = ""
  let previousVersion = currentVersion
  try {
    fs.writeFileSync(archivePath, archiveBuffer)
    extractArchive(archivePath, extractDir)
    const extractedVersion = readPackageVersion(path.join(extractDir, "app"))
    if (!extractedVersion) throw new Error("The downloaded archive does not contain app/package.json")
    if (compareVersions(extractedVersion, release.version) !== 0) {
      throw new Error(`The downloaded archive is version ${extractedVersion}, expected ${release.version}; refusing to install`)
    }
    if (!fs.existsSync(path.join(extractDir, "app", "provider", "provider.mjs"))) {
      throw new Error("The downloaded archive is missing app/provider/provider.mjs")
    }
    backup = createInstallBackup(dir, target, env)
    try {
      log(`Installing ATool v${release.version} into ${target}...`)
      runInstaller(extractDir, dir, env, installArgs)
      const installedVersion = readPackageVersion(target)
      if (!installedVersion || compareVersions(installedVersion, release.version) !== 0) {
        throw new Error(`Installed version ${installedVersion || "(missing)"} does not match release ${release.version}`)
      }
      appendUpdateLog(dir, env, { action: "update", ok: true, version: installedVersion, message: `CLI updated from v${previousVersion || "none"} to v${installedVersion}` })
      return {
        installed: true,
        version: installedVersion,
        previousVersion: previousVersion || "",
        latestVersion: release.version,
        backup,
        archiveName: archive.name,
        sha256: actual,
        size: archiveBuffer.length,
      }
    } catch (error) {
      if (backup) {
        try {
          fs.rmSync(target, { recursive: true, force: true })
          fs.cpSync(backup, target, { recursive: true })
          fs.rmSync(path.join(target, BRIDGES_SNAPSHOT_DIR), { recursive: true, force: true })
        } catch {}
      }
      appendUpdateLog(dir, env, { action: "update", ok: false, version: release.version, message: error instanceof Error ? error.message : String(error) })
      throw error
    }
  } finally {
    try {
      fs.rmSync(work, { recursive: true, force: true })
    } catch {}
  }
}

export function listBackups(configDir, env = process.env) {
  const root = resolveBackupDir(configDir, env)
  let entries = []
  try {
    entries = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory())
  } catch {
    return []
  }
  const backups = []
  for (const entry of entries) {
    const dir = path.join(root, entry.name)
    const version = readPackageVersion(dir)
    if (!version) continue
    let mtime = 0
    try {
      mtime = fs.statSync(dir).mtimeMs
    } catch {}
    backups.push({ dir, version, mtime })
  }
  return backups.sort((a, b) => b.mtime - a.mtime)
}

export function rollbackRelease({ env = process.env, configDir, log = () => {} } = {}) {
  const dir = resolveConfigDir(env, configDir)
  const target = resolveInstallDir(dir)
  const backups = listBackups(dir, env)
  const candidate = backups[0]
  if (!candidate) throw new Error("No ATool backup is available to roll back to")
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "atool-rollback-"))
  const safety = path.join(work, "current")
  const hadCurrent = fs.existsSync(target)
  try {
    if (hadCurrent) fs.cpSync(target, safety, { recursive: true })
    try {
      fs.rmSync(target, { recursive: true, force: true })
      fs.cpSync(candidate.dir, target, { recursive: true })
      const restored = readPackageVersion(target)
      if (!restored || compareVersions(restored, candidate.version) !== 0) {
        throw new Error(`Restored version ${restored || "(missing)"} does not match backup ${candidate.version}`)
      }
      try {
        if (restoreBridges(candidate.dir, target, env)) {
          log("Restored the bridge plugins and skills that belong to that version.")
        }
      } catch {}
      fs.rmSync(path.join(target, BRIDGES_SNAPSHOT_DIR), { recursive: true, force: true })
      fs.rmSync(candidate.dir, { recursive: true, force: true })
      appendUpdateLog(dir, env, { action: "rollback", ok: true, version: restored, message: `CLI rolled back to v${restored}` })
      log(`Rolled back ATool to v${restored}.`)
      return { rolledBack: true, version: restored }
    } catch (error) {
      try {
        fs.rmSync(target, { recursive: true, force: true })
        if (hadCurrent) fs.cpSync(safety, target, { recursive: true })
      } catch {}
      throw error
    }
  } finally {
    try {
      fs.rmSync(work, { recursive: true, force: true })
    } catch {}
  }
}
