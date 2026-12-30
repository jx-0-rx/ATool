import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export interface OpenCodeServiceInfo {
  readonly url: string
  readonly password: string
  readonly pid?: number
  readonly version?: string
}

export interface OpenCodeServiceOptions {
  readonly serviceFile?: string
  readonly env?: NodeJS.ProcessEnv
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
}

/**
 * Locate the local OpenCode service descriptor. The server plugin receives a
 * client context without the experimental session import/export methods, so
 * session sync and the import browser talk to the same local server over HTTP
 * using the descriptor `opencode api` also uses.
 */
export function resolveOpenCodeServiceFile(options: OpenCodeServiceOptions = {}): string {
  const env = options.env ?? process.env
  const override = options.serviceFile?.trim() || env.ATOOL_OPENCODE_SERVICE_FILE?.trim()
  if (override) return path.resolve(override)
  const home = env.HOME || env.USERPROFILE || os.homedir()
  const stateHome = env.XDG_STATE_HOME?.trim() || path.join(home, ".local", "state")
  return path.join(stateHome, "opencode", "service.json")
}

export function readOpenCodeServiceInfo(options: OpenCodeServiceOptions = {}): OpenCodeServiceInfo {
  const file = resolveOpenCodeServiceFile(options)
  let raw: string
  try {
    raw = fs.readFileSync(file, "utf8")
  } catch (error) {
    throw new Error(
      `Could not read the local OpenCode service descriptor at ${file}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  let parsed: any
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(
      `Could not parse ${file}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  const url = typeof parsed?.url === "string" ? parsed.url.replace(/\/+$/, "") : ""
  const password = typeof parsed?.password === "string" ? parsed.password : ""
  if (!url || !password) throw new Error(`The OpenCode service descriptor at ${file} is missing url/password`)
  return {
    url,
    password,
    ...(typeof parsed.pid === "number" ? { pid: parsed.pid } : {}),
    ...(typeof parsed.version === "string" ? { version: parsed.version } : {}),
  }
}

function authHeader(password: string): string {
  return `Basic ${Buffer.from(`opencode:${password}`, "utf8").toString("base64")}`
}

export async function openCodeServiceRequest<T = any>(
  method: string,
  pathname: string,
  body?: unknown,
  options: OpenCodeServiceOptions = {},
): Promise<T> {
  const service = readOpenCodeServiceInfo(options)
  const url = `${service.url}${pathname.startsWith("/") ? pathname : `/${pathname}`}`
  const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 15_000
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const signal = options.signal
    ? typeof AbortSignal.any === "function"
      ? AbortSignal.any([options.signal, timeoutSignal])
      : options.signal
    : timeoutSignal
  let response: Response
  try {
    response = await fetch(url, {
      method,
      headers: {
        Authorization: authHeader(service.password),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal,
    })
  } catch (error) {
    throw new Error(
      `Could not reach the local OpenCode server at ${service.url}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  const text = await response.text().catch(() => "")
  let parsed: any
  if (text) {
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = undefined
    }
  }
  if (!response.ok) {
    const message =
      (parsed && typeof parsed === "object" && (parsed.message || parsed.error)) || text.trim() || response.statusText
    throw new Error(`OpenCode API ${method} ${pathname} failed (${response.status}): ${String(message).slice(0, 300)}`)
  }
  return (parsed ?? {}) as T
}

function unwrapData<T = any>(value: any): T {
  return value && typeof value === "object" && "data" in value ? (value.data as T) : (value as T)
}

export async function importOpenCodeSession(
  payload: unknown,
  options: OpenCodeServiceOptions = {},
): Promise<{ id: string }> {
  const response = await openCodeServiceRequest("POST", "/api/experimental/session/import", payload, options)
  const data = unwrapData<any>(response)
  const id = typeof data?.id === "string" ? data.id : typeof data?.sessionID === "string" ? data.sessionID : ""
  if (!id) throw new Error("OpenCode imported the session but returned no session id")
  return { id }
}

export async function exportOpenCodeSession(
  sessionID: string,
  options: OpenCodeServiceOptions = {},
): Promise<{ messages?: readonly unknown[] } & Record<string, any>> {
  const response = await openCodeServiceRequest(
    "GET",
    `/api/experimental/session/${encodeURIComponent(sessionID)}/export`,
    undefined,
    options,
  )
  const data = unwrapData<any>(response)
  return data && typeof data === "object" ? data : {}
}

export async function deleteOpenCodeSession(sessionID: string, options: OpenCodeServiceOptions = {}): Promise<void> {
  await openCodeServiceRequest("DELETE", `/api/session/${encodeURIComponent(sessionID)}`, undefined, options)
}

export async function listActiveOpenCodeSessions(options: OpenCodeServiceOptions = {}): Promise<string[]> {
  try {
    const response = await openCodeServiceRequest("GET", "/api/session/active", undefined, options)
    const data = unwrapData<any>(response)
    if (!Array.isArray(data)) return []
    return data
      .map((entry) => (typeof entry === "string" ? entry : typeof entry?.id === "string" ? entry.id : typeof entry?.sessionID === "string" ? entry.sessionID : ""))
      .filter(Boolean)
  } catch {
    return []
  }
}
