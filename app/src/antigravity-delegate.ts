import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { buildAgyEnv, resolveAgyBinary } from "./acp.ts"
import { agyProcessCwd, googleAgyArgs } from "../scripts/agy-google-dir.mjs"

export const ANTIGRAVITY_DELEGATE_TOOL = "antigravity_delegate"
export const AGY_DELEGATE_MODES = ["accept-edits", "auto", "plan"] as const
export type AgyDelegateMode = (typeof AGY_DELEGATE_MODES)[number]

export const AGY_DELEGATE_DEFAULT_TIMEOUT_SEC = 600
export const AGY_DELEGATE_MIN_TIMEOUT_SEC = 10
export const AGY_DELEGATE_MAX_TIMEOUT_SEC = 1800
export const AGY_DELEGATE_MAX_DEPTH = 4

export interface AgyDelegateInput {
  readonly prompt: string
  readonly model?: string
  readonly mode?: AgyDelegateMode
  readonly allowCommands?: boolean
  readonly timeoutSec?: number
  readonly depth?: number
  readonly workdir?: string
}

export interface AgyDelegateResult {
  readonly text: string
  readonly conversationId?: string
  readonly status?: string
  readonly durationSeconds?: number
  readonly usage?: Record<string, unknown>
  readonly deniedActions?: ReadonlyArray<unknown>
  readonly model?: string
  readonly mode: AgyDelegateMode
  readonly elapsedMs: number
  readonly workdir: string
}

export interface RunAgyDelegateOptions {
  readonly command?: string
  readonly binary?: string
  readonly env?: NodeJS.ProcessEnv
  readonly cwd?: string
  readonly signal?: AbortSignal
  readonly onProgress?: (status: string) => void | Promise<void>
}

function normalizeMode(value: unknown): AgyDelegateMode {
  return typeof value === "string" && (AGY_DELEGATE_MODES as readonly string[]).includes(value)
    ? (value as AgyDelegateMode)
    : "accept-edits"
}

export function normalizeAgyDelegateTimeout(value: unknown): number {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return AGY_DELEGATE_DEFAULT_TIMEOUT_SEC
  return Math.min(AGY_DELEGATE_MAX_TIMEOUT_SEC, Math.max(AGY_DELEGATE_MIN_TIMEOUT_SEC, Math.round(numeric)))
}

export function buildAgyDelegateArgs(input: AgyDelegateInput): string[] {
  const prompt = typeof input.prompt === "string" ? input.prompt.trim() : ""
  if (!prompt) throw new Error("prompt is required for Antigravity delegation")
  const mode = normalizeMode(input.mode)
  const timeoutSec = normalizeAgyDelegateTimeout(input.timeoutSec)
  const args = ["--output-format", "json", "--print-timeout", `${timeoutSec}s`, "--mode", mode]
  const model = typeof input.model === "string" ? input.model.trim() : ""
  if (model) args.push("--model", model)
  if (input.allowCommands === true) args.push("--dangerously-skip-permissions")
  // `agy --print` takes its prompt attached to the flag; a separate argument
  // would be ignored and reported as an error.
  args.push(`--print=${prompt}`)
  return args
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

function parseAgyJson(stdout: string): Record<string, any> | undefined {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("{"))
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      const parsed = JSON.parse(lines[index])
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, any>
    } catch {}
  }
  return undefined
}

function summarizeDeniedActions(denied: ReadonlyArray<unknown>): string {
  const names = denied
    .map((entry) => {
      if (typeof entry === "string") return entry
      if (entry && typeof entry === "object") {
        const record = entry as Record<string, unknown>
        return String(record.display_name ?? record.action ?? JSON.stringify(record))
      }
      return String(entry)
    })
    .filter(Boolean)
  return names.length > 0 ? names.join(", ") : "tool permission"
}

/**
 * Run one non-interactive Antigravity turn (`agy --print --output-format json`)
 * as a delegated task and return its final text plus metadata.
 */
export function runAgyDelegate(input: AgyDelegateInput, options: RunAgyDelegateOptions = {}): Promise<AgyDelegateResult> {
  const started = Date.now()
  let prompt = ""
  try {
    prompt = typeof input.prompt === "string" ? input.prompt.trim() : ""
    if (!prompt) throw new Error("prompt is required for Antigravity delegation")
    const mode = normalizeMode(input.mode)
    const timeoutSec = normalizeAgyDelegateTimeout(input.timeoutSec)
    const workdir = path.resolve(input.workdir?.trim() ? input.workdir.trim() : options.cwd || process.cwd())
    if (!fs.existsSync(workdir) || !fs.statSync(workdir).isDirectory()) {
      throw new Error(`Antigravity workdir does not exist: ${workdir}`)
    }
    if (options.signal?.aborted) throw new Error("Antigravity delegation was cancelled")
    const binary = options.binary ?? resolveAgyBinary({ command: options.command, env: options.env })
    const cwd = agyProcessCwd(workdir, options.env)
    const args = [...googleAgyArgs(options.env), ...(cwd === workdir ? [] : ["--add-dir", workdir]), ...buildAgyDelegateArgs(input)]
    const model = typeof input.model === "string" ? input.model.trim() : ""

    void options.onProgress?.(`Delegating to Antigravity${model ? ` (${model})` : ""} in ${workdir}...`)

    return new Promise<AgyDelegateResult>((resolve, reject) => {
      const child = spawn(binary, args, {
        cwd,
        env: buildAgyEnv(options.env),
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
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
        finish(() => reject(new Error("Antigravity delegation was cancelled")))
      }
      const hardTimer = setTimeout(() => {
        timedOut = true
        killTree(child)
        finish(() => reject(new Error(`Antigravity delegation timed out after ${timeoutSec}s`)))
      }, (timeoutSec + 60) * 1000)
      options.signal?.addEventListener("abort", onAbort, { once: true })

      child.stdout.setEncoding("utf8")
      child.stdout.on("data", (chunk) => {
        stdout += chunk
      })
      child.stderr.setEncoding("utf8")
      child.stderr.on("data", (chunk) => {
        stderr += chunk
      })
      child.on("error", (error) => {
        finish(() => reject(new Error(`Could not start Antigravity (${binary}): ${error.message}`)))
      })
      child.on("close", (code) => {
        if (settled || timedOut) return
        const elapsedMs = Date.now() - started
        const parsed = parseAgyJson(stdout)
        if (!parsed) {
          const details = (stderr || stdout).trim().split(/\r?\n/).slice(-8).join("\n")
          finish(() =>
            reject(
              new Error(
                `Antigravity returned no JSON result (exit ${code ?? "?"})${details ? `: ${details}` : ""}`,
              ),
            ),
          )
          return
        }
        const status = typeof parsed.status === "string" ? parsed.status : ""
        const text = typeof parsed.response === "string" ? parsed.response.trim() : ""
        const denied = Array.isArray(parsed.denied_actions) ? parsed.denied_actions : []
        const deniedNote = denied.length > 0 ? summarizeDeniedActions(denied) : ""
        if (code !== 0 || (status && status !== "SUCCESS" && !text)) {
          const details = (stderr || text || stdout).trim().split(/\r?\n/).slice(-8).join("\n")
          finish(() =>
            reject(
              new Error(
                `Antigravity delegation failed (status ${status || "unknown"}, exit ${code ?? "?"})${details ? `: ${details}` : ""}`,
              ),
            ),
          )
          return
        }
        if (!text && denied.length > 0) {
          finish(() =>
            reject(
              new Error(
                `Antigravity could not complete the task: the "${deniedNote}" permission was denied in headless mode. ` +
                  "Pass allowCommands: true only when the user explicitly authorizes Antigravity to run terminal commands.",
              ),
            ),
          )
          return
        }
        const usage = parsed.usage && typeof parsed.usage === "object" && !Array.isArray(parsed.usage)
          ? (parsed.usage as Record<string, unknown>)
          : undefined
        finish(() =>
          resolve({
            text: text || "(Antigravity finished without a text reply.)",
            ...(typeof parsed.conversation_id === "string" && parsed.conversation_id
              ? { conversationId: parsed.conversation_id }
              : {}),
            ...(status ? { status } : {}),
            ...(typeof parsed.duration_seconds === "number" ? { durationSeconds: parsed.duration_seconds } : {}),
            ...(usage ? { usage } : {}),
            ...(denied.length > 0 ? { deniedActions: denied } : {}),
            ...(model ? { model } : {}),
            mode,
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
