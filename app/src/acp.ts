import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { StringDecoder } from "node:string_decoder"
import type { CatalogModelInfo } from "./model-meta.ts"
import { agyProcessCwd, googleAgyArgs, withoutAtoolGatewayEnv } from "../scripts/agy-google-dir.mjs"
import { spawnPortable } from "../scripts/windows-shim.mjs"

export type AcpContentBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image" | "audio"; readonly data: string; readonly mimeType: string }
  | { readonly type: "resource_link"; readonly uri: string; readonly name: string; readonly mimeType?: string }
  | {
      readonly type: "resource"
      readonly resource: { readonly uri: string; readonly mimeType: string; readonly text?: string; readonly blob?: string }
    }

export interface AcpPermissionOption {
  readonly optionId: string
  readonly name?: string
  readonly kind?: string
}

export interface AcpPermissionRequestParams {
  readonly sessionId?: string
  readonly toolCall?: {
    readonly toolCallId?: string
    readonly title?: string
    readonly name?: string
    readonly kind?: string
    readonly rawInput?: unknown
    readonly locations?: ReadonlyArray<{ readonly path?: string; readonly line?: number }>
  }
  readonly options?: ReadonlyArray<AcpPermissionOption>
}

export type AcpPermissionOutcome =
  | { readonly outcome: "selected"; readonly optionId: string }
  | { readonly outcome: "cancelled" }

export interface AcpSessionUpdate {
  readonly sessionUpdate: string
  readonly content?: { readonly type?: string; readonly text?: string } | ReadonlyArray<unknown>
  readonly toolCallId?: string
  readonly name?: string
  readonly title?: string
  readonly kind?: string
  readonly status?: string
  readonly args?: unknown
  readonly rawInput?: unknown
  readonly rawOutput?: unknown
  readonly used?: number
  readonly size?: number
  readonly [key: string]: unknown
}

export interface AcpPromptUsage {
  readonly inputTokens?: number
  readonly outputTokens?: number
  readonly cachedReadTokens?: number
  readonly cachedWriteTokens?: number
  readonly thoughtTokens?: number
  readonly totalTokens?: number
  readonly input_tokens?: number
  readonly output_tokens?: number
  readonly cached_read_tokens?: number
  readonly cached_write_tokens?: number
  readonly thought_tokens?: number
  readonly total_tokens?: number
}

export interface AcpPromptResult {
  readonly stopReason?: string
  readonly usage?: AcpPromptUsage
}

export class AgyNotFoundError extends Error {
  constructor(binary: string) {
    super(
      `Antigravity CLI ("${binary}") was not found. Install Antigravity CLI, sign in with "agy", and make sure "agy" is on PATH (or set AGY_BIN).`,
    )
    this.name = "AgyNotFoundError"
  }
}

function isExecutableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile()) return false
    fs.accessSync(filePath, process.platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function resolveAgyBinary(options?: {
  readonly command?: string
  readonly env?: NodeJS.ProcessEnv
}): string {
  const env = options?.env ?? process.env
  const configured = options?.command?.trim() || env.AGY_BIN?.trim()
  if (configured) return configured

  const names = process.platform === "win32" ? ["agy.exe", "agy.cmd", "agy"] : ["agy"]
  const pathValue = env.PATH ?? env.Path ?? ""
  const dirs = pathValue.split(path.delimiter).filter(Boolean)
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name)
      if (isExecutableFile(candidate)) return candidate
    }
  }

  const home = env.HOME || env.USERPROFILE || os.homedir()
  const localAppData = env.LOCALAPPDATA || (home ? path.join(home, "AppData", "Local") : undefined)
  const fallbacks =
    process.platform === "win32"
      ? [
          ...(localAppData ? [path.join(localAppData, "agy", "bin", "agy.exe")] : []),
          ...(localAppData ? [path.join(localAppData, "Programs", "Antigravity", "bin", "agy.exe")] : []),
          ...(home ? [path.join(home, ".local", "bin", "agy.exe")] : []),
        ]
      : [
          ...(home
            ? [path.join(home, ".local", "bin", "agy"), path.join(home, "bin", "agy")]
            : []),
          "/opt/homebrew/bin/agy",
          "/usr/local/bin/agy",
          "/opt/Antigravity/bin/agy",
          "/usr/bin/agy",
        ]

  for (const candidate of fallbacks) {
    if (isExecutableFile(candidate)) return candidate
  }
  return "agy"
}

const OAUTH_COLLIDING_ENV_KEYS = ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS"]

/**
 * For the personal OAuth login (`oauth-personal`) stray API keys must not
 * collide with the signed-in account, so they are removed from the child env.
 */
export function buildAgyEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = withoutAtoolGatewayEnv(source)
  if (process.platform === "win32") {
    const doomed = new Set(OAUTH_COLLIDING_ENV_KEYS.map((key) => key.toLowerCase()))
    for (const key of Object.keys(env)) {
      if (doomed.has(key.toLowerCase())) delete env[key]
    }
  } else {
    for (const key of OAUTH_COLLIDING_ENV_KEYS) delete env[key]
  }
  return env
}

export interface AcpReadTextFileParams {
  readonly sessionId?: string
  readonly path?: string
  readonly line?: number | null
  readonly limit?: number | null
}

export interface AcpWriteTextFileParams {
  readonly sessionId?: string
  readonly path?: string
  readonly content?: string
}

export interface AcpTerminalEnvVariable {
  readonly name?: string
  readonly value?: string
}

export interface AcpTerminalCreateParams {
  readonly sessionId?: string
  readonly command?: string
  readonly args?: readonly string[]
  readonly env?: readonly AcpTerminalEnvVariable[]
  readonly cwd?: string | null
  readonly outputByteLimit?: number | null
}

export interface AcpTerminalParams {
  readonly sessionId?: string
  readonly terminalId?: string
}

export interface AcpTerminalExitStatus {
  readonly exitCode?: number | null
  readonly signal?: string | null
}

export interface AcpTerminalOutput {
  readonly output: string
  readonly truncated?: boolean
  readonly exitStatus?: AcpTerminalExitStatus | null
}

export interface AcpProcessOptions {
  readonly cwd: string
  readonly binary?: string
  readonly env?: NodeJS.ProcessEnv
  /** Arguments placed before `acp` (useful for launching a wrapper or a test fixture). */
  readonly launcherArgs?: readonly string[]
  readonly extraArgs?: readonly string[]
  readonly onUpdate?: (sessionId: string, update: AcpSessionUpdate) => void
  readonly onPermission?: (params: AcpPermissionRequestParams) => Promise<AcpPermissionOutcome>
  readonly onReadTextFile?: (params: AcpReadTextFileParams) => Promise<{ readonly content: string }>
  readonly onWriteTextFile?: (params: AcpWriteTextFileParams) => Promise<void>
  readonly onTerminalCreate?: (params: AcpTerminalCreateParams) => Promise<{ readonly terminalId: string }>
  readonly onTerminalOutput?: (params: AcpTerminalParams) => Promise<AcpTerminalOutput>
  readonly onTerminalWaitForExit?: (params: AcpTerminalParams) => Promise<AcpTerminalExitStatus>
  readonly onTerminalKill?: (params: AcpTerminalParams) => Promise<void>
  readonly onTerminalRelease?: (params: AcpTerminalParams) => Promise<void>
  readonly onExit?: (code: number | null, signal: NodeJS.Signals | null, stderrTail: string) => void
  readonly onLog?: (level: "warn" | "debug", message: string, meta?: Record<string, unknown>) => void
}

interface PendingRequest {
  readonly resolve: (value: any) => void
  readonly reject: (error: Error) => void
  readonly timer?: ReturnType<typeof setTimeout>
  readonly cleanupAbort?: () => void
}

const MAX_STDOUT_BUFFER_BYTES = 32 * 1024 * 1024
const MAX_STDERR_LINES = 100

export class AcpProcess {
  private readonly proc: ChildProcessWithoutNullStreams
  private readonly binary: string
  private readonly options: AcpProcessOptions
  private nextId = 1
  private readonly pending = new Map<number, PendingRequest>()
  private readonly decoder = new StringDecoder("utf8")
  private readonly stderrDecoder = new StringDecoder("utf8")
  private buffer = ""
  private stderrLines: string[] = []
  private closed = false
  private exitNotified = false
  private disposed = false

  constructor(options: AcpProcessOptions) {
    this.options = options
    this.binary = options.binary ?? resolveAgyBinary()
    const args = [
      ...(options.launcherArgs ?? []),
      "acp",
      "--stdio",
      "--process-per-session",
      "--disable-telemetry",
      ...(options.extraArgs ?? []),
    ]
    this.proc = spawnPortable(this.binary, args, {
      cwd: agyProcessCwd(options.cwd),
      env: options.env ?? buildAgyEnv(),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    }) as ChildProcessWithoutNullStreams

    this.proc.stdin.on("error", (error) => {
      this.closed = true
      this.failAllPending(error instanceof Error ? error : new Error(String(error)))
    })
    this.proc.stdout.on("error", () => {})
    this.proc.stderr.on("error", () => {})

    this.proc.stdout.on("data", (chunk: Buffer) => {
      this.buffer += this.decoder.write(chunk)
      if (this.buffer.length > MAX_STDOUT_BUFFER_BYTES) {
        this.failAllPending(new Error("agy acp output exceeded the buffer limit"))
        this.killImmediate()
        return
      }
      let nl: number
      while ((nl = this.buffer.indexOf("\n")) !== -1) {
        const line = this.buffer.slice(0, nl).trim()
        this.buffer = this.buffer.slice(nl + 1)
        if (line) this.handleLine(line)
      }
    })

    this.proc.stderr.on("data", (chunk: Buffer) => {
      const text = this.stderrDecoder.write(chunk)
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue
        this.stderrLines.push(line)
        if (this.stderrLines.length > MAX_STDERR_LINES) this.stderrLines.shift()
      }
    })

    this.proc.on("error", (error: NodeJS.ErrnoException) => {
      this.closed = true
      const wrapped =
        error?.code === "ENOENT" ? new AgyNotFoundError(this.binary) : error instanceof Error ? error : new Error(String(error))
      this.failAllPending(wrapped)
      this.notifyExit(null, null, this.stderrLines.join("\n"))
    })

    this.proc.on("exit", (code, signal) => {
      this.closed = true
      const tail = this.stderrLines.join("\n")
      this.failAllPending(
        new Error(`agy acp exited unexpectedly (code=${code}, signal=${signal})${tail ? `\n${tail}` : ""}`),
      )
      this.notifyExit(code, signal, tail)
    })
  }

  get isClosed(): boolean {
    return this.closed || this.disposed
  }

  private notifyExit(code: number | null, signal: NodeJS.Signals | null, stderrTail: string): void {
    if (this.exitNotified) return
    this.exitNotified = true
    this.options.onExit?.(code, signal, stderrTail)
  }

  private failAllPending(error: Error): void {
    for (const [id, entry] of this.pending) {
      if (entry.timer) clearTimeout(entry.timer)
      entry.cleanupAbort?.()
      this.pending.delete(id)
      entry.reject(error)
    }
  }

  private handleLine(line: string): void {
    let msg: any
    try {
      msg = JSON.parse(line)
    } catch {
      this.options.onLog?.("warn", "Invalid JSON line from agy acp", { line: line.slice(0, 300) })
      return
    }

    // `null` or a bare number is valid JSON but not a message.
    if (!msg || typeof msg !== "object") return

    // Response to one of our requests
    if (msg.id !== undefined && msg.method === undefined) {
      const entry = this.pending.get(Number(msg.id))
      if (!entry) return
      if (entry.timer) clearTimeout(entry.timer)
      entry.cleanupAbort?.()
      this.pending.delete(Number(msg.id))
      if (msg.error) {
        const message =
          typeof msg.error?.message === "string" ? msg.error.message : JSON.stringify(msg.error)
        const error = new Error(
          `${message}${msg.error?.code !== undefined ? ` (ACP code ${msg.error.code})` : ""}`,
        ) as Error & { acpCode?: number; acpData?: unknown }
        error.acpCode = msg.error?.code
        error.acpData = msg.error?.data
        entry.reject(error)
      } else {
        entry.resolve(msg.result)
      }
      return
    }

    // Request from the server to us (e.g. permissions)
    if (msg.id !== undefined && typeof msg.method === "string") {
      void this.handleServerRequest(msg.id, msg.method, msg.params)
      return
    }

    // Notification
    if (msg.method === "session/update" && msg.params?.update) {
      const sessionId = String(msg.params.sessionId ?? "")
      this.options.onUpdate?.(sessionId, msg.params.update as AcpSessionUpdate)
    }
  }

  private async handleServerRequest(id: number | string, method: string, params: any): Promise<void> {
    if (method === "session/request_permission") {
      let outcome: AcpPermissionOutcome = { outcome: "cancelled" }
      try {
        if (this.options.onPermission) {
          outcome = await this.options.onPermission(params as AcpPermissionRequestParams)
        }
      } catch (error) {
        this.options.onLog?.("warn", "Permission handler failed", {
          error: error instanceof Error ? error.message : String(error),
        })
      }
      this.write({ jsonrpc: "2.0", id, result: { outcome } })
      return
    }
    try {
      const payload = params ?? {}
      if (method === "fs/read_text_file" && this.options.onReadTextFile) {
        const result = await this.options.onReadTextFile(payload as AcpReadTextFileParams)
        this.write({ jsonrpc: "2.0", id, result: { content: String(result?.content ?? "") } })
        return
      }
      if (method === "fs/write_text_file" && this.options.onWriteTextFile) {
        await this.options.onWriteTextFile(payload as AcpWriteTextFileParams)
        this.write({ jsonrpc: "2.0", id, result: {} })
        return
      }
      if (method === "terminal/create" && this.options.onTerminalCreate) {
        const result = await this.options.onTerminalCreate(payload as AcpTerminalCreateParams)
        this.write({ jsonrpc: "2.0", id, result: { terminalId: String(result?.terminalId ?? "") } })
        return
      }
      if (method === "terminal/output" && this.options.onTerminalOutput) {
        const result = await this.options.onTerminalOutput(payload as AcpTerminalParams)
        this.write({ jsonrpc: "2.0", id, result })
        return
      }
      if (method === "terminal/wait_for_exit" && this.options.onTerminalWaitForExit) {
        const result = await this.options.onTerminalWaitForExit(payload as AcpTerminalParams)
        this.write({ jsonrpc: "2.0", id, result })
        return
      }
      if (method === "terminal/kill" && this.options.onTerminalKill) {
        await this.options.onTerminalKill(payload as AcpTerminalParams)
        this.write({ jsonrpc: "2.0", id, result: {} })
        return
      }
      if (method === "terminal/release" && this.options.onTerminalRelease) {
        await this.options.onTerminalRelease(payload as AcpTerminalParams)
        this.write({ jsonrpc: "2.0", id, result: {} })
        return
      }
    } catch (error) {
      this.options.onLog?.("warn", "ACP client method failed", {
        method,
        error: error instanceof Error ? error.message : String(error),
      })
      this.write({
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
      })
      return
    }
    this.write({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Unsupported client method: ${method}` },
    })
  }

  private write(payload: unknown): boolean {
    if (this.isClosed) return false
    if (!this.proc.stdin.writable || (this.proc.stdin as unknown as { destroyed?: boolean }).destroyed) {
      return false
    }
    try {
      this.proc.stdin.write(`${JSON.stringify(payload)}\n`)
      return true
    } catch {
      return false
    }
  }

  request<T = any>(
    method: string,
    params: unknown,
    options?: { readonly timeoutMs?: number; readonly signal?: AbortSignal },
  ): Promise<T> {
    if (this.isClosed) {
      return Promise.reject(new Error(`Cannot call ${method}: the agy acp process is closed`))
    }
    if (options?.signal?.aborted) {
      return Promise.reject(new Error(`ACP request ${method} cancelled`))
    }
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      let cleanupAbort: (() => void) | undefined
      const timeoutMs = options?.timeoutMs ?? 30_000
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          if (!this.pending.has(id)) return
          this.pending.delete(id)
          cleanupAbort?.()
          reject(new Error(`ACP request ${method} timed out (${timeoutMs} ms)`))
        }, timeoutMs)
      }
      const signal = options?.signal
      if (signal) {
        const onAbort = () => {
          if (!this.pending.has(id)) return
          if (timer) clearTimeout(timer)
          this.pending.delete(id)
          reject(new Error(`ACP request ${method} cancelled`))
        }
        signal.addEventListener("abort", onAbort, { once: true })
        cleanupAbort = () => signal.removeEventListener("abort", onAbort)
      }
      this.pending.set(id, { resolve, reject, timer, cleanupAbort })
      const ok = this.write({ jsonrpc: "2.0", id, method, params })
      if (!ok) {
        if (timer) clearTimeout(timer)
        cleanupAbort?.()
        this.pending.delete(id)
        reject(new Error(`Could not send ACP request "${method}": the agy acp process is not accepting input`))
      }
    })
  }

  notify(method: string, params: unknown): void {
    this.write({ jsonrpc: "2.0", method, params })
  }

  initialize(): Promise<any> {
    const clientCapabilities: Record<string, unknown> = {}
    const fsCapabilities: Record<string, boolean> = {}
    if (this.options.onReadTextFile) fsCapabilities.readTextFile = true
    if (this.options.onWriteTextFile) fsCapabilities.writeTextFile = true
    if (Object.keys(fsCapabilities).length > 0) clientCapabilities.fs = fsCapabilities
    if (
      this.options.onTerminalCreate &&
      this.options.onTerminalOutput &&
      this.options.onTerminalWaitForExit &&
      this.options.onTerminalKill &&
      this.options.onTerminalRelease
    ) {
      clientCapabilities.terminal = true
    }
    return this.request("initialize", {
      protocolVersion: 1,
      clientCapabilities,
      clientInfo: { name: "opencode-antigravity-local", version: "0.1.0" },
    })
  }

  async authenticate(methodId = "oauth-personal"): Promise<any | undefined> {
    try {
      return await this.request("authenticate", { methodId }, { timeoutMs: 15_000 })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (/Method not found|Unsupported client method|-32601/i.test(message)) return undefined
      if (/already (authenticated|logged in|signed in)/i.test(message)) return undefined
      throw error
    }
  }

  private sessionParams(
    cwd: string,
    mcpServers: readonly unknown[],
    meta?: Record<string, unknown>,
  ): Record<string, unknown> {
    const params: Record<string, unknown> = { cwd, mcpServers: [...mcpServers] }
    if (meta && Object.keys(meta).length > 0) params._meta = meta
    return params
  }

  newSession(cwd: string, mcpServers: readonly unknown[] = [], meta?: Record<string, unknown>): Promise<any> {
    return this.request("session/new", this.sessionParams(cwd, mcpServers, meta), { timeoutMs: 30_000 })
  }

  resumeSession(
    sessionId: string,
    cwd: string,
    mcpServers: readonly unknown[] = [],
    meta?: Record<string, unknown>,
  ): Promise<any> {
    return this.request(
      "session/resume",
      { sessionId, ...this.sessionParams(cwd, mcpServers, meta) },
      { timeoutMs: 20_000 },
    )
  }

  closeSession(sessionId: string): Promise<any> {
    return this.request("session/close", { sessionId }, { timeoutMs: 10_000 })
  }

  setConfigOption(sessionId: string, configId: string, value: string): Promise<any> {
    return this.request("session/set_config_option", { sessionId, configId, value }, { timeoutMs: 10_000 })
  }

  setMode(sessionId: string, modeId: string): Promise<any> {
    return this.request("session/set_mode", { sessionId, modeId }, { timeoutMs: 10_000 })
  }

  prompt(sessionId: string, prompt: readonly AcpContentBlock[], signal?: AbortSignal): Promise<AcpPromptResult> {
    return this.request("session/prompt", { sessionId, prompt: [...prompt] }, { timeoutMs: 0, signal })
  }

  cancel(sessionId: string): void {
    this.notify("session/cancel", { sessionId })
  }

  killImmediate(): void {
    if (this.proc.exitCode !== null || this.proc.signalCode !== null) return
    const pid = this.proc.pid
    if (pid !== undefined && process.platform === "win32") {
      try {
        spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" })
      } catch {}
    }
    try {
      this.proc.kill("SIGKILL")
    } catch {}
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.closed = true
    this.failAllPending(new Error("agy acp process closed by the plugin"))
    try {
      this.proc.stdin.end()
    } catch {}
    const pid = this.proc.pid
    if (pid !== undefined && process.platform === "win32") {
      try {
        spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" })
      } catch {}
    }
    try {
      this.proc.kill()
    } catch {}
    for (const stream of [this.proc.stdin, this.proc.stdout, this.proc.stderr]) {
      try {
        ;(stream as unknown as { destroy?: () => void }).destroy?.()
      } catch {}
    }
  }
}

export interface AntigravityModel extends CatalogModelInfo {
  readonly family: string
  readonly variants: readonly string[]
}

const DEFAULT_THOUGHT_ORDER = ["low", "medium", "high", "xhigh"]

/**
 * Converts an ACP `session/new` (or `session/resume`) result into the
 * provider catalog: one entry per base model, with thinking levels as variants.
 * Keeps the exact ID announced by `availableModels` for each variant, so new
 * models or models with fixed IDs do not depend on fixed conventions.
 */
export function buildCatalog(sessionResult: any): AntigravityModel[] {
  const availableModels: Array<{ modelId?: string; name?: string }> = sessionResult?.models?.availableModels ?? []
  const configOptions: any[] = sessionResult?.configOptions ?? []
  const modelOpt = configOptions.find((option) => option?.id === "model")
  const thoughtOpt = configOptions.find((option) => option?.id === "thought_level")

  const thoughtOrder: string[] =
    Array.isArray(thoughtOpt?.options) && thoughtOpt.options.length > 0
      ? thoughtOpt.options.map((option: any) => String(option.value)).filter(Boolean)
      : DEFAULT_THOUGHT_ORDER

  const baseList: Array<{ value: string; name: string }> = Array.isArray(modelOpt?.options)
    ? modelOpt.options
        .filter((option: any) => option && option.value)
        .map((option: any) => ({ value: String(option.value), name: String(option.name ?? option.value) }))
    : []

  const availableIds = new Set(
    availableModels.map((item) => String(item?.modelId ?? "")).filter(Boolean),
  )

  if (baseList.length === 0) {
    const seen = new Set<string>()
    const models: AntigravityModel[] = []
    for (const item of availableModels) {
      const modelId = String(item?.modelId ?? "")
      if (!modelId || seen.has(modelId)) continue
      seen.add(modelId)
      models.push({
        id: modelId,
        name: String(item?.name ?? modelId).replace(/\s*\(ACP\)\s*$/i, "").trim() || modelId,
        family: modelId,
        variants: [],
        apiModelId: modelId,
      })
    }
    return models
  }

  const baseIds = new Set(baseList.map((base) => base.value))

  const catalog: AntigravityModel[] = baseList.map((base) => {
    const variants: string[] = []
    const variantModelIds: Record<string, string> = {}
    for (const level of thoughtOrder) {
      const candidate = `${base.value}-${level}`
      if (availableIds.has(candidate) && !baseIds.has(candidate) && !variants.includes(level)) {
        variants.push(level)
        variantModelIds[level] = candidate
      }
    }
    // New variants announced by the agent even if they are not listed in thought_level.
    const prefix = `${base.value}-`
    for (const availableId of availableIds) {
      if (!availableId.startsWith(prefix) || baseIds.has(availableId)) continue
      const suffix = availableId.slice(prefix.length)
      if (!suffix || suffix.includes("-") || variants.includes(suffix)) continue
      variants.push(suffix)
      variantModelIds[suffix] = availableId
    }
    const defaultVariant = variants.includes("medium")
      ? "medium"
      : variants.includes("high")
        ? "high"
        : variants[0]
    return {
      id: base.value,
      name: base.name.replace(/\s*\(ACP\)\s*$/i, "").trim() || base.value,
      family: base.value,
      variants,
      ...(Object.keys(variantModelIds).length > 0 ? { variantModelIds } : {}),
      ...(variants.length === 0 ? { apiModelId: base.value } : {}),
      ...(defaultVariant ? { defaultVariant } : {}),
    }
  })

  // Available models that do not appear in the base options (for example, new models)
  for (const item of availableModels) {
    const modelId = String(item?.modelId ?? "")
    if (!modelId || baseIds.has(modelId)) continue
    const alreadyGrouped = catalog.some(
      (model) =>
        model.apiModelId === modelId ||
        model.variants.some(
          (level) => (model.variantModelIds?.[level] ?? `${model.id}-${level}`) === modelId,
        ),
    )
    if (alreadyGrouped) continue
    catalog.push({
      id: modelId,
      name: String(item?.name ?? modelId).replace(/\s*\(ACP\)\s*$/i, "").trim() || modelId,
      family: modelId,
      variants: [],
      apiModelId: modelId,
    })
  }

  return catalog
}

export async function discoverModels(options: {
  readonly cwd: string
  readonly binary?: string
  readonly env?: NodeJS.ProcessEnv
  readonly launcherArgs?: readonly string[]
  readonly timeoutMs?: number
}): Promise<{ readonly models: AntigravityModel[]; readonly tier?: string }> {
  const proc = new AcpProcess({
    cwd: options.cwd,
    binary: options.binary,
    env: options.env,
    launcherArgs: options.launcherArgs,
    // Discover the Google account's models even while the Antigravity app is on
    // ATool's OpenCode gateway.
    extraArgs: googleAgyArgs(options.env),
  })
  try {
    await proc.initialize()
    const auth = await proc.authenticate("oauth-personal")
    const session = await proc.newSession(options.cwd, [])
    const models = buildCatalog(session)
    const tier = auth?._meta?.antigravity?.tier?.name
    return { models, ...(typeof tier === "string" ? { tier } : {}) }
  } finally {
    await proc.dispose()
  }
}
