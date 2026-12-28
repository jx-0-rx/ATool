#!/usr/bin/env node
// ATool bootstrap: downloads the latest GitHub release with Node.js only
// (no PowerShell, curl, tar.exe or unzip), verifies its checksum, extracts it
// and runs install.mjs. Published as docs/atool-bootstrap.mjs (bundled).

import { installRelease } from "./atool-update.mjs"

const help = `ATool bootstrap

Downloads, verifies and installs the latest ATool release, then leaves the
"atool" command ready to use in your user terminal.

Usage:
  node atool-bootstrap.mjs [options]

Options are forwarded to the ATool installer:
  --config-dir PATH     OpenCode config directory
  --transport MODE      acp (default) or direct
  --native-only         Skip optional Antigravity/Claude Code/Codex bridge plugins
  --no-connect          Do not connect Codex app/CLI, Hermes Agent, OpenClaw or Pi automatically
  --with-codex-app      Kept for compatibility: the Codex app is connected by default on Windows
  --no-reload           Do not run "opencode reload"
  --no-cli-link         Do not create the "atool" command shortcut
  --help, -h            Show this help

Environment:
  ATOOL_RELEASE_API_URL   Custom release feed (HTTPS; loopback HTTP allowed)
  GITHUB_TOKEN / GH_TOKEN Optional token to raise GitHub API rate limits
`

async function main(argv = process.argv.slice(2)) {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(help)
    return 0
  }
  const forwarded = []
  let configDir
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === "--config-dir") {
      configDir = argv[index + 1]
      if (!configDir || configDir.startsWith("--")) throw new Error("--config-dir requires a path")
      index += 1
    } else if (arg.startsWith("--config-dir=")) {
      configDir = arg.slice("--config-dir=".length)
    } else {
      forwarded.push(arg)
    }
  }
  const result = await installRelease({
    env: process.env,
    configDir,
    force: true,
    installArgs: forwarded,
    log: (line) => console.log(line),
  })
  console.log(`ATool v${result.version} installed.`)
  console.log('Run "atool status" in a new terminal to see all detected apps and connections.')
  return 0
}

main().then(
  (code) => {
    if (code) process.exitCode = code
  },
  (error) => {
    console.error(`[X] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  },
)
