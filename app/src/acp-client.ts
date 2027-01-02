import fs from "node:fs"
import path from "node:path"
import { spawn, type ChildProcess } from "node:child_process"
import { killTree } from "../scripts/windows-shim.mjs"
import type {
  AcpProcessOptions,
  AcpReadTextFileParams,
  AcpTerminalCreateParams,
  AcpTerminalExitStatus,
  AcpTerminalParams,
  AcpWriteTextFileParams,
} from "./acp.ts"

/** ACP v1 stdio MCP server: untagged (no `type`) and with required args/env arrays. */
export interface AcpMcpStdioServer {
  readonly name: string
  readonly command: string
  readonly args: readonly string[]
  readonly env: ReadonlyArray<{ readonly name: string; readonly value: string }>
}

export interface AcpMcpHttpServer {
  readonly type: "http" | "sse"
  readonly name: string
  readonly url: string
  readonly headers: ReadonlyArray<{ readonly name: string; readonly value: string }>
}

export type AcpMcpServer = AcpMcpStdioServer | AcpMcpHttpServer

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function isFile(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isFile()
  } catch {
    return false
  }
}

/**
 * Resolves an OpenCode MCP command to the absolute executable path required by
 * ACP `mcpServers` stdio entries. Relative commands are resolved against cwd or
 * PATH (with PATHEXT on Windows).
 */
export function resolveMcpCommand(
  command: string,
  cwd: string | undefined = undefined,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const raw = String(command ?? "").trim()
  if (!raw) return undefined
  if (path.isAbsolute(raw)) return path.normalize(raw)
  const baseDir = cwd && raw.match(/[\\/]/) ? cwd : process.cwd()
  const hasSeparator = /[\\/]/.test(raw)
  const extensions =
    process.platform === "win32"
      ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
      : [""]
  if (hasSeparator) {
    const base = path.resolve(baseDir, raw)
    if (isFile(base)) return base
    if (process.platform === "win32" && !path.extname(base)) {
      for (const extension of extensions) {
        const candidate = `${base}${extension.toLowerCase()}`
        if (isFile(candidate)) return candidate
      }
    }
    return base
  }
  const pathValue = env.PATH ?? env.Path ?? ""
  for (const dir of pathValue.split(path.delimiter).filter(Boolean)) {
    const base = path.join(dir, raw)
    if (isFile(base)) return path.resolve(base)
    if (process.platform === "win32" && !path.extname(raw)) {
      for (const extension of extensions) {
        const candidate = `${base}${extension.toLowerCase()}`
        if (isFile(candidate)) return path.resolve(candidate)
      }
    }
  }
  return undefined
}

/**
 * Translates OpenCode MCP configuration entries (editor.list() tuples) to ACP
 * `session/new.mcpServers` entries. Disabled servers are skipped, HTTP headers
 * and stdio env variables are emitted in deterministic order.
 */
export function translateMcpServers(
  entries: readonly (readonly [string, unknown])[],
  options: { readonly cwd?: string; readonly env?: NodeJS.ProcessEnv } = {},
): AcpMcpServer[] {
  const servers: AcpMcpServer[] = []
  const usedNames = new Set<string>()
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!Array.isArray(entry) || entry.length < 2) continue
    const rawName = String(entry[0] ?? "").trim()
    const config = entry[1]
    if (!rawName || !isRecord(config) || config.disabled === true) continue
    let name = rawName
    let counter = 2
    while (usedNames.has(name)) name = `${rawName}-${counter++}`
    const isRemote =
      config.type === "remote" ||
      (typeof config.url === "string" && !Array.isArray(config.command) && typeof config.command !== "string")
    if (isRemote) {
      const url = String(config.url ?? "").trim()
      if (!/^https?:\/\//i.test(url)) continue
      const headers = Object.entries(isRecord(config.headers) ? config.headers : {})
        .filter(([header, value]) => Boolean(header) && typeof value === "string")
        .map(([header, value]) => ({ name: header, value: String(value) }))
        .sort((a, b) => a.name.localeCompare(b.name))
      const type: "http" | "sse" = /\/sse\/?$/i.test(url) ? "sse" : "http"
      servers.push({
        type,
        name,
        url,
        headers,
      })
      usedNames.add(name)
      continue
    }
    const rawCommand = config.command
    const commandParts = Array.isArray(rawCommand)
      ? rawCommand.map((part: unknown) => String(part))
      : typeof rawCommand === "string" && rawCommand.trim()
        ? [rawCommand.trim()]
        : []
    if (commandParts.length === 0 || !commandParts[0]) continue
    const executable = resolveMcpCommand(commandParts[0], config.cwd ?? options.cwd, options.env)
    if (!executable) continue
    const args = commandParts.slice(1).filter((arg) => arg.length > 0)
    const envMap = isRecord(config.environment) ? config.environment : isRecord(config.env) ? config.env : {}
    const env = Object.entries(envMap)
      .filter(([key, value]) => Boolean(key) && typeof value === "string")
      .map(([key, value]) => ({ name: key, value: String(value) }))
      .sort((a, b) => a.name.localeCompare(b.name))
    servers.push({
      name,
      command: executable,
      args,
      env,
    })
    usedNames.add(name)
  }
  return servers
}

const SIGN_IN_TIMEOUT_MS = 10_000

/** The token OpenCode keeps, and renews, for a remote server the user signed in to. */
async function signInToken(ctx: any, name: string, integrations: ReadonlyMap<string, string>): Promise<string | undefined> {
  const integrationID = integrations.get(name)
  if (!integrationID) return undefined
  const connection = await ctx.integration.connection.active(integrationID)
  if (!connection) return undefined
  const value = await ctx.integration.connection.resolve(connection)
  const token = value?.type === "oauth" ? value.access : value?.type === "key" ? value.key : undefined
  return typeof token === "string" && token ? token : undefined
}

/**
 * Adds the sign-in of each remote MCP server (its OAuth, or the shared `identity` it names).
 * agy cannot sign in by itself, and OpenCode's config only says that a sign-in is needed.
 */
export async function withMcpSignIns(ctx: any, servers: readonly unknown[]): Promise<readonly unknown[]> {
  const needsSignIn = (server: any) =>
    (server?.type === "http" || server?.type === "sse") &&
    !server.headers.some((header: any) => String(header.name).toLowerCase() === "authorization")
  if (!servers.some(needsSignIn) || !ctx?.integration?.connection?.resolve || !ctx?.mcp?.list) return servers
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), SIGN_IN_TIMEOUT_MS)
    timer.unref?.()
  })
  const inTime = <T>(task: Promise<T>) => Promise.race([task.catch(() => undefined), late])
  try {
    const listed: any = await inTime(Promise.resolve(ctx.mcp.list()))
    const infos: any[] = Array.isArray(listed) ? listed : Array.isArray(listed?.data) ? listed.data : []
    const integrations = new Map<string, string>(
      infos.filter((info) => info?.name && info?.integrationID).map((info) => [String(info.name), String(info.integrationID)]),
    )
    return await Promise.all(
      servers.map(async (server: any) => {
        if (!needsSignIn(server)) return server
        const token = await inTime(signInToken(ctx, server.name, integrations))
        return token ? { ...server, headers: [...server.headers, { name: "Authorization", value: `Bearer ${token}` }] } : server
      }),
    )
  } finally {
    clearTimeout(timer)
  }
}

export interface AcpPermissionAssertInput {
  readonly sessionID: string
  readonly agent: string
  readonly action: string
  readonly resources: readonly string[]
  readonly metadata?: Record<string, unknown>
}

export interface AcpClientSurfaceOptions {
  readonly cwd: string
  readonly permission: (input: AcpPermissionAssertInput) => Promise<void>
  readonly resolveSession: (acpSessionId: string) => { readonly sessionID: string; readonly agent: string } | undefined
  readonly log?: (level: "warn" | "debug", message: string, meta?: Record<string, unknown>) => void
}

export interface AcpClientSurface {
  readonly handlers: Pick<
    AcpProcessOptions,
    | "onReadTextFile"
    | "onWriteTextFile"
    | "onTerminalCreate"
    | "onTerminalOutput"
    | "onTerminalWaitForExit"
    | "onTerminalKill"
    | "onTerminalRelease"
  >
  dispose(): void
}

const MAX_TERMINALS = 32
const BLOCKED_TERMINAL_ENV_KEYS = /^(NODE_OPTIONS|LD_PRELOAD|LD_LIBRARY_PATH|DYLD_INSERT_LIBRARIES|DYLD_LIBRARY_PATH|PYTHONSTARTUP|PERL5OPT|RUBYOPT)$/i

interface AcpTerminalState {
  readonly id: string
  readonly sessionId: string
  readonly child: ChildProcess
  readonly chunks: Buffer[]
  bytes: number
  readonly limit: number
  truncated: boolean
  exit?: AcpTerminalExitStatus
  readonly waiters: Array<(status: AcpTerminalExitStatus) => void>
}

const DEFAULT_TERMINAL_OUTPUT_LIMIT = 256 * 1024
const MAX_TERMINAL_OUTPUT_LIMIT = 4 * 1024 * 1024
const MAX_TEXT_FILE_BYTES = 16 * 1024 * 1024

function trimUtf8Start(buffer: Buffer, cut: number): number {
  let index = Math.max(0, cut)
  while (index < buffer.length && (buffer[index]! & 0xc0) === 0x80) index += 1
  return index
}

function sliceTextLines(content: string, line: unknown, limit: unknown): string {
  const rawLine = typeof line === "number" && Number.isFinite(line) ? Math.floor(line) : undefined
  const rawLimit = typeof limit === "number" && Number.isFinite(limit) ? Math.floor(limit) : undefined
  if (rawLine === undefined && rawLimit === undefined) return content
  const lines = content.split(/\r?\n/)
  if (rawLimit !== undefined && rawLimit <= 0) return ""
  const start = rawLine === undefined ? 0 : Math.max(0, rawLine - 1)
  const selected = rawLimit === undefined ? lines.slice(start) : lines.slice(start, start + rawLimit)
  return selected.join("\n")
}

function killChildTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return
  killTree(child)
}

/**
 * Implements the ACP client surface used by agents when they delegate text
 * file access and shell terminals to OpenCode: `fs/read_text_file`,
 * `fs/write_text_file` and `terminal/*`. Every operation is gated through
 * OpenCode's permission rules before touching files or spawning processes.
 */
export function createAcpClientSurface(options: AcpClientSurfaceOptions): AcpClientSurface {
  const terminals = new Map<string, AcpTerminalState>()
  let nextTerminalId = 1

  const resolve = (acpSessionId: unknown, method: string) => {
    const id = String(acpSessionId ?? "")
    const session = id ? options.resolveSession(id) : undefined
    if (!session) throw new Error(`Unknown ACP session for ${method}`)
    return session
  }
  const resolvePath = (raw: unknown): string => {
    const value = typeof raw === "string" ? raw.trim() : ""
    if (!value) throw new Error("Path is required")
    return path.isAbsolute(value) ? path.normalize(value) : path.resolve(options.cwd, value)
  }
  const terminalFor = (params: AcpTerminalParams): AcpTerminalState => {
    const id = String(params.terminalId ?? "")
    const state = terminals.get(id)
    if (!state) throw new Error(`Unknown terminal: ${id || "(missing)"}`)
    const callerSession = String(params.sessionId ?? "")
    if (state.sessionId && callerSession !== state.sessionId) {
      throw new Error(`Terminal ${id} does not belong to ACP session ${callerSession || "(missing)"}`)
    }
    return state
  }
  const appendOutput = (state: AcpTerminalState, chunk: Buffer): void => {
    if (chunk.length === 0) return
    if (state.limit <= 0) {
      state.truncated = true
      return
    }
    state.chunks.push(chunk)
    state.bytes += chunk.length
    while (state.bytes > state.limit && state.chunks.length > 0) {
      state.truncated = true
      const first = state.chunks[0]!
      const overflow = state.bytes - state.limit
      if (overflow >= first.length) {
        state.chunks.shift()
        state.bytes -= first.length
        continue
      }
      const cut = trimUtf8Start(first, overflow)
      if (cut >= first.length) {
        state.chunks.shift()
        state.bytes -= first.length
        continue
      }
      state.chunks[0] = first.subarray(cut)
      state.bytes -= cut
    }
  }
  const finishTerminal = (state: AcpTerminalState, status: AcpTerminalExitStatus): void => {
    if (state.exit) return
    state.exit = status
    const waiters = state.waiters.splice(0)
    for (const waiter of waiters) waiter(status)
  }

  const handlers: AcpClientSurface["handlers"] = {
    onReadTextFile: async (params: AcpReadTextFileParams) => {
      const session = resolve(params.sessionId, "fs/read_text_file")
      const target = resolvePath(params.path)
      await options.permission({
        sessionID: session.sessionID,
        agent: session.agent,
        action: "read",
        resources: [target],
        metadata: { tool: "read", path: target, source: "acp" },
      })
      const stat = fs.statSync(target)
      if (!stat.isFile()) throw new Error(`Not a file: ${target}`)
      if (stat.size > MAX_TEXT_FILE_BYTES) {
        throw new Error(`File is too large to read over ACP (${stat.size} bytes): ${target}`)
      }
      const content = fs.readFileSync(target, "utf8")
      return { content: sliceTextLines(content, params.line, params.limit) }
    },
    onWriteTextFile: async (params: AcpWriteTextFileParams) => {
      const session = resolve(params.sessionId, "fs/write_text_file")
      const target = resolvePath(params.path)
      await options.permission({
        sessionID: session.sessionID,
        agent: session.agent,
        action: "edit",
        resources: [target],
        metadata: { tool: "write", path: target, source: "acp" },
      })
      const content = typeof params.content === "string" ? params.content : ""
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, content, "utf8")
    },
    onTerminalCreate: async (params: AcpTerminalCreateParams) => {
      const session = resolve(params.sessionId, "terminal/create")
      const command = typeof params.command === "string" ? params.command.trim() : ""
      if (!command) throw new Error("Terminal command is required")
      const args = Array.isArray(params.args) ? params.args.map((arg) => String(arg)) : []
      const requestedCwd = typeof params.cwd === "string" && params.cwd.trim() ? params.cwd.trim() : options.cwd
      const cwd = path.isAbsolute(requestedCwd) ? path.normalize(requestedCwd) : path.resolve(options.cwd, requestedCwd)
      if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
        throw new Error(`Working directory does not exist: ${cwd}`)
      }
      const env: NodeJS.ProcessEnv = { ...process.env }
      const requestedEnvKeys: string[] = []
      for (const variable of Array.isArray(params.env) ? params.env : []) {
        const name = String(variable?.name ?? "").trim()
        if (!name || BLOCKED_TERMINAL_ENV_KEYS.test(name)) continue
        requestedEnvKeys.push(name)
        env[name] = String(variable.value ?? "")
      }
      const commandLine = [command, ...args].join(" ")
      await options.permission({
        sessionID: session.sessionID,
        agent: session.agent,
        action: "bash",
        resources: [commandLine],
        metadata: {
          tool: "bash",
          command,
          args,
          cwd,
          ...(requestedEnvKeys.length > 0 ? { envKeys: requestedEnvKeys } : {}),
          source: "acp",
        },
      })
      if (terminals.size >= MAX_TERMINALS) {
        for (const [existingId, existing] of terminals) {
          if (existing.exit) {
            terminals.delete(existingId)
            if (terminals.size < MAX_TERMINALS) break
          }
        }
        if (terminals.size >= MAX_TERMINALS) {
          throw new Error(`Too many active ACP terminals (limit ${MAX_TERMINALS})`)
        }
      }
      const rawLimit = typeof params.outputByteLimit === "number" && Number.isFinite(params.outputByteLimit)
        ? Math.floor(params.outputByteLimit)
        : DEFAULT_TERMINAL_OUTPUT_LIMIT
      const limit = Math.max(0, Math.min(MAX_TERMINAL_OUTPUT_LIMIT, rawLimit))
      const id = `term_${nextTerminalId++}`
      const child = spawn(command, args, {
        cwd,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      })
      const state: AcpTerminalState = {
        id,
        sessionId: String(params.sessionId ?? ""),
        child,
        chunks: [],
        bytes: 0,
        limit,
        truncated: false,
        waiters: [],
      }
      child.stdout?.on("data", (chunk: Buffer) => appendOutput(state, Buffer.from(chunk)))
      child.stderr?.on("data", (chunk: Buffer) => appendOutput(state, Buffer.from(chunk)))
      child.on("error", (error) => {
        options.log?.("warn", "ACP terminal process error", { terminalId: id, error: error.message })
        finishTerminal(state, { exitCode: null, signal: null })
      })
      child.on("close", (code, signal) => {
        finishTerminal(state, { exitCode: code, signal: signal ?? null })
      })
      terminals.set(id, state)
      return { terminalId: id }
    },
    onTerminalOutput: async (params: AcpTerminalParams) => {
      const state = terminalFor(params)
      return {
        output: Buffer.concat(state.chunks).toString("utf8"),
        truncated: state.truncated,
        exitStatus: state.exit ?? null,
      }
    },
    onTerminalWaitForExit: async (params: AcpTerminalParams) => {
      const state = terminalFor(params)
      if (state.exit) return state.exit
      return await new Promise<AcpTerminalExitStatus>((resolveExit) => {
        state.waiters.push(resolveExit)
      })
    },
    onTerminalKill: async (params: AcpTerminalParams) => {
      const state = terminalFor(params)
      killChildTree(state.child)
    },
    onTerminalRelease: async (params: AcpTerminalParams) => {
      const state = terminalFor(params)
      killChildTree(state.child)
      terminals.delete(state.id)
    },
  }

  return {
    handlers,
    dispose() {
      for (const state of terminals.values()) {
        killChildTree(state.child)
        finishTerminal(state, { exitCode: null, signal: null })
      }
      terminals.clear()
    },
  }
}
