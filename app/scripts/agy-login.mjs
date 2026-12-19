#!/usr/bin/env node
// Sign in with Google using Antigravity CLI's own OAuth (`agy login`).
// OpenCode runs this script from the "command" integration method:
// - if `agy` already has a session, it exits immediately;
// - otherwise, it launches `agy login` (opens the browser) and waits for it to finish.
// At the end it writes a marker credential to stdout (OpenCode stores it as a connection).
import { spawnSync } from "node:child_process"

const agy = process.argv[2] || process.env.AGY_BIN || "agy"
const marker = "antigravity-google-oauth"

function run(command, args, options) {
  return spawnSync(command, args, {
    stdio: ["ignore", "pipe", "inherit"],
    encoding: "utf8",
    windowsHide: true,
    ...options,
  })
}

let status
try {
  status = run(agy, ["login", "--status"], { windowsHide: true })
} catch (error) {
  process.stderr.write(`Could not run "${agy}": ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
}

if (status.status === 0) {
  process.stdout.write(`${marker}\n`)
  process.exit(0)
}

process.stderr.write("Opening Google sign-in for Antigravity...\n")

let login
try {
  // login stdout is not printed to avoid contaminating the marker credential.
  login = spawnSync(agy, ["login"], {
    stdio: ["ignore", "pipe", "inherit"],
    encoding: "utf8",
    windowsHide: false,
  })
} catch (error) {
  process.stderr.write(`Could not launch "agy login": ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
}

if (login.status !== 0) {
  process.stderr.write("Google sign-in with Antigravity was not completed.\n")
  process.exit(login.status ?? 1)
}

process.stdout.write(`${marker}\n`)
process.exit(0)
