import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"

const BRIDGE_FILE = path.join(os.homedir(), ".config", "opencode", `antigravity-permission-bridge-${process.pid}.json`)
const MAX_BODY = 1024 * 1024

export interface PermissionBridgeHandle {
  readonly port: number
  readonly file: string
  close(): Promise<void>
}

interface PermissionOption {
  readonly optionId: string
  readonly kind?: string
}

function pickOutcome(options: readonly PermissionOption[], allow: boolean) {
  const allowOption =
    options.find((option) => option.kind === "allow_once") ??
    options.find((option) => option.kind === "allow_always") ??
    options.find((option) => /allow|approve|proceed/i.test(`${option.optionId} ${option.kind ?? ""}`))
  const denyOption =
    options.find((option) => option.kind === "reject_once") ??
    options.find((option) => option.kind === "reject_always") ??
    options.find((option) => /deny|reject|cancel/i.test(`${option.optionId} ${option.kind ?? ""}`))
  const chosen = allow ? allowOption : denyOption
  if (!chosen) return { outcome: "cancelled" as const }
  return { outcome: "selected" as const, optionId: chosen.optionId }
}

function actionForKind(kind: string): string {
  if (kind === "edit" || kind === "delete" || kind === "move") return "edit"
  if (kind === "execute") return "bash"
  if (kind === "read") return "read"
  if (kind === "search") return "grep"
  if (kind === "fetch") return "webfetch"
  return "antigravity"
}

function readBody(request: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    request.on("data", (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(new Error("payload too large"))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    request.on("error", reject)
  })
}

function cleanupStaleBridgeFiles(dir: string): void {
  try {
    for (const name of fs.readdirSync(dir)) {
      const match = /^antigravity-permission-bridge-(\d+)\.json$/.exec(name)
      if (!match) continue
      const pid = Number(match[1])
      if (!pid || pid === process.pid) continue
      let alive = false
      try {
        process.kill(pid, 0)
        alive = true
      } catch (error: any) {
        if (error?.code === "EPERM") alive = true
      }
      if (!alive) fs.rmSync(path.join(dir, name), { force: true })
    }
  } catch {}
}

/**
 * Minimal loopback server that lets the provider's native package ask OpenCode
 * for permissions using `ctx.permission.assert`.
 */
export function startPermissionBridge(ctx: any): Promise<PermissionBridgeHandle> {
  const token = crypto.randomBytes(24).toString("hex")

  const server = http.createServer(async (request, response) => {
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" })
      response.end(JSON.stringify(body))
    }
    if (request.method !== "POST" || request.url !== "/permission") {
      send(404, { error: "not found" })
      return
    }
    if (request.headers.authorization !== `Bearer ${token}`) {
      send(401, { error: "unauthorized" })
      return
    }
    try {
      const raw = await readBody(request)
      const body = JSON.parse(raw) as any
      const sessionID = typeof body?.sessionID === "string" ? body.sessionID : ""
      const agent = typeof body?.agent === "string" && body.agent ? body.agent : "build"
      const toolCall = body?.toolCall ?? {}
      const options: PermissionOption[] = Array.isArray(body?.options) ? body.options : []
      if (!sessionID) {
        send(200, { outcome: { outcome: "cancelled" } })
        return
      }
      const kind = String(toolCall.kind ?? "").toLowerCase()
      const toolName = String(toolCall.name ?? toolCall.kind ?? "tool")
      if (kind === "think") {
        send(200, { outcome: pickOutcome(options, true) })
        return
      }
      const title = String(toolCall.title ?? toolName)
      const resources: string[] = []
      if (Array.isArray(toolCall.locations)) {
        for (const location of toolCall.locations) {
          if (location?.path) resources.push(String(location.path))
        }
      }
      if (resources.length === 0) resources.push(title)

      let allow = false
      try {
        await ctx.permission.assert({
          sessionID,
          agent,
          action: actionForKind(kind),
          resources,
          metadata: { tool: toolName, title, kind, rawInput: toolCall.rawInput },
        })
        allow = true
      } catch {
        allow = false
      }
      send(200, { outcome: pickOutcome(options, allow) })
    } catch (error) {
      send(400, { error: error instanceof Error ? error.message : String(error) })
    }
  })

  return new Promise<PermissionBridgeHandle>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (!address || typeof address !== "object") {
        reject(new Error("Could not obtain the permission bridge port"))
        return
      }
      const port = address.port
      try {
        fs.mkdirSync(path.dirname(BRIDGE_FILE), { recursive: true, mode: 0o700 })
        cleanupStaleBridgeFiles(path.dirname(BRIDGE_FILE))
        fs.rmSync(BRIDGE_FILE, { force: true })
        fs.writeFileSync(
          BRIDGE_FILE,
          JSON.stringify({ port, token, pid: process.pid, updatedAt: Date.now() }),
          { encoding: "utf8", mode: 0o600 },
        )
        if (process.platform !== "win32") {
          try {
            fs.chmodSync(BRIDGE_FILE, 0o600)
          } catch {}
        }
      } catch (error) {
        server.close()
        reject(error)
        return
      }
      resolve({
        port,
        file: BRIDGE_FILE,
        close: () =>
          new Promise<void>((done) => {
            try {
              const current = JSON.parse(fs.readFileSync(BRIDGE_FILE, "utf8"))
              if (current?.token === token) fs.rmSync(BRIDGE_FILE, { force: true })
            } catch {}
            server.close(() => done())
            server.closeAllConnections?.()
          }),
      })
    })
  })
}
