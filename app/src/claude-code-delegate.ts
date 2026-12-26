import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawnPortable } from "../scripts/windows-shim.mjs"
import { resolveClaudeBinary as findInstalledClaude } from "../scripts/atool-apps.mjs"

export const CLAUDE_CODE_DELEGATE_TOOL = "claude_code_delegate"
export const CLAUDE_DELEGATE_PERMISSION_MODES = ["acceptEdits", "auto", "plan", "manual", "dontAsk", "default"] as const
export type ClaudeDelegatePermissionMode = (typeof CLAUDE_DELEGATE_PERMISSION_MODES)[number]
export const CLAUDE_DELEGATE_DEFAULT_TIMEOUT_SEC = 600
export const CLAUDE_DELEGATE_MIN_TIMEOUT_SEC = 10
export const CLAUDE_DELEGATE_MAX_TIMEOUT_SEC = 1800
export const CLAUDE_DELEGATE_MAX_DEPTH = 4

export interface ClaudeDelegateInput {
  readonly prompt: string
  readonly model?: string
  readonly permissionMode?: ClaudeDelegatePermissionMode | string
  readonly allowCommands?: boolean
  readonly addDirs?: readonly string[]
  readonly maxTurns?: number
  readonly timeoutSec?: number
  readonly depth?: number
  readonly workdir?: string
}

export interface ClaudeDelegateResult {
  readonly text: string
  readonly sessionId?: string
  readonly subtype?: string
  readonly numTurns?: number
  readonly totalCostUsd?: number
  readonly durationMs?: number
  readonly models?: readonly string[]
  readonly permissionDenials?: readonly unknown[]
  readonly model?: string
  readonly permissionMode: ClaudeDelegatePermissionMode
  readonly allowCommands: boolean
  readonly elapsedMs: number
  readonly workdir: string
}

export interface RunClaudeDelegateOptions {
  readonly binary?: string
  readonly env?: NodeJS.ProcessEnv
  readonly cwd?: string
  readonly signal?: AbortSignal
  readonly onProgress?: (status: string) => void | Promise<void>
}

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function normalizePermissionMode(value: unknown): ClaudeDelegatePermissionMode {
  return typeof value === "string" &&
    (CLAUDE_DELEGATE_PERMISSION_MODES as readonly string[]).includes(value)
    ? (value as ClaudeDelegatePermissionMode)
    : "acceptEdits"
}

export function normalizeClaudeDelegateTimeout(value: unknown): number {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return CLAUDE_DELEGATE_DEFAULT_TIMEOUT_SEC
  return Math.min(
    CLAUDE_DELEGATE_MAX_TIMEOUT_SEC,
    Math.max(CLAUDE_DELEGATE_MIN_TIMEOUT_SEC, Math.round(numeric)),
  )
}

export function buildClaudeDelegateArgs(input: ClaudeDelegateInput, workdir = process.cwd()): string[] {
  const permissionMode = normalizePermissionMode(input.permissionMode)
  const args = ["-p", "--output-format", "json"]
  const model = typeof input.model === "string" ? input.model.trim() : ""
  if (model) args.push("--model", model)
  if (input.allowCommands === true) args.push("--dangerously-skip-permissions")
  else args.push("--permission-mode", permissionMode)
  for (const dir of Array.isArray(input.addDirs) ? input.addDirs : []) {
    if (typeof dir === "string" && dir.trim()) args.push("--add-dir", path.resolve(workdir, dir.trim()))
  }
  const maxTurns = Number(input.maxTurns)
  if (Number.isFinite(maxTurns) && maxTurns >= 1) args.push("--max-turns", String(Math.round(maxTurns)))
  return args
}

function isExecutable(file: string): boolean {
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile()) return false
    if (process.platform !== "win32") fs.accessSync(file, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function resolveClaudeBinary(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.ATOOL_CLAUDE_BIN?.trim()
  if (override) return override
  const names =
    process.platform === "win32" ? ["claude.exe", "claude.cmd", "claude.bat", "claude"] : ["claude"]
  const pathValue = env.PATH ?? env.Path ?? ""
  const dirs = pathValue.split(path.delimiter).filter(Boolean)
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name)
      if (isExecutable(candidate)) return candidate
    }
  }
  const home = env.HOME || env.USERPROFILE || os.homedir()
  const localAppData = env.LOCALAPPDATA || (home ? path.join(home, "AppData", "Local") : undefined)
  const fallbacks =
    process.platform === "win32"
      ? [
          ...(home ? [path.join(home, ".local", "bin", "claude.exe")] : []),
          ...(home ? [path.join(home, ".claude", "local", "claude.exe")] : []),
          ...(localAppData ? [path.join(localAppData, "Programs", "claude-code", "claude.exe")] : []),
        ]
      : [
          ...(home ? [path.join(home, ".local", "bin", "claude"), path.join(home, "bin", "claude")] : []),
          "/usr/local/bin/claude",
          "/opt/homebrew/bin/claude",
        ]
  for (const candidate of fallbacks) {
    if (isExecutable(candidate)) return candidate
  }
  // Claude Desktop downloads a bundled Claude Code binary under %APPDATA%\Claude\claude-code.
  const discovered = findInstalledClaude(env)
  if (discovered) return discovered
  return process.platform === "win32" ? "claude.cmd" : "claude"
}

function buildClaudeEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...source }
  for (const key of [
    "CLAUDECODE",
    "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_CODE_SSE_PORT",
    "CLAUDE_CODE_SESSION_ID",
  ]) {
    delete env[key]
  }
  return env
}

function killTree(child: ReturnType<typeof spawn>): void {
  if (!child || child.exitCode !== null) return
  try {
    if (process.platform === "win32" && child.pid) {
      spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" })
    } else {
      child.kill("SIGTERM")
    }
  } catch {}
}

function parseClaudeJson(stdout: string): Record<string, any> | undefined {
  const candidates: Record<string, any>[] = []
  const trimmedAll = stdout.trim()
  if (trimmedAll.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmedAll)
      if (isRecord(parsed)) candidates.push(parsed)
    } catch {}
  }
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith("{")) continue
    try {
      const parsed = JSON.parse(trimmed)
      if (isRecord(parsed)) candidates.push(parsed)
    } catch {}
  }
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const candidate = candidates[index]
    if (candidate.type === "result" || typeof candidate.result === "string") return candidate
  }
  return candidates.at(-1)
}

function spawnClaude(binary: string, args: string[], options: any): ReturnType<typeof spawn> {
  return spawnPortable(binary, args, options) as ReturnType<typeof spawn>
}

/**
 * Run one non-interactive Claude Code turn (`claude -p --output-format json`)
 * as a delegated task and return its final text plus metadata.
 */
export function runClaudeDelegate(
  input: ClaudeDelegateInput,
  options: RunClaudeDelegateOptions = {},
): Promise<ClaudeDelegateResult> {
  const started = Date.now()
  try {
    const prompt = typeof input.prompt === "string" ? input.prompt.trim() : ""
    if (!prompt) throw new Error("prompt is required for Claude Code delegation")
    const permissionMode = normalizePermissionMode(input.permissionMode)
    const timeoutSec = normalizeClaudeDelegateTimeout(input.timeoutSec)
    const workdir = path.resolve(input.workdir?.trim() ? input.workdir.trim() : options.cwd || process.cwd())
    if (!fs.existsSync(workdir) || !fs.statSync(workdir).isDirectory()) {
      throw new Error(`Claude Code workdir does not exist: ${workdir}`)
    }
    if (options.signal?.aborted) throw new Error("Claude Code delegation was cancelled")
    const binary = options.binary ?? resolveClaudeBinary(options.env)
    const args = buildClaudeDelegateArgs(input, workdir)
    const model = typeof input.model === "string" ? input.model.trim() : ""
    const allowCommands = input.allowCommands === true

    void options.onProgress?.(
      `Delegating to Claude Code${model ? ` (${model})` : ""} in ${workdir}...`,
    )

    return new Promise<ClaudeDelegateResult>((resolve, reject) => {
      const child = spawnClaude(binary, args, {
        cwd: workdir,
        env: buildClaudeEnv({ ...(options.env ?? process.env), ATOOL_DELEGATION_DEPTH: String(input.depth ?? 1) }),
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      })
      let stdout = ""
      let stderr = ""
      let settled = false
      let timedOut = false

      const finish = (fn: () => void) => {
        if (settled) return
        settled = true
        clearTimeout(hardTimer)
        options.signal?.removeEventListener("abort", onAbort)
        fn()
      }
      const onAbort = () => {
        killTree(child)
        finish(() => reject(new Error("Claude Code delegation was cancelled")))
      }
      const hardTimer = setTimeout(() => {
        timedOut = true
        killTree(child)
        finish(() => reject(new Error(`Claude Code delegation timed out after ${timeoutSec}s`)))
      }, (timeoutSec + 60) * 1000)
      options.signal?.addEventListener("abort", onAbort, { once: true })

      child.stdout?.setEncoding("utf8")
      child.stdout?.on("data", (chunk: string) => {
        stdout += chunk
      })
      child.stderr?.setEncoding("utf8")
      child.stderr?.on("data", (chunk: string) => {
        stderr += chunk
      })
      child.stdin?.on("error", () => {})
      child.stdin?.end(prompt)
      child.on("error", (error) => {
        finish(() => reject(new Error(`Could not start Claude Code (${binary}): ${error.message}`)))
      })
      child.on("close", (code) => {
        if (settled || timedOut) return
        const elapsedMs = Date.now() - started
        const parsed = parseClaudeJson(stdout)
        if (!parsed) {
          const details = (stderr || stdout).trim().split(/\r?\n/).slice(-8).join("\n")
          finish(() =>
            reject(
              new Error(
                `Claude Code returned no JSON result (exit ${code ?? "?"})${details ? `: ${details}` : ""}`,
              ),
            ),
          )
          return
        }
        const isError = parsed.is_error === true
        const text = typeof parsed.result === "string" ? parsed.result.trim() : ""
        if (code !== 0 || isError) {
          const details = (text || stderr || String(parsed.error ?? stdout))
            .trim()
            .split(/\r?\n/)
            .slice(-8)
            .join("\n")
          finish(() =>
            reject(
              new Error(
                `Claude Code delegation failed (exit ${code ?? "?"})${details ? `: ${details}` : ""}`,
              ),
            ),
          )
          return
        }
        if (!text) {
          const details = (stderr || stdout).trim().split(/\r?\n/).slice(-8).join("\n")
          finish(() =>
            reject(new Error(`Claude Code finished without a text reply${details ? `: ${details}` : ""}`)),
          )
          return
        }
        const modelUsage = isRecord(parsed.modelUsage) ? parsed.modelUsage : undefined
        const models = modelUsage ? Object.keys(modelUsage) : []
        const permissionDenials = Array.isArray(parsed.permission_denials) ? parsed.permission_denials : undefined
        finish(() =>
          resolve({
            text,
            ...(typeof parsed.session_id === "string" && parsed.session_id ? { sessionId: parsed.session_id } : {}),
            ...(typeof parsed.subtype === "string" && parsed.subtype ? { subtype: parsed.subtype } : {}),
            ...(typeof parsed.num_turns === "number" ? { numTurns: parsed.num_turns } : {}),
            ...(typeof parsed.total_cost_usd === "number" ? { totalCostUsd: parsed.total_cost_usd } : {}),
            ...(typeof parsed.duration_ms === "number" ? { durationMs: parsed.duration_ms } : {}),
            ...(models.length > 0 ? { models } : {}),
            ...(permissionDenials ? { permissionDenials } : {}),
            ...(model ? { model } : {}),
            permissionMode,
            allowCommands,
            elapsedMs,
            workdir,
          }),
        )
      })
    })
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)))
  }
}
