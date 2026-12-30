// Background gateway daemon lifecycle (`--serve-background`, `--stop-background`, `--background-status`).

import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { isOurGatewayRunning, portIsFree } from "./antigravity.mjs"
import { DEFAULT_PORT } from "./constants.mjs"
import { gatewayBaseUrl, gatewayStateFile, homeDir, readGatewayState, writePrivateJson } from "./state.mjs"

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function gatewayLogFile() {
  const file = gatewayStateFile()
  return path.join(path.dirname(file), `${path.basename(file).replace(/\.json$/i, "")}.log`)
}

export function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === "EPERM"
  }
}

export function backgroundGatewayPid() {
  const saved = readGatewayState()
  const pid = Number(saved.backgroundPid)
  return Number.isInteger(pid) && pid > 0 ? pid : 0
}

export async function serveBackground({ gatewayScript, syncAntigravityCatalogIfNeeded }) {
  await syncAntigravityCatalogIfNeeded({ quiet: true })
  const saved = readGatewayState()
  const host =
    (typeof saved.host === "string" && saved.host.trim()) ||
    (typeof process.env.ATOOL_OPENCODE_GATEWAY_HOST === "string" && process.env.ATOOL_OPENCODE_GATEWAY_HOST.trim()) ||
    "127.0.0.1"
  const savedPort = Number(saved.port)
  const port = Number.isFinite(savedPort) && savedPort > 0 ? Math.round(savedPort) : DEFAULT_PORT
  const token =
    (typeof saved.token === "string" && saved.token.trim()) ||
    `atool-oc-${crypto.randomBytes(18).toString("base64url")}`
  if (!saved.token || saved.host !== host || Number(saved.port) !== port) {
    writePrivateJson(gatewayStateFile(), { ...saved, token, host, port, updatedAt: new Date().toISOString() })
  }
  if (await isOurGatewayRunning(port, host)) {
    const pid = backgroundGatewayPid()
    console.log(
      `ATool gateway is already running on ${gatewayBaseUrl(host, port)}${pid ? ` (background pid ${pid})` : ""}.`,
    )
    return 0
  }
  if (!(await portIsFree(port, host))) {
    throw new Error(
      `Port ${port} on ${host} is already in use by another program. Stop it or configure another port with --port.`,
    )
  }
  const log = gatewayLogFile()
  fs.mkdirSync(path.dirname(log), { recursive: true, mode: 0o700 })
  const logFd = fs.openSync(log, "a", 0o600)
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(log, 0o600)
    } catch {}
  }
  const child = spawn(
    process.execPath,
    [
      gatewayScript,
      "--provider",
      "all",
      "--include-antigravity",
      "--host",
      host,
      "--port",
      String(port),
    ],
    {
      cwd: homeDir(),
      env: { ...process.env, ATOOL_OPENCODE_GATEWAY_QUIET_START: "1" },
      detached: true,
      stdio: ["ignore", logFd, logFd],
      windowsHide: true,
    },
  )
  let exited
  child.on("exit", (code, signal) => {
    exited = { code, signal }
  })
  child.on("error", (error) => {
    exited = { error }
  })
  child.unref()
  try {
    fs.closeSync(logFd)
  } catch {}
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (await isOurGatewayRunning(port, host)) {
      writePrivateJson(gatewayStateFile(), {
        ...readGatewayState(),
        backgroundPid: child.pid,
        backgroundLog: log,
        backgroundStartedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })
      console.log(`ATool gateway running in the background on ${gatewayBaseUrl(host, port)}/v1 (pid ${child.pid}).`)
      console.log(`  Log: ${log}`)
      console.log("  Stop with: atool gateway stop")
      return 0
    }
    if (exited) break
    await sleep(150)
  }
  try {
    if (processAlive(child.pid)) process.kill(child.pid)
  } catch {}
  let tail = ""
  try {
    tail = fs.readFileSync(log, "utf8").split(/\r?\n/).filter(Boolean).slice(-8).join("\n")
  } catch {}
  throw new Error(
    `The gateway did not start in the background${exited?.code !== undefined ? ` (exit ${exited.code})` : ""}.${tail ? `\n${tail}` : ""}`,
  )
}

export async function stopBackground() {
  const saved = readGatewayState()
  const host =
    (typeof saved.host === "string" && saved.host.trim()) ||
    (typeof process.env.ATOOL_OPENCODE_GATEWAY_HOST === "string" && process.env.ATOOL_OPENCODE_GATEWAY_HOST.trim()) ||
    "127.0.0.1"
  const savedPort = Number(saved.port)
  const port = Number.isFinite(savedPort) && savedPort > 0 ? Math.round(savedPort) : DEFAULT_PORT
  const pid = backgroundGatewayPid()
  const running = await isOurGatewayRunning(port, host)
  if (!pid || !processAlive(pid)) {
    if (saved.backgroundPid) {
      const nextState = { ...readGatewayState() }
      delete nextState.backgroundPid
      delete nextState.backgroundLog
      delete nextState.backgroundStartedAt
      nextState.updatedAt = new Date().toISOString()
      writePrivateJson(gatewayStateFile(), nextState)
    }
    if (running) {
      console.log(
        `ATool gateway is running on ${gatewayBaseUrl(host, port)} but was not started with --serve-background. Stop that process manually.`,
      )
      return 1
    }
    console.log("ATool gateway is not running.")
    return 0
  }
  try {
    process.kill(pid)
  } catch {}
  const deadline = Date.now() + 5000
  while (Date.now() < deadline && processAlive(pid)) await sleep(150)
  if (processAlive(pid)) {
    try {
      process.kill(pid, "SIGKILL")
    } catch {}
    await sleep(200)
  }
  const stopped = !processAlive(pid)
  const nextState = { ...readGatewayState() }
  if (stopped) {
    delete nextState.backgroundPid
    delete nextState.backgroundLog
    delete nextState.backgroundStartedAt
    nextState.updatedAt = new Date().toISOString()
    writePrivateJson(gatewayStateFile(), nextState)
  }
  console.log(stopped ? `ATool gateway stopped (pid ${pid}).` : `Could not stop the background gateway (pid ${pid}).`)
  return stopped ? 0 : 1
}

export async function backgroundGatewayStatus() {
  const saved = readGatewayState()
  const host =
    (typeof saved.host === "string" && saved.host.trim()) ||
    (typeof process.env.ATOOL_OPENCODE_GATEWAY_HOST === "string" && process.env.ATOOL_OPENCODE_GATEWAY_HOST.trim()) ||
    "127.0.0.1"
  const savedPort = Number(saved.port)
  const port = Number.isFinite(savedPort) && savedPort > 0 ? Math.round(savedPort) : DEFAULT_PORT
  const running = await isOurGatewayRunning(port, host)
  const pid = backgroundGatewayPid()
  if (!running) {
    console.log("ATool gateway is not running. Start it with: atool gateway start")
    return 1
  }
  console.log(
    `ATool gateway is running on ${gatewayBaseUrl(host, port)}${pid ? ` (background pid ${pid})` : ""}.`,
  )
  if (Array.isArray(saved.providers) && saved.providers.length > 0) {
    console.log(`  Providers from last start: ${saved.providers.join(", ")}`)
  }
  if (pid && saved.backgroundLog) console.log(`  Log: ${saved.backgroundLog}`)
  return 0
}
