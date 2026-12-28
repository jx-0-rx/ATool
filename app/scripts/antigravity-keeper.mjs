// Runs ATool's all-provider gateway exactly while Antigravity is open.
//
// Antigravity can only reach other providers through an HTTP address, so models that
// are not on OpenCode's own servers need a local one. Nobody should have to start it
// by hand: the ATool plugin registers this as an MCP server without tools, which
// Antigravity (app, IDE and CLI) starts when it opens and closes when it quits.
// It opens nothing unless the user chose "All providers" in the ATool panel.

import readline from "node:readline"

/** The smallest valid MCP server: it offers nothing, so it adds nothing to the prompt. */
export function serveEmptyMcp({ name, version, input = process.stdin, output = process.stdout, onClose }) {
  const reply = (id, payload) => output.write(`${JSON.stringify({ jsonrpc: "2.0", id, ...payload })}\n`)
  const lines = readline.createInterface({ input })
  lines.on("line", (line) => {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (message?.id === undefined || typeof message.method !== "string") return
    if (message.method === "initialize") {
      return reply(message.id, {
        result: {
          protocolVersion: String(message.params?.protocolVersion || "2025-06-18"),
          capabilities: { tools: {} },
          serverInfo: { name, version },
        },
      })
    }
    if (message.method === "ping") return reply(message.id, { result: {} })
    if (message.method === "tools/list") return reply(message.id, { result: { tools: [] } })
    reply(message.id, { error: { code: -32601, message: `Method not found: ${message.method}` } })
  })
  lines.on("close", onClose)
  output.on("error", onClose)
}

/**
 * Follows `wanted()` until `signal` aborts. Several copies can run at once (the app and
 * a terminal): one gets the port and the others take over when it closes.
 */
export async function keepServer({ wanted, start, signal, log = () => {}, everyMs = 2000 }) {
  let running
  let current = ""
  let lastProblem = ""
  while (!signal.aborted) {
    let target
    let known = true
    try {
      target = wanted()
    } catch {
      known = false // Another program is writing the file; look again next time.
    }
    if (known) {
      const key = target ? JSON.stringify(target) : ""
      if (running && key !== current) {
        await running.close()
        running = undefined
      }
      if (target && !running) {
        try {
          running = await start(target)
          current = key
          lastProblem = ""
        } catch (error) {
          const problem = error?.code === "EADDRINUSE" ? "" : String(error?.message || error)
          if (problem && problem !== lastProblem) log(problem)
          lastProblem = problem
        }
      }
    }
    await new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        signal.removeEventListener("abort", done)
        resolve()
      }
      const timer = setTimeout(done, everyMs)
      signal.addEventListener("abort", done)
    })
  }
  await running?.close()
}
