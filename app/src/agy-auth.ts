import { execFile } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

const CREDENTIAL_TARGET = "gemini:antigravity-unified"
// Public installed-app OAuth client used by the official Antigravity CLI. Like
// every Google desktop client secret this value is not confidential; it is needed
// to refresh the session that `agy login` created. A custom client can override both.
const OAUTH_CLIENT_ID =
  process.env.ATOOL_ANTIGRAVITY_OAUTH_CLIENT_ID?.trim() ||
  "884354919052-36trc1jjb3tguiac32ov6cod268c5blh.apps.googleusercontent.com"
const OAUTH_CLIENT_SECRET = process.env.ATOOL_ANTIGRAVITY_OAUTH_CLIENT_SECRET?.trim() || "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"
const OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token"
const TOKEN_REFRESH_MARGIN_MS = 2 * 60 * 1000

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

export interface StoredAntigravityCredential {
  readonly accessToken?: string
  readonly refreshToken?: string
  readonly expiresAt: number
  readonly email?: string
}

const POWERSHELL_READ_CREDENTIAL = String.raw`
$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class OpenCodeAgyCredential {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public uint Flags;
    public uint Type;
    public string TargetName;
    public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize;
    public IntPtr CredentialBlob;
    public uint Persist;
    public uint AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "CredReadW")]
  public static extern bool CredRead(string target, uint type, uint flags, out IntPtr credential);
  [DllImport("advapi32.dll", SetLastError = true)]
  public static extern void CredFree(IntPtr buffer);
  public static string Read(string target) {
    IntPtr pointer;
    if (!CredRead(target, 1, 0, out pointer)) return "";
    try {
      CREDENTIAL credential = (CREDENTIAL)Marshal.PtrToStructure(pointer, typeof(CREDENTIAL));
      byte[] bytes = new byte[credential.CredentialBlobSize];
      if (bytes.Length > 0) Marshal.Copy(credential.CredentialBlob, bytes, 0, bytes.Length);
      return Convert.ToBase64String(bytes);
    } finally {
      CredFree(pointer);
    }
  }
}
"@
[Console]::Out.Write([OpenCodeAgyCredential]::Read("gemini:antigravity-unified"))
`

function resolveWindowsPowerShell(): string {
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows"
  const candidates = [
    path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    path.join(process.env.ProgramFiles ?? "C:\\Program Files", "PowerShell", "7", "pwsh.exe"),
    "powershell.exe",
    "pwsh",
  ]
  for (const candidate of candidates) {
    if (candidate === "powershell.exe" || candidate === "pwsh") return candidate
    try {
      if (fs.statSync(candidate).isFile()) return candidate
    } catch {}
  }
  return "powershell.exe"
}

export function decodeJwtExpiry(token: string | undefined): number | undefined {
  if (!token) return undefined
  const parts = token.split(".")
  if (parts.length < 2) return undefined
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"))
    return typeof payload?.exp === "number" ? payload.exp * 1000 : undefined
  } catch {
    return undefined
  }
}

function parseExpiry(value: unknown, accessToken?: string): number {
  let expiresAt = Number.NaN
  if (typeof value === "number" && Number.isFinite(value)) expiresAt = value < 1e12 ? value * 1000 : value
  else if (typeof value === "string" && value.trim()) {
    expiresAt = Date.parse(value)
    if (!Number.isFinite(expiresAt)) {
      expiresAt = Date.parse(value.replace(/(\.\d{3})\d+/, "$1"))
    }
  }
  if (Number.isFinite(expiresAt)) return expiresAt
  return decodeJwtExpiry(accessToken) ?? 0
}

export function parseAntigravityCredential(raw: string): StoredAntigravityCredential {
  const parsed = JSON.parse(raw.replace(/^\uFEFF/, "").replace(/\u0000+$/g, "").trim())
  const token = isRecord(parsed?.token) ? parsed.token : parsed
  const accessToken =
    typeof token?.access_token === "string"
      ? token.access_token
      : typeof token?.accessToken === "string"
        ? token.accessToken
        : undefined
  const refreshToken =
    typeof token?.refresh_token === "string"
      ? token.refresh_token
      : typeof token?.refreshToken === "string"
        ? token.refreshToken
        : undefined
  const expiresAt = parseExpiry(token?.expiry ?? token?.expires_at ?? token?.expiresAt, accessToken)
  const email =
    typeof parsed?.id_token_email === "string"
      ? parsed.id_token_email
      : typeof parsed?.email === "string"
        ? parsed.email
        : undefined
  if (!accessToken && !refreshToken) throw new Error("The Antigravity credential does not contain OAuth tokens.")
  return { accessToken, refreshToken, expiresAt, ...(email ? { email } : {}) }
}

async function readMacCredential(): Promise<string> {
  const result = await execFileAsync(
    "security",
    ["find-generic-password", "-s", CREDENTIAL_TARGET, "-w"],
    { timeout: 10_000, maxBuffer: 1024 * 1024, encoding: "utf8" },
  )
  return String(result.stdout ?? "").trim()
}

async function readLinuxCredential(): Promise<string> {
  const attempts: string[][] = [
    ["lookup", "service", CREDENTIAL_TARGET],
    ["lookup", "target", CREDENTIAL_TARGET],
  ]
  let lastError: unknown
  for (const args of attempts) {
    try {
      const result = await execFileAsync("secret-tool", args, {
        timeout: 10_000,
        maxBuffer: 1024 * 1024,
        encoding: "utf8",
      })
      const value = String(result.stdout ?? "").trim()
      if (value) return value
    } catch (error) {
      lastError = error
    }
  }
  throw lastError ?? new Error("secret-tool did not return a credential")
}

export async function readAntigravityCredential(): Promise<StoredAntigravityCredential> {
  const envJson = process.env.ANTIGRAVITY_CREDENTIAL_JSON?.trim()
  if (envJson) return parseAntigravityCredential(envJson)

  let raw = ""
  if (process.platform === "win32") {
    const powershell = resolveWindowsPowerShell()
    let stdout = ""
    try {
      const result = await execFileAsync(
        powershell,
        ["-NoProfile", "-NonInteractive", "-Command", POWERSHELL_READ_CREDENTIAL],
        { windowsHide: true, timeout: 20_000, maxBuffer: 2 * 1024 * 1024, encoding: "utf8" },
      )
      stdout = String(result.stdout ?? "").trim()
    } catch (error) {
      throw new Error(
        `Could not read the Antigravity credential (${error instanceof Error ? error.message : String(error)}).`,
      )
    }
    if (!stdout) {
      throw new Error(
        "The \`gemini:antigravity-unified\` credential was not found. Sign in with \`agy login\` and try again.",
      )
    }
    raw = Buffer.from(stdout, "base64").toString("utf8")
  } else if (process.platform === "darwin") {
    try {
      raw = await readMacCredential()
    } catch (error) {
      throw new Error(
        `Could not read the Antigravity credential from Keychain (${error instanceof Error ? error.message : String(error)}). Sign in with \`agy login\` or set ANTIGRAVITY_CREDENTIAL_JSON.`,
      )
    }
  } else {
    try {
      raw = await readLinuxCredential()
    } catch (error) {
      throw new Error(
        `Could not read the Antigravity credential from secret-tool (${error instanceof Error ? error.message : String(error)}). Install libsecret-tools (secret-tool) and sign in with \`agy login\`, or set ANTIGRAVITY_CREDENTIAL_JSON.`,
      )
    }
  }
  if (!raw.trim()) {
    throw new Error(
      "The Antigravity credential was not found. Sign in with \`agy login\` or set ANTIGRAVITY_CREDENTIAL_JSON.",
    )
  }
  // Some keychains store the JSON in base64; detect that without breaking plain JSON.
  const trimmed = raw.trim()
  if (!trimmed.startsWith("{") && /^[A-Za-z0-9+/=\r\n]+$/.test(trimmed)) {
    try {
      const decoded = Buffer.from(trimmed, "base64").toString("utf8").trim()
      if (decoded.startsWith("{")) raw = decoded
    } catch {}
  }
  return parseAntigravityCredential(raw)
}

export interface DirectTokenProviderOptions {
  readonly readCredential?: () => Promise<StoredAntigravityCredential>
  readonly fetch?: typeof globalThis.fetch
  readonly now?: () => number
}

export class DirectTokenProvider {
  private readonly readCredential: () => Promise<StoredAntigravityCredential>
  private readonly fetchFn: typeof globalThis.fetch
  private readonly now: () => number
  private cached?: { accessToken: string; expiresAt: number; refreshToken?: string }
  private reading?: Promise<StoredAntigravityCredential>
  private refreshing?: Promise<{ accessToken: string; expiresAt: number; refreshToken?: string }>

  constructor(options: DirectTokenProviderOptions = {}) {
    this.readCredential = options.readCredential ?? readAntigravityCredential
    this.fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis)
    this.now = options.now ?? (() => Date.now())
  }

  private async loadCredential(): Promise<StoredAntigravityCredential> {
    if (!this.reading) {
      this.reading = this.readCredential().finally(() => {
        this.reading = undefined
      })
    }
    return this.reading
  }

  private async refreshToken(credential: StoredAntigravityCredential): Promise<{
    accessToken: string
    expiresAt: number
    refreshToken?: string
  }> {
    const refreshToken = credential.refreshToken ?? this.cached?.refreshToken
    if (!refreshToken) throw new Error("The Antigravity credential does not have a refresh_token.")
    if (!this.refreshing) {
      this.refreshing = (async () => {
        const response = await this.fetchFn(OAUTH_TOKEN_URL, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: OAUTH_CLIENT_ID,
            client_secret: OAUTH_CLIENT_SECRET,
            refresh_token: refreshToken,
            grant_type: "refresh_token",
          }).toString(),
        })
        const text = await response.text()
        let parsed: any
        try {
          parsed = JSON.parse(text)
        } catch {
          parsed = undefined
        }
        if (!response.ok || typeof parsed?.access_token !== "string") {
          const detail = parsed?.error_description ?? parsed?.error ?? text.slice(0, 300)
          throw new Error(`Could not refresh the Antigravity OAuth token (${response.status}): ${detail}`)
        }
        const expiresIn = typeof parsed.expires_in === "number" ? parsed.expires_in : 3600
        return {
          accessToken: parsed.access_token,
          expiresAt: this.now() + expiresIn * 1000,
          ...(typeof parsed.refresh_token === "string" ? { refreshToken: parsed.refresh_token } : {}),
        }
      })().finally(() => {
        this.refreshing = undefined
      })
    }
    const refreshed = await this.refreshing
    this.cached = { ...refreshed, refreshToken: refreshed.refreshToken ?? refreshToken }
    return refreshed
  }

  async getAccessToken(forceRefresh = false): Promise<string> {
    const now = this.now()
    if (
      !forceRefresh &&
      this.cached?.accessToken &&
      this.cached.expiresAt > now + TOKEN_REFRESH_MARGIN_MS
    ) {
      return this.cached.accessToken
    }
    let credential = await this.loadCredential()
    if (
      !forceRefresh &&
      credential.accessToken &&
      credential.expiresAt > now + TOKEN_REFRESH_MARGIN_MS
    ) {
      this.cached = {
        accessToken: credential.accessToken,
        expiresAt: credential.expiresAt,
        ...(credential.refreshToken ? { refreshToken: credential.refreshToken } : {}),
      }
      return credential.accessToken
    }
    try {
      const refreshed = await this.refreshToken(credential)
      return refreshed.accessToken
    } catch (error) {
      if (credential.accessToken && credential.expiresAt > now + 5_000) {
        this.cached = {
          accessToken: credential.accessToken,
          expiresAt: credential.expiresAt,
          ...(credential.refreshToken ? { refreshToken: credential.refreshToken } : {}),
        }
        return credential.accessToken
      }
      // The credential may have been refreshed by `agy`; a second attempt reads the keychain again.
      try {
        credential = await this.loadCredential()
        if (credential.accessToken && credential.expiresAt > this.now() + 5_000) {
          this.cached = {
            accessToken: credential.accessToken,
            expiresAt: credential.expiresAt,
            ...(credential.refreshToken ? { refreshToken: credential.refreshToken } : {}),
          }
          return credential.accessToken
        }
        const refreshed = await this.refreshToken(credential)
        return refreshed.accessToken
      } catch {
        throw new Error(
          `Could not refresh the Antigravity OAuth token: ${error instanceof Error ? error.message : String(error)}. Sign in again with \`agy login\`.`,
        )
      }
    }
  }
}
