import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { resolvePowerShell } from "./runtime.ts"

const execFileAsync = promisify(execFile)

// `agy` stores its session with go-keyring (service "gemini") in one of two slots,
// or in a file with the same JSON when it does not use the system keyring.
const KEYRING_SERVICE = "gemini"
const SLOTS = {
  unified: { account: "antigravity-unified", file: "antigravity-oauth-token-unified" },
  legacy: { account: "antigravity", file: "antigravity-oauth-token" },
} as const
type Slot = keyof typeof SLOTS
type Store = "keyring" | "file"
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
  /** `consumer` for personal accounts, `gcp` for Google Cloud project accounts. */
  readonly authMethod?: string
  /** Where the credential was found. Never contains secrets. */
  readonly source?: string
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
[Console]::Out.Write([OpenCodeAgyCredential]::Read("__TARGET__"))
`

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
  const authMethod = typeof parsed?.auth_method === "string" ? parsed.auth_method : undefined
  return {
    accessToken,
    refreshToken,
    expiresAt,
    ...(email ? { email } : {}),
    ...(authMethod ? { authMethod } : {}),
  }
}

/** go-keyring encodes macOS secrets with a prefix; older tools store plain base64 JSON. */
export function decodeKeyringSecret(raw: string): string {
  const text = raw.trim()
  if (text.startsWith("go-keyring-base64:")) {
    return Buffer.from(text.slice("go-keyring-base64:".length), "base64").toString("utf8")
  }
  if (text.startsWith("go-keyring-encoded:")) {
    return Buffer.from(text.slice("go-keyring-encoded:".length), "hex").toString("utf8")
  }
  if (!text.startsWith("{") && /^[A-Za-z0-9+/=\r\n]+$/.test(text)) {
    const decoded = Buffer.from(text, "base64").toString("utf8").trim()
    if (decoded.startsWith("{")) return decoded
  }
  return raw
}

type RunCommand = (command: string, args: readonly string[], options?: { env?: NodeJS.ProcessEnv }) => Promise<string>

export interface ReadCredentialOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly homeDir?: string
  /** Runs a system command and returns its stdout (replaced in tests). */
  readonly run?: RunCommand
  /** Linux only: whether this system looks like WSL or a container. */
  readonly isolatedLinux?: boolean
}

const runCommand: RunCommand = async (command, args, options) => {
  const result = await execFileAsync(command, [...args], {
    windowsHide: true,
    timeout: 20_000,
    maxBuffer: 2 * 1024 * 1024,
    encoding: "utf8",
    ...(options?.env ? { env: options.env } : {}),
  })
  return String(result.stdout ?? "").trim()
}

function isIsolatedLinux(): boolean {
  if (fs.existsSync("/.dockerenv") || fs.existsSync("/run/.containerenv")) return true
  try {
    return /microsoft|wsl/i.test(fs.readFileSync("/proc/sys/kernel/osrelease", "utf8"))
  } catch {
    return false
  }
}

/** Mirrors when `agy` keeps its session in a file instead of the system keyring. */
function usesFileStorage(options: Required<Pick<ReadCredentialOptions, "env" | "platform">> & ReadCredentialOptions): boolean {
  const { env, platform } = options
  if (/^(1|true)$/i.test(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE?.trim() ?? "")) return true
  if (platform !== "darwin" && (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY)) return true
  if (platform !== "linux") return false
  if (env.WSL_DISTRO_NAME || env.WSL_INTEROP || env.KUBERNETES_SERVICE_HOST) return true
  if (options.isolatedLinux ?? isIsolatedLinux()) return true
  if (env.DBUS_SESSION_BUS_ADDRESS) return false
  const runtimeDir = env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.() ?? 0}`
  return !fs.existsSync(path.join(runtimeDir, "bus"))
}

/** First useful line of a failed command, without echoing the script that was run. */
function commandFailure(error: unknown): string {
  const failure = error as { code?: unknown; killed?: boolean; stderr?: unknown; message?: string }
  if (failure?.code === "ENOENT") return "command not found"
  if (failure?.killed) return "timed out"
  const stderr = String(failure?.stderr ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean)
  return stderr ?? (typeof failure?.code === "number" ? `exit code ${failure.code}` : "could not be read")
}

async function readKeyring(slot: Slot, platform: NodeJS.Platform, env: NodeJS.ProcessEnv, run: RunCommand): Promise<string> {
  const account = SLOTS[slot].account
  if (platform === "win32") {
    // A PowerShell 7 parent leaks its module path, which stops Windows PowerShell from loading Add-Type.
    const childEnv = Object.fromEntries(Object.entries(env).filter(([name]) => name.toLowerCase() !== "psmodulepath"))
    const script = POWERSHELL_READ_CREDENTIAL.replace("__TARGET__", `${KEYRING_SERVICE}:${account}`)
    const encoded = await run(
      resolvePowerShell() ?? "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { env: childEnv },
    )
    return Buffer.from(encoded, "base64").toString("utf8")
  }
  if (platform === "darwin") {
    return run("/usr/bin/security", ["find-generic-password", "-s", KEYRING_SERVICE, "-a", account, "-w"])
  }
  return run("secret-tool", ["lookup", "service", KEYRING_SERVICE, "username", account])
}

const KEYRING_NAMES: Partial<Record<NodeJS.Platform, string>> = {
  win32: "Windows Credential Manager",
  darwin: "macOS Keychain",
}

/**
 * Reads the session that `agy login` created, from the same place `agy` uses:
 * the system keyring, or a file on WSL, SSH, containers and Linux without a
 * desktop session. Both are tried because OpenCode may not run in the same
 * kind of session where the user signed in. Never writes anything.
 */
export async function readAntigravityCredential(options: ReadCredentialOptions = {}): Promise<StoredAntigravityCredential> {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const run = options.run ?? runCommand
  const envJson = env.ANTIGRAVITY_CREDENTIAL_JSON?.trim()
  if (envJson) return { ...parseAntigravityCredential(envJson), source: "ANTIGRAVITY_CREDENTIAL_JSON" }

  const geminiDir = path.join(options.homeDir ?? os.homedir(), ".gemini")
  const cliDir = path.join(geminiDir, "antigravity-cli")
  const stores: readonly Store[] = usesFileStorage({ ...options, env, platform }) ? ["file", "keyring"] : ["keyring", "file"]
  const markers: Record<Store, string> = {
    keyring: path.join(geminiDir, "antigravity-unified-session"),
    file: path.join(cliDir, "antigravity-oauth-token-unified-session"),
  }
  const failures: string[] = []

  const readSlot = async (store: Store, slot: Slot): Promise<StoredAntigravityCredential | undefined> => {
    const name = store === "file" ? SLOTS[slot].file : SLOTS[slot].account
    const source = `${store === "file" ? "agy session file" : (KEYRING_NAMES[platform] ?? "Secret Service")} (${name})`
    try {
      const file = path.join(cliDir, SLOTS[slot].file)
      if (store === "file" && !fs.existsSync(file)) return undefined
      const raw = store === "file" ? fs.readFileSync(file, "utf8") : await readKeyring(slot, platform, env, run)
      if (!raw.trim()) return undefined
      return { ...parseAntigravityCredential(decodeKeyringSecret(raw)), source }
    } catch (error) {
      // secret-tool exits with 1 and macOS `security` with 44 when the entry does not exist.
      const code = (error as { code?: unknown })?.code
      const missing = (platform === "linux" && code === 1 && !(error as any).stderr) || (platform === "darwin" && code === 44)
      // Where `agy` uses a file, not having secret-tool is normal and not worth reporting.
      const irrelevant = store === "keyring" && stores[0] === "file" && code === "ENOENT"
      if (!missing && !irrelevant) {
        // Never include the parser's message: it can quote part of the credential.
        const detail = error instanceof SyntaxError ? "invalid JSON" : code === undefined ? "unreadable credential" : commandFailure(error)
        failures.push(`${source}: ${detail}`)
      }
      return undefined
    }
  }

  for (const store of stores) {
    // `agy` marks the unified session with a file. With it, the other slot belongs to
    // an older sign-in, possibly of another account, and must not be used.
    if (fs.existsSync(markers[store])) {
      const active = await readSlot(store, "unified")
      if (active) return active
      continue
    }
    const found = [await readSlot(store, "legacy"), await readSlot(store, "unified")].filter((item) => item !== undefined)
    // Only the slot in use keeps being refreshed, so the latest expiry is the active session.
    if (found.length > 0) return found.reduce((best, item) => (item.expiresAt > best.expiresAt ? item : best))
  }

  const secretToolHint =
    platform === "linux" && failures.some((item) => item.includes("command not found"))
      ? " Install secret-tool (libsecret-tools on Debian/Ubuntu)."
      : ""
  throw new Error(
    `Direct mode could not read the Antigravity session.${failures.length > 0 ? ` ${failures.join("; ")}.` : " No saved session was found."}${secretToolHint} Run \`agy login\` as the same user that runs OpenCode, or use ACP mode.`,
  )
}

/** Checks that Direct mode can read the session on this computer. Returns no secrets. */
export async function checkDirectCredential(
  options: ReadCredentialOptions = {},
): Promise<{ ok: true; source: string; authMethod?: string } | { ok: false; error: string }> {
  try {
    const credential = await readAntigravityCredential(options)
    return {
      ok: true,
      source: credential.source ?? "unknown",
      ...(credential.authMethod ? { authMethod: credential.authMethod } : {}),
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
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
    this.readCredential = options.readCredential ?? (() => readAntigravityCredential())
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
      if (!forceRefresh && credential.accessToken && credential.expiresAt > now + 5_000) {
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
        if (!forceRefresh && credential.accessToken && credential.expiresAt > this.now() + 5_000) {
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
