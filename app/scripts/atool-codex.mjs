#!/usr/bin/env node
// Launch Codex with its own official models plus every ATool model.
//
// The official Codex app-server runs unchanged and serves its normal native
// models. This private Codex session bridge only adds ATool's models to
// model/list: OpenCode (including free models and Claude Agent) runs through
// the official `opencode acp`, and Antigravity runs through the official
// `agy acp`. No config.toml or model catalog of Codex is modified.

import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { createTurnStore, runCodex } from "./codex-launch.mjs"
import { createPrivateSocket, relaunchWithBun } from "./claude-launch.mjs"
import { codexHomeDir } from "./codex-runtime.mjs"
import { ANTIGRAVITY_PROVIDER_ID, discoverAntigravityModels, disposeAntigravityAcpRuntime, hasAgyBinary, runAntigravityTurn } from "./antigravity-harness.mjs"
import { withOpenCode } from "./antigravity-use.mjs"
import { disposeOpenCodeAcpRuntime, listOpenCodeModels, runOpenCodeTurn } from "./opencode-acp.mjs"
import { homeDir, readJson, writeJson } from "./conversations/common.mjs"

const SCRIPT = fileURLToPath(import.meta.url)
const FIRST_LIST_MS = 15_000

function configDir(env = process.env) {
  return env.OPENCODE_CONFIG_DIR?.trim()
    ? path.resolve(env.OPENCODE_CONFIG_DIR.trim())
    : env.ATOOL_CONFIG_DIR?.trim()
      ? path.resolve(env.ATOOL_CONFIG_DIR.trim())
      : path.join(homeDir(env), ".config", "opencode")
}

export function codexCliStateFile(env = process.env) {
  return env.ATOOL_CODEX_CLI_STATE?.trim()
    ? path.resolve(env.ATOOL_CODEX_CLI_STATE.trim())
    : path.join(configDir(env), "atool-codex-cli.json")
}

function antigravityModels() {
  try {
    if (!hasAgyBinary()) return []
    return discoverAntigravityModels().map((model) => ({
      ...model,
      id: `${ANTIGRAVITY_PROVIDER_ID}/${model.id}`,
      upstreamId: model.id,
      runner: "Antigravity",
    }))
  } catch {
    return []
  }
}

function gatewayStateFile(env = process.env) {
  return env.ATOOL_OPENCODE_GATEWAY_STATE?.trim()
    ? path.resolve(env.ATOOL_OPENCODE_GATEWAY_STATE.trim())
    : path.join(configDir(env), "atool-opencode-gateway.json")
}

/** Respects ATool's visible-model choice for Codex (`atool models --app codex --select ...`). */
function chosenModels(models, env = process.env) {
  const chosen = readJson(gatewayStateFile(env), {})?.visibleModels?.codex
  if (!Array.isArray(chosen)) return models
  return models.filter((model) => chosen.includes(model.id) || chosen.includes(`${model.id.split("/")[0]}/*`))
}

/** All ATool models for the Codex CLI bridge: OpenCode/Claude Agent + Antigravity. */
export function atoolCodexModels(openCodeModels = [], antigravity = antigravityModels(), env = process.env) {
  return [...antigravity, ...chosenModels(openCodeModels, env)]
}

async function loadOpenCodeModels(saved) {
  const cached = Array.isArray(saved?.models) ? saved.models : []
  let timer
  try {
    return await Promise.race([
      withOpenCode(listOpenCodeModels),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`OpenCode model list timed out after ${FIRST_LIST_MS}ms`)), FIRST_LIST_MS)
      }),
    ])
  } catch (error) {
    if (cached.length === 0) {
      console.error(`[!] OpenCode models are not available: ${error instanceof Error ? error.message : String(error)}`)
    }
    return cached
  } finally {
    clearTimeout(timer)
  }
}

export async function launchAtoolCodex(args = [], env = process.env) {
  let cliArgs = Array.isArray(args) ? [...args] : []
  if (cliArgs[0] === "--") cliArgs = cliArgs.slice(1)
  const stateFile = codexCliStateFile(env)
  const saved = readJson(stateFile, {}) || {}
  const agy = antigravityModels()
  const openCode = await loadOpenCodeModels(saved)
  if (openCode.length > 0) {
    try {
      writeJson(stateFile, { ...(readJson(stateFile, {}) || {}), models: openCode })
    } catch {}
  }
  const models = atoolCodexModels(openCode, agy, env)
  if (models.length === 0) {
    console.error("[!] ATool models are not available; Codex will show only its own native models.")
  }
  const { dir, socket } = createPrivateSocket()
  try {
    return await runCodex({
      socket,
      env,
      overrides: { args: [], env: {} },
      args: cliArgs,
      models,
      nativeFirst: true,
      // ATool models never become plain Codex's saved default in config.toml.
      ownDefaults: false,
      preferred: saved.preferred && typeof saved.preferred === "object" ? saved.preferred : {},
      onChosen: (preferred) => {
        try {
          writeJson(stateFile, { ...(readJson(stateFile, {}) || {}), preferred })
        } catch {}
      },
      configFile: path.join(codexHomeDir(env), "config.toml"),
      // Shared with the Codex app so either side can continue the same session.
      store: createTurnStore(path.join(configDir(env), "atool-codex-turns")),
      runTurn: (turn) => (turn.entry.runner === "OpenCode" ? runOpenCodeTurn(turn) : runAntigravityTurn(turn)),
    })
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {}
    disposeAntigravityAcpRuntime()
    disposeOpenCodeAcpRuntime()
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href
if (isMain) {
  const args = process.argv.slice(2)
  try {
    if (!process.versions.bun) {
      const code = await relaunchWithBun(SCRIPT, args)
      process.exitCode = code
    } else {
      delete process.env.BUN_BE_BUN
      const code = await launchAtoolCodex(args)
      process.exitCode = code
    }
  } catch (error) {
    console.error(`[X] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
