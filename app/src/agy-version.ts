import { spawn } from "node:child_process"
import fs from "node:fs"
import { resolveAgyBinary } from "./acp.ts"

/** Fallback CLI version used only when the installed `agy` version cannot be detected. */
export const AGY_USER_AGENT_FALLBACK_VERSION = "1.6.1"
/** Client build identifier included in the Antigravity CLI User-Agent. */
export const AGY_USER_AGENT_CLIENT_BUILD = "1048171266"

const DEFAULT_TIMEOUT_MS = 5_000
const DEFAULT_CACHE_TTL_MS = 30_000
const MAX_VERSION_OUTPUT_CHARS = 2_048

export interface DetectAgyVersionOptions {
  /** Explicit agy binary path; defaults to `AGY_BIN` or PATH discovery. */
  readonly binary?: string
  readonly env?: NodeJS.ProcessEnv
  readonly timeoutMs?: number
  readonly cacheTtlMs?: number
  /** Ignore the cached result and query `agy --version` again. */
  readonly force?: boolean
}

export interface AgyBuildInfo {
  readonly version?: string
  readonly clientBuild?: string
}

const buildCache = new Map<string, { readonly checkedAt: number; readonly info: AgyBuildInfo }>()
const inflight = new Map<string, Promise<AgyBuildInfo>>()

/** Extracts a CLI version (for example `1.6.2`) from `agy --version` output. */
export function parseAgyVersion(output: unknown): string | undefined {
  const text = String(output ?? "")
  const match = /(?:^|[^\d.])v?(\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?)(?![\d.])/m.exec(text)
  return match ? match[1] : undefined
}

/**
 * Builds the User-Agent that Direct mode and the model-catalog endpoint present
 * to Antigravity, using the installed CLI version instead of a fixed one.
 */
export function buildAgyCliUserAgent(
  version?: string,
  options: { readonly osType?: string; readonly arch?: string; readonly clientBuild?: string } = {},
): string {
  const osType =
    options.osType ??
    (process.platform === "win32" ? "windows" : process.platform === "darwin" ? "darwin" : "linux")
  const arch = options.arch ?? (process.arch === "arm64" ? "arm64" : "amd64")
  const detected = typeof version === "string" ? version.trim().replace(/^v/i, "") : ""
  const cliVersion = detected || AGY_USER_AGENT_FALLBACK_VERSION
  const clientBuild = options.clientBuild ?? AGY_USER_AGENT_CLIENT_BUILD
  return `antigravity/cli/${cliVersion} (aidev_client; os_type=${osType}; arch=${arch}; cl=${clientBuild}; auth_method=consumer; datacollection_opt_in=false; host_path=capture/1.0)`
}

function cacheKeyFor(binary: string): string {
  try {
    const stat = fs.statSync(binary)
    return `${binary}|${stat.mtimeMs}|${stat.size}`
  } catch {
    return binary
  }
}

function runAgyVersion(binary: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    let settled = false
    let stdout = ""
    let child: ReturnType<typeof spawn> | undefined
    const finish = (value?: string) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const timer = setTimeout(() => {
      try {
        child?.kill()
      } catch {}
      finish(undefined)
    }, timeoutMs)
    timer.unref?.()
    try {
      if (process.platform === "win32" && /\.(cmd|bat)$/i.test(binary)) {
        const comspec = env.ComSpec || env.COMSPEC || "cmd.exe"
        child = spawn(comspec, ["/d", "/s", "/c", `""${binary}" --version"`], {
          env,
          windowsHide: true,
          windowsVerbatimArguments: true,
          stdio: ["ignore", "pipe", "ignore"],
        })
      } else {
        child = spawn(binary, ["--version"], {
          env,
          windowsHide: true,
          stdio: ["ignore", "pipe", "ignore"],
        })
      }
    } catch {
      finish(undefined)
      return
    }
    child.stdout?.setEncoding("utf8")
    child.stdout?.on("data", (chunk: string) => {
      if (stdout.length >= MAX_VERSION_OUTPUT_CHARS) return
      stdout += chunk.slice(0, MAX_VERSION_OUTPUT_CHARS - stdout.length)
    })
    child.on("error", () => finish(undefined))
    child.on("close", (code) => {
      finish(code === 0 ? parseAgyVersion(stdout) : undefined)
    })
  })
}

/**
 * Extracts the Antigravity CLI client build (`cl`) embedded in the installed
 * binary. The CLI stores a `Built on <date> (<build>)` record in its read-only
 * data and repeats the numeric client build in the two 16-byte slots before
 * that record. This avoids hardcoding a version-specific `cl` value.
 */
async function readAgyClientBuild(binary: string): Promise<string | undefined> {
  let handle: fs.promises.FileHandle | undefined
  try {
    handle = await fs.promises.open(binary, "r")
    const stat = await handle.stat()
    const fileSize = stat.size
    const marker = Buffer.from("Built on ")
    const chunkSize = 4 * 1024 * 1024
    const overlap = 256
    const buffer = Buffer.allocUnsafe(chunkSize + overlap)
    let position = 0
    let carry = 0
    while (position < fileSize) {
      const toRead = Math.min(chunkSize, fileSize - position)
      const { bytesRead } = await handle.read(buffer, carry, toRead, position)
      if (bytesRead <= 0) break
      const total = carry + bytesRead
      const view = buffer.subarray(0, total)
      let searchFrom = 0
      while (true) {
        const markerIndex = view.indexOf(marker, searchFrom)
        if (markerIndex === -1) break
        if (markerIndex >= 48) {
          const first = view.readUInt32LE(markerIndex - 48)
          const second = view.readUInt32LE(markerIndex - 16)
          if (first === second && first >= 100_000_000 && first < 2_147_483_647) {
            return String(first)
          }
        }
        searchFrom = markerIndex + 1
      }
      carry = Math.min(overlap, total)
      if (carry > 0) view.copy(buffer, 0, total - carry, total)
      position += bytesRead
    }
  } catch {
    return undefined
  } finally {
    try {
      await handle?.close()
    } catch {}
  }
  return undefined
}

/**
 * Detects the installed Antigravity CLI version and client build (`cl`).
 * Version comes from `agy --version`; the client build is read from the binary's
 * embedded build record. Results are cached briefly and invalidated when the
 * binary file changes (mtime/size), so updating the CLI is reflected
 * automatically.
 */
export async function detectAgyBuildInfo(options: DetectAgyVersionOptions = {}): Promise<AgyBuildInfo> {
  const env = options.env ?? process.env
  const binary = options.binary?.trim() || resolveAgyBinary({ env })
  const key = cacheKeyFor(binary)
  const ttlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
  if (!options.force) {
    const cached = buildCache.get(key)
    if (cached && Date.now() - cached.checkedAt < ttlMs) return cached.info
  }
  const existing = inflight.get(key)
  if (existing) return existing
  const pending = Promise.all([
    runAgyVersion(binary, env, options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    readAgyClientBuild(binary),
  ])
    .then(([version, clientBuild]) => {
      const info: AgyBuildInfo = {
        ...(version ? { version } : {}),
        ...(clientBuild ? { clientBuild } : {}),
      }
      buildCache.set(key, { checkedAt: Date.now(), info })
      return info
    })
    .finally(() => {
      if (inflight.get(key) === pending) inflight.delete(key)
    })
  inflight.set(key, pending)
  return pending
}

export async function detectAgyVersion(options: DetectAgyVersionOptions = {}): Promise<string | undefined> {
  return (await detectAgyBuildInfo(options)).version
}

/** Clears the in-memory version/build cache (used by tests). */
export function clearAgyVersionCache(): void {
  buildCache.clear()
  inflight.clear()
}
