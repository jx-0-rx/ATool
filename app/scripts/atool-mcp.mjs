#!/usr/bin/env node
// ATool delegation MCP server (stdio, newline-delimited JSON-RPC 2.0).
//
// Gives Hermes Agent, OpenClaw and Pi tools to delegate a self-contained task to
// OpenCode, Claude Code, Antigravity or Codex through ATool's existing delegate
// wrappers. No HTTP server, port or account is opened here: the calling app runs
// its own model; the chosen harness runs with its own login, tools and permissions.

import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

// Inlined (instead of windows-shim.mjs) so this server stays runnable when copied alone.
function killTree(child) {
  if (!child || child.exitCode !== null) return
  try {
    if (process.platform === "win32" && child.pid) {
      spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" })
      return
    }
    if (child.pid) {
      try {
        // Children are spawned detached so they lead their own process group.
        process.kill(-child.pid, "SIGTERM")
        setTimeout(() => {
          try {
            process.kill(-child.pid, "SIGKILL")
          } catch {}
        }, 1500).unref?.()
        return
      } catch {}
    }
    child.kill("SIGTERM")
  } catch {}
}

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const TOOLS_DIR = SCRIPT_DIR
const MAX_CHILDREN = 4
const MAX_MESSAGE_CHARS = 4 * 1024 * 1024
const MAX_PROMPT_CHARS = 2 * 1024 * 1024
const MAX_DEPTH = 4
let version = "0.0.0"
try {
  version = JSON.parse(fs.readFileSync(path.join(SCRIPT_DIR, "..", "package.json"), "utf8")).version || version
} catch {}

const commonProperties = {
  prompt: {
    type: "string",
    minLength: 1,
    description: "Complete, self-contained task for the delegate. It cannot see this conversation, so include all context it needs.",
  },
  model: { type: "string", description: "Optional model override for the delegate's own model selector." },
  workdir: { type: "string", description: "Working directory for the delegate session (defaults to the current directory)." },
  timeoutSec: {
    type: "integer",
    minimum: 10,
    maximum: 1800,
    description: "Timeout in seconds (default 600).",
  },
}

const TOOLS = [
  {
    name: "opencode_delegate",
    title: "Delegate to OpenCode",
    script: "opencode-delegate.mjs",
    description:
      "Delegate a self-contained coding or research task to OpenCode (any configured OpenCode model, including OpenCode Go/Console and Claude Agent). Runs in a fresh session and returns only OpenCode's final answer.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["prompt"],
      properties: {
        ...commonProperties,
        title: { type: "string", description: "Optional session title shown in OpenCode." },
      },
    },
    buildArgs(input) {
      const args = []
      if (str(input.title)) args.push("--title", str(input.title))
      if (str(input.model)) args.push("--model", str(input.model))
      if (str(input.workdir)) args.push("--directory", str(input.workdir))
      return args
    },
  },
  {
    name: "claude_code_delegate",
    title: "Delegate to Claude Code",
    script: "claude-code-delegate.mjs",
    description:
      "Delegate a self-contained coding task to Claude Code (`claude -p`). Runs in a fresh session with Claude Code's own login, tools and permissions, and returns only its final answer.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["prompt"],
      properties: {
        ...commonProperties,
        permissionMode: {
          type: "string",
          enum: ["acceptEdits", "plan", "default"],
          description: "Claude Code permission mode (default acceptEdits; commands stay blocked).",
        },
        maxTurns: { type: "integer", minimum: 1, description: "Maximum Claude Code turns." },
      },
    },
    buildArgs(input) {
      const args = []
      if (str(input.model)) args.push("--model", str(input.model))
      if (["acceptEdits", "plan", "default"].includes(str(input.permissionMode))) {
        args.push("--permission-mode", str(input.permissionMode))
      }
      if (number(input.maxTurns)) args.push("--max-turns", String(Math.round(number(input.maxTurns))))
      if (str(input.workdir)) args.push("--workdir", str(input.workdir))
      return args
    },
  },
  {
    name: "antigravity_delegate",
    title: "Delegate to Antigravity",
    script: "antigravity-delegate.mjs",
    description:
      "Delegate a self-contained coding task to Google Antigravity (`agy`). Runs in a fresh session with Antigravity's own login and tools and returns only its final answer.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["prompt"],
      properties: {
        ...commonProperties,
        transport: {
          type: "string",
          enum: ["headless", "acp"],
          description: "Delegate transport: headless (`agy --print`, default) or acp (`agy acp` agent loop).",
        },
        mode: {
          type: "string",
          enum: ["accept-edits", "plan"],
          description: "Antigravity permission mode (default accept-edits; commands stay blocked).",
        },
      },
    },
    buildArgs(input) {
      const args = []
      if (["headless", "acp"].includes(str(input.transport))) args.push("--transport", str(input.transport))
      if (str(input.model)) args.push("--model", str(input.model))
      if (["accept-edits", "plan"].includes(str(input.mode))) args.push("--mode", str(input.mode))
      if (str(input.workdir)) args.push("--workdir", str(input.workdir))
      return args
    },
  },
  {
    name: "codex_delegate",
    title: "Delegate to Codex",
    script: "codex-delegate.mjs",
    description:
      "Delegate a self-contained coding task to OpenAI Codex (`codex exec`). Runs in a fresh session with Codex's own login, tools and sandbox, and returns only its final answer.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["prompt"],
      properties: {
        ...commonProperties,
        sandbox: {
          type: "string",
          enum: ["read-only", "workspace-write"],
          description: "Codex sandbox mode (default workspace-write).",
        },
        keepSession: { type: "boolean", description: "Persist the Codex session instead of using --ephemeral." },
      },
    },
    buildArgs(input) {
      const args = []
      if (str(input.model)) args.push("--model", str(input.model))
      if (["read-only", "workspace-write"].includes(str(input.sandbox))) {
        args.push("--sandbox", str(input.sandbox))
      }
      if (bool(input.keepSession)) args.push("--keep-session")
      if (str(input.workdir)) args.push("--workdir", str(input.workdir))
      return args
    },
  },
]

function str(value) {
  return typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : ""
}

function bool(value) {
  return value === true || value === "true" || value === 1 || value === "1"
}

function number(value) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

function mcpTools() {
  return TOOLS.map((tool) => ({
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: tool.inputSchema,
  }))
}

const active = new Map()
let activeCount = 0

function toolError(result) {
  return { content: [{ type: "text", text: result }], isError: true }
}

function canonicalPath(target) {
  const resolved = path.resolve(target)
  try {
    return fs.realpathSync(resolved)
  } catch {
    // Walk up until an existing ancestor can be canonicalized so symlinks in
    // parent directories are still resolved even for a not-yet-created leaf.
    const parts = []
    let current = resolved
    while (true) {
      const parent = path.dirname(current)
      if (parent === current) return resolved
      parts.unshift(path.basename(current))
      current = parent
      try {
        return path.join(fs.realpathSync(current), ...parts)
      } catch {}
    }
  }
}

function isWithinRoot(root, candidate) {
  const relative = path.relative(root, candidate)
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))
}

async function runTool(tool, rawArguments, requestId) {
  let input = rawArguments
  if (typeof input === "string") {
    try {
      input = JSON.parse(input)
    } catch {
      throw new Error("Tool arguments must be a JSON object.")
    }
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) input = {}
  const prompt = typeof input.prompt === "string" ? input.prompt : ""
  if (!prompt.trim()) throw new Error("prompt is required")
  if (prompt.length > MAX_PROMPT_CHARS) {
    return toolError(`prompt is too large (${prompt.length} characters; maximum ${MAX_PROMPT_CHARS}).`)
  }
  if (activeCount >= MAX_CHILDREN) {
    return toolError(`ATool delegation is already running ${MAX_CHILDREN} tasks; wait for one to finish.`)
  }
  const baseDepth = Number(process.env.ATOOL_DELEGATION_DEPTH) || 0
  const depth = Number.isFinite(baseDepth) && baseDepth >= 0 ? Math.floor(baseDepth) + 1 : 1
  if (depth > MAX_DEPTH) {
    return toolError(`Delegation depth limit reached (${MAX_DEPTH}); return your result instead of delegating again.`)
  }
  const rawRoots = process.env.ATOOL_MCP_ROOTS?.trim()
  const roots = (rawRoots || process.cwd())
    .split(path.delimiter)
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => canonicalPath(item))
  const requestedWorkdir = str(input.workdir)
  if (requestedWorkdir || rawRoots) {
    const candidate = canonicalPath(requestedWorkdir ? path.resolve(process.cwd(), requestedWorkdir) : process.cwd())
    if (!roots.some((root) => isWithinRoot(root, candidate))) {
      return toolError(
        `workdir must stay inside the allowed folders (${roots.join(", ")}); set ATOOL_MCP_ROOTS to allow more folders.`,
      )
    }
  }
  const timeoutSec = number(input.timeoutSec) >= 10 ? Math.min(1800, Math.round(number(input.timeoutSec))) : 600
  const script = path.join(TOOLS_DIR, tool.script)
  if (!fs.existsSync(script)) return toolError(`ATool delegation wrapper not found: ${script}`)
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "atool-mcp-"))
  const promptFile = path.join(tempDir, "prompt.txt")
  try {
    fs.writeFileSync(promptFile, prompt, { encoding: "utf8", mode: 0o600 })
    const args = [...tool.buildArgs(input), "--timeout", String(timeoutSec), "--depth", String(depth), "--prompt-file", promptFile]
    const result = await new Promise((resolve) => {
      let stdout = ""
      let stderr = ""
      let settled = false
      const child = spawn(process.execPath, [script, ...args], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          ATOOL_DELEGATION_DEPTH: String(depth),
          ...(process.env.ATOOL_MCP_CLIENT ? { ATOOL_MCP_CLIENT: process.env.ATOOL_MCP_CLIENT } : {}),
        },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        detached: process.platform !== "win32",
      })
      activeCount += 1
      active.set(requestId, child)
      const parentTimer = setTimeout(() => {
        killTree(child)
        finish(124, "", new Error(`timed out after ${timeoutSec}s`))
      }, (timeoutSec + 30) * 1000)
      parentTimer.unref?.()
      if (process.env.ATOOL_MCP_DEBUG === "1") {
        process.stderr.write(`atool-mcp: ${tool.name} depth=${depth} timeout=${timeoutSec}s\n`)
      }
      child.stdout.on("data", (chunk) => {
        stdout += chunk.toString("utf8")
        if (stdout.length > 4 * 1024 * 1024) stdout = stdout.slice(-1024 * 1024)
      })
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString("utf8")
        if (stderr.length > 256 * 1024) stderr = stderr.slice(-64 * 1024)
      })
      const finish = (code, signal, error) => {
        if (settled) return
        settled = true
        clearTimeout(parentTimer)
        activeCount = Math.max(0, activeCount - 1)
        active.delete(requestId)
        const output = stdout.trim()
        const errorText = stderr.trim()
        if (code === 0) {
          resolve({ content: [{ type: "text", text: output || "(no output)" }] })
        } else {
          const why = error?.message || (signal ? `terminated by ${signal}` : `exit code ${code}`)
          resolve(toolError(`${tool.title} delegation failed (${why})${errorText ? `:\n${errorText}` : output ? `:\n${output}` : ""}`))
        }
      }
      child.once("error", (error) => finish(1, "", error))
      child.once("close", (code, signal) => finish(code, signal))
    })
    return result
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true })
    } catch {}
  }
}

function write(message) {
  try {
    process.stdout.write(`${JSON.stringify(message)}\n`)
  } catch {}
}

async function handle(message) {
  if (!message || typeof message !== "object") return
  const { id, method, params } = message
  if (method === "notifications/cancelled") {
    const child = active.get(params?.requestId)
    if (child) killTree(child)
    return
  }
  if (id === undefined) return
  try {
    if (method === "initialize") {
      return write({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: String(params?.protocolVersion || "2025-06-18"),
          capabilities: { tools: {} },
          serverInfo: { name: "atool", version },
          instructions:
            "ATool delegation tools run a self-contained task in another coding harness (OpenCode, Claude Code, Antigravity or Codex) and return only its final answer. Each delegate runs in a fresh session with its own login, tools and configured permissions; workdir is confined to the allowed roots.",
        },
      })
    }
    if (method === "ping") return write({ jsonrpc: "2.0", id, result: {} })
    if (method === "tools/list") return write({ jsonrpc: "2.0", id, result: { tools: mcpTools() } })
    if (method === "resources/list") return write({ jsonrpc: "2.0", id, result: { resources: [] } })
    if (method === "prompts/list") return write({ jsonrpc: "2.0", id, result: { prompts: [] } })
    if (method === "logging/setLevel") return write({ jsonrpc: "2.0", id, result: {} })
    if (method === "tools/call") {
      const tool = TOOLS.find((item) => item.name === params?.name)
      if (!tool) {
        return write({ jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown tool: ${String(params?.name || "")}` } })
      }
      let result
      try {
        result = await runTool(tool, params?.arguments, id)
      } catch (error) {
        result = toolError(error instanceof Error ? error.message : String(error))
      }
      return write({ jsonrpc: "2.0", id, result })
    }
    return write({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${String(method || "")}` } })
  } catch (error) {
    return write({
      jsonrpc: "2.0",
      id,
      error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
    })
  }
}

function shutdown() {
  for (const child of active.values()) {
    try {
      killTree(child)
    } catch {}
  }
  active.clear()
}

let inputBuffer = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (chunk) => {
  inputBuffer += chunk
  if (inputBuffer.length > MAX_MESSAGE_CHARS) {
    inputBuffer = ""
    write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "MCP message is too large" } })
    return
  }
  let index
  while ((index = inputBuffer.indexOf("\n")) >= 0) {
    const line = inputBuffer.slice(0, index).trim()
    inputBuffer = inputBuffer.slice(index + 1)
    if (!line) continue
    let message
    try {
      message = JSON.parse(line)
    } catch {
      try {
        process.stderr.write("atool-mcp: ignoring invalid JSON input\n")
      } catch {}
      continue
    }
    if (Array.isArray(message)) {
      for (const item of message) void handle(item)
    } else {
      void handle(message)
    }
  }
})
process.stdin.on("end", () => {
  shutdown()
  process.exit(0)
})
process.stdin.on("error", () => {
  shutdown()
  process.exit(0)
})
process.on("SIGINT", () => {
  shutdown()
  process.exit(0)
})
process.on("SIGTERM", () => {
  shutdown()
  process.exit(0)
})
process.stdout.on("error", () => {
  shutdown()
  process.exit(0)
})
