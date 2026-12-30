import fs from "node:fs"
import path from "node:path"
import {
  killTree,
  resolveCodexBinary as resolveCodexBinaryShared,
  resolveCodexProfileModel,
  spawnCodexProcess,
} from "../scripts/codex-runtime.mjs"

export const CODEX_DELEGATE_TOOL = "codex_delegate"
export const CODEX_DELEGATE_SANDBOX_MODES = ["read-only", "workspace-write", "danger-full-access"] as const
export type CodexDelegateSandboxMode = (typeof CODEX_DELEGATE_SANDBOX_MODES)[number]
export const CODEX_DELEGATE_DEFAULT_TIMEOUT_SEC = 600
export const CODEX_DELEGATE_MIN_TIMEOUT_SEC = 10
export const CODEX_DELEGATE_MAX_TIMEOUT_SEC = 1800
export const CODEX_DELEGATE_MAX_DEPTH = 4

export interface CodexDelegateInput {
  readonly prompt: string
  readonly model?: string
  readonly profile?: string
  readonly sandbox?: CodexDelegateSandboxMode | string
  readonly allowCommands?: boolean
  readonly addDirs?: readonly string[]
  readonly timeoutSec?: number
  readonly depth?: number
  readonly workdir?: string
  readonly ephemeral?: boolean
}

export interface CodexDelegateResult {
  readonly text: string
  readonly threadId?: string
  readonly usage?: Record<string, unknown>
  readonly model?: string
  readonly profile?: string
  readonly sandbox: CodexDelegateSandboxMode
  readonly allowCommands: boolean
  readonly elapsedMs: number
  readonly workdir: string
}

export interface RunCodexDelegateOptions {
  readonly binary?: string
  readonly env?: NodeJS.ProcessEnv
  readonly cwd?: string
  readonly signal?: AbortSignal
  readonly onProgress?: (status: string) => void | Promise<void>
}

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function normalizeSandbox(value: unknown): CodexDelegateSandboxMode {
  return typeof value === "string" && (CODEX_DELEGATE_SANDBOX_MODES as readonly string[]).includes(value)
    ? (value as CodexDelegateSandboxMode)
    : "workspace-write"
}

export function normalizeCodexDelegateTimeout(value: unknown): number {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return CODEX_DELEGATE_DEFAULT_TIMEOUT_SEC
  return Math.min(
    CODEX_DELEGATE_MAX_TIMEOUT_SEC,
    Math.max(CODEX_DELEGATE_MIN_TIMEOUT_SEC, Math.round(numeric)),
  )
}

export function buildCodexDelegateArgs(
  input: CodexDelegateInput,
  workdir = process.cwd(),
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const sandbox = normalizeSandbox(input.sandbox)
  const args = ["exec", "--json", "--skip-git-repo-check"]
  if (input.ephemeral !== false) args.push("--ephemeral")
  if (input.allowCommands === true) {
    args.push("--dangerously-bypass-approvals-and-sandbox")
  } else {
    args.push("--sandbox", sandbox, "-c", "approval_policy=never")
  }
  const profile = typeof input.profile === "string" ? input.profile.trim() : ""
  if (profile) args.push("-p", profile)
  const rawModel = typeof input.model === "string" ? input.model.trim() : ""
  const resolved = resolveCodexProfileModel(profile, rawModel, env)
  if (resolved.error) throw new Error(resolved.error)
  if (resolved.model) args.push("-m", resolved.model)
  for (const dir of Array.isArray(input.addDirs) ? input.addDirs : []) {
    if (typeof dir === "string" && dir.trim()) args.push("--add-dir", path.resolve(workdir, dir.trim()))
  }
  return args
}

export function resolveCodexBinary(env: NodeJS.ProcessEnv = process.env): string {
  return resolveCodexBinaryShared(env)
}

function parseCodexJsonl(stdout: string): {
  text: string
  threadId: string
  usage?: Record<string, unknown>
  failure: string
} {
  const events: Record<string, any>[] = []
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith("{")) continue
    try {
      const parsed = JSON.parse(trimmed)
      if (isRecord(parsed)) events.push(parsed)
    } catch {}
  }
  let threadId = ""
  let usage: Record<string, unknown> | undefined
  const messages: string[] = []
  let failure = ""
  for (const event of events) {
    if (event.type === "thread.started" && typeof event.thread_id === "string") threadId = event.thread_id
    if (event.type === "turn.completed" && isRecord(event.usage)) usage = event.usage
    if (event.type === "turn.failed") {
      failure = String(event.error?.message || event.message || event.failure || "turn failed")
    }
    if (event.type === "error" && typeof event.message === "string") failure = event.message
    if (event.type === "item.completed") {
      const item = isRecord(event.item) ? event.item : {}
      if (item.type === "agent_message" && typeof item.text === "string" && item.text.trim()) {
        messages.push(item.text.trim())
      }
      if (item.type === "error" && item.severity !== "warning" && typeof item.message === "string") {
        failure = item.message
      }
    }
  }
  return { text: messages.at(-1) || "", threadId, usage, failure }
}

/**
 * Run one non-interactive Codex turn (`codex exec --json`) as a delegated task
 * and return its final text plus metadata.
 */
export function runCodexDelegate(
  input: CodexDelegateInput,
  options: RunCodexDelegateOptions = {},
): Promise<CodexDelegateResult> {
  const started = Date.now()
  try {
    const prompt = typeof input.prompt === "string" ? input.prompt.trim() : ""
    if (!prompt) throw new Error("prompt is required for Codex delegation")
    const sandbox = normalizeSandbox(input.sandbox)
    const timeoutSec = normalizeCodexDelegateTimeout(input.timeoutSec)
    const workdir = path.resolve(input.workdir?.trim() ? input.workdir.trim() : options.cwd || process.cwd())
    if (!fs.existsSync(workdir) || !fs.statSync(workdir).isDirectory()) {
      throw new Error(`Codex workdir does not exist: ${workdir}`)
    }
    if (options.signal?.aborted) throw new Error("Codex delegation was cancelled")
    const binary = options.binary ?? resolveCodexBinary(options.env)
    const args = buildCodexDelegateArgs(input, workdir, options.env ?? process.env)
    const model = typeof input.model === "string" ? input.model.trim() : ""
    const profile = typeof input.profile === "string" ? input.profile.trim() : ""
    const allowCommands = input.allowCommands === true

    void options.onProgress?.(
      `Delegating to Codex${model ? ` (${model})` : profile ? ` (profile ${profile})` : ""} in ${workdir}...`,
    )

    return new Promise<CodexDelegateResult>((resolve, reject) => {
      const child = spawnCodexProcess(binary, args, {
        cwd: workdir,
        env: { ...(options.env ?? process.env), ATOOL_DELEGATION_DEPTH: String(input.depth ?? 1) },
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
        finish(() => reject(new Error("Codex delegation was cancelled")))
      }
      const hardTimer = setTimeout(() => {
        timedOut = true
        killTree(child)
        finish(() => reject(new Error(`Codex delegation timed out after ${timeoutSec}s`)))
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
        finish(() => reject(new Error(`Could not start Codex (${binary}): ${error.message}`)))
      })
      child.on("close", (code) => {
        if (settled || timedOut) return
        const elapsedMs = Date.now() - started
        const parsed = parseCodexJsonl(stdout)
        if (code !== 0 || parsed.failure) {
          const details = (parsed.text || parsed.failure || stderr || stdout)
            .trim()
            .split(/\r?\n/)
            .slice(-8)
            .join("\n")
          finish(() =>
            reject(new Error(`Codex delegation failed (exit ${code ?? "?"})${details ? `: ${details}` : ""}`)),
          )
          return
        }
        if (!parsed.text) {
          const details = (stderr || stdout).trim().split(/\r?\n/).slice(-8).join("\n")
          finish(() => reject(new Error(`Codex finished without a text reply${details ? `: ${details}` : ""}`)))
          return
        }
        finish(() =>
          resolve({
            text: parsed.text,
            ...(parsed.threadId ? { threadId: parsed.threadId } : {}),
            ...(parsed.usage ? { usage: parsed.usage } : {}),
            ...(model ? { model } : {}),
            ...(profile ? { profile } : {}),
            sandbox,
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
