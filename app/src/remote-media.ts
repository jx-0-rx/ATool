import { lookup as dnsLookup } from "node:dns/promises"
import http from "node:http"
import type { IncomingMessage } from "node:http"
import https from "node:https"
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
  // IPv4-compatible addresses (::127.0.0.1, ::ffff:0:0/96 excluded below).
  ["::", 96],
  ["64:ff9b::", 96],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  blocked.addSubnet(network, prefix, "ipv6")
}
// IPv4-mapped addresses (::ffff:127.0.0.1, also written 0:0:0:0:0:ffff:127.0.0.1).
// Kept in a separate list: Node also applies IPv6 rules to IPv4 checks, and this
// subnet would otherwise match every IPv4 address (treated as ::ffff:a.b.c.d).
const blockedMappedV4 = new net.BlockList()
blockedMappedV4.addSubnet("::ffff:0:0", 96, "ipv6")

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
    // The blocked subnets above cover compressed and uncompressed IPv4-compatible/mapped forms.
    return blocked.check(normalized, "ipv6") || blockedMappedV4.check(normalized, "ipv6")
  }
  return true
}

function allowPrivateByDefault(): boolean {
  return process.env.ANTIGRAVITY_ALLOW_PRIVATE_REMOTE_MEDIA === "1"
}

interface PinnedAddress {
  readonly address: string
  readonly family: 4 | 6
}

async function assertAllowedUrl(
  raw: string,
  options: RemoteMediaOptions,
  lookup: RemoteLookup,
): Promise<{ url: URL; pinned?: PinnedAddress }> {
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
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase()
  if (!hostname) throw new Error("Remote media URL has no hostname")
  const literal = net.isIP(hostname)
  if (options.allowPrivate === true || allowPrivateByDefault()) {
    return literal ? { url, pinned: { address: hostname, family: literal === 6 ? 6 : 4 } } : { url }
  }
  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    throw new Error("Remote media URL points to a local host")
  }
  if (literal) {
    if (isBlockedRemoteAddress(hostname)) {
      throw new Error("Remote media URL points to a private or special-purpose address")
    }
    return { url, pinned: { address: hostname, family: literal === 6 ? 6 : 4 } }
  }
  const records = await lookup(hostname)
  if (!records || records.length === 0) throw new Error("Remote media hostname did not resolve")
  if (records.some((record) => isBlockedRemoteAddress(record.address))) {
    throw new Error("Remote media URL resolves to a private or special-purpose address")
  }
  const first = records[0]!
  return {
    url,
    // The connection is pinned to the address that was just validated, so a second
    // DNS answer (DNS rebinding) cannot redirect the request to a private target.
    pinned: { address: first.address, family: first.family === 6 || net.isIP(first.address) === 6 ? 6 : 4 },
  }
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

interface DownloadResponse {
  readonly status: number
  readonly ok: boolean
  readonly headers: Headers
  readBody(maxBytes: number): Promise<Uint8Array>
  cancel(): void
}

function pinnedLookup(pinned: PinnedAddress) {
  return (_hostname: string, options: any, callback: any) => {
    if (typeof options === "function") {
      callback = options
      options = {}
    }
    if (options?.all) callback(null, [{ address: pinned.address, family: pinned.family }])
    else callback(null, pinned.address, pinned.family)
  }
}

async function readIncomingBody(res: IncomingMessage, maxBytes: number): Promise<Uint8Array> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of res) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buffer.byteLength
    if (total > maxBytes) {
      res.destroy()
      throw new Error(`Remote media exceeds ${maxBytes} bytes`)
    }
    chunks.push(buffer)
  }
  return new Uint8Array(Buffer.concat(chunks, total))
}

function requestWithPinnedAddress(
  url: URL,
  pinned: PinnedAddress | undefined,
  signal: AbortSignal,
): Promise<DownloadResponse> {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === "https:" ? https : http
    const request = transport.request(
      url,
      {
        method: "GET",
        signal,
        headers: { Accept: "*/*", "User-Agent": "ATool remote-media" },
        ...(pinned ? { lookup: pinnedLookup(pinned) } : {}),
      } as https.RequestOptions,
      (res) => {
        const headers = new Headers()
        for (let index = 0; index < res.rawHeaders.length - 1; index += 2) {
          try {
            headers.append(res.rawHeaders[index]!, res.rawHeaders[index + 1]!)
          } catch {}
        }
        const status = res.statusCode ?? 0
        resolve({
          status,
          ok: status >= 200 && status < 300,
          headers,
          readBody: (maxBytes) => readIncomingBody(res, maxBytes),
          cancel: () => res.destroy(),
        })
      },
    )
    request.on("error", reject)
    request.end()
  })
}

async function fetchWithFetch(fetchFn: typeof globalThis.fetch, url: URL, signal: AbortSignal): Promise<DownloadResponse> {
  const response = await fetchFn(url, { method: "GET", redirect: "manual", signal })
  return {
    status: response.status,
    ok: response.ok,
    headers: response.headers,
    readBody: (maxBytes) => readBodyLimited(response, maxBytes),
    cancel: () => cancelBody(response),
  }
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
  // Only an explicitly injected `fetch` may bypass pinned-address transport.
  // A custom DNS `lookup` alone must still go through the pinned request path,
  // otherwise the validated IP is discarded and DNS rebinding becomes possible.
  const customTransport = typeof options.fetch === "function"
  if (customTransport && typeof fetchFn !== "function") {
    throw new Error("fetch is not available to download remote media")
  }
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
      const { url, pinned } = await assertAllowedUrl(current, options, lookup)
      const response = customTransport
        ? await fetchWithFetch(fetchFn!, url, signal)
        : await requestWithPinnedAddress(url, pinned, signal)
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get("location")
        response.cancel()
        if (!location) throw new Error(`Remote media redirect (${response.status}) has no location`)
        if (redirect === REMOTE_MEDIA_MAX_REDIRECTS) throw new Error("Remote media redirected too many times")
        current = new URL(location, url).toString()
        continue
      }
      if (!response.ok) {
        response.cancel()
        throw new Error(`Remote media request failed with HTTP ${response.status}`)
      }
      const length = Number(response.headers.get("content-length") ?? "")
      if (Number.isFinite(length) && length > maxBytes) {
        response.cancel()
        throw new Error(`Remote media exceeds ${maxBytes} bytes`)
      }
      const data = await response.readBody(maxBytes)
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
