#!/usr/bin/env node
// Launch the OpenAI Codex CLI with ATool's Codex profile (`atool-opencode`)
// while resolving the Codex binary from env/path/Store install. Any arguments
// are forwarded to Codex, e.g.:
//   node codex-atool.mjs
//   node codex-atool.mjs exec --json "Responde exactamente: OK"
//   node codex-atool.mjs -m opencode-go/deepseek-v4.1-flash

import { resolveCodexBinary } from "./codex-runtime.mjs"
import { spawnPortable } from "./windows-shim.mjs"

const args = process.argv.slice(2)
const hasProfile = args.some(
  (arg) => arg === "-p" || arg === "--profile" || arg.startsWith("--profile="),
)
const profile = process.env.ATOOL_CODEX_PROFILE?.trim() || "atool-opencode"
const forwarded = hasProfile ? args : ["-p", profile, ...args]
const binary = resolveCodexBinary(process.env)
const child = spawnPortable(binary, forwarded, { stdio: "inherit", env: process.env, windowsHide: false })

child.on("error", (error) => {
  process.stderr.write(`codex-atool: could not start Codex (${binary}): ${error.message}\n`)
  process.exitCode = 1
})
child.on("close", (code) => {
  process.exitCode = code ?? 1
})
