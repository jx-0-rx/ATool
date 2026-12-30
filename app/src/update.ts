import { spawn, spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { defaultConfigPath, readConfigFile } from "./mode.ts"
import { writeFileAtomic } from "./atomic-write.ts"
import { resolveNodeBinary } from "./runtime.ts"
import { extractArchive } from "../scripts/atool-archive.mjs"
import { readLimitedBody } from "../scripts/atool-update.mjs"

export const DEFAULT_RELEASE_API_URL = "https://api.github.com/repos/jx-0-rx/ATool/releases/latest"
export const DEFAULT_RELEASES_API_URL = "https://api.github.com/repos/jx-0-rx/ATool/releases"
export const UPDATE_CHECK_CACHE_FILE = "antigravity-update-check.json"
export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000
export const UPDATE_LOG_FILE = "antigravity-update.log"
export const UPDATE_STATE_FILE = "antigravity-update-state.json"
export const UPDATE_STAGE_FILE = "antigravity-update-stage.json"
export const UPDATE_STAGE_DIR = "antigravity-update-cache"
export const UPDATE_BACKUP_DIR = "antigravity-local-backups"
const UPDATE_MAX_LOG_BYTES = 256 * 1024
const UPDATE_KEEP_LOG_BYTES = 128 * 1024
const UPDATE_BACKUP_KEEP = 3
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

export interface DownloadUpdateResult {
  readonly downloaded: boolean
  readonly cached?: boolean
  readonly currentVersion: string
  readonly latestVersion: string
  readonly installedVersion?: string
  readonly archiveName?: string
  readonly archivePath?: string
  readonly sha256?: string
  readonly size?: number
  readonly downloadedAt?: number
  readonly releaseName?: string
  readonly releaseUrl?: string
  readonly notes?: string
}

export interface StagedUpdate {
  readonly version: string
  readonly tag: string
  readonly archiveName: string
  readonly archivePath: string
  readonly sha256: string
  readonly size: number
  readonly downloadedAt: number
  readonly releaseName?: string
  readonly releaseUrl?: string
  readonly publishedAt?: string
}

export interface InstallUpdateResult {
  readonly updated: boolean
  readonly currentVersion: string
  readonly latestVersion: string
  readonly installedVersion: string
  readonly reloadRequired: boolean
  readonly previousVersion?: string
  readonly releaseName?: string
  readonly releaseUrl?: string
  readonly notes?: string
  readonly archiveName?: string
}

export interface UpdateOptions {
  readonly currentVersion?: string
  readonly releaseApiUrl?: string
  /** Resolve this tag instead of the latest release; a ".../latest" feed is asked for ".../tags/TAG". */
  readonly releaseTag?: string
  /** Allow installing a release older than the current version (downgrade / rollback). */
  readonly allowDowngrade?: boolean
  readonly releasesApiUrl?: string
  readonly fetch?: typeof globalThis.fetch
  readonly platform?: NodeJS.Platform
  readonly timeoutMs?: number
  readonly env?: NodeJS.ProcessEnv
  readonly spawn?: typeof spawnSync
  readonly nodeBinary?: string
  readonly configDir?: string
  readonly installDir?: string
  readonly logFile?: string
  readonly stateFile?: string
  readonly backupDir?: string
  readonly stageFile?: string
  readonly stageDir?: string
}

export interface UpdateCacheOptions extends UpdateOptions {
  readonly cacheFile?: string
  readonly now?: () => number
}

export interface ReleaseNote {
  readonly tag: string
  readonly version: string
  readonly name?: string
  readonly url?: string
  readonly publishedAt?: string
  readonly prerelease?: boolean
  readonly notes?: string
}

export interface UpdateLogEntry {
  readonly action: string
  readonly message: string
  readonly ok?: boolean
  readonly version?: string
  readonly detail?: string
}

export interface UpdateLogResult {
  readonly path: string
  readonly content: string
}

export interface UpdateState {
  readonly version: 1
  readonly currentVersion?: string
  readonly previousVersion?: string
  readonly previousBackup?: string
  readonly updatedAt: number
}

export interface RollbackUpdateResult {
  readonly rolledBack: boolean
  readonly fromVersion: string
  readonly installedVersion: string
  readonly reloadRequired: boolean
}

export interface UninstallAtoolResult {
  readonly removed: boolean
  readonly configPath: string
  readonly cliPath: string
  readonly installDir: string
  readonly reloadRequired: boolean
  readonly removedFiles: readonly string[]
}

export interface OpenUpdateLogResult {
  readonly opened: boolean
  readonly path: string
}

export interface UpdateInfoResult {
  readonly currentVersion: string
  readonly installedVersion?: string
  readonly previousVersion?: string
  readonly rollbackAvailable: boolean
  readonly logPath: string
  readonly stateFile: string
  readonly backupDir: string
  readonly stagedVersion?: string
  readonly stagedArchiveName?: string
  readonly stagedDownloadedAt?: number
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
let downloadInFlight: Promise<DownloadUpdateResult> | undefined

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
    // SemVer 2.0.0 section 11.4.4: numeric identifiers always have lower precedence than non-numeric ones.
    if (typeof x === "number") return -1
    if (typeof y === "number") return 1
    return String(x) > String(y) ? 1 : -1
  }
  return 0
}

function envFor(options: UpdateOptions | undefined): NodeJS.ProcessEnv {
  return options?.env ?? process.env
}

export function resolveUpdateConfigDir(options: UpdateOptions = {}): string {
  const env = envFor(options)
  const configuredDir = env.OPENCODE_CONFIG_DIR?.trim() || env.ATOOL_CONFIG_DIR?.trim()
  return path.resolve(options.configDir ?? (configuredDir || path.join(os.homedir(), ".config", "opencode")))
}

export function resolveUpdateInstallDir(options: UpdateOptions = {}): string {
  return path.resolve(options.installDir ?? path.join(resolveUpdateConfigDir(options), "antigravity-local"))
}

export function resolveUpdateLogFile(options: UpdateOptions = {}): string {
  if (options.logFile) return path.resolve(options.logFile)
  const override = envFor(options).ATOOL_UPDATE_LOG_FILE?.trim()
  if (override) return path.resolve(override)
  return path.join(resolveUpdateConfigDir(options), UPDATE_LOG_FILE)
}

export function resolveUpdateStateFile(options: UpdateOptions = {}): string {
  if (options.stateFile) return path.resolve(options.stateFile)
  const override = envFor(options).ATOOL_UPDATE_STATE_FILE?.trim()
  if (override) return path.resolve(override)
  return path.join(resolveUpdateConfigDir(options), UPDATE_STATE_FILE)
}

export function resolveUpdateBackupDir(options: UpdateOptions = {}): string {
  if (options.backupDir) return path.resolve(options.backupDir)
  const override = envFor(options).ATOOL_UPDATE_BACKUP_DIR?.trim()
  if (override) return path.resolve(override)
  return path.join(resolveUpdateConfigDir(options), UPDATE_BACKUP_DIR)
}

export function resolveUpdateStageFile(options: UpdateOptions = {}): string {
  if (options.stageFile) return path.resolve(options.stageFile)
  const override = envFor(options).ATOOL_UPDATE_STAGE_FILE?.trim()
  if (override) return path.resolve(override)
  return path.join(resolveUpdateConfigDir(options), UPDATE_STAGE_FILE)
}

export function resolveUpdateStageDir(options: UpdateOptions = {}): string {
  if (options.stageDir) return path.resolve(options.stageDir)
  const override = envFor(options).ATOOL_UPDATE_STAGE_DIR?.trim()
  if (override) return path.resolve(override)
  return path.join(resolveUpdateConfigDir(options), UPDATE_STAGE_DIR)
}

function sanitizeLogText(value: unknown): string {
  return String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 2000)
}

export function appendUpdateLog(entry: UpdateLogEntry, options: UpdateOptions = {}): string | undefined {
  const file = resolveUpdateLogFile(options)
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    try {
      const size = fs.statSync(file).size
      if (size > UPDATE_MAX_LOG_BYTES) {
        const old = fs.readFileSync(file, "utf8")
        const tail = old.slice(-UPDATE_KEEP_LOG_BYTES)
        const cut = tail.indexOf("\n")
        const trimmed = cut >= 0 ? tail.slice(cut + 1) : tail
        fs.writeFileSync(file, trimmed, "utf8")
      }
    } catch {}
    const status = entry.ok === true ? "OK" : entry.ok === false ? "FAIL" : "INFO"
    const parts = [new Date().toISOString(), `[${sanitizeLogText(entry.action) || "update"}]`, status]
    if (entry.version) parts.push(`version=${sanitizeLogText(entry.version)}`)
    if (entry.message) parts.push(sanitizeLogText(entry.message))
    if (entry.detail) parts.push(`detail=${sanitizeLogText(entry.detail)}`)
    fs.appendFileSync(file, `${parts.join(" ")}\n`, "utf8")
    return file
  } catch {
    return undefined
  }
}

export function readUpdateLog(options: UpdateOptions & { readonly maxBytes?: number } = {}): UpdateLogResult {
  const file = resolveUpdateLogFile(options)
  try {
    const content = fs.readFileSync(file, "utf8")
    const max = Math.max(1024, options.maxBytes ?? 128 * 1024)
    return { path: file, content: content.length > max ? content.slice(-max) : content }
  } catch {
    return { path: file, content: "" }
  }
}

function safeOptionalUpdateUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined
  try {
    return assertUpdateUrl(raw.trim()).toString()
  } catch {
    return undefined
  }
}

export function openUpdateLog(options: UpdateOptions = {}): OpenUpdateLogResult {
  const file = resolveUpdateLogFile(options)
  try {
    if (!fs.existsSync(file)) appendUpdateLog({ action: "log", message: "ATool log created" }, options)
    if (!fs.existsSync(file)) return { opened: false, path: file }
    const platform = options.platform ?? process.platform
    const opener = platform === "win32" ? "explorer.exe" : platform === "darwin" ? "open" : "xdg-open"
    if (options.spawn) {
      const child = options.spawn(opener, [file], { windowsHide: true, stdio: "ignore", timeout: 10_000 })
      return { opened: platform === "win32" ? !child.error : !child.error && (child.status === 0 || child.status === null), path: file }
    }
    const child = spawn(opener, [file], { detached: true, windowsHide: true, stdio: "ignore" })
    child.on("error", () => {})
    child.unref()
    return { opened: true, path: file }
  } catch {
    return { opened: false, path: file }
  }
}

/** Opens a validated https URL with the default browser without blocking the event loop. */
export function openExternalUrl(url: string, options: { platform?: NodeJS.Platform; spawn?: typeof spawnSync } = {}): boolean {
  try {
    const parsed = new URL(String(url ?? "").trim())
    if (parsed.protocol !== "https:") return false
    const safeUrl = parsed.toString()
    const platform = options.platform ?? process.platform
    const opener = platform === "win32" ? "explorer.exe" : platform === "darwin" ? "open" : "xdg-open"
    if (options.spawn) {
      const child = options.spawn(opener, [safeUrl], { windowsHide: true, stdio: "ignore", timeout: 10_000 })
      return platform === "win32" ? !child.error : !child.error && (child.status === 0 || child.status === null)
    }
    const child = spawn(opener, [safeUrl], { detached: true, windowsHide: true, stdio: "ignore" })
    child.on("error", () => {})
    child.unref()
    return true
  } catch {
    return false
  }
}

export function readUpdateState(options: UpdateOptions = {}): UpdateState | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(resolveUpdateStateFile(options), "utf8"))
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined
    const previousVersion = typeof parsed.previousVersion === "string" && parsed.previousVersion.trim() ? parsed.previousVersion.trim() : undefined
    const previousBackup = typeof parsed.previousBackup === "string" && parsed.previousBackup.trim() ? parsed.previousBackup.trim() : undefined
    const currentVersion = typeof parsed.currentVersion === "string" && parsed.currentVersion.trim() ? parsed.currentVersion.trim() : undefined
    return {
      version: 1,
      ...(currentVersion ? { currentVersion } : {}),
      ...(previousVersion ? { previousVersion } : {}),
      ...(previousBackup ? { previousBackup } : {}),
      updatedAt: typeof parsed.updatedAt === "number" && Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : Date.now(),
    }
  } catch {
    return undefined
  }
}

function writeUpdateState(state: UpdateState, options: UpdateOptions = {}): void {
  writeFileAtomic(resolveUpdateStateFile(options), `${JSON.stringify(state, null, 2)}\n`)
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
    let current = url
    let headers = fetchHeaders(options)
    for (let hop = 0; ; hop += 1) {
      const response = await fetchFn(current, {
        method: "GET",
        redirect: "manual",
        headers,
        signal: controller.signal,
      })
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get("location")
        void response.body?.cancel().catch(() => {})
        if (!location) throw new Error(`Update request redirect (${response.status}) has no Location header`)
        if (hop >= 5) throw new Error("Update request redirected too many times")
        const next = assertUpdateUrl(new URL(location, current).toString())
        if (next.origin !== current.origin) {
          // Never forward the GitHub token to another origin.
          headers = { ...headers }
          delete headers.Authorization
        }
        current = next
        continue
      }
      const length = Number(response.headers.get("content-length") ?? "")
      if (Number.isFinite(length) && length > maxBytes) {
        void response.body?.cancel().catch(() => {})
        throw new Error(`Update response exceeds ${maxBytes} bytes`)
      }
      const body: Buffer = await readLimitedBody(response, maxBytes, "Update response")
      return { status: response.status, ok: response.ok, headers: response.headers, body }
    }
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
  const feed = options.releaseApiUrl || env.ATOOL_RELEASE_API_URL?.trim() || DEFAULT_RELEASE_API_URL
  const rawTag = typeof options.releaseTag === "string" ? options.releaseTag.trim() : ""
  const requestedTag = rawTag ? (/^v/i.test(rawTag) ? rawTag : `v${rawTag}`) : ""
  const apiUrl = assertUpdateUrl(
    requestedTag ? feed.replace(/\/latest\/?$/, `/tags/${encodeURIComponent(requestedTag)}`) : feed,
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
  if (requestedTag && tag.toLowerCase() !== requestedTag.toLowerCase()) {
    throw new Error(`The ATool update feed returned ${tag} instead of the requested ${requestedTag}`)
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
  const releaseUrl = safeOptionalUpdateUrl(parsed.html_url)
  return {
    release: {
      tag,
      version,
      ...(typeof parsed.name === "string" && parsed.name.trim() ? { name: parsed.name.trim() } : {}),
      ...(releaseUrl ? { url: releaseUrl } : {}),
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

async function fetchExpectedChecksum(
  assetName: string,
  checksumAsset: ReleaseAsset,
  options: UpdateOptions,
): Promise<string> {
  const checksumUrl = assertUpdateUrl(checksumAsset.url)
  const checksumResponse = await fetchCheckedBuffer(checksumUrl, options, 64 * 1024)
  const checksumText = checksumResponse.body.toString("utf8")
  if (!checksumResponse.ok) {
    throw new Error(
      `Could not download update checksum (HTTP ${checksumResponse.status}): ${responseErrorDetail(checksumResponse.status, checksumText)}`,
    )
  }
  const expected = parseChecksum(checksumText, assetName)
  if (!expected) throw new Error(`Checksum file does not contain an entry for ${assetName}`)
  return expected
}

async function downloadArchive(
  asset: ReleaseAsset,
  checksumAsset: ReleaseAsset,
  destination: string,
  options: UpdateOptions,
): Promise<{ sha256: string; size: number }> {
  if (asset.size !== undefined && asset.size > UPDATE_MAX_ARCHIVE_BYTES) {
    throw new Error(`Update archive ${asset.name} is larger than ${UPDATE_MAX_ARCHIVE_BYTES} bytes`)
  }
  const expected = await fetchExpectedChecksum(asset.name, checksumAsset, options)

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
  fs.mkdirSync(path.dirname(destination), { recursive: true })
  fs.writeFileSync(destination, buffer)
  return { sha256: actual, size: buffer.byteLength }
}

function stagedUpdateFromRaw(raw: unknown): StagedUpdate | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  const version = typeof record.version === "string" && record.version.trim() ? record.version.trim() : undefined
  const tag = typeof record.tag === "string" && record.tag.trim() ? record.tag.trim() : undefined
  const archiveName =
    typeof record.archiveName === "string" && record.archiveName.trim() ? record.archiveName.trim() : undefined
  const archivePath =
    typeof record.archivePath === "string" && record.archivePath.trim() ? record.archivePath.trim() : undefined
  const sha256 = typeof record.sha256 === "string" && /^[a-f0-9]{64}$/i.test(record.sha256.trim()) ? record.sha256.trim().toLowerCase() : undefined
  const size = typeof record.size === "number" && Number.isFinite(record.size) && record.size >= 0 ? record.size : undefined
  const downloadedAt =
    typeof record.downloadedAt === "number" && Number.isFinite(record.downloadedAt) ? record.downloadedAt : undefined
  if (!version || !tag || !archiveName || !archivePath || !sha256 || size === undefined || downloadedAt === undefined) {
    return undefined
  }
  return {
    version,
    tag,
    archiveName,
    archivePath,
    sha256,
    size,
    downloadedAt,
    ...(typeof record.releaseName === "string" && record.releaseName.trim()
      ? { releaseName: record.releaseName.trim() }
      : {}),
    ...(typeof record.releaseUrl === "string" && record.releaseUrl.trim()
      ? { releaseUrl: record.releaseUrl.trim() }
      : {}),
    ...(typeof record.publishedAt === "string" && record.publishedAt.trim()
      ? { publishedAt: record.publishedAt.trim() }
      : {}),
  }
}

export function readStagedUpdate(options: UpdateOptions = {}): StagedUpdate | undefined {
  try {
    return stagedUpdateFromRaw(JSON.parse(fs.readFileSync(resolveUpdateStageFile(options), "utf8")))
  } catch {
    return undefined
  }
}

export function verifyStagedUpdate(staged: StagedUpdate | undefined, options: UpdateOptions = {}): boolean {
  if (!staged) return false
  if (!path.isAbsolute(staged.archivePath)) return false
  const archivePath = path.resolve(staged.archivePath)
  if (!isWithinDirectory(resolveUpdateStageDir(options), archivePath)) return false
  if (path.basename(archivePath) !== staged.archiveName) return false
  try {
    const stat = fs.statSync(archivePath)
    if (!stat.isFile() || stat.size !== staged.size || stat.size > UPDATE_MAX_ARCHIVE_BYTES) return false
    const buffer = fs.readFileSync(archivePath)
    if (buffer.byteLength !== staged.size) return false
    const actual = crypto.createHash("sha256").update(buffer).digest("hex")
    return actual === staged.sha256
  } catch {
    return false
  }
}

export function clearStagedUpdate(options: UpdateOptions = {}, keepArchiveName?: string): void {
  try {
    fs.rmSync(resolveUpdateStageFile(options), { force: true })
  } catch {}
  const stageDir = resolveUpdateStageDir(options)
  let entries: fs.Dirent[] = []
  try {
    entries = fs.readdirSync(stageDir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.isFile() && entry.name === keepArchiveName) continue
    cleanupPath(path.join(stageDir, entry.name))
  }
}

async function downloadLatestUpdateInternal(options: UpdateOptions = {}): Promise<DownloadUpdateResult> {
  const currentVersion = options.currentVersion ?? resolveCurrentVersion()
  const installedVersion = readPackageVersion(resolveUpdateInstallDir({ ...options, currentVersion }))
  const { release } = await releaseRequest({ ...options, currentVersion })
  const comparison = (() => {
    try {
      return compareVersions(release.version, currentVersion)
    } catch {
      return 0
    }
  })()
  const allowDifferent = options.allowDowngrade === true || Boolean(options.releaseTag?.trim())
  const shouldDownload = allowDifferent ? comparison !== 0 : comparison > 0
  if (!shouldDownload) {
    return {
      downloaded: false,
      currentVersion,
      latestVersion: release.version,
      ...(installedVersion ? { installedVersion } : {}),
    }
  }
  const archiveAsset = release.archive
  const checksumAsset = release.checksum
  if (!archiveAsset) {
    const message = `Release v${release.version} does not include a downloadable ATool archive for this platform`
    appendUpdateLog({ action: "download", ok: false, version: release.version, message }, options)
    throw new Error(message)
  }
  if (!checksumAsset) {
    const message = `Release v${release.version} is missing its SHA-256 checksum asset; refusing an unverified update`
    appendUpdateLog({ action: "download", ok: false, version: release.version, message }, options)
    throw new Error(message)
  }
  const existing = readStagedUpdate(options)
  if (
    existing &&
    existing.version === release.version &&
    existing.tag === release.tag &&
    existing.archiveName === archiveAsset.name &&
    verifyStagedUpdate(existing, options)
  ) {
    const cachedReleaseName = release.name ?? existing.releaseName
    const cachedReleaseUrl = release.url ?? existing.releaseUrl
    return {
      downloaded: true,
      cached: true,
      currentVersion,
      latestVersion: release.version,
      ...(installedVersion ? { installedVersion } : {}),
      archiveName: existing.archiveName,
      archivePath: existing.archivePath,
      sha256: existing.sha256,
      size: existing.size,
      downloadedAt: existing.downloadedAt,
      ...(cachedReleaseName ? { releaseName: cachedReleaseName } : {}),
      ...(cachedReleaseUrl ? { releaseUrl: cachedReleaseUrl } : {}),
      ...(release.notes ? { notes: release.notes } : {}),
    }
  }
  const stageDir = resolveUpdateStageDir(options)
  fs.mkdirSync(stageDir, { recursive: true })
  const archivePath = path.join(stageDir, archiveAsset.name)
  const tempPath = `${archivePath}.tmp-${process.pid}-${Date.now()}`
  try {
    const info = await downloadArchive(archiveAsset, checksumAsset, tempPath, { ...options, currentVersion })
    try {
      fs.renameSync(tempPath, archivePath)
    } catch {
      fs.copyFileSync(tempPath, archivePath)
      try {
        fs.unlinkSync(tempPath)
      } catch {}
    }
    const downloadedAt = Date.now()
    const staged: StagedUpdate = {
      version: release.version,
      tag: release.tag,
      archiveName: archiveAsset.name,
      archivePath,
      sha256: info.sha256,
      size: info.size,
      downloadedAt,
      ...(release.name ? { releaseName: release.name } : {}),
      ...(release.url ? { releaseUrl: release.url } : {}),
      ...(release.publishedAt ? { publishedAt: release.publishedAt } : {}),
    }
    clearStagedUpdate(options, archiveAsset.name)
    writeFileAtomic(resolveUpdateStageFile(options), `${JSON.stringify(staged, null, 2)}\n`)
    appendUpdateLog(
      {
        action: "download",
        ok: true,
        version: release.version,
        message: `Downloaded and verified ${archiveAsset.name} (${info.size} bytes)`,
      },
      options,
    )
    return {
      downloaded: true,
      cached: false,
      currentVersion,
      latestVersion: release.version,
      ...(installedVersion ? { installedVersion } : {}),
      archiveName: archiveAsset.name,
      archivePath,
      sha256: info.sha256,
      size: info.size,
      downloadedAt,
      ...(release.name ? { releaseName: release.name } : {}),
      ...(release.url ? { releaseUrl: release.url } : {}),
      ...(release.notes ? { notes: release.notes } : {}),
    }
  } catch (error) {
    cleanupPath(tempPath)
    appendUpdateLog(
      {
        action: "download",
        ok: false,
        version: release.version,
        message: errorMessage(error),
      },
      options,
    )
    throw error
  }
}

export async function downloadLatestUpdate(options: UpdateOptions = {}): Promise<DownloadUpdateResult> {
  if (installInFlight) throw new Error("An ATool update is currently being installed")
  if (downloadInFlight) return downloadInFlight
  const pending = downloadLatestUpdateInternal(options).finally(() => {
    if (downloadInFlight === pending) downloadInFlight = undefined
  })
  downloadInFlight = pending
  return pending
}

export function extractUpdateArchive(
  archivePath: string,
  destination: string,
  _options: { readonly platform?: NodeJS.Platform; readonly spawn?: typeof spawnSync } = {},
): void {
  // Pure Node extraction: no PowerShell, tar.exe or unzip dependency.
  try {
    extractArchive(archivePath, destination)
  } catch (error) {
    throw new Error(`Could not extract ${path.basename(archivePath)}: ${error instanceof Error ? error.message : String(error)}`)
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

/** True only when candidate is strictly inside root (never root itself or a sibling). */
function isWithinDirectory(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate))
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function timestampCompact(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0")
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  )
}

const BRIDGES_SNAPSHOT_DIR = ".atool-bridges"

function bridgeDestinations(installDir: string, options: UpdateOptions): Array<{ key: string; dest: string }> {
  const env = envFor(options)
  const home = (env.USERPROFILE || env.HOME || "").trim() || os.homedir()
  const codexHome = env.CODEX_HOME?.trim() ? path.resolve(env.CODEX_HOME.trim()) : path.join(home, ".codex")
  const entries = [
    { key: "gemini-bridge", dest: path.join(home, ".gemini", "config", "plugins", "atool-opencode-bridge") },
    { key: "claude-bridge", dest: path.join(home, ".claude", "skills", "atool-bridge") },
  ]
  try {
    for (const name of fs.readdirSync(path.join(installDir, "codex-plugin", "skills"))) {
      entries.push({ key: `codex-skill-${name}`, dest: path.join(codexHome, "skills", name) })
    }
  } catch {}
  return entries
}

function snapshotBridges(backup: string, installDir: string, options: UpdateOptions): void {
  try {
    const root = path.join(backup, BRIDGES_SNAPSHOT_DIR)
    for (const entry of bridgeDestinations(installDir, options)) {
      if (!fs.existsSync(entry.dest)) continue
      fs.mkdirSync(root, { recursive: true })
      fs.cpSync(entry.dest, path.join(root, entry.key), { recursive: true })
    }
  } catch {}
}

function restoreBridges(backup: string, installDir: string, options: UpdateOptions): boolean {
  const root = path.join(backup, BRIDGES_SNAPSHOT_DIR)
  if (!fs.existsSync(root)) return false
  let restored = false
  for (const entry of bridgeDestinations(installDir, options)) {
    const source = path.join(root, entry.key)
    if (!fs.existsSync(source)) continue
    cleanupPath(entry.dest)
    fs.mkdirSync(path.dirname(entry.dest), { recursive: true })
    fs.cpSync(source, entry.dest, { recursive: true })
    restored = true
  }
  return restored
}

function createPersistentBackup(installDir: string, version: string, options: UpdateOptions): string {
  const root = resolveUpdateBackupDir(options)
  fs.mkdirSync(root, { recursive: true })
  const base = `v${version}-${timestampCompact()}`
  let target = path.join(root, base)
  let suffix = 1
  while (fs.existsSync(target)) {
    target = path.join(root, `${base}-${suffix}`)
    suffix += 1
  }
  try {
    fs.cpSync(installDir, target, { recursive: true })
  } catch (error) {
    cleanupPath(target)
    throw new Error(`Could not back up the installed ATool files before updating: ${errorMessage(error)}`)
  }
  snapshotBridges(target, installDir, options)
  return target
}

function pruneUpdateBackups(options: UpdateOptions, keep = UPDATE_BACKUP_KEEP): void {
  const root = resolveUpdateBackupDir(options)
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return
  }
  const backups: Array<{ dir: string; mtime: number }> = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const dir = path.join(root, entry.name)
    if (!readPackageVersion(dir)) continue
    let mtime = 0
    try {
      mtime = fs.statSync(dir).mtimeMs
    } catch {}
    backups.push({ dir, mtime })
  }
  backups.sort((a, b) => b.mtime - a.mtime || b.dir.localeCompare(a.dir))
  for (const stale of backups.slice(Math.max(0, keep))) cleanupPath(stale.dir)
}

export async function installLatestUpdate(options: UpdateOptions = {}): Promise<InstallUpdateResult> {
  if (installInFlight) throw new Error("An ATool update is already in progress")
  installInFlight = true
  let targetVersion: string | undefined
  try {
    if (downloadInFlight) {
      try {
        await downloadInFlight
      } catch {}
    }
    const currentVersion = options.currentVersion ?? resolveCurrentVersion()
    const { release } = await releaseRequest({ ...options, currentVersion })
    targetVersion = release.version
    const check = publicCheckResult(release, currentVersion)
    let comparison = 0
    try {
      comparison = compareVersions(release.version, currentVersion)
    } catch {
      comparison = 0
    }
    const allowDifferent = options.allowDowngrade === true || Boolean(options.releaseTag?.trim())
    const shouldInstall = allowDifferent ? comparison !== 0 : comparison > 0
    if (!shouldInstall) {
      appendUpdateLog(
        {
          action: "update",
          message: comparison === 0 ? `Already at v${currentVersion}` : `Already up to date at v${currentVersion}`,
        },
        options,
      )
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

    const configDir = resolveUpdateConfigDir({ ...options, currentVersion })
    const installDir = resolveUpdateInstallDir({ ...options, currentVersion })
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "atool-update-"))
    const tempBackupDir = path.join(workDir, "installed-backup")
    const archivePath = path.join(workDir, release.archive.name)
    const extractDir = path.join(workDir, "extracted")
    let hadExisting = false
    let installed = false
    let persistentBackup: string | undefined
    try {
      const staged = readStagedUpdate({ ...options, currentVersion })
      let stagedVerified = false
      if (
        staged &&
        staged.version === release.version &&
        staged.tag === release.tag &&
        staged.archiveName === release.archive.name &&
        verifyStagedUpdate(staged, { ...options, currentVersion })
      ) {
        const expectedSha = await fetchExpectedChecksum(release.archive.name, release.checksum, {
          ...options,
          currentVersion,
        })
        if (staged.sha256 === expectedSha) {
          fs.copyFileSync(staged.archivePath, archivePath)
          stagedVerified = true
        }
      }
      if (!stagedVerified) {
        await downloadArchive(release.archive, release.checksum, archivePath, { ...options, currentVersion })
      }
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

      const previousVersion = readPackageVersion(installDir) ?? currentVersion
      if (fs.existsSync(installDir)) {
        hadExisting = true
        fs.cpSync(installDir, tempBackupDir, { recursive: true })
        persistentBackup = createPersistentBackup(installDir, previousVersion, options)
      }
      const restore = () => {
        if (!hadExisting) {
          cleanupPath(installDir)
          return
        }
        cleanupPath(installDir)
        try {
          fs.cpSync(tempBackupDir, installDir, { recursive: true })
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
      try {
        const installedVersion = readPackageVersion(installDir)
        if (!installedVersion || compareVersions(installedVersion, release.version) !== 0) {
          throw new Error(
            `Installed version ${installedVersion || "(missing)"} does not match release ${release.version}; previous files restored`,
          )
        }
        writeUpdateState(
          {
            version: 1,
            currentVersion: installedVersion,
            ...(hadExisting && persistentBackup
              ? { previousVersion, previousBackup: persistentBackup }
              : {}),
            updatedAt: Date.now(),
          },
          options,
        )
        installed = true
        clearStagedUpdate(options)
        pruneUpdateBackups(options)
        appendUpdateLog(
          {
            action: "update",
            ok: true,
            version: installedVersion,
            message: `${comparison < 0 ? "Downgraded" : "Updated"} from v${currentVersion} to v${installedVersion}${
              persistentBackup ? `; backup at ${persistentBackup}` : ""
            }`,
          },
          options,
        )
        return {
          updated: true,
          currentVersion,
          latestVersion: release.version,
          installedVersion,
          reloadRequired: true,
          ...(hadExisting ? { previousVersion } : {}),
          ...(release.name ? { releaseName: release.name } : {}),
          ...(release.url ? { releaseUrl: release.url } : {}),
          ...(release.notes ? { notes: release.notes } : {}),
          ...(release.archive ? { archiveName: release.archive.name } : {}),
        }
      } catch (error) {
        restore()
        throw error
      }
    } finally {
      if (!installed && hadExisting && !fs.existsSync(installDir)) {
        try {
          fs.cpSync(tempBackupDir, installDir, { recursive: true })
        } catch {}
      }
      if (!installed && persistentBackup) cleanupPath(persistentBackup)
      cleanupPath(workDir)
    }
  } catch (error) {
    appendUpdateLog(
      {
        action: "update",
        ok: false,
        ...(targetVersion ? { version: targetVersion } : {}),
        message: errorMessage(error),
      },
      options,
    )
    throw error
  } finally {
    installInFlight = false
  }
}

interface RollbackCandidate {
  readonly dir: string
  readonly version: string
}

function resolveRollbackCandidate(options: UpdateOptions): RollbackCandidate | undefined {
  const root = resolveUpdateBackupDir(options)
  const state = readUpdateState(options)
  if (state?.previousBackup) {
    const dir = path.resolve(state.previousBackup)
    // The state file can be edited outside ATool: never trust a path outside the backup folder.
    if (isWithinDirectory(root, dir)) {
      const version = readPackageVersion(dir)
      if (version && parseVersion(version)) return { dir, version }
    }
  }
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return undefined
  }
  const candidates: Array<RollbackCandidate & { mtime: number }> = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const dir = path.join(root, entry.name)
    const version = readPackageVersion(dir)
    if (!version || !parseVersion(version)) continue
    let mtime = 0
    try {
      mtime = fs.statSync(dir).mtimeMs
    } catch {}
    candidates.push({ dir, version, mtime })
  }
  candidates.sort((a, b) => b.mtime - a.mtime || b.dir.localeCompare(a.dir))
  const best = candidates[0]
  return best ? { dir: best.dir, version: best.version } : undefined
}

export function getUpdateInfo(options: UpdateOptions = {}): UpdateInfoResult {
  const installedVersion = readPackageVersion(resolveUpdateInstallDir(options))
  let currentVersion = options.currentVersion ?? installedVersion
  if (!currentVersion) {
    try {
      currentVersion = resolveCurrentVersion()
    } catch {
      currentVersion = "unknown"
    }
  }
  const candidate = resolveRollbackCandidate(options)
  const staged = readStagedUpdate(options)
  const stagedReady = staged && verifyStagedUpdate(staged, options) ? staged : undefined
  return {
    currentVersion,
    ...(installedVersion ? { installedVersion } : {}),
    ...(candidate ? { previousVersion: candidate.version } : {}),
    rollbackAvailable: Boolean(candidate),
    logPath: resolveUpdateLogFile(options),
    stateFile: resolveUpdateStateFile(options),
    backupDir: resolveUpdateBackupDir(options),
    ...(stagedReady
      ? {
          stagedVersion: stagedReady.version,
          stagedArchiveName: stagedReady.archiveName,
          stagedDownloadedAt: stagedReady.downloadedAt,
        }
      : {}),
  }
}

export function rollbackUpdate(options: UpdateOptions = {}): RollbackUpdateResult {
  const installDir = resolveUpdateInstallDir(options)
  const fromVersion =
    readPackageVersion(installDir) ?? options.currentVersion ?? readUpdateState(options)?.currentVersion ?? "unknown"
  if (installInFlight) throw new Error("An ATool update operation is already in progress")
  installInFlight = true
  try {
    const candidate = resolveRollbackCandidate(options)
    if (!candidate) throw new Error("No previous ATool update backup is available to roll back to")
    const safetyDir = `${installDir}.rollback-safety-${process.pid}-${Date.now()}`
    const hadInstall = fs.existsSync(installDir)
    if (hadInstall) {
      try {
        fs.cpSync(installDir, safetyDir, { recursive: true })
      } catch (error) {
        cleanupPath(safetyDir)
        throw new Error(`Could not stage the current ATool files before rolling back: ${errorMessage(error)}`)
      }
    }
    try {
      cleanupPath(installDir)
      fs.mkdirSync(path.dirname(installDir), { recursive: true })
      fs.cpSync(candidate.dir, installDir, { recursive: true })
      const installedVersion = readPackageVersion(installDir)
      if (!installedVersion || compareVersions(installedVersion, candidate.version) !== 0) {
        throw new Error(
          `Restored ATool folder is version ${installedVersion || "(missing)"}, expected ${candidate.version}`,
        )
      }
      try {
        restoreBridges(candidate.dir, installDir, options)
      } catch {}
      cleanupPath(path.join(installDir, BRIDGES_SNAPSHOT_DIR))
      cleanupPath(safetyDir)
      cleanupPath(candidate.dir)
      writeUpdateState({ version: 1, currentVersion: installedVersion, updatedAt: Date.now() }, options)
      appendUpdateLog(
        {
          action: "rollback",
          ok: true,
          version: installedVersion,
          message: `Rolled back from v${fromVersion} to v${installedVersion}`,
        },
        options,
      )
      return { rolledBack: true, fromVersion, installedVersion, reloadRequired: true }
    } catch (error) {
      cleanupPath(installDir)
      if (hadInstall) {
        try {
          fs.cpSync(safetyDir, installDir, { recursive: true })
        } catch {}
      }
      cleanupPath(safetyDir)
      throw error
    }
  } catch (error) {
    appendUpdateLog(
      { action: "rollback", ok: false, version: fromVersion, message: errorMessage(error) },
      options,
    )
    throw error
  } finally {
    installInFlight = false
  }
}

function normalizePluginPackage(value: unknown): string {
  return String(value ?? "")
    .replace(/\\/g, "/")
    .toLowerCase()
}

function pluginEntryPackage(entry: unknown): string | undefined {
  if (typeof entry === "string") return entry
  if (entry && typeof entry === "object" && typeof (entry as any).package === "string") {
    return (entry as any).package
  }
  return undefined
}

function isAtoolPluginPackage(pkg: unknown): boolean {
  const normalized = normalizePluginPackage(pkg)
  if (!normalized) return false
  return (
    normalized.includes("opencode-antigravity-local") ||
    /\/antigravity-local\/?$/.test(normalized) ||
    normalized === "opencode-antigravity-acp"
  )
}

function detectConfigPathInDir(configDir: string): string {
  const json = path.join(configDir, "opencode.json")
  const jsonc = path.join(configDir, "opencode.jsonc")
  if (fs.existsSync(json)) return json
  if (fs.existsSync(jsonc)) return jsonc
  return json
}

function backupConfigFile(file: string, label: string): string {
  const dated = `${file}.${label}-${timestampCompact()}.bak`
  fs.copyFileSync(file, dated)
  fs.copyFileSync(file, `${file}.${label}.bak`)
  return dated
}

export function uninstallAtool(options: UpdateOptions = {}): UninstallAtoolResult {
  const configDir = resolveUpdateConfigDir(options)
  const installDir = resolveUpdateInstallDir(options)
  const configPath = detectConfigPathInDir(configDir)
  const cliPath = path.join(configDir, "cli.json")
  if (installInFlight) throw new Error("An ATool update operation is already in progress")
  installInFlight = true
  try {
    const configExists = fs.existsSync(configPath)
    const config = configExists ? readConfigFile(configPath) : undefined
    if (configExists && (!config || typeof config !== "object" || Array.isArray(config))) {
      throw new Error(`Could not read ${configPath} as JSON/JSONC; refusing to edit it`)
    }
    const cliExists = fs.existsSync(cliPath)
    const cli = cliExists ? readConfigFile(cliPath) : undefined
    if (cliExists && (!cli || typeof cli !== "object" || Array.isArray(cli))) {
      throw new Error(`Could not read ${cliPath} as JSON/JSONC; refusing to edit it`)
    }

    const removedFiles: string[] = []

    if (config) {
      let changed = false
      if (Array.isArray(config.plugins)) {
        const plugins = config.plugins.filter((entry: unknown) => {
          const pkg = pluginEntryPackage(entry)
          return !pkg || !isAtoolPluginPackage(pkg)
        })
        if (plugins.length !== config.plugins.length) {
          config.plugins = plugins
          changed = true
        }
      }
      if (config.providers && typeof config.providers === "object" && !Array.isArray(config.providers)) {
        const provider = config.providers.antigravity
        if (provider && typeof provider === "object") {
          const pkg = String(provider.package ?? "")
          if (!pkg || /antigravity-local/i.test(pkg) || /provider\.mjs/i.test(pkg)) {
            delete config.providers.antigravity
            changed = true
          }
        }
        if (Object.keys(config.providers).length === 0) delete config.providers
      }
      if (changed) {
        backupConfigFile(configPath, "atool-uninstall")
        writeFileAtomic(configPath, `${JSON.stringify(config, null, 2)}\n`)
        removedFiles.push(configPath)
      }
    }

    if (cli && Array.isArray(cli.plugins)) {
      const plugins = cli.plugins.filter((entry: unknown) => {
        const pkg = pluginEntryPackage(entry)
        return !pkg || !isAtoolPluginPackage(pkg)
      })
      if (plugins.length !== cli.plugins.length) {
        cli.plugins = plugins
        backupConfigFile(cliPath, "atool-uninstall")
        writeFileAtomic(cliPath, `${JSON.stringify(cli, null, 2)}\n`)
        removedFiles.push(cliPath)
      }
    }

    // Remove the Desktop GUI package link created by install.mjs before the
    // install folder disappears, leaving any real node_modules directory alone.
    const guiLink = path.join(configDir, "node_modules", "opencode-antigravity-local")
    try {
      if (fs.lstatSync(guiLink).isSymbolicLink()) {
        fs.unlinkSync(guiLink)
        removedFiles.push(guiLink)
        const parent = path.dirname(guiLink)
        if (fs.readdirSync(parent).length === 0) fs.rmdirSync(parent)
      }
    } catch {}

    // Remove the Antigravity OpenCode bridge plugin installed into Antigravity's
    // user plugin directory by install.mjs.
    const env = envFor(options)
    const home = (env.USERPROFILE || env.HOME || "").trim() || os.homedir()
    const agyBridgePlugin = path.join(home, ".gemini", "config", "plugins", "atool-opencode-bridge")
    if (fs.existsSync(agyBridgePlugin)) {
      fs.rmSync(agyBridgePlugin, { recursive: true, force: true })
      removedFiles.push(agyBridgePlugin)
    }

    if (fs.existsSync(installDir)) {
      fs.rmSync(installDir, { recursive: true, force: true })
      removedFiles.push(installDir)
    }

    try {
      const stateEntries = new Set([
        "antigravity-provider-sessions.json",
        "antigravity-provider-stats.json",
        "antigravity-model-catalog.json",
        "antigravity-session-sync.json",
        "antigravity-update-check.json",
        "antigravity-update-state.json",
        "antigravity-update-stage.json",
        "antigravity-transport.json",
        "antigravity-task-transport.json",
        "antigravity-ui.json",
        "antigravity-quota-baselines.json",
        "atool-codex-cli.json",
        "atool-opencode-gateway.json",
        "atool-opencode-gateway-catalog.json",
        "atool-opencode-gateway.log",
        "antigravity-update-cache",
        "antigravity-local-backups",
        "atool-codex-app",
        "atool-codex-turns",
      ])
      for (const entry of fs.readdirSync(configDir)) {
        if (stateEntries.has(entry) || /^antigravity-permission-bridge-.*\.json$/.test(entry)) {
          const file = path.join(configDir, entry)
          fs.rmSync(file, { recursive: true, force: true })
          removedFiles.push(file)
        }
      }
    } catch {}

    const removed = removedFiles.length > 0
    appendUpdateLog(
      {
        action: "uninstall",
        ok: true,
        ...(options.currentVersion ? { version: options.currentVersion } : {}),
        message: removed
          ? `Removed ATool from OpenCode (${removedFiles.length} paths)`
          : "ATool was not installed; nothing to remove",
      },
      options,
    )
    return {
      removed,
      configPath,
      cliPath,
      installDir,
      reloadRequired: removed,
      removedFiles,
    }
  } catch (error) {
    appendUpdateLog({ action: "uninstall", ok: false, message: errorMessage(error) }, options)
    throw error
  } finally {
    installInFlight = false
  }
}

function parseReleaseNote(parsed: any): ReleaseNote | undefined {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined
  if (parsed.draft === true) return undefined
  const tag = typeof parsed.tag_name === "string" ? parsed.tag_name.trim() : ""
  const version = tag.replace(/^v/i, "")
  if (!tag || !parseVersion(version)) return undefined
  const notes =
    typeof parsed.body === "string" && parsed.body.trim() ? parsed.body.trim().slice(0, 6000) : undefined
  const releaseUrl = safeOptionalUpdateUrl(parsed.html_url)
  return {
    tag,
    version,
    ...(typeof parsed.name === "string" && parsed.name.trim() ? { name: parsed.name.trim() } : {}),
    ...(releaseUrl ? { url: releaseUrl } : {}),
    ...(typeof parsed.published_at === "string" && parsed.published_at.trim()
      ? { publishedAt: parsed.published_at.trim() }
      : {}),
    ...(typeof parsed.prerelease === "boolean" ? { prerelease: parsed.prerelease } : {}),
    ...(notes ? { notes } : {}),
  }
}

export async function listReleases(
  options: UpdateOptions & { readonly limit?: number } = {},
): Promise<ReleaseNote[]> {
  const env = envFor(options)
  const rawLimit = typeof options.limit === "number" && Number.isFinite(options.limit) ? options.limit : 20
  const limit = Math.max(1, Math.min(50, Math.floor(rawLimit)))
  const configuredUrl = options.releasesApiUrl ?? env.ATOOL_RELEASES_API_URL?.trim()
  const apiUrl = configuredUrl
    ? assertUpdateUrl(configuredUrl)
    : assertUpdateUrl(DEFAULT_RELEASES_API_URL)
  if (!configuredUrl && !apiUrl.searchParams.has("per_page")) {
    apiUrl.searchParams.set("per_page", String(limit))
  }
  const response = await fetchCheckedBuffer(apiUrl, options, UPDATE_MAX_METADATA_BYTES)
  const text = response.body.toString("utf8")
  if (!response.ok) {
    const detail = responseErrorDetail(response.status, text)
    const rateLimit = response.status === 403 && /rate limit/i.test(detail)
    throw new Error(
      `Could not load ATool release notes (HTTP ${response.status})${detail ? `: ${detail}` : ""}${
        rateLimit ? ". Set GITHUB_TOKEN or GH_TOKEN to raise the GitHub API limit." : ""
      }`,
    )
  }
  let parsed: any
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error("The ATool releases feed returned invalid JSON")
  }
  if (!Array.isArray(parsed)) throw new Error("The ATool releases feed returned an invalid release list")
  return parsed
    .map(parseReleaseNote)
    .filter((note): note is ReleaseNote => Boolean(note))
    .slice(0, limit)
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
