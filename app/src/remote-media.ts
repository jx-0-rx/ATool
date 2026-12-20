import { lookup as dnsLookup } from "node:dns/promises"
import net from "node:net"

/** Matches Direct's inline media ceiling in provider/direct.ts. */
export const REMOTE_MEDIA_MAX_BYTES = 15 * 1024 * 1024
export const REMOTE_MEDIA_TIMEOUT_MS = 15_000
export const REMOTE_MEDIA_MAX_REDIRECTS = 3

export interface RemoteLookupRecord {
  readonly address: string
  readonly family?: number
}

export type RemoteLookup = (hostname: string) => Promise<readonly RemoteLookupRecord[]>

export interface RemoteMediaOptions {
  readonly fetch?: typeof globalThis.fetch
  readonly lookup?: RemoteLookup
  readonly maxBytes?: number
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
  readonly allowPrivate?: boolean
}

export interface RemoteMediaResult {
  readonly data: Uint8Array
  readonly mediaType?: string
}

const blocked = new net.BlockList()
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  blocked.addSubnet(network, prefix, "ipv4")
}
for (const [network, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  blocked.addSubnet(network, prefix, "ipv6")
}

/** True for loopback, private, link-local, multicast, documentation and other non-public addresses. */
export function isBlockedRemoteAddress(address: string): boolean {
  const normalized = address
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/%.*$/, "")
  if (!normalized) return true
  const family = net.isIP(normalized)
  if (family === 4) return blocked.check(normalized, "ipv4")
  if (family === 6) {
    // IPv4-mapped forms such as ::ffff:127.0.0.1 could bypass the IPv4 rules.
    if (normalized.startsWith("::ffff:")) return true
    return blocked.check(normalized, "ipv6")
  }
  return true
}

function allowPrivateByDefault(): boolean {
  return process.env.ANTIGRAVITY_ALLOW_PRIVATE_REMOTE_MEDIA === "1"
}

async function assertAllowedUrl(
  raw: string,
  options: RemoteMediaOptions,
  lookup: RemoteLookup,
): Promise<URL> {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error("Remote media URL is invalid")
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`Remote media URL must use http(s), got ${url.protocol}`)
  }
  if (url.username || url.password) {
    throw new Error("Remote media URL must not include credentials")
  }
  if (options.allowPrivate === true || allowPrivateByDefault()) return url
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase()
  if (!hostname) throw new Error("Remote media URL has no hostname")
  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    throw new Error("Remote media URL points to a local host")
  }
  const literal = net.isIP(hostname)
  if (literal) {
    if (isBlockedRemoteAddress(hostname)) {
      throw new Error("Remote media URL points to a private or special-purpose address")
    }
    return url
  }
  const records = await lookup(hostname)
  if (!records || records.length === 0) throw new Error("Remote media hostname did not resolve")
  if (records.some((record) => isBlockedRemoteAddress(record.address))) {
    throw new Error("Remote media URL resolves to a private or special-purpose address")
  }
  return url
}

async function readBodyLimited(response: Response, maxBytes: number): Promise<Uint8Array> {
  const body = response.body
  if (!body) {
    const data = new Uint8Array(await response.arrayBuffer())
    if (data.byteLength > maxBytes) throw new Error(`Remote media exceeds ${maxBytes} bytes`)
    return data
  }
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      total += value.byteLength
      if (total > maxBytes) {
        try {
          await reader.cancel()
        } catch {}
        throw new Error(`Remote media exceeds ${maxBytes} bytes`)
      }
      chunks.push(value)
    }
  } finally {
    try {
      reader.releaseLock()
    } catch {}
  }
  if (chunks.length === 1) return chunks[0]!
  const data = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    data.set(chunk, offset)
    offset += chunk.byteLength
  }
  return data
}

function cancelBody(response: Response): void {
  void response.body?.cancel().catch(() => {})
}

/**
 * Downloads remote media into memory so Direct can send it inline. Guards
 * against SSRF to loopback/private networks, caps size and time, and follows a
 * small number of redirects only after re-validating each target URL.
 */
export async function fetchRemoteMedia(
  rawUrl: string,
  options: RemoteMediaOptions = {},
): Promise<RemoteMediaResult> {
  const fetchFn = options.fetch ?? globalThis.fetch
  if (typeof fetchFn !== "function") throw new Error("fetch is not available to download remote media")
  const lookup: RemoteLookup =
    options.lookup ??
    (async (hostname) =>
      (await dnsLookup(hostname, { all: true, verbatim: true })).map((record) => ({
        address: record.address,
        family: record.family,
      })))
  const maxBytes = Math.max(1, Math.floor(options.maxBytes ?? REMOTE_MEDIA_MAX_BYTES))
  const timeoutMs = Math.max(1, Math.floor(options.timeoutMs ?? REMOTE_MEDIA_TIMEOUT_MS))
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error("Remote media request timed out")), timeoutMs)
  timer.unref?.()
  const signal = options.signal
    ? typeof AbortSignal.any === "function"
      ? AbortSignal.any([controller.signal, options.signal])
      : controller.signal
    : controller.signal
  try {
    let current = rawUrl
    for (let redirect = 0; redirect <= REMOTE_MEDIA_MAX_REDIRECTS; redirect += 1) {
      const url = await assertAllowedUrl(current, options, lookup)
      const response = await fetchFn(url, { method: "GET", redirect: "manual", signal })
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get("location")
        cancelBody(response)
        if (!location) throw new Error(`Remote media redirect (${response.status}) has no location`)
        if (redirect === REMOTE_MEDIA_MAX_REDIRECTS) throw new Error("Remote media redirected too many times")
        current = new URL(location, url).toString()
        continue
      }
      if (!response.ok) {
        cancelBody(response)
        throw new Error(`Remote media request failed with HTTP ${response.status}`)
      }
      const length = Number(response.headers.get("content-length") ?? "")
      if (Number.isFinite(length) && length > maxBytes) {
        cancelBody(response)
        throw new Error(`Remote media exceeds ${maxBytes} bytes`)
      }
      const data = await readBodyLimited(response, maxBytes)
      const contentType = (response.headers.get("content-type") ?? "").split(";", 1)[0].trim().toLowerCase()
      return {
        data,
        ...(contentType && contentType !== "application/octet-stream" ? { mediaType: contentType } : {}),
      }
    }
    throw new Error("Remote media redirected too many times")
  } finally {
    clearTimeout(timer)
  }
}
