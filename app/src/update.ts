import { spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { defaultConfigPath } from "./mode.ts"
import { resolveNodeBinary, resolvePowerShell } from "./runtime.ts"

export const DEFAULT_RELEASE_API_URL = "https://api.github.com/repos/jx-0-rx/ATool/releases/latest"
export const UPDATE_CHECK_CACHE_FILE = "antigravity-update-check.json"
export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000
const UPDATE_REQUEST_TIMEOUT_MS = 15_000
const UPDATE_MAX_ARCHIVE_BYTES = 128 * 1024 * 1024
const UPDATE_MAX_METADATA_BYTES = 2 * 1024 * 1024
const UPDATE_INSTALL_TIMEOUT_MS = 180_000

export interface UpdateCheckResult {
  readonly currentVersion: string
  readonly latestVersion: string
  readonly updateAvailable: boolean
  readonly releaseName?: string
  readonly releaseUrl?: string
  readonly publishedAt?: string
  readonly notes?: string
  readonly archiveName?: string
}

export interface InstallUpdateResult {
  readonly updated: boolean
  readonly currentVersion: string
  readonly latestVersion: string
  readonly installedVersion: string
  readonly reloadRequired: boolean
  readonly releaseName?: string
  readonly releaseUrl?: string
  readonly notes?: string
  readonly archiveName?: string
}

export interface UpdateOptions {
  readonly currentVersion?: string
  readonly releaseApiUrl?: string
  readonly fetch?: typeof globalThis.fetch
  readonly platform?: NodeJS.Platform
  readonly timeoutMs?: number
  readonly env?: NodeJS.ProcessEnv
  readonly spawn?: typeof spawnSync
  readonly nodeBinary?: string
  readonly configDir?: string
  readonly installDir?: string
}

export interface UpdateCacheOptions extends UpdateOptions {
  readonly cacheFile?: string
  readonly now?: () => number
}

interface ParsedVersion {
  readonly major: number
  readonly minor: number
  readonly patch: number
  readonly prerelease: readonly (number | string)[]
}

interface ReleaseAsset {
  readonly name: string
  readonly url: string
  readonly size?: number
}

interface ResolvedRelease {
  readonly tag: string
  readonly version: string
  readonly name?: string
  readonly url?: string
  readonly publishedAt?: string
  readonly notes?: string
  readonly archive?: ReleaseAsset
  readonly checksum?: ReleaseAsset
}

interface UpdateCacheEntry {
  readonly checkedAt: number
  readonly result: UpdateCheckResult
  readonly notifiedVersion?: string
}

let installInFlight = false

export function resolveCurrentVersion(): string {
  const packageFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json")
  const parsed = JSON.parse(fs.readFileSync(packageFile, "utf8"))
  const version = typeof parsed?.version === "string" ? parsed.version.trim() : ""
  if (!parseVersion(version)) throw new Error(`Invalid ATool package version: ${String(parsed?.version)}`)
  return version
}

export function parseVersion(value: unknown): ParsedVersion | undefined {
  const raw = String(value ?? "")
    .trim()
    .replace(/^v/i, "")
    .split("+", 1)[0]!
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?$/.exec(raw)
  if (!match) return undefined
  const prerelease = (match[4] ?? "")
    .split(".")
    .filter(Boolean)
    .map((part) => (/^\d+$/.test(part) ? Number(part) : part))
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3] ?? 0),
    prerelease,
  }
}

export function compareVersions(left: unknown, right: unknown): number {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (!a || !b) throw new Error(`Invalid version comparison: ${String(left)} vs ${String(right)}`)
  for (const key of ["major", "minor", "patch"] as const) {
    if (a[key] !== b[key]) return a[key] > b[key] ? 1 : -1
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1
  const length = Math.max(a.prerelease.length, b.prerelease.length)
  for (let index = 0; index < length; index += 1) {
    const x = a.prerelease[index]
    const y = b.prerelease[index]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    if (typeof x === "number" && typeof y === "number") return x > y ? 1 : -1
    return String(x) > String(y) ? 1 : -1
  }
  return 0
}

function envFor(options: UpdateOptions | undefined): NodeJS.ProcessEnv {
  return options?.env ?? process.env
}

function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase()
  return host === "localhost" || host === "127.0.0.1" || host === "::1"
}

function assertUpdateUrl(value: unknown): URL {
  let url: URL
  try {
    url = new URL(String(value ?? ""))
  } catch {
    throw new Error(`Invalid update URL: ${String(value)}`)
  }
  if (url.username || url.password) throw new Error("Update URLs must not contain credentials")
  if (url.protocol === "https:") return url
  if (url.protocol === "http:" && isLoopbackHostname(url.hostname)) return url
  throw new Error(`Update URLs must use HTTPS (got ${url.protocol}//${url.host})`)
}

function fetchHeaders(options: UpdateOptions): Record<string, string> {
  const env = envFor(options)
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": `opencode-antigravity-local/${options.currentVersion ?? "0.0.0"}`,
    "X-GitHub-Api-Version": "2022-11-28",
  }
  const token = env.GITHUB_TOKEN?.trim() || env.GH_TOKEN?.trim()
  if (token) headers.Authorization = `Bearer ${token}`
  return headers
}

interface CheckedResponse {
  readonly status: number
  readonly ok: boolean
  readonly headers: Headers
  readonly body: Buffer
}

async function fetchCheckedBuffer(
  url: URL,
  options: UpdateOptions,
  maxBytes: number,
): Promise<CheckedResponse> {
  const fetchFn = options.fetch ?? globalThis.fetch
  if (typeof fetchFn !== "function") throw new Error("fetch is not available to check for updates")
  const timeoutMs = options.timeoutMs ?? UPDATE_REQUEST_TIMEOUT_MS
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error("Update request timed out")), timeoutMs)
  timer.unref?.()
  try {
    const response = await fetchFn(url, {
      method: "GET",
      redirect: "follow",
      headers: fetchHeaders(options),
      signal: controller.signal,
    })
    const length = Number(response.headers.get("content-length") ?? "")
    if (Number.isFinite(length) && length > maxBytes) {
      void response.body?.cancel().catch(() => {})
      throw new Error(`Update response exceeds ${maxBytes} bytes`)
    }
    const body = Buffer.from(await response.arrayBuffer())
    if (body.byteLength > maxBytes) throw new Error(`Update response exceeds ${maxBytes} bytes`)
    return { status: response.status, ok: response.ok, headers: response.headers, body }
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(`Update request timed out after ${timeoutMs} ms: ${url.origin}`)
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

function responseErrorDetail(status: number, text: string): string {
  try {
    const parsed = JSON.parse(text)
    const message = typeof parsed?.message === "string" ? parsed.message : ""
    if (message) return message
  } catch {}
  return text.trim().slice(0, 300)
}

async function releaseRequest(options: UpdateOptions): Promise<{ release: ResolvedRelease; platform: NodeJS.Platform }> {
  const env = envFor(options)
  const apiUrl = assertUpdateUrl(
    options.releaseApiUrl ?? env.ATOOL_RELEASE_API_URL?.trim() ?? DEFAULT_RELEASE_API_URL,
  )
  const platform = options.platform ?? process.platform
  const response = await fetchCheckedBuffer(apiUrl, options, UPDATE_MAX_METADATA_BYTES)
  const text = response.body.toString("utf8")
  if (!response.ok) {
    const detail = responseErrorDetail(response.status, text)
    const rateLimit = response.status === 403 && /rate limit/i.test(detail)
    throw new Error(
      `Could not check for ATool updates (HTTP ${response.status})${detail ? `: ${detail}` : ""}${
        rateLimit ? ". Set GITHUB_TOKEN or GH_TOKEN to raise the GitHub API limit." : ""
      }`,
    )
  }
  let parsed: any
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error("The ATool update feed returned invalid JSON")
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("The ATool update feed returned an invalid release")
  }
  if (parsed.draft === true) throw new Error("Latest ATool release is a draft")
  const tag = String(parsed.tag_name ?? "").trim()
  const version = tag.replace(/^v/i, "")
  if (!tag || !parseVersion(version)) {
    throw new Error(`ATool release tag is not a valid version: ${tag || "(missing)"}`)
  }
  const assets: ReleaseAsset[] = Array.isArray(parsed.assets)
    ? parsed.assets.flatMap((asset: any) => {
        const name = typeof asset?.name === "string" ? asset.name.trim() : ""
        const rawUrl = typeof asset?.browser_download_url === "string" ? asset.browser_download_url : ""
        if (!name || !rawUrl) return []
        let url: string
        try {
          url = assertUpdateUrl(rawUrl).toString()
        } catch {
          return []
        }
        const size =
          typeof asset?.size === "number" && Number.isFinite(asset.size) && asset.size >= 0
            ? asset.size
            : undefined
        return [{ name, url, ...(size !== undefined ? { size } : {}) }]
      })
    : []
  const preferred = platform === "win32" ? ["ATool.zip", "ATool.tar.gz"] : ["ATool.tar.gz", "ATool.zip"]
  const archive = preferred
    .map((name) => assets.find((asset) => asset.name === name))
    .find((asset): asset is ReleaseAsset => Boolean(asset))
  const checksumNames = [`ATool-${tag}.sha256`, `ATool-v${version}.sha256`]
  const checksum = checksumNames
    .map((name) => assets.find((asset) => asset.name === name))
    .find((asset): asset is ReleaseAsset => Boolean(asset))
  return {
    release: {
      tag,
      version,
      ...(typeof parsed.name === "string" && parsed.name.trim() ? { name: parsed.name.trim() } : {}),
      ...(typeof parsed.html_url === "string" && parsed.html_url.trim() ? { url: parsed.html_url.trim() } : {}),
      ...(typeof parsed.published_at === "string" && parsed.published_at.trim()
        ? { publishedAt: parsed.published_at.trim() }
        : {}),
      ...(typeof parsed.body === "string" && parsed.body.trim() ? { notes: parsed.body.trim().slice(0, 8000) } : {}),
      ...(archive ? { archive } : {}),
      ...(checksum ? { checksum } : {}),
    },
    platform,
  }
}

function publicCheckResult(release: ResolvedRelease, currentVersion: string): UpdateCheckResult {
  let updateAvailable = false
  try {
    updateAvailable = compareVersions(release.version, currentVersion) > 0
  } catch {
    updateAvailable = false
  }
  return {
    currentVersion,
    latestVersion: release.version,
    updateAvailable,
    ...(release.name ? { releaseName: release.name } : {}),
    ...(release.url ? { releaseUrl: release.url } : {}),
    ...(release.publishedAt ? { publishedAt: release.publishedAt } : {}),
    ...(release.notes ? { notes: release.notes } : {}),
    ...(release.archive ? { archiveName: release.archive.name } : {}),
  }
}

export async function checkForUpdate(options: UpdateOptions = {}): Promise<UpdateCheckResult> {
  const currentVersion = options.currentVersion ?? resolveCurrentVersion()
  const { release } = await releaseRequest({ ...options, currentVersion })
  return publicCheckResult(release, currentVersion)
}

export function parseChecksum(text: string, archiveName: string): string | undefined {
  const wanted = path.basename(archiveName).toLowerCase()
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const match = /^([a-f0-9]{64})\s+\*?(.+?)\s*$/i.exec(line.trim())
    if (!match) continue
    const name = path.basename(match[2]!.replace(/\\/g, "/")).toLowerCase()
    if (name === wanted) return match[1]!.toLowerCase()
  }
  return undefined
}

async function downloadArchive(
  asset: ReleaseAsset,
  checksumAsset: ReleaseAsset,
  destination: string,
  options: UpdateOptions,
): Promise<void> {
  if (asset.size !== undefined && asset.size > UPDATE_MAX_ARCHIVE_BYTES) {
    throw new Error(`Update archive ${asset.name} is larger than ${UPDATE_MAX_ARCHIVE_BYTES} bytes`)
  }
  const checksumUrl = assertUpdateUrl(checksumAsset.url)
  const checksumResponse = await fetchCheckedBuffer(checksumUrl, options, 64 * 1024)
  const checksumText = checksumResponse.body.toString("utf8")
  if (!checksumResponse.ok) {
    throw new Error(
      `Could not download update checksum (HTTP ${checksumResponse.status}): ${responseErrorDetail(checksumResponse.status, checksumText)}`,
    )
  }
  const expected = parseChecksum(checksumText, asset.name)
  if (!expected) throw new Error(`Checksum file does not contain an entry for ${asset.name}`)

  const archiveUrl = assertUpdateUrl(asset.url)
  const response = await fetchCheckedBuffer(archiveUrl, options, UPDATE_MAX_ARCHIVE_BYTES)
  if (!response.ok) {
    const detail = response.body.toString("utf8")
    throw new Error(
      `Could not download ${asset.name} (HTTP ${response.status}): ${responseErrorDetail(response.status, detail)}`,
    )
  }
  const buffer = response.body
  if (buffer.byteLength > UPDATE_MAX_ARCHIVE_BYTES) {
    throw new Error(`Update archive ${asset.name} exceeds ${UPDATE_MAX_ARCHIVE_BYTES} bytes`)
  }
  const actual = crypto.createHash("sha256").update(buffer).digest("hex")
  if (actual !== expected) {
    throw new Error(`Update checksum mismatch for ${asset.name}: expected ${expected}, got ${actual}`)
  }
  fs.writeFileSync(destination, buffer)
}

function quotePowerShell(value: string): string {
  return `'${String(value).replace(/'/g, "''")}'`
}

function runExtractCommand(
  spawn: typeof spawnSync,
  command: string,
  args: readonly string[],
): { ok: boolean; detail: string; missing: boolean } {
  const result = spawn(command, [...args], {
    encoding: "utf8",
    timeout: 90_000,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  })
  const error = result.error as NodeJS.ErrnoException | undefined
  const stderr = typeof result.stderr === "string" ? result.stderr.trim() : ""
  const stdout = typeof result.stdout === "string" ? result.stdout.trim() : ""
  return {
    ok: !error && result.status === 0,
    detail: stderr || stdout || (error ? error.message : `exit ${String(result.status)}`),
    missing: Boolean(error && error.code === "ENOENT"),
  }
}

export function extractUpdateArchive(
  archivePath: string,
  destination: string,
  options: { readonly platform?: NodeJS.Platform; readonly spawn?: typeof spawnSync } = {},
): void {
  fs.mkdirSync(destination, { recursive: true })
  const spawn = options.spawn ?? spawnSync
  const platform = options.platform ?? process.platform
  const isZip = archivePath.toLowerCase().endsWith(".zip")

  if (platform === "win32") {
    let lastError = ""
    for (const tar of ["tar.exe", "tar"]) {
      const result = runExtractCommand(spawn, tar, ["-xf", archivePath, "-C", destination])
      if (result.ok) return
      if (result.missing) continue
      lastError = result.detail
      break
    }
    const powershell = resolvePowerShell() ?? "powershell.exe"
    const script =
      "$ErrorActionPreference='Stop'; " +
      `Expand-Archive -LiteralPath ${quotePowerShell(archivePath)} -DestinationPath ${quotePowerShell(destination)} -Force`
    const result = runExtractCommand(spawn, powershell, [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      script,
    ])
    if (result.ok) return
    throw new Error(`Could not extract ${path.basename(archivePath)}: ${result.detail || lastError || "unknown error"}`)
  }

  if (isZip) {
    const unzip = runExtractCommand(spawn, "unzip", ["-q", archivePath, "-d", destination])
    if (unzip.ok) return
    const tar = runExtractCommand(spawn, "tar", ["-xf", archivePath, "-C", destination])
    if (tar.ok) return
    throw new Error(`Could not extract ${path.basename(archivePath)}: ${unzip.detail || tar.detail || "unknown error"}`)
  }
  const result = runExtractCommand(spawn, "tar", ["-xzf", archivePath, "-C", destination])
  if (!result.ok) {
    throw new Error(`Could not extract ${path.basename(archivePath)}: ${result.detail || "unknown error"}`)
  }
}

function readPackageVersion(directory: string): string | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(directory, "package.json"), "utf8"))
    return typeof parsed?.version === "string" ? parsed.version.trim() : undefined
  } catch {
    return undefined
  }
}

function runInstaller(
  installerPath: string,
  configDir: string,
  options: UpdateOptions,
): { ok: boolean; stdout: string; stderr: string; status: number | null; error?: Error } {
  const node = options.nodeBinary ?? resolveNodeBinary()
  if (!node) throw new Error("Node.js was not found on PATH; ATool needs Node.js 18+ to run the installer")
  const spawn = options.spawn ?? spawnSync
  const env = envFor(options)
  const result = spawn(node, [installerPath, "install", "--config-dir", configDir, "--no-reload"], {
    encoding: "utf8",
    timeout: UPDATE_INSTALL_TIMEOUT_MS,
    windowsHide: true,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  })
  const error = result.error instanceof Error ? result.error : undefined
  return {
    ok: !error && result.status === 0,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : "",
    status: result.status ?? null,
    ...(error ? { error } : {}),
  }
}

function cleanupPath(target: string): void {
  try {
    fs.rmSync(target, { recursive: true, force: true })
  } catch {}
}

export async function installLatestUpdate(options: UpdateOptions = {}): Promise<InstallUpdateResult> {
  if (installInFlight) throw new Error("An ATool update is already in progress")
  installInFlight = true
  try {
    const currentVersion = options.currentVersion ?? resolveCurrentVersion()
    const { release } = await releaseRequest({ ...options, currentVersion })
    const check = publicCheckResult(release, currentVersion)
    if (!check.updateAvailable) {
      return {
        updated: false,
        currentVersion,
        latestVersion: release.version,
        installedVersion: currentVersion,
        reloadRequired: false,
        ...(check.releaseName ? { releaseName: check.releaseName } : {}),
        ...(check.releaseUrl ? { releaseUrl: check.releaseUrl } : {}),
        ...(check.notes ? { notes: check.notes } : {}),
      }
    }
    if (!release.archive) {
      throw new Error(`Release v${release.version} does not include a downloadable ATool archive for this platform`)
    }
    if (!release.checksum) {
      throw new Error(`Release v${release.version} is missing its SHA-256 checksum asset; refusing an unverified update`)
    }

    const env = envFor(options)
    const configuredDir = env.OPENCODE_CONFIG_DIR?.trim() || env.ATOOL_CONFIG_DIR?.trim()
    const configDir = path.resolve(options.configDir ?? (configuredDir || path.join(os.homedir(), ".config", "opencode")))
    const installDir = path.resolve(options.installDir ?? path.join(configDir, "antigravity-local"))
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "atool-update-"))
    const backupDir = path.join(workDir, "installed-backup")
    const archivePath = path.join(workDir, release.archive.name)
    const extractDir = path.join(workDir, "extracted")
    let hadExisting = false
    let installed = false
    try {
      await downloadArchive(release.archive, release.checksum, archivePath, { ...options, currentVersion })
      extractUpdateArchive(archivePath, extractDir, {
        ...(options.platform ? { platform: options.platform } : {}),
        ...(options.spawn ? { spawn: options.spawn } : {}),
      })
      const installer = path.join(extractDir, "install.mjs")
      const extractedApp = path.join(extractDir, "app")
      const extractedVersion = readPackageVersion(extractedApp)
      if (!fs.existsSync(installer)) throw new Error("Downloaded archive does not contain install.mjs")
      if (!extractedVersion) throw new Error("Downloaded archive does not contain app/package.json")
      if (compareVersions(extractedVersion, release.version) !== 0) {
        throw new Error(
          `Downloaded archive is version ${extractedVersion}, expected ${release.version}; refusing to install`,
        )
      }
      if (!fs.existsSync(path.join(extractedApp, "provider", "provider.mjs"))) {
        throw new Error("Downloaded archive is missing app/provider/provider.mjs")
      }

      if (fs.existsSync(installDir)) {
        hadExisting = true
        fs.cpSync(installDir, backupDir, { recursive: true })
      }
      const restore = () => {
        if (!hadExisting) {
          cleanupPath(installDir)
          return
        }
        cleanupPath(installDir)
        try {
          fs.cpSync(backupDir, installDir, { recursive: true })
        } catch {}
      }

      let result
      try {
        result = runInstaller(installer, configDir, { ...options, currentVersion })
      } catch (error) {
        restore()
        throw error
      }
      if (!result.ok) {
        restore()
        const detail = (result.stderr || result.stdout).trim().split(/\r?\n/).slice(-8).join("\n")
        throw new Error(
          `ATool installer failed${result.status !== null ? ` (exit ${result.status})` : ""}: ${
            detail || result.error?.message || "unknown error"
          }`,
        )
      }
      const installedVersion = readPackageVersion(installDir)
      if (!installedVersion || compareVersions(installedVersion, release.version) !== 0) {
        restore()
        throw new Error(
          `Installed version ${installedVersion || "(missing)"} does not match release ${release.version}; previous files restored`,
        )
      }
      installed = true
      return {
        updated: true,
        currentVersion,
        latestVersion: release.version,
        installedVersion,
        reloadRequired: true,
        ...(release.name ? { releaseName: release.name } : {}),
        ...(release.url ? { releaseUrl: release.url } : {}),
        ...(release.notes ? { notes: release.notes } : {}),
        ...(release.archive ? { archiveName: release.archive.name } : {}),
      }
    } finally {
      if (!installed && hadExisting && !fs.existsSync(installDir)) {
        try {
          fs.cpSync(backupDir, installDir, { recursive: true })
        } catch {}
      }
      cleanupPath(workDir)
    }
  } finally {
    installInFlight = false
  }
}

export function resolveUpdateCacheFile(options: UpdateCacheOptions = {}): string {
  if (options.cacheFile) return path.resolve(options.cacheFile)
  const env = envFor(options)
  const configuredDir = env.OPENCODE_CONFIG_DIR?.trim() || env.ATOOL_CONFIG_DIR?.trim()
  const configDir = configuredDir ? path.resolve(configuredDir) : path.dirname(defaultConfigPath())
  return path.join(configDir, UPDATE_CHECK_CACHE_FILE)
}

export function readUpdateCache(options: UpdateCacheOptions = {}): UpdateCacheEntry | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(resolveUpdateCacheFile(options), "utf8"))
    const result = parsed?.result
    if (
      !result ||
      typeof result !== "object" ||
      typeof result.currentVersion !== "string" ||
      typeof result.latestVersion !== "string" ||
      typeof result.updateAvailable !== "boolean" ||
      typeof parsed?.checkedAt !== "number"
    ) {
      return undefined
    }
    return {
      checkedAt: parsed.checkedAt,
      result: result as UpdateCheckResult,
      ...(typeof parsed.notifiedVersion === "string" ? { notifiedVersion: parsed.notifiedVersion } : {}),
    }
  } catch {
    return undefined
  }
}

function writeUpdateCache(entry: UpdateCacheEntry, options: UpdateCacheOptions = {}): void {
  try {
    const file = resolveUpdateCacheFile(options)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${JSON.stringify(entry, null, 2)}\n`, "utf8")
  } catch {}
}

export async function checkForUpdateCached(
  options: UpdateCacheOptions & { readonly force?: boolean } = {},
): Promise<UpdateCheckResult> {
  const currentVersion = options.currentVersion ?? resolveCurrentVersion()
  const now = options.now ?? Date.now
  const cache = readUpdateCache(options)
  if (
    !options.force &&
    cache &&
    cache.result.currentVersion === currentVersion &&
    now() - cache.checkedAt < UPDATE_CHECK_INTERVAL_MS &&
    now() >= cache.checkedAt
  ) {
    return cache.result
  }
  const result = await checkForUpdate({ ...options, currentVersion })
  const notified =
    cache?.notifiedVersion === result.latestVersion ? cache.notifiedVersion : undefined
  writeUpdateCache(
    {
      checkedAt: now(),
      result,
      ...(notified ? { notifiedVersion: notified } : {}),
    },
    options,
  )
  return result
}

export function wasUpdateNotified(version: string, options: UpdateCacheOptions = {}): boolean {
  return readUpdateCache(options)?.notifiedVersion === version
}

export function markUpdateNotified(version: string, options: UpdateCacheOptions = {}): void {
  const cache = readUpdateCache(options)
  if (!cache) return
  writeUpdateCache({ ...cache, notifiedVersion: version }, options)
}
