#!/usr/bin/env node
// ATool reverse gateway: exposes OpenCode Go/Console models through an
// OpenAI Chat Completions-compatible local endpoint that Antigravity CLI/App
// can consume in gateway mode (AGY_LLM_GATEWAY_* or ~/.gemini/config/config.json).
//
// Credentials are read from the local OpenCode service descriptor
// (~/.local/state/opencode/service.json) unless overridden by environment:
//   ATOOL_OPENCODE_GATEWAY_API_KEY / OPENCODE_GO_API_KEY / OPENCODE_API_KEY
//   ATOOL_OPENCODE_GATEWAY_BASE_URL / OPENCODE_GO_BASE_URL / OPENCODE_BASE_URL
//   ATOOL_OPENCODE_GATEWAY_ORG_ID / OPENCODE_ORG_ID
//   ATOOL_OPENCODE_GATEWAY_PROVIDER=opencode-go|opencode
//   ATOOL_OPENCODE_GATEWAY_MODELS=model1,model2 (optional allowlist/filter)
// Tokens are never logged or returned.

import http from "node:http"
import { spawn, spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Readable } from "node:stream"
import { fileURLToPath } from "node:url"
import {
  answerStatus,
  atoolSignature,
  buildNativeAnthropicRequest,
  buildUpstreamRequest,
  listenOnSafePort,
  readChatStream,
  reasoningFieldFor,
  relayRawResponse,
  relayUpstreamResponse,
} from "./opencode-gateway-adapters.mjs"
import {
  attachmentAsText,
  attachmentText,
  chatContent,
  drained,
  readParts,
  textOf,
  toolCallKey,
  TOOL_ATTACHMENTS_TEXT,
} from "./content-parts.mjs"
import { discoverCodexModels, readBundledCodexCatalog } from "./codex-runtime.mjs"
import { spawnPortable } from "./windows-shim.mjs"
import { keepServer, serveEmptyMcp } from "./antigravity-keeper.mjs"
import { resolveOpenCodeBinary } from "./atool-apps.mjs"
import {
  claudeSessionEnv,
  createPrivateSocket,
  createShortcuts,
  keepClaudeDefaultModel,
  listenOnSocket,
  needsBunRuntime,
  relaunchWithBun,
  removeShortcuts,
  runClaude,
} from "./claude-launch.mjs"
import { createTurnStore, profileOverrides, runCodex } from "./codex-launch.mjs"
import { closeAllCodexHarnessSessions, handleCodexHarnessChat } from "./codex-harness.mjs"
import { handleOpenCodeHarnessChat } from "./opencode-harness.mjs"
import {
  ANTIGRAVITY_PROVIDER_ID,
  hasAgyBinary,
  discoverAntigravityModels,
  disposeAntigravityAcpRuntime,
  handleAntigravityAcpChat,
  resolveAntigravityAcpMode,
  runAntigravityTurn,
} from "./antigravity-harness.mjs"
import {
  CHATGPT_PROVIDER_ID,
  CHATGPT_USAGE_URL,
  chatGptStatus,
  discoverChatGptModels,
  handleChatGptChat,
  signInWithChatGpt,
  signOutOfChatGpt,
} from "./chatgpt-plan.mjs"
import {
  AGENT_APP_IDS,
  configureHermes,
  configureOpenClaw,
  configurePi,
  connectorModels,
  removeHermes,
  removeHermesDelegation,
  removeOpenClaw,
  removeOpenClawDelegation,
  removePi,
  removePiDelegation,
} from "./agent-connectors.mjs"

const SERVICE_NAME = "atool-opencode-gateway"
const DEFAULT_PROVIDER = "opencode-go"
const CODEX_PROVIDER_ID = "codex"
const ALL_PROVIDERS = "all"
const DEFAULT_PORT = 8788
const MAX_BODY_BYTES = 64 * 1024 * 1024
const MAX_ANTIGRAVITY_MODELS = 32
const PREFERRED_DEFAULT_MODEL = "opencode-go/deepseek-v4.1-flash"
const DIRECT_HEADER_ENV = "AGY_LLM_GATEWAY_HEADERS"
const DIRECT_SESSION_HEADER = "x-opencode-session"
const CLAUDE_DIRECT_ENV_KEYS = [
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_CUSTOM_HEADERS",
  "ANTHROPIC_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_SMALL_FAST_MODEL",
  "CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY",
]
const PROVIDER_DEFAULTS = {
  "opencode-go": { label: "OpenCode Go", baseURL: "https://opencode.ai/inference/go/openai/v1" },
  opencode: { label: "OpenCode API", baseURL: "https://opencode.ai/inference/openai/v1" },
}
const GENERIC_PROVIDER_DEFAULTS = {
  lmstudio: { label: "LM Studio", baseURL: "http://127.0.0.1:1234/v1" },
  ollama: { label: "Ollama", baseURL: "http://127.0.0.1:11434/v1" },
  vllm: { label: "vLLM", baseURL: "http://127.0.0.1:8000/v1" },
  anthropic: { label: "Anthropic", baseURL: "https://api.anthropic.com" },
  google: { label: "Google Gemini", baseURL: "https://generativelanguage.googleapis.com/v1beta" },
  openrouter: { label: "OpenRouter", baseURL: "https://openrouter.ai/api/v1" },
  openai: { label: "OpenAI", baseURL: "https://api.openai.com/v1" },
  groq: { label: "Groq", baseURL: "https://api.groq.com/openai/v1" },
  xai: { label: "xAI", baseURL: "https://api.x.ai/v1" },
  deepseek: { label: "DeepSeek", baseURL: "https://api.deepseek.com/v1" },
  mistral: { label: "Mistral", baseURL: "https://api.mistral.ai/v1" },
  moonshot: { label: "Moonshot", baseURL: "https://api.moonshot.ai/v1" },
  minimax: { label: "MiniMax", baseURL: "https://api.minimax.io/v1" },
  together: { label: "Together AI", baseURL: "https://api.together.xyz/v1" },
  fireworks: { label: "Fireworks", baseURL: "https://api.fireworks.ai/inference/v1" },
  cerebras: { label: "Cerebras", baseURL: "https://api.cerebras.ai/v1" },
  baseten: { label: "Baseten", baseURL: "https://inference.baseten.co/v1" },
  deepinfra: { label: "DeepInfra", baseURL: "https://api.deepinfra.com/v1/openai" },
  venice: { label: "Venice AI", baseURL: "https://api.venice.ai/api/v1" },
  alibaba: { label: "Alibaba", baseURL: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1" },
}
const KNOWN_PROVIDER_ENV = {
  opencode: ["OPENCODE_API_KEY"],
  "opencode-go": ["OPENCODE_GO_API_KEY", "OPENCODE_API_KEY"],
  anthropic: ["ANTHROPIC_API_KEY"],
  openai: ["OPENAI_API_KEY"],
  google: ["GEMINI_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY", "GOOGLE_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  groq: ["GROQ_API_KEY"],
  xai: ["XAI_API_KEY"],
  deepseek: ["DEEPSEEK_API_KEY"],
  mistral: ["MISTRAL_API_KEY"],
  moonshot: ["MOONSHOT_API_KEY"],
  minimax: ["MINIMAX_API_KEY"],
  together: ["TOGETHER_API_KEY"],
  fireworks: ["FIREWORKS_API_KEY"],
  cerebras: ["CEREBRAS_API_KEY"],
  baseten: ["BASETEN_API_KEY"],
  deepinfra: ["DEEPINFRA_API_KEY"],
  venice: ["VENICE_API_KEY"],
  alibaba: ["ALIBABA_API_KEY", "DASHSCOPE_API_KEY"],
  ollama: ["OLLAMA_API_KEY"],
  lmstudio: ["LMSTUDIO_API_KEY"],
  vllm: ["VLLM_API_KEY"],
  azure: ["AZURE_OPENAI_API_KEY", "AZURE_API_KEY"],
}

function usage() {
  return [
    "Usage:",
    "  node opencode-gateway.mjs --configure-antigravity [options]",
    "  node opencode-gateway.mjs [options]",
    "  node opencode-gateway.mjs --launch-agy [-- agy args...]",
    "  node opencode-gateway.mjs --list-models",
    "  node opencode-gateway.mjs --remove-antigravity-config",
    "",
    "Exposes OpenCode models as an OpenAI-compatible gateway so Antigravity",
    "CLI/App can use them in gateway mode. The default provider is OpenCode Go;",
    "use --provider all to aggregate every compatible OpenCode provider.",
    "",
    "Options:",
    "  --provider ID          opencode-go (default), opencode (Console/API), all, codex",
    "                         (native Codex/ChatGPT models), chatgpt, antigravity (official",
    "                         ACP via `agy acp` for Claude Code/Codex) or any provider ID",
    "  --include-antigravity  Include Antigravity ACP models in --provider all for Claude Code",
    "                         and Codex (official `agy acp`; never listed inside agy)",
    "  --antigravity-acp-mode MODE   ACP permission mode: accept-edits (default), plan or auto",
    "  --providers LIST       Comma-separated provider IDs to include with --provider all",
    "  --exclude-providers LIST  Comma-separated provider IDs to exclude",
    "  --port PORT            Local port (default 8788, or saved state)",
    "  --host HOST            Bind address (default 127.0.0.1)",
    "  --token TOKEN          Local gateway bearer token (default: stored/random)",
    "  --models LIST          Comma-separated model filters (gateway IDs, upstream IDs or provider/* globs)",
    "  --max-models N         Limit exposed models (default: all; Antigravity itself accepts 32)",
    "  --connect-antigravity  Show every connected OpenCode provider in Antigravity (choose up to 32 with",
    "                         --models LIST). ATool's plugin starts and stops the gateway with Antigravity",
    "  --configure-antigravity  Write <home>/.gemini/config/config.json gateway+models and serve",
    "  --configure-only       Write Antigravity config/state and exit (do not serve)",
    "  --force-config         Replace a different existing Antigravity gateway config",
    "  --remove-antigravity-config  Remove ATool's local gateway+models keys and exit",
    "  --launch-agy           Start an ephemeral server and launch agy with gateway env",
    "  --list-models          Print configured/upstream models and exit",
    "  --providers-status     Show each configured provider with enabled/disabled/skipped status",
    "  --enable-provider IDS  Enable provider ID(s) for --provider all and refresh Antigravity config",
    "  --disable-provider IDS Disable provider ID(s) for --provider all and refresh Antigravity config",
    "  --visible-models       Show which models each app lists (add --json for JSON)",
    "  --app NAME --select LIST  Choose what antigravity, claude or codex lists: model IDs,",
    "                         provider/* or all (Antigravity accepts up to 32 models)",
    "  --doctor               Run direct Native Mode diagnostics (add --json for JSON)",
    "  --json                 JSON output for --doctor",
    "  --help, -h             Show this help",
    "",
    "Provider toggles are saved in gateway state and applied to --provider all; an explicit",
    "single --provider ID bypasses them. Toggling rewrites Antigravity config when active and",
    "hot-reloads the running gateway catalog; restart Antigravity to refresh its picker.",
    "",
    "Direct Native Mode (no ATool localhost, plugin, skill or MCP needed for model access):",
    "  --direct-antigravity   Point Antigravity gateway mode at the remote OpenCode endpoint direct",
    "                         (add --models LIST to choose up to 32; saved per provider, 'all' resets)",
    "                         Add --launch-agy to use them only in a new agy session: no config change,",
    "                         no Antigravity restart, no local server (--new-window opens it on Windows)",
    "  --direct-models        List what --direct-antigravity can offer per provider (add --json)",
    "  --launch-claude [-- claude args]  Open Claude Code with Antigravity, OpenCode and Codex models",
    "                         through a private socket: no localhost, no open port, no settings change",
    "  --launch-codex [-- codex args]  Open Codex with Antigravity and every OpenCode provider. Codex needs an",
    "                         HTTP address, so this session uses a random local port with a random key.",
    "                         Add --provider opencode-go or opencode to connect without any port.",
    "  --reload-antigravity   Load a new model setup in the open Antigravity app, without closing it (Windows)",
    "  --restart-antigravity  Close and reopen the Antigravity app so it loads a new setup (Windows)",
    "  --direct-codex         Connect plain Codex CLI to OpenCode directly over HTTPS (no localhost):",
    "                         writes the atool-opencode profile and makes it Codex's default config;",
    "                         undo with --remove-codex (restores the previous Codex config and profile)",
    "  --shortcuts            Add 'Claude Code + ATool' and 'Codex + ATool' to the Windows Start menu",
    "  --remove-shortcuts     Remove them",
    "  --direct-claude        Configure Claude Code settings env to use OpenCode Anthropic endpoint",
    "  --gateway-claude       Configure Claude Code to use the local all-provider gateway (+ modelPicker)",
    "  --direct-model ID      Default model for --direct-claude/--gateway-claude",
    "  --remove-direct-claude Remove ATool's Claude Code direct/gateway settings env and modelPicker",
    "  --configure-codex      Connect plain Codex CLI to this gateway (atool-opencode profile + default config;",
    "                         add --include-antigravity to list Antigravity models too)",
    "  --codex-model ID       Default model for --configure-codex (default: a model that can use Codex's tools)",
    "  --remove-codex         Remove ATool's Codex profile and restore the previous Codex profile and config",
    "  --configure-opencode-codex  Add OpenCode provider 'codex' pointing at the gateway's Codex models",
    "  --remove-opencode-codex     Remove ATool's OpenCode 'codex' provider and restore any previous one",
    "",
    "Agent apps (Hermes Agent, OpenClaw, Pi) using every gateway model over OpenAI Chat Completions:",
    "  --configure-hermes     Add providers.atool and ATool as Hermes' default provider/model",
    "  --remove-hermes        Remove ATool from Hermes and restore the previous provider/model",
    "  --configure-openclaw   Add models.providers.atool and set OpenClaw's default model to it",
    "  --remove-openclaw      Remove ATool from OpenClaw and restore the previous default model",
    "  --configure-pi         Add providers.atool to models.json and ATool as Pi's default provider/model",
    "  --remove-pi            Remove ATool from Pi and restore the previous defaults",
    "  --direct-hermes        Hermes uses OpenCode Go/Console directly over HTTPS (no localhost/server)",
    "  --direct-openclaw      OpenClaw uses OpenCode Go/Console directly over HTTPS (no localhost/server)",
    "  --direct-pi            Pi uses OpenCode Go/Console directly over HTTPS (no localhost/server)",
    "                         Direct mode takes --provider opencode-go|opencode and --models LIST",
    "  --hybrid-hermes        Hermes gets direct HTTPS models + gateway models as provider atool-gateway",
    "  --hybrid-openclaw      OpenClaw gets direct HTTPS models + gateway models as provider atool-gateway",
    "  --hybrid-pi            Pi gets direct HTTPS models + gateway models as provider atool-gateway",
    "                         Hybrid default is the direct provider (works offline from localhost)",
    "  --refresh-hermes       Re-read OpenCode models/key and update the Hermes config",
    "  --refresh-openclaw     Re-read OpenCode models/key and update the OpenClaw config",
    "  --refresh-pi           Re-read OpenCode models/key and update the Pi config",
    "  --undelegate-hermes    Remove ATool's delegation MCP server from Hermes",
    "  --undelegate-openclaw  Remove ATool's delegation MCP server from OpenClaw",
    "  --undelegate-pi        Remove ATool's delegation MCP server from Pi",
    "  --delegate             Add ATool's delegation MCP server to --configure/--direct/--hybrid",
    "  --no-delegate          Remove ATool's delegation MCP server during configure",
    "  --agent-model ID       Default model for the agent app configs (gateway ID; default: a tool-capable model)",
    "  --sync-antigravity-catalog  Discover Antigravity models via `agy acp` and write the shared catalog file",
    "  --serve-background     Start the all-provider gateway in the background using the saved port/token",
    "  --stop-background      Stop the gateway started by --serve-background",
    "  --background-status    Show whether the background gateway is running",
    "",
    "ChatGPT plan models (chatgpt/*): your plan supplies the model, your app keeps its harness:",
    "  --chatgpt-login        Connect ATool once with Sign in with ChatGPT (opens the browser)",
    "  --chatgpt-status       Show whether ATool is connected to a ChatGPT plan",
    "  --chatgpt-logout       Disconnect (add --forget to switch to another ChatGPT account)",
    "  --provider chatgpt     Serve only ChatGPT plan models (also included in --provider all)",
    "  --configure-opencode-chatgpt  Add OpenCode provider 'chatgpt' pointing at this gateway",
    "  --remove-opencode-chatgpt     Remove it and restore any previous 'chatgpt' provider",
    "  Antigravity: --provider chatgpt --configure-antigravity (or --launch-agy)",
    "  Claude Code: --provider chatgpt --gateway-claude",
    "",
    "The direct modes write native config only and never start a local server or open a port.",
    "The gateway subcommands above remain available for protocol translation and aggregation.",
    "",
    "Providers and protocols:",
    "  OpenAI-compatible providers are proxied directly (OpenCode Go/Console, LM Studio,",
    "  Ollama, vLLM, OpenRouter, Groq, xAI, DeepSeek, custom openai-compatible, ...).",
    "  Native Codex/ChatGPT models (codex/gpt-6-luna, codex/gpt-5.6-luna, ...) are",
    "  discovered and run through `codex app-server` (isolatedDynamicTools, preserving",
    "  the calling harness's prompt and tools; `codex exec` fallback for older CLIs)",
    "  using the local Codex login (--provider codex or --provider all);",
    "  --configure-opencode-codex adds an OpenCode 'codex' provider via /v1/codex-models.",
    "  Antigravity models (--provider antigravity or --include-antigravity) run via",
    "  official `agy acp` (ACP) for Claude Code and Codex (never listed inside agy).",
    "  Anthropic Messages and Google Gemini providers are translated to/from OpenAI",
    "  Chat Completions. Claude Agent models and free OpenCode Console-tier models",
    "  are bridged through OpenCode's local session API (create session, prompt,",
    "  wait, read, delete), so --provider all includes Claude Sonnet 5.6, Console",
    "  free-tier models, DeepSeek V4.1 Flash 1214 and LM Studio. Only Antigravity",
    "  itself (self-reference) is skipped.",
    "",
    "Environment:",
    "  ATOOL_OPENCODE_GATEWAY_API_KEY / OPENCODE_GO_API_KEY / OPENCODE_API_KEY",
    "  ATOOL_OPENCODE_GATEWAY_BASE_URL / ATOOL_OPENCODE_GATEWAY_ORG_ID",
    "  ATOOL_OPENCODE_GATEWAY_PROVIDER=opencode-go|opencode|all|<provider-id>",
    "  ATOOL_OPENCODE_GATEWAY_PROVIDERS=id1,id2 / ATOOL_OPENCODE_GATEWAY_EXCLUDE_PROVIDERS=id1",
    "  ATOOL_OPENCODE_GATEWAY_MODELS=id1,provider/* (allowlist/filter)",
    "  ATOOL_OPENCODE_GATEWAY_DEFAULT_MODEL=opencode-go/<id> (config mode)",
    "  ATOOL_OPENCODE_GATEWAY_STATE / ATOOL_ANTIGRAVITY_CONFIG (path overrides)",
    "  ATOOL_OPENCODE_CONFIG (opencode.json path for --configure/remove-opencode-codex)",
    "  ATOOL_CODEX_BIN / CODEX_CLI_PATH (Codex CLI override)",
    "  ATOOL_CODEX_GATEWAY_SANDBOX=read-only|workspace-write|danger-full-access",
    "  ATOOL_CODEX_GATEWAY_TIMEOUT_SEC=10..600 (default 180)",
    "  ATOOL_CODEX_GATEWAY_REASONING_EFFORT=low|medium|high|... (optional)",
    "  ATOOL_OPENCODE_GATEWAY_DEBUG=1 logs request metadata (no prompts/tokens).",
    "",
    "Gateway mode replaces Google sign-in in Antigravity while configured: keep this",
    "process running and remove the config with --remove-antigravity-config to go back.",
    "Use --launch-agy for a one-off CLI session without touching Antigravity's config.",
  ].join("\n")
}

function splitList(value) {
  return String(value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
}

function parseArgs(argv) {
  const options = {
    provider: process.env.ATOOL_OPENCODE_GATEWAY_PROVIDER?.trim() || DEFAULT_PROVIDER,
    host: "127.0.0.1",
    port: undefined,
    token: undefined,
    modelsFilter: [],
    providersFilter: [],
    excludeProviders: [],
    enableProviders: [],
    disableProviders: [],
    providersStatus: false,
    visibleModels: false,
    app: "",
    select: undefined,
    ignoreDisabledProviders: false,
    doctor: false,
    json: false,
    connectAntigravity: false,
    serveAntigravity: false,
    directAntigravity: false,
    directModels: false,
    newWindow: false,
    directClaude: false,
    gatewayClaude: false,
    removeDirectClaude: false,
    configureCodex: false,
    removeCodex: false,
    codexModel: process.env.ATOOL_CODEX_MODEL?.trim() || "",
    configureHermes: false,
    removeHermes: false,
    configureOpenClaw: false,
    removeOpenClaw: false,
    configurePi: false,
    removePi: false,
    directHermes: false,
    directOpenClaw: false,
    directPi: false,
    hybridHermes: false,
    hybridOpenClaw: false,
    hybridPi: false,
    refreshHermes: false,
    refreshOpenClaw: false,
    refreshPi: false,
    undelegateHermes: false,
    undelegateOpenClaw: false,
    undelegatePi: false,
    delegate: false,
    noDelegate: false,
    agentModel: process.env.ATOOL_AGENT_MODEL?.trim() || "",
    syncAntigravityCatalog: false,
    serveBackground: false,
    stopBackground: false,
    backgroundStatus: false,
    configureOpenCodeCodex: false,
    configureOpenCodeChatGpt: false,
    removeOpenCodeChatGpt: false,
    chatGptLogin: false,
    chatGptLogout: false,
    chatGptForget: false,
    chatGptStatus: false,
    removeOpenCodeCodex: false,
    includeAntigravity: process.env.ATOOL_INCLUDE_ANTIGRAVITY === "1",
    antigravityAcpMode: resolveAntigravityAcpMode(undefined, process.env),
    directModel: process.env.ATOOL_DIRECT_CLAUDE_MODEL?.trim() || "",
    maxModels: Infinity,
    configureAntigravity: false,
    configureOnly: false,
    forceConfig: false,
    removeConfig: false,
    launchAgy: false,
    launchClaude: false,
    launchCodex: false,
    restartAntigravity: false,
    reloadAntigravity: false,
    directCodex: false,
    shortcuts: false,
    removeShortcuts: false,
    listModels: false,
    help: false,
    agyArgs: [],
  }
  const envFilter = process.env.ATOOL_OPENCODE_GATEWAY_MODELS?.trim()
  if (envFilter) options.modelsFilter = splitList(envFilter)
  const envProviders = process.env.ATOOL_OPENCODE_GATEWAY_PROVIDERS?.trim()
  if (envProviders) options.providersFilter = splitList(envProviders)
  const envExclude = process.env.ATOOL_OPENCODE_GATEWAY_EXCLUDE_PROVIDERS?.trim()
  if (envExclude) options.excludeProviders = splitList(envExclude)
  let index = 0
  while (index < argv.length) {
    const arg = argv[index]
    if (arg === "--") {
      options.agyArgs = argv.slice(index + 1)
      break
    }
    if (arg === "-h" || arg === "--help") {
      options.help = true
      index += 1
      continue
    }
    if (arg === "--configure-antigravity") {
      options.configureAntigravity = true
      index += 1
      continue
    }
    if (arg === "--configure-only") {
      options.configureOnly = true
      options.configureAntigravity = true
      index += 1
      continue
    }
    if (arg === "--force-config") {
      options.forceConfig = true
      index += 1
      continue
    }
    if (arg === "--remove-antigravity-config") {
      options.removeConfig = true
      index += 1
      continue
    }
    if (arg === "--reload-antigravity") {
      options.reloadAntigravity = true
      index += 1
      continue
    }
    if (arg === "--restart-antigravity") {
      options.restartAntigravity = true
      index += 1
      continue
    }
    if (arg === "--launch-codex") {
      options.launchCodex = true
      index += 1
      continue
    }
    if (arg === "--launch-claude") {
      options.launchClaude = true
      index += 1
      continue
    }
    if (arg === "--shortcuts" || arg === "--remove-shortcuts") {
      options[arg === "--shortcuts" ? "shortcuts" : "removeShortcuts"] = true
      index += 1
      continue
    }
    if (arg === "--direct-codex") {
      options.directCodex = true
      index += 1
      continue
    }
    if (arg === "--launch-agy") {
      options.launchAgy = true
      index += 1
      continue
    }
    if (arg === "--list-models") {
      options.listModels = true
      index += 1
      continue
    }
    if (arg === "--providers-status") {
      options.providersStatus = true
      index += 1
      continue
    }
    if (arg === "--connect-antigravity" || arg === "--serve-antigravity") {
      options[arg === "--connect-antigravity" ? "connectAntigravity" : "serveAntigravity"] = true
      index += 1
      continue
    }
    if (arg === "--direct-antigravity") {
      options.directAntigravity = true
      index += 1
      continue
    }
    if (arg === "--new-window") {
      options.newWindow = true
      index += 1
      continue
    }
    if (arg === "--direct-models") {
      options.directModels = true
      index += 1
      continue
    }
    if (arg === "--direct-claude") {
      options.directClaude = true
      index += 1
      continue
    }
    if (arg === "--gateway-claude") {
      options.gatewayClaude = true
      index += 1
      continue
    }
    if (arg === "--remove-direct-claude") {
      options.removeDirectClaude = true
      index += 1
      continue
    }
    if (arg === "--configure-codex") {
      options.configureCodex = true
      index += 1
      continue
    }
    if (arg === "--remove-codex") {
      options.removeCodex = true
      index += 1
      continue
    }
    if (arg === "--configure-opencode-codex") {
      options.configureOpenCodeCodex = true
      index += 1
      continue
    }
    if (arg === "--remove-opencode-codex") {
      options.removeOpenCodeCodex = true
      index += 1
      continue
    }
    if (arg === "--configure-hermes") {
      options.configureHermes = true
      index += 1
      continue
    }
    if (arg === "--remove-hermes") {
      options.removeHermes = true
      index += 1
      continue
    }
    if (arg === "--configure-openclaw") {
      options.configureOpenClaw = true
      index += 1
      continue
    }
    if (arg === "--remove-openclaw") {
      options.removeOpenClaw = true
      index += 1
      continue
    }
    if (arg === "--configure-pi") {
      options.configurePi = true
      index += 1
      continue
    }
    if (arg === "--remove-pi") {
      options.removePi = true
      index += 1
      continue
    }
    if (arg === "--direct-hermes") {
      options.directHermes = true
      index += 1
      continue
    }
    if (arg === "--direct-openclaw") {
      options.directOpenClaw = true
      index += 1
      continue
    }
    if (arg === "--direct-pi") {
      options.directPi = true
      index += 1
      continue
    }
    if (arg === "--hybrid-hermes") {
      options.hybridHermes = true
      index += 1
      continue
    }
    if (arg === "--hybrid-openclaw") {
      options.hybridOpenClaw = true
      index += 1
      continue
    }
    if (arg === "--hybrid-pi") {
      options.hybridPi = true
      index += 1
      continue
    }
    if (arg === "--refresh-hermes") {
      options.refreshHermes = true
      index += 1
      continue
    }
    if (arg === "--refresh-openclaw") {
      options.refreshOpenClaw = true
      index += 1
      continue
    }
    if (arg === "--refresh-pi") {
      options.refreshPi = true
      index += 1
      continue
    }
    if (arg === "--undelegate-hermes") {
      options.undelegateHermes = true
      index += 1
      continue
    }
    if (arg === "--undelegate-openclaw") {
      options.undelegateOpenClaw = true
      index += 1
      continue
    }
    if (arg === "--undelegate-pi") {
      options.undelegatePi = true
      index += 1
      continue
    }
    if (arg === "--delegate") {
      options.delegate = true
      index += 1
      continue
    }
    if (arg === "--no-delegate") {
      options.noDelegate = true
      index += 1
      continue
    }
    if (arg === "--agent-model") {
      options.agentModel = String(argv[index + 1] ?? "").trim()
      index += 2
      continue
    }
    if (arg === "--sync-antigravity-catalog") {
      options.syncAntigravityCatalog = true
      index += 1
      continue
    }
    if (arg === "--serve-background") {
      options.serveBackground = true
      index += 1
      continue
    }
    if (arg === "--stop-background") {
      options.stopBackground = true
      index += 1
      continue
    }
    if (arg === "--background-status") {
      options.backgroundStatus = true
      index += 1
      continue
    }
    if (arg === "--include-antigravity") {
      options.includeAntigravity = true
      index += 1
      continue
    }
    if (arg === "--antigravity-acp-mode") {
      const value = String(argv[index + 1] ?? "").trim().toLowerCase()
      if (value !== "plan" && value !== "accept-edits" && value !== "auto") {
        throw new Error(`Invalid --antigravity-acp-mode '${value}' (expected plan, accept-edits or auto)`)
      }
      options.antigravityAcpMode = value
      index += 2
      continue
    }
    if (arg === "--configure-opencode-chatgpt") {
      options.configureOpenCodeChatGpt = true
      index += 1
      continue
    }
    if (arg === "--remove-opencode-chatgpt") {
      options.removeOpenCodeChatGpt = true
      index += 1
      continue
    }
    if (arg === "--chatgpt-login") {
      options.chatGptLogin = true
      index += 1
      continue
    }
    if (arg === "--chatgpt-logout") {
      options.chatGptLogout = true
      index += 1
      continue
    }
    if (arg === "--forget") {
      options.chatGptForget = true
      index += 1
      continue
    }
    if (arg === "--chatgpt-status") {
      options.chatGptStatus = true
      index += 1
      continue
    }
    if (arg === "--codex-model") {
      options.codexModel = String(argv[index + 1] ?? "").trim()
      index += 2
      continue
    }
    if (arg === "--direct-model") {
      options.directModel = String(argv[index + 1] ?? "").trim()
      index += 2
      continue
    }
    if (arg === "--doctor") {
      options.doctor = true
      index += 1
      continue
    }
    if (arg === "--json") {
      options.json = true
      index += 1
      continue
    }
    if (arg === "--visible-models") {
      options.visibleModels = true
      index += 1
      continue
    }
    if (arg === "--app") {
      options.app = String(argv[index + 1] ?? "").trim().toLowerCase()
      index += 2
      continue
    }
    if (arg === "--select") {
      options.select = splitList(argv[index + 1])
      index += 2
      continue
    }
    if (arg === "--enable-provider") {
      options.enableProviders.push(...splitList(argv[index + 1]))
      index += 2
      continue
    }
    if (arg === "--disable-provider") {
      options.disableProviders.push(...splitList(argv[index + 1]))
      index += 2
      continue
    }
    const takesValue = {
      "--provider": "provider",
      "--host": "host",
    }
    if (takesValue[arg]) {
      if (arg === "--provider") options.providerChosen = true
      options[takesValue[arg]] = String(argv[index + 1] ?? "")
      index += 2
      continue
    }
    if (arg === "--port") {
      const raw = argv[index + 1]
      const value = Number(raw)
      if (raw === undefined || !Number.isFinite(value) || value < 0 || value > 65535) {
        throw new Error("--port requires a number between 0 and 65535")
      }
      options.port = Math.round(value)
      index += 2
      continue
    }
    if (arg === "--token") {
      const raw = argv[index + 1]
      if (raw === undefined || !String(raw).trim()) throw new Error("--token requires a non-empty value")
      options.token = String(raw).trim()
      index += 2
      continue
    }
    if (arg === "--models") {
      options.modelsFilter = splitList(argv[index + 1])
      index += 2
      continue
    }
    if (arg === "--providers") {
      options.providersFilter = splitList(argv[index + 1])
      index += 2
      continue
    }
    if (arg === "--exclude-providers") {
      options.excludeProviders = splitList(argv[index + 1])
      index += 2
      continue
    }
    if (arg === "--max-models") {
      const raw = argv[index + 1]
      const value = Number(raw)
      if (raw === undefined || !Number.isFinite(value) || value < 1) {
        throw new Error("--max-models requires a number >= 1")
      }
      options.maxModels = Math.round(value)
      index += 2
      continue
    }
    throw new Error(`unknown argument: ${arg}`)
  }
  if (!options.provider || (options.provider !== ALL_PROVIDERS && !/^[A-Za-z0-9._-]+$/.test(options.provider))) {
    throw new Error(`invalid provider '${options.provider}'`)
  }
  return options
}

function debug(...parts) {
  if (!process.env.ATOOL_OPENCODE_GATEWAY_DEBUG) return
  process.stderr.write(
    `[${SERVICE_NAME}] ${parts.map((part) => (typeof part === "string" ? part : JSON.stringify(part))).join(" ")}\n`,
  )
}

function homeDir() {
  return process.env.HOME || process.env.USERPROFILE || os.homedir()
}

function openCodeStateFile() {
  return process.env.ATOOL_OPENCODE_SERVICE_FILE?.trim()
    ? path.resolve(process.env.ATOOL_OPENCODE_SERVICE_FILE.trim())
    : path.join(process.env.XDG_STATE_HOME?.trim() || path.join(homeDir(), ".local", "state"), "opencode", "service.json")
}

function gatewayStateFile() {
  return process.env.ATOOL_OPENCODE_GATEWAY_STATE?.trim()
    ? path.resolve(process.env.ATOOL_OPENCODE_GATEWAY_STATE.trim())
    : path.join(homeDir(), ".config", "opencode", "atool-opencode-gateway.json")
}

function antigravityConfigFile() {
  return process.env.ATOOL_ANTIGRAVITY_CONFIG?.trim()
    ? path.resolve(process.env.ATOOL_ANTIGRAVITY_CONFIG.trim())
    : path.join(homeDir(), ".gemini", "config", "config.json")
}

function writePrivateText(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`
  try {
    // Create the temporary file with owner-only permissions before writing anything.
    fs.writeFileSync(temp, data, { encoding: "utf8", mode: 0o600 })
    fs.renameSync(temp, file)
  } catch {
    try {
      fs.rmSync(temp, { force: true })
    } catch {}
    fs.writeFileSync(file, data, { encoding: "utf8", mode: 0o600 })
  }
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(file, 0o600)
    } catch {}
  }
}

function writePrivateJson(file, value) {
  writePrivateText(file, `${JSON.stringify(value, null, 2)}\n`)
}

function copyBackupFile(source, backup) {
  fs.copyFileSync(source, backup)
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(backup, 0o600)
    } catch {}
  }
}


function readGatewayState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(gatewayStateFile(), "utf8"))
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed
  } catch {}
  return {}
}

const VISIBILITY_APPS = {
  antigravity: { name: "Antigravity", limit: MAX_ANTIGRAVITY_MODELS },
  claude: { name: "Claude Code", limit: null },
  codex: { name: "Codex", limit: null },
}

function visibleSelection(app) {
  const saved = readGatewayState().visibleModels?.[app]
  return Array.isArray(saved) ? saved.map(String) : null
}

function selectModels(catalog, selection) {
  if (!selection) return catalog
  const wanted = new Set(selection)
  return catalog.filter((entry) => wanted.has(`${entry.providerId}/*`) || wanted.has(entry.id))
}

function filterAppCatalog(app, catalog) {
  if (app === "codex") return catalog.filter((entry) => entry.providerId !== CODEX_PROVIDER_ID)
  return catalog
}

// Applies the user's saved choice for one app. Explicit --models/--providers win.
function visibleCatalog(app, catalog, options) {
  const allowed = filterAppCatalog(app, catalog)
  if (options.modelsFilter.length > 0 || options.providersFilter.length > 0) return allowed
  const visible = selectModels(allowed, visibleSelection(app))
  if (visible.length === 0) {
    throw new Error(`No models selected for ${VISIBILITY_APPS[app].name} are available. Run --app ${app} --select all.`)
  }
  return visible
}

function warnAntigravityLimit(count) {
  if (count <= MAX_ANTIGRAVITY_MODELS) return
  console.log(
    `[!] Antigravity accepts ${MAX_ANTIGRAVITY_MODELS} models, so ${count - MAX_ANTIGRAVITY_MODELS} are hidden. Choose which ones with /atool-providers or --app antigravity --select LIST.`,
  )
}

function readDisabledProviders() {
  const state = readGatewayState()
  return new Set(
    (Array.isArray(state.disabledProviders) ? state.disabledProviders : [])
      .map((value) => String(value ?? "").trim())
      .filter(Boolean),
  )
}

function writeDisabledProviders(disabledProviders) {
  const state = readGatewayState()
  const next = {
    ...state,
    disabledProviders: [...disabledProviders].sort(),
    updatedAt: new Date().toISOString(),
  }
  writePrivateJson(gatewayStateFile(), next)
  return next
}

function resolveTokenAndPort(options, ephemeral) {
  const saved = ephemeral ? {} : readGatewayState()
  const token =
    (typeof options.token === "string" && options.token.trim()) ||
    (typeof saved.token === "string" && saved.token.trim()) ||
    `atool-oc-${crypto.randomBytes(18).toString("base64url")}`
  const savedPort = Number(saved.port)
  const port =
    options.port !== undefined
      ? options.port
      : ephemeral
        ? 0
        : Number.isFinite(savedPort) && savedPort > 0
          ? Math.round(savedPort)
          : DEFAULT_PORT
  return { token, port }
}

function gatewayBaseUrl(host, port) {
  const bindHost = String(host ?? "127.0.0.1").trim() || "127.0.0.1"
  const publicHost =
    bindHost === "0.0.0.0" || bindHost === "::" ? "127.0.0.1" : bindHost.includes(":") ? `[${bindHost}]` : bindHost
  return `http://${publicHost}:${port}`
}

function envOverrideToken(provider) {
  return (
    process.env.ATOOL_OPENCODE_GATEWAY_API_KEY?.trim() ||
    (provider === "opencode-go"
      ? process.env.OPENCODE_GO_API_KEY?.trim()
      : process.env.OPENCODE_API_KEY?.trim()) ||
    ""
  )
}

function envOverrideBaseUrl(provider) {
  return (
    process.env.ATOOL_OPENCODE_GATEWAY_BASE_URL?.trim() ||
    (provider === "opencode-go"
      ? process.env.OPENCODE_GO_BASE_URL?.trim()
      : process.env.OPENCODE_BASE_URL?.trim()) ||
    ""
  )
}

function unwrapData(value) {
  return value && typeof value === "object" && "data" in value ? value.data : value
}

async function readOpenCodeService() {
  const file = openCodeStateFile()
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"))
  } catch (error) {
    throw new Error(
      `Could not read the local OpenCode service descriptor at ${file}: ${error instanceof Error ? error.message : String(error)}. Start OpenCode once or set ATOOL_OPENCODE_GATEWAY_API_KEY/ATOOL_OPENCODE_GATEWAY_BASE_URL.`,
    )
  }
  const url = typeof parsed?.url === "string" ? parsed.url.replace(/\/+$/, "") : ""
  const password = typeof parsed?.password === "string" ? parsed.password : ""
  if (!url || !password) throw new Error(`The OpenCode service descriptor at ${file} is missing url/password`)
  return { url, password }
}

async function openCodeServiceGet(service, pathname) {
  const response = await fetch(`${service.url}${pathname}`, {
    headers: {
      Authorization: `Basic ${Buffer.from(`opencode:${service.password}`, "utf8").toString("base64")}`,
    },
  })
  const text = await response.text().catch(() => "")
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {}
  if (!response.ok) {
    throw new Error(`OpenCode service ${pathname} failed (${response.status})`)
  }
  return unwrapData(parsed)
}

async function resolveProviderCredentials(provider, options = {}) {
  const definition = PROVIDER_DEFAULTS[provider] || PROVIDER_DEFAULTS[DEFAULT_PROVIDER]
  const envBase = envOverrideBaseUrl(provider)
  const envToken = envOverrideToken(provider)
  let baseURL = envBase || definition.baseURL
  let token = envToken
  let headers = {}
  let orgId = process.env.ATOOL_OPENCODE_GATEWAY_ORG_ID?.trim() || process.env.OPENCODE_ORG_ID?.trim() || ""
  let source = envToken || envBase ? "environment" : "opencode-service"

  if (!envToken) {
    const service = await readOpenCodeService()
    let providerConfig
    try {
      providerConfig = await openCodeServiceGet(service, `/api/provider/${encodeURIComponent(provider)}`)
    } catch (error) {
      throw new Error(
        `Could not read OpenCode provider '${provider}' from the local service: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    const credentials = await openCodeServiceGet(service, "/api/credential")
    const active = Array.isArray(credentials)
      ? credentials.filter((entry) => entry && entry.integrationID === "opencode" && entry.active === true)
      : []
    const credential = active.find((entry) => entry.value?.type === "key" && entry.value?.key) || active[0]
    const value = credential?.value
    token =
      value?.type === "oauth"
        ? typeof value.access === "string"
          ? value.access
          : ""
        : typeof value?.key === "string"
          ? value.key
          : ""
    if (!token) {
      throw new Error(
        `No active OpenCode credential was found for provider '${provider}'. Sign in with OpenCode or set ATOOL_OPENCODE_GATEWAY_API_KEY.`,
      )
    }
    if (!envBase && typeof providerConfig?.settings?.baseURL === "string" && providerConfig.settings.baseURL.trim()) {
      baseURL = providerConfig.settings.baseURL.trim()
    }
    if (providerConfig?.headers && typeof providerConfig.headers === "object") {
      for (const [key, val] of Object.entries(providerConfig.headers)) {
        if (typeof val === "string" && val) headers[key] = val
      }
    }
    if (!orgId) {
      const fromHeaders =
        headers["x-opencode-org-id"] ||
        headers["X-OpenCode-Org-Id"] ||
        (value?.metadata && typeof value.metadata.orgID === "string" ? value.metadata.orgID : "")
      if (fromHeaders) orgId = String(fromHeaders)
    }
  }
  if (orgId) headers["x-opencode-org-id"] = orgId
  baseURL = baseURL.replace(/\/+$/, "")
  return {
    provider,
    label: definition.label,
    baseURL,
    token,
    headers,
    source,
  }
}

function authHeadersFor(creds, extra = {}) {
  return {
    ...creds.headers,
    Authorization: `Bearer ${creds.token}`,
    Accept: "application/json",
    "User-Agent": "atool-opencode-gateway/0.5.7",
    ...extra,
  }
}

function modelGatewayId(provider, upstreamId) {
  return `${provider}/${upstreamId}`
}

function splitGatewayModel(modelId, defaultProvider) {
  const value = String(modelId ?? "").trim()
  const slash = value.indexOf("/")
  if (slash > 0) {
    const prefix = value.slice(0, slash)
    if (PROVIDER_DEFAULTS[prefix]) return { provider: prefix, model: value.slice(slash + 1) }
  }
  return { provider: defaultProvider, model: value }
}

function providerVendorForModel(upstreamId, model) {
  const id = String(upstreamId ?? "").toLowerCase()
  if (id.includes("claude") || /anthropic/i.test(String(model?.owned_by ?? ""))) return "anthropic"
  if (id.includes("gemini") || /google/i.test(String(model?.owned_by ?? ""))) return "google"
  return "openai"
}

function mapAntigravityModel(provider, model) {
  const upstreamId = String(model?.id ?? "")
  const name = typeof model?.name === "string" && model.name.trim() ? model.name.trim() : upstreamId
  const inputs = Array.isArray(model?.modalities?.input) ? model.modalities.input.map(String) : []
  const reasoning = model?.capabilities?.reasoning
  const supportsThinking = Boolean(reasoning && reasoning.supported !== false)
  const reasoningEfforts =
    reasoning && typeof reasoning === "object" && Array.isArray(reasoning.effort)
      ? uniqueStrings(reasoning.effort.map(String))
      : []
  const limit = model?.limit && typeof model.limit === "object" ? model.limit : {}
  const maxTokens = Number.isFinite(Number(limit.input ?? limit.context))
    ? Math.round(Number(limit.input ?? limit.context))
    : 128000
  const maxOutputTokens = Number.isFinite(Number(limit.output)) ? Math.round(Number(limit.output)) : 32768
  const label = PROVIDER_DEFAULTS[provider]?.label || provider
  const vendor = providerVendorForModel(upstreamId, model)
  return {
    modelId: modelGatewayId(provider, upstreamId),
    displayName: `${label} · ${name}`,
    description: typeof model?.description === "string" ? model.description.slice(0, 240) : `OpenCode ${name}`,
    provider: vendor,
    maxTokens,
    maxOutputTokens,
    supportsThinking,
    ...(supportsThinking ? { thinkingBudget: -1 } : { supportsThinking: false }),
    ...(supportsThinking && vendor !== "google" ? { supportsThoughtCirculation: true } : {}),
    supportsImages: inputs.some((item) => item.startsWith("image/")),
    supportsPdf: inputs.includes("application/pdf"),
    supportsVideo: inputs.some((item) => item.startsWith("video/")),
    ...(reasoningEfforts.length > 0 ? { reasoningEfforts } : {}),
  }
}

function isFreeTierConsoleModel(model) {
  const id = String(model?.id ?? model?.modelID ?? "").toLowerCase()
  if (id === "big-pickle" || id.endsWith("-free") || id.includes("-free-")) return true
  if (model?.go) return false
  const price = model?.cost?.text
  const input = Number(price?.input?.price)
  const output = Number(price?.output?.price)
  if (Number.isFinite(input) && Number.isFinite(output) && input <= 0 && output <= 0) return true
  if (Array.isArray(model?.cost) && model.cost.length > 0) {
    const priced = model.cost.filter(
      (entry) => entry && typeof entry === "object" && (entry.input !== undefined || entry.output !== undefined),
    )
    if (
      priced.length > 0 &&
      priced.every((entry) => Number(entry.input ?? 0) <= 0 && Number(entry.output ?? 0) <= 0)
    ) {
      return true
    }
  }
  return false
}

function filterUpstreamModels(models, options) {
  // OpenCode refuses its free models in other programs.
  const chatOnly = models.filter(
    (model) =>
      (!model?.type || model.type === "chat") &&
      (options.provider !== "opencode" || !isFreeTierConsoleModel(model)),
  )
  const wanted = Array.isArray(options.modelsFilter) ? options.modelsFilter.map((item) => String(item).trim()).filter(Boolean) : []
  if (wanted.length === 0) return chatOnly
  const wantedSet = new Set(wanted.map((item) => item.replace(/^opencode-go\//, "").replace(/^opencode\//, "")))
  return chatOnly.filter((model) => wantedSet.has(String(model?.id ?? "")))
}

async function fetchUpstreamModels(creds, options) {
  const candidates = [`${creds.baseURL}/models`]
  if (/\/openai\/v1$/i.test(creds.baseURL)) {
    candidates.push(`${creds.baseURL.replace(/\/openai\/v1$/i, "/v1")}/models`)
  }
  let lastError
  for (const url of candidates) {
    try {
      const response = await fetch(url, { headers: authHeadersFor(creds) })
      if (!response.ok) {
        lastError = new Error(`GET ${url} returned ${response.status}`)
        continue
      }
      const payload = await response.json()
      const list = Array.isArray(payload?.data) ? payload.data : []
      if (list.length > 0) return list
    } catch (error) {
      lastError = error
    }
  }
  throw new Error(
    `Could not read models from ${creds.baseURL}/models${lastError ? `: ${lastError instanceof Error ? lastError.message : String(lastError)}` : ""}`,
  )
}

// ---------------------------------------------------------------------------
// Generic OpenCode provider discovery (all configured providers)
// ---------------------------------------------------------------------------

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function uniqueStrings(values) {
  return [...new Set(values.map((value) => String(value ?? "").trim()).filter(Boolean))]
}

function resolveTemplateString(raw, env = process.env) {
  if (typeof raw !== "string") return { value: raw, unresolved: false }
  let unresolved = false
  let value = raw.replace(/\{(?:env|ENV):([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => {
    const found = env[name]
    if (typeof found === "string" && found.length > 0) return found
    unresolved = true
    return ""
  })
  value = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => {
    const found = env[name]
    if (typeof found === "string" && found.length > 0) return found
    unresolved = true
    return ""
  })
  if (/\{(?:env|identity):[^}]+\}/i.test(value)) unresolved = true
  return { value, unresolved }
}

function isLocalBaseUrl(baseURL) {
  try {
    const parsed = new URL(String(baseURL ?? ""))
    const host = parsed.hostname.toLowerCase()
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "[::1]" ||
      host === "0.0.0.0" ||
      host === "::" ||
      host.endsWith(".localhost")
    )
  } catch {
    return false
  }
}

function mergeRawObject(...sources) {
  let out = {}
  for (const source of sources) {
    if (!isObject(source)) continue
    out = { ...out, ...source }
  }
  return out
}

function resolveTemplatesDeep(value, env = process.env, unresolved = []) {
  if (typeof value === "string") {
    const resolved = resolveTemplateString(value, env)
    if (resolved.unresolved) unresolved.push(value)
    return resolved.value
  }
  if (Array.isArray(value)) return value.map((item) => resolveTemplatesDeep(item, env, unresolved))
  if (isObject(value)) {
    const out = {}
    for (const [key, item] of Object.entries(value)) out[key] = resolveTemplatesDeep(item, env, unresolved)
    return out
  }
  return value
}

function resolveCatalogHeaders({ model, providerConfig, configProvider }) {
  const merged = new Map()
  const unresolved = []
  for (const source of [configProvider?.headers, providerConfig?.headers, model?.headers]) {
    if (!isObject(source)) continue
    for (const [name, rawValue] of Object.entries(source)) {
      if (typeof rawValue !== "string") continue
      const resolved = resolveTemplateString(rawValue)
      const key = name.toLowerCase()
      if (resolved.unresolved) {
        unresolved.push(name)
        merged.delete(key)
        continue
      }
      merged.set(key, { name, value: resolved.value })
    }
  }
  const headers = {}
  for (const { name, value } of merged.values()) headers[name] = value
  return { headers, unresolved: uniqueStrings(unresolved) }
}

function buildActiveCredentialMap(credentials) {
  const active = new Map()
  for (const entry of Array.isArray(credentials) ? credentials : []) {
    if (!entry || entry.active !== true || !entry.integrationID) continue
    const previous = active.get(entry.integrationID)
    if (!previous || (previous.value?.type !== "key" && entry.value?.type === "key")) {
      active.set(entry.integrationID, entry)
    }
  }
  return active
}

function collectConfigProviders(configDocs) {
  const configProviders = {}
  for (const doc of Array.isArray(configDocs) ? configDocs : []) {
    const providers = doc?.info?.providers
    if (!isObject(providers)) continue
    for (const [id, provider] of Object.entries(providers)) {
      if (!isObject(provider)) continue
      configProviders[id] = {
        ...(configProviders[id] || {}),
        ...provider,
        settings: mergeRawObject(configProviders[id]?.settings, provider.settings),
        headers: mergeRawObject(configProviders[id]?.headers, provider.headers),
        body: mergeRawObject(configProviders[id]?.body, provider.body),
      }
    }
  }
  return configProviders
}

function findProviderCredential(activeCredentials, providerId, providerConfig, configProvider) {
  const canonical = String(providerConfig?.canonical || configProvider?.canonical || "").toLowerCase()
  const candidates = uniqueStrings([
    providerConfig?.integrationID,
    providerId,
    canonical,
    ...(providerId === "google" || providerId === "google-ai-plan" ? ["google-ai-plan", "google"] : []),
    ...(providerId === "opencode-go" || providerId === "opencode" ? ["opencode"] : []),
  ])
  for (const integrationID of candidates) {
    const credential = activeCredentials.get(integrationID)
    if (credential) return { integrationID, credential }
  }
  return undefined
}

function detectProviderProtocol(providerId, providerConfig, configProvider, model) {
  const id = String(providerId || "").toLowerCase()
  const canonical = String(providerConfig?.canonical || configProvider?.canonical || "").toLowerCase()
  const packageName = String(model?.package || providerConfig?.package || configProvider?.package || "")
  const pkg = packageName.toLowerCase()
  if (id === "antigravity" || pkg.includes("antigravity-local")) {
    return { protocol: "unsupported", reason: "Antigravity is the target harness itself (self-reference)." }
  }
  if (id === "claude-agent" || pkg.includes("claude-agent")) {
    return { protocol: "opencode-session" }
  }
  if (id === "opencode-go" || id === "opencode" || pkg.includes("providers/opencode")) {
    // OpenCode serves some models only on its Anthropic or Google routes.
    if (pkg.includes("/anthropic")) return { protocol: "anthropic-messages" }
    if (pkg.includes("/google")) return { protocol: "google-gemini" }
    return { protocol: "openai-chat" }
  }
  // These sign or refresh their requests in ways only OpenCode knows.
  if (
    /^(google-vertex|amazon-bedrock|bedrock|copilot|github-copilot)/.test(id) ||
    /google-vertex|bedrock|copilot|\/azure\/(responses|messages)/.test(pkg)
  ) {
    return { protocol: "opencode-session" }
  }
  if (id === "azure" || pkg.includes("/azure")) return { protocol: "openai-chat", authType: "azure-key" }
  if (pkg.includes("/anthropic") || pkg.includes("anthropic-compatible") || id === "anthropic" || canonical === "anthropic") {
    return { protocol: "anthropic-messages" }
  }
  if (pkg.includes("/google") || id === "google" || id === "google-ai-plan" || canonical === "google") {
    return { protocol: "google-gemini" }
  }
  if (pkg.startsWith("aisdk:") && !pkg.includes("openai")) return { protocol: "opencode-session" }
  return { protocol: "openai-chat" }
}

function defaultProviderBaseURL(providerId, canonical) {
  return (
    GENERIC_PROVIDER_DEFAULTS[providerId]?.baseURL ||
    GENERIC_PROVIDER_DEFAULTS[canonical]?.baseURL ||
    PROVIDER_DEFAULTS[providerId]?.baseURL ||
    PROVIDER_DEFAULTS[canonical]?.baseURL ||
    ""
  )
}

function resolveCatalogBaseURL({ providerId, canonical, providerConfig, configProvider, model }) {
  for (const raw of [model?.settings?.baseURL, providerConfig?.settings?.baseURL, configProvider?.settings?.baseURL]) {
    if (typeof raw !== "string" || !raw.trim()) continue
    const resolved = resolveTemplateString(raw.trim())
    if (resolved.unresolved) return { error: "baseURL references an unset environment variable" }
    return { baseURL: resolved.value.replace(/\/+$/, "") }
  }
  const fallback = defaultProviderBaseURL(providerId, canonical)
  if (fallback) return { baseURL: fallback }
  return { error: "no baseURL configured" }
}

function defaultAuthType(protocol, providerId, credential) {
  const credentialType = credential?.value?.type
  if (protocol === "anthropic-messages") return credentialType === "oauth" ? "bearer" : "anthropic-key"
  if (protocol === "google-gemini") return credentialType === "oauth" ? "oauth" : "google-key"
  if (providerId === "azure") return credentialType === "oauth" ? "bearer" : "azure-key"
  return "bearer"
}

function resolveCatalogAuth({ providerId, protocol, providerConfig, configProvider, model, credential, baseURL, env }) {
  for (const raw of [model?.settings?.authToken, providerConfig?.settings?.authToken, configProvider?.settings?.authToken]) {
    if (typeof raw !== "string" || !raw.trim()) continue
    const resolved = resolveTemplateString(raw.trim(), env)
    if (!resolved.unresolved && resolved.value) {
      return { apiKey: resolved.value, authType: "bearer", source: "settings.authToken" }
    }
  }
  for (const raw of [model?.settings?.apiKey, providerConfig?.settings?.apiKey, configProvider?.settings?.apiKey]) {
    if (typeof raw !== "string" || !raw.trim() || raw.trim() === "***") continue
    const resolved = resolveTemplateString(raw.trim(), env)
    if (!resolved.unresolved && resolved.value && resolved.value !== "***") {
      return {
        apiKey: resolved.value,
        authType: defaultAuthType(protocol, providerId, credential),
        source: "settings.apiKey",
      }
    }
  }
  const configuredEnv = uniqueStrings([
    ...(Array.isArray(configProvider?.env) ? configProvider.env : []),
    ...(Array.isArray(providerConfig?.env) ? providerConfig.env : []),
  ])
  const knownEnv = KNOWN_PROVIDER_ENV[providerId] || []
  for (const name of uniqueStrings([...configuredEnv, ...knownEnv])) {
    if (typeof env[name] === "string" && env[name].length > 0) {
      return {
        apiKey: env[name],
        authType: defaultAuthType(protocol, providerId, credential),
        source: `env:${name}`,
      }
    }
  }
  if (credential?.value) {
    const value = credential.value
    if (value.type === "key" && typeof value.key === "string" && value.key) {
      return { apiKey: value.key, authType: defaultAuthType(protocol, providerId, credential), source: "credential" }
    }
    if (value.type === "oauth" && typeof value.access === "string" && value.access) {
      return { apiKey: value.access, authType: defaultAuthType(protocol, providerId, credential), source: "oauth" }
    }
    if (value.type === "external") {
      return {
        error: `credentials use external login '${value.methodID || "external"}' with no raw API key; use the opencode-delegate skill instead.`,
      }
    }
  }
  const local = isLocalBaseUrl(baseURL)
  const envMissing = configuredEnv.length > 0 && !local
  const remoteNeedsKey =
    !local &&
    (protocol === "anthropic-messages" ||
      protocol === "google-gemini" ||
      (knownEnv.length > 0 && !["ollama", "lmstudio", "vllm"].includes(providerId)))
  if (envMissing || remoteNeedsKey) {
    const names = uniqueStrings([...configuredEnv, ...knownEnv])
    return {
      error:
        names.length > 0
          ? `missing credentials (set ${names.join(" or ")} or connect the provider in OpenCode).`
          : "missing credentials; connect the provider in OpenCode.",
    }
  }
  return { apiKey: "", authType: defaultAuthType(protocol, providerId, credential), source: "none" }
}

/**
 * How the gateway reaches one model: straight to its provider when a plain HTTP request
 * is enough, and through OpenCode itself for everything else (signed requests, sign-ins
 * that expire, settings only OpenCode knows). No provider that works in OpenCode is lost.
 */
function resolveCatalogRoute({ providerId, protocolInfo, providerConfig, configProvider, model, activeCredentials }) {
  const throughOpenCode = {
    protocol: "opencode-session",
    baseURL: "",
    apiKey: "",
    authType: "none",
    headers: {},
    body: {},
  }
  if (protocolInfo.protocol === "opencode-session") return throughOpenCode
  const { credential } = findProviderCredential(activeCredentials, providerId, providerConfig, configProvider) || {}
  // OpenCode renews these sign-ins; a copy of the token stops working within the hour.
  if (credential?.value?.type === "oauth" && !PROVIDER_DEFAULTS[providerId]) return throughOpenCode
  const canonical = String(providerConfig?.canonical || configProvider?.canonical || "").toLowerCase()
  const base = resolveCatalogBaseURL({ providerId, canonical, providerConfig, configProvider, model })
  const headers = resolveCatalogHeaders({ model, providerConfig, configProvider })
  const unresolved = [...headers.unresolved]
  const body = resolveTemplatesDeep(mergeRawObject(configProvider.body, providerConfig.body, model.body), process.env, unresolved)
  if (base.error || unresolved.length > 0) return throughOpenCode
  const auth = resolveCatalogAuth({
    providerId,
    protocol: protocolInfo.protocol,
    providerConfig,
    configProvider,
    model,
    credential,
    baseURL: base.baseURL,
    env: process.env,
  })
  if (auth.error) return throughOpenCode
  return {
    protocol: protocolInfo.protocol,
    baseURL: base.baseURL,
    apiKey: auth.apiKey,
    authType: protocolInfo.authType || auth.authType,
    headers: headers.headers,
    body,
  }
}

function collectModelInputTypes(model) {
  const inputs = new Set()
  const add = (value) => {
    if (typeof value !== "string") return
    const lower = value.toLowerCase()
    if (lower.includes("image")) inputs.add("image")
    if (lower.includes("pdf")) inputs.add("pdf")
    if (lower.includes("video")) inputs.add("video")
    if (lower.includes("audio")) inputs.add("audio")
  }
  for (const value of Array.isArray(model?.capabilities?.input) ? model.capabilities.input : []) add(value)
  for (const value of Array.isArray(model?.modalities?.input) ? model.modalities.input : []) add(value)
  return inputs
}

const ATTACHMENT_KINDS = ["image", "pdf", "audio", "video"]

// Models that do not declare their inputs are trusted to accept everything.
function declaredInputs(model) {
  if (!Array.isArray(model?.capabilities?.input) && !Array.isArray(model?.modalities?.input)) return {}
  return { inputs: [...collectModelInputTypes(model)] }
}

function modelSupportsReasoning(model) {
  const reasoning = model?.capabilities?.reasoning
  if (reasoning !== undefined && reasoning !== null) {
    if (typeof reasoning === "boolean") return reasoning
    return reasoning.supported !== false
  }
  if (model?.capabilities?.thinking === true || model?.reasoning === true) return true
  const variants = Array.isArray(model?.variants) ? model.variants : []
  return variants.some((variant) => {
    const settings = isObject(variant?.settings) ? variant.settings : {}
    return Boolean(
      settings.reasoningEffort ||
        settings.reasoning ||
        settings.thinking ||
        (Array.isArray(settings.include) && settings.include.includes("reasoning.encrypted_content")),
    )
  })
}

function providerVendorForOpenCodeModel(providerId, model) {
  const haystack = `${providerId} ${model?.id || ""} ${model?.modelID || ""} ${model?.family || ""}`.toLowerCase()
  if (haystack.includes("claude") || haystack.includes("anthropic") || providerId === "anthropic") return "anthropic"
  if (haystack.includes("gemini") || haystack.includes("gemma") || haystack.includes("google") || providerId === "google") {
    return "google"
  }
  return "openai"
}

function openCodeCatalogCost(model) {
  const read = (value) => {
    const number = Number(value)
    return Number.isFinite(number) && number >= 0 ? number : 0
  }
  const candidates = Array.isArray(model?.cost) ? model.cost : []
  for (const candidate of candidates) {
    if (!isObject(candidate)) continue
    const input = Number(candidate.input)
    const output = Number(candidate.output)
    if (!Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) continue
    const cache = isObject(candidate.cache) ? candidate.cache : {}
    return {
      input,
      output,
      cacheRead: read(candidate.cache_read ?? candidate.cacheRead ?? cache.read),
      cacheWrite: read(candidate.cache_write ?? candidate.cacheWrite ?? cache.write),
    }
  }
  const textCost = isObject(model?.cost?.text) ? model.cost.text : undefined
  if (textCost) {
    const inputPrice = isObject(textCost.input) ? textCost.input.price : textCost.input
    const outputPrice = isObject(textCost.output) ? textCost.output.price : textCost.output
    const input = Number(inputPrice)
    const output = Number(outputPrice)
    if (Number.isFinite(input) && Number.isFinite(output) && input >= 0 && output >= 0) {
      const inputInfo = isObject(textCost.input) ? textCost.input : {}
      const outputInfo = isObject(textCost.output) ? textCost.output : {}
      return {
        input,
        output,
        cacheRead: read(inputInfo.cache?.read ?? inputInfo.cache_read ?? inputInfo.cacheRead),
        cacheWrite: read(outputInfo.cache?.write ?? outputInfo.cache_write ?? outputInfo.cacheWrite),
      }
    }
  }
  return undefined
}

function mapOpenCodeCatalogModel({ providerId, providerLabel, model, gatewayId }) {
  const upstreamId = String(model.modelID || model.id)
  const name = typeof model.name === "string" && model.name.trim() ? model.name.trim() : String(model.id)
  const inputs = collectModelInputTypes(model)
  const limit = isObject(model.limit) ? model.limit : {}
  const contextCandidate = Number(limit.input ?? limit.context)
  const maxTokens =
    Number.isFinite(contextCandidate) && contextCandidate > 0 ? Math.round(contextCandidate) : 128000
  const outputCandidate = Number(limit.output)
  const maxOutputTokens =
    Number.isFinite(outputCandidate) && outputCandidate > 0 ? Math.round(outputCandidate) : 32768
  const supportsThinking = modelSupportsReasoning(model)
  const reasoningEfforts = Array.isArray(model?.capabilities?.reasoning?.effort)
    ? uniqueStrings(model.capabilities.reasoning.effort.map(String))
    : Array.isArray(model?.variants)
      ? uniqueStrings(
          model.variants
            .map((variant) => (isObject(variant?.settings) ? variant.settings.reasoningEffort : undefined))
            .filter(Boolean)
            .map(String),
        )
      : []
  const cost = openCodeCatalogCost(model)
  const vendor = providerVendorForOpenCodeModel(providerId, model)
  const label =
    providerLabel ||
    GENERIC_PROVIDER_DEFAULTS[providerId]?.label ||
    PROVIDER_DEFAULTS[providerId]?.label ||
    providerId
  return {
    modelId: gatewayId,
    displayName: `${label} · ${name}`,
    description:
      typeof model.description === "string" && model.description
        ? model.description.slice(0, 240)
        : `OpenCode ${label} model ${model.id}`,
    provider: vendor,
    maxTokens,
    maxOutputTokens,
    supportsThinking,
    ...(supportsThinking ? { thinkingBudget: -1 } : {}),
    ...(supportsThinking && vendor !== "google" ? { supportsThoughtCirculation: true } : {}),
    supportsImages: inputs.has("image"),
    supportsPdf: inputs.has("pdf"),
    supportsVideo: inputs.has("video"),
    ...(reasoningEfforts.length > 0 ? { reasoningEfforts } : {}),
    ...(cost ? { cost } : {}),
  }
}

function mapCodexCatalogModel(model) {
  const slug = String(model?.id ?? "").trim()
  const name = typeof model?.name === "string" && model.name.trim() ? model.name.trim() : slug
  const modalities = Array.isArray(model?.inputModalities) ? model.inputModalities : ["text"]
  const reasoningEfforts = Array.isArray(model?.supportedReasoningEfforts) ? model.supportedReasoningEfforts : []
  const supportsThinking = reasoningEfforts.length > 0
  return {
    modelId: `${CODEX_PROVIDER_ID}/${slug}`,
    displayName: `Codex \u00b7 ${name}`,
    description:
      typeof model?.description === "string" && model.description.trim()
        ? model.description.trim().slice(0, 240)
        : `Codex ChatGPT model ${slug}`,
    provider: "openai",
    maxTokens: 272000,
    maxOutputTokens: 32768,
    supportsThinking,
    ...(supportsThinking ? { thinkingBudget: -1 } : {}),
    supportsImages: modalities.includes("image"),
    supportsPdf: false,
    supportsVideo: false,
  }
}

function codexCatalogDescriptors(models) {
  const descriptors = []
  for (const model of Array.isArray(models) ? models : []) {
    const slug = String(model?.id ?? "").trim()
    if (!slug) continue
    const antigravity = mapCodexCatalogModel(model)
    descriptors.push({
      id: antigravity.modelId,
      upstreamId: slug,
      protocol: "codex-app-server",
      providerId: CODEX_PROVIDER_ID,
      providerLabel: "Codex (ChatGPT)",
      baseURL: "",
      apiKey: "",
      authType: "none",
      headers: {},
      body: {},
      compatibility: {},
      limit: {},
      inputs: ATTACHMENT_KINDS.filter((kind) => Array.isArray(model?.inputModalities) && model.inputModalities.includes(kind)),
      antigravity,
    })
  }
  return descriptors
}

function mapChatGptCatalogModel(model) {
  return {
    modelId: `${CHATGPT_PROVIDER_ID}/${model.id}`,
    displayName: `ChatGPT plan \u00b7 ${model.name}`,
    description: (model.description.trim() || `${model.name} using your ChatGPT plan`).slice(0, 240),
    provider: "openai",
    maxTokens: model.context || 272000,
    maxOutputTokens: 32768,
    supportsThinking: model.reasoning,
    ...(model.reasoning ? { thinkingBudget: -1 } : {}),
    supportsImages: model.inputModalities.includes("image"),
    supportsPdf: false,
    supportsVideo: false,
  }
}

function chatGptCatalogDescriptors(models) {
  return models.map((model) => ({
    id: `${CHATGPT_PROVIDER_ID}/${model.id}`,
    upstreamId: model.id,
    protocol: "chatgpt-responses",
    providerId: CHATGPT_PROVIDER_ID,
    providerLabel: "ChatGPT plan",
    baseURL: "",
    apiKey: "",
    authType: "none",
    headers: {},
    body: {},
    compatibility: {},
    limit: {},
    inputs: ["pdf", ...(model.inputModalities.includes("image") ? ["image"] : [])],
    antigravity: mapChatGptCatalogModel(model),
  }))
}

function mapAntigravityCatalogModel(model) {
  return {
    modelId: `${ANTIGRAVITY_PROVIDER_ID}/${model.id}`,
    displayName: `Antigravity \u00b7 ${model.name}`,
    description: `${model.name} via Antigravity ACP (official agy acp runtime)`.slice(0, 240),
    provider: model.provider || "google",
    maxTokens: model.context || 200000,
    maxOutputTokens: model.output || 32768,
    supportsThinking: model.supportsThinking !== false,
    ...(model.supportsThinking !== false ? { thinkingBudget: -1 } : {}),
    supportsImages: Boolean(model.supportsImages),
    supportsPdf: Boolean(model.supportsPdf),
    supportsVideo: Boolean(model.supportsVideo),
  }
}

function antigravityCatalogDescriptors(models, options = {}) {
  const acpMode = resolveAntigravityAcpMode(options.antigravityAcpMode, process.env)
  return models.map((model) => ({
    id: `${ANTIGRAVITY_PROVIDER_ID}/${model.id}`,
    upstreamId: model.id,
    protocol: "antigravity-acp",
    providerId: ANTIGRAVITY_PROVIDER_ID,
    providerLabel: "Antigravity (ACP)",
    acpMode,
    baseURL: "",
    apiKey: "",
    authType: "none",
    headers: {},
    body: {},
    compatibility: {},
    limit: {},
    variant: model.defaultVariant || "",
    inputs: ATTACHMENT_KINDS.filter((kind) => model.modelInfo?.inputModalities?.includes(kind)),
    modelInfo: model.modelInfo,
    antigravity: mapAntigravityCatalogModel(model),
  }))
}

// Providers ATool supplies itself instead of discovering them in OpenCode.
// codex/* uses `codex app-server` isolated dynamic tools so the calling harness keeps its prompt and tools;
// chatgpt/* uses Sign in with ChatGPT against the Responses API;
// antigravity/* runs through official `agy acp` (ACP) for Claude Code and Codex.
const BRIDGED_PROVIDERS = [
  {
    id: CODEX_PROVIDER_ID,
    name: "Codex (ChatGPT)",
    label: "Codex",
    protocol: "codex-app-server",
    hint: ". Install/sign in to Codex CLI (codex login).",
    load: async () => {
      const models = await discoverCodexModels({ env: process.env, timeoutMs: 12_000 })
      return { descriptors: codexCatalogDescriptors(models), total: models.length }
    },
  },
  {
    id: CHATGPT_PROVIDER_ID,
    name: "ChatGPT plan",
    label: "ChatGPT plan",
    protocol: "chatgpt-responses",
    hint: "",
    load: async () => {
      const models = await discoverChatGptModels()
      return { descriptors: chatGptCatalogDescriptors(models), total: models.length }
    },
  },
  {
    id: ANTIGRAVITY_PROVIDER_ID,
    name: "Antigravity",
    label: "Antigravity",
    protocol: "antigravity-acp",
    optIn: true,
    hint: ". Sign in with `agy login` and sync models in OpenCode first.",
    load: async (options = {}) => {
      if (!hasAgyBinary()) throw new Error("the Antigravity CLI (agy) is not installed")
      const models = discoverAntigravityModels({ env: process.env })
      const descriptors = antigravityCatalogDescriptors(models, options)
      return {
        descriptors,
        total: models.length,
        protocol: descriptors[0]?.protocol || "antigravity-acp",
        name: descriptors[0]?.providerLabel || "Antigravity (ACP)",
      }
    },
  },
]
const BRIDGED_PROVIDER_IDS = new Set(BRIDGED_PROVIDERS.map((bridge) => bridge.id))

async function discoverBridgedCatalog(bridge, options) {
  const { descriptors, total, protocol, name } = await bridge.load(options).catch((error) => {
    throw new Error(
      `${bridge.label} models unavailable: ${error instanceof Error ? error.message : String(error)}${bridge.hint}`,
    )
  })
  if (descriptors.length === 0) throw new Error(`${bridge.label} returned no visible models for this account.`)
  let ordered = descriptors
  if (Array.isArray(options.modelsFilter) && options.modelsFilter.length > 0) {
    const matched = descriptors
      .map((entry, index) => ({ entry, index, match: modelFilterIndex(entry, options.modelsFilter) }))
      .filter((item) => item.match >= 0)
    if (matched.length === 0) {
      throw new Error(
        `No ${bridge.label} models matched --models ${options.modelsFilter.join(",")} (available: ${descriptors
          .map((entry) => entry.id)
          .join(", ")})`,
      )
    }
    matched.sort((a, b) => a.match - b.match || a.index - b.index)
    ordered = matched.map((item) => item.entry)
  }
  const selected = ordered.slice(0, options.maxModels)
  return {
    service: undefined,
    catalog: selected,
    totalMatches: ordered.length,
    summaries: [
      {
        id: bridge.id,
        name: name || bridge.name,
        protocol: protocol || bridge.protocol,
        compatible: descriptors.length,
        selected: selected.length,
        total,
      },
    ],
    skipped: [],
  }
}

function wildcardPattern(pattern) {
  const escaped = String(pattern)
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
  return new RegExp(`^${escaped}$`, "i")
}

function modelFilterIndex(entry, patterns) {
  if (!patterns || patterns.length === 0) return 0
  for (let index = 0; index < patterns.length; index++) {
    const pattern = patterns[index]
    if (pattern.includes("*")) {
      const regex = wildcardPattern(pattern)
      if (regex.test(entry.id) || regex.test(entry.upstreamId)) return index
    } else if (
      pattern === entry.id ||
      pattern === entry.upstreamId ||
      pattern === `${entry.providerId}/${entry.upstreamId}`
    ) {
      return index
    }
  }
  return -1
}

// Full-harness protocols (including codex-app-server, opencode-session via
// ATool's context hook and chatgpt-responses) preserve the calling app's
// system prompt and tools. Only explicit textOnly entries lack client tools.
function isTextOnlyBridge(entry) {
  return entry?.textOnly === true
}

function roundRobinGroups(groups) {
  const result = []
  const cursors = groups.map(() => 0)
  let added = true
  while (added) {
    added = false
    for (let groupIndex = 0; groupIndex < groups.length; groupIndex++) {
      const group = groups[groupIndex]
      const cursor = cursors[groupIndex]
      if (cursor < group.length) {
        result.push(group[cursor])
        cursors[groupIndex] = cursor + 1
        added = true
      }
    }
  }
  return result
}

async function discoverOpenCodeCatalog(options) {
  const bridge = BRIDGED_PROVIDERS.find((item) => item.id === options.provider)
  if (bridge) return discoverBridgedCatalog(bridge, options)
  const service = await readOpenCodeService()
  const [providerListRaw, modelListRaw, credentialListRaw, configDocsRaw] = await Promise.all([
    openCodeServiceGet(service, "/api/provider"),
    openCodeServiceGet(service, "/api/model"),
    openCodeServiceGet(service, "/api/credential").catch(() => []),
    openCodeServiceGet(service, "/api/config").catch(() => []),
  ])
  const providerList = Array.isArray(providerListRaw) ? providerListRaw : []
  const modelList = Array.isArray(modelListRaw) ? modelListRaw : []
  const credentialList = Array.isArray(credentialListRaw) ? credentialListRaw : []
  const configDocs = Array.isArray(configDocsRaw) ? configDocsRaw : []
  if (providerList.length === 0 && modelList.length === 0) {
    throw new Error(
      "OpenCode returned no providers or models. Finish sign-in in OpenCode or check that this OpenCode V2 server exposes /api/model and /api/provider.",
    )
  }
  const configProviders = collectConfigProviders(configDocs)
  const activeCredentials = buildActiveCredentialMap(credentialList)
  const providerConfigs = new Map()
  for (const provider of providerList) {
    if (provider && typeof provider.id === "string") providerConfigs.set(provider.id, provider)
  }
  const providerOrder = uniqueStrings([
    ...providerList.map((provider) => provider?.id),
    ...modelList.map((model) => model?.providerID),
  ])
  const targetOnly = options.provider !== ALL_PROVIDERS ? options.provider : null
  const includeSet = !targetOnly && options.providersFilter.length > 0 ? new Set(options.providersFilter) : null
  const excludeSet = new Set([...(options.excludeProviders || []), "antigravity"])
  if (targetOnly) excludeSet.delete(targetOnly)
  const disabledProviders = options.ignoreDisabledProviders ? new Set() : readDisabledProviders()
  const summaries = []
  const skipped = []
  const providerGroups = []
  const allCandidates = []

  if (targetOnly && !providerOrder.includes(targetOnly) && targetOnly !== ALL_PROVIDERS) {
    throw new Error(
      `unknown provider '${targetOnly}' in OpenCode (available: ${providerOrder.join(", ") || "none"})`,
    )
  }
  if (includeSet) {
    for (const requested of includeSet) {
      if (BRIDGED_PROVIDER_IDS.has(requested)) continue
      if (!providerOrder.includes(requested)) {
        skipped.push({ id: requested, reason: "not configured or active in OpenCode" })
      }
    }
  }

  for (const providerId of providerOrder) {
    if (!providerId) continue
    if (targetOnly && providerId !== targetOnly) continue
    if (!targetOnly && includeSet && !includeSet.has(providerId)) continue
    if (providerId === "antigravity") {
      // Its models come from `agy` below, never from OpenCode.
      if (!options.includeAntigravity) skipped.push({ id: "antigravity", reason: "excluded (add --include-antigravity)" })
      continue
    }
    // These may point back at this gateway, so they are never proxied from OpenCode.
    if (BRIDGED_PROVIDER_IDS.has(providerId)) continue
    if (!targetOnly && disabledProviders.has(providerId)) {
      skipped.push({
        id: providerId,
        reason: `disabled (enable with --enable-provider ${providerId})`,
      })
      continue
    }
    if (excludeSet.has(providerId)) {
      skipped.push({ id: providerId, reason: "excluded by --exclude-providers" })
      continue
    }
    const providerConfig = providerConfigs.get(providerId) || { id: providerId, name: providerId }
    const configProvider = configProviders[providerId] || {}
    const providerLabel =
      providerConfig.name ||
      configProvider.name ||
      GENERIC_PROVIDER_DEFAULTS[providerId]?.label ||
      PROVIDER_DEFAULTS[providerId]?.label ||
      providerId
    const rawModels = modelList.filter(
      (model) =>
        model &&
        model.providerID === providerId &&
        model.enabled !== false &&
        (!model.type || model.type === "chat"),
    )
    if (rawModels.length === 0) {
      skipped.push({ id: providerId, reason: "no enabled chat models" })
      continue
    }
    const descriptors = []
    const modelReasons = []
    for (const model of rawModels) {
      // OpenCode's server refuses its free models unless OpenCode itself runs the task.
      const protocolInfo =
        providerId === "opencode" && isFreeTierConsoleModel(model)
          ? { protocol: "unsupported", reason: "OpenCode only lets its free models run in OpenCode; use /use in Antigravity or opencode-delegate" }
          : detectProviderProtocol(providerId, providerConfig, configProvider, model)
      if (protocolInfo.protocol === "unsupported") {
        modelReasons.push(protocolInfo.reason)
        continue
      }
      const route = resolveCatalogRoute({ providerId, protocolInfo, providerConfig, configProvider, model, activeCredentials })
      const compatibility = mergeRawObject(
        configProvider.compatibility,
        providerConfig.compatibility,
        model.compatibility,
      )
      const gatewayId = `${providerId}/${model.id}`
      const antigravity = mapOpenCodeCatalogModel({
        providerId,
        providerLabel,
        model,
        gatewayId,
      })
      descriptors.push({
        id: gatewayId,
        upstreamId: String(model.modelID || model.id),
        ...route,
        providerId,
        providerLabel,
        compatibility,
        limit: isObject(model.limit) ? model.limit : {},
        ...declaredInputs(model),
        ...(Array.isArray(model.capabilities?.reasoning?.effort) ? { efforts: model.capabilities.reasoning.effort } : {}),
        ...(typeof model?.experimental?.defaultVariant === "string" && model.experimental.defaultVariant.trim()
          ? { variant: model.experimental.defaultVariant.trim() }
          : {}),
        antigravity,
      })
    }
    if (descriptors.length === 0) {
      const reason = uniqueStrings(modelReasons).slice(0, 2).join("; ") || "no compatible chat models"
      skipped.push({ id: providerId, reason })
      continue
    }
    const summary = {
      id: providerId,
      name: providerLabel,
      protocol: descriptors[0].protocol,
      compatible: descriptors.length,
      selected: 0,
      total: rawModels.length,
    }
    summaries.push(summary)
    providerGroups.push({ summary, descriptors })
    for (const descriptor of descriptors) allCandidates.push(descriptor)
  }

  if (options.provider === ALL_PROVIDERS) {
    const userExcludeSet = new Set(options.excludeProviders || [])
    for (const bridge of BRIDGED_PROVIDERS) {
      if (bridge.optIn && !options.includeAntigravity && !(includeSet && includeSet.has(bridge.id))) {
        continue
      }
      if (includeSet && !includeSet.has(bridge.id)) continue
      if (userExcludeSet.has(bridge.id)) {
        skipped.push({ id: bridge.id, reason: "excluded by --exclude-providers" })
        continue
      }
      if (disabledProviders.has(bridge.id)) {
        skipped.push({ id: bridge.id, reason: `disabled (enable with --enable-provider ${bridge.id})` })
        continue
      }
      try {
        const { descriptors, total, protocol, name } = await bridge.load(options)
        if (descriptors.length === 0) {
          skipped.push({ id: bridge.id, reason: `no visible ${bridge.label} models` })
          continue
        }
        const summary = {
          id: bridge.id,
          name: name || bridge.name,
          protocol: protocol || bridge.protocol,
          compatible: descriptors.length,
          selected: 0,
          total,
        }
        summaries.push(summary)
        providerGroups.push({ summary, descriptors })
        allCandidates.push(...descriptors)
      } catch (error) {
        skipped.push({
          id: bridge.id,
          reason: `${bridge.label} unavailable (${error instanceof Error ? error.message : String(error)})`,
        })
      }
    }
  }

  if (allCandidates.length === 0) {
    const details = skipped.map((item) => `${item.id}: ${item.reason}`).join("; ")
    throw new Error(`No compatible provider models were found${details ? ` (${details})` : ""}.`)
  }

  let ordered
  if (options.modelsFilter.length > 0) {
    const matched = allCandidates
      .map((entry, index) => ({ entry, index, match: modelFilterIndex(entry, options.modelsFilter) }))
      .filter((item) => item.match >= 0)
    if (matched.length === 0) {
      throw new Error(
        `No OpenCode models matched --models ${options.modelsFilter.join(",")} (available: ${allCandidates
          .slice(0, 12)
          .map((entry) => entry.id)
          .join(", ")}${allCandidates.length > 12 ? ", ..." : ""})`,
      )
    }
    matched.sort((a, b) => a.match - b.match || a.index - b.index)
    ordered = matched.map((item) => item.entry)
  } else if (providerGroups.length > 1) {
    ordered = [false, true].flatMap((textOnly) =>
      roundRobinGroups(
        providerGroups
          .map((group) => group.descriptors.filter((entry) => isTextOnlyBridge(entry) === textOnly))
          .filter((descriptors) => descriptors.length > 0),
      ),
    )
  } else {
    ordered = [...allCandidates]
  }
  const selected = ordered.slice(0, options.maxModels)
  for (const entry of selected) {
    const summary = providerGroups.find((group) => group.summary.id === entry.providerId)?.summary
    if (summary) summary.selected += 1
  }
  return {
    service,
    catalog: selected,
    totalMatches: ordered.length,
    summaries,
    skipped,
  }
}

// ---------------------------------------------------------------------------
// HTTP gateway
// ---------------------------------------------------------------------------

function sendJson(res, status, payload) {
  if (res.writableEnded || res.destroyed) return
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" })
  res.end(JSON.stringify(payload))
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on("data", (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        // Keep reading without storing so the client can receive the answer.
        chunks.length = 0
        const error = new Error("Request body is too large")
        error.status = 413
        reject(error)
        if (size > MAX_BODY_BYTES * 4) req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8")
      if (!raw.trim()) {
        resolve({})
        return
      }
      try {
        const parsed = JSON.parse(raw)
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          const error = new Error("Request body must be a JSON object")
          error.status = 400
          reject(error)
          return
        }
        if (parsed.model !== undefined && typeof parsed.model !== "string") {
          reject(Object.assign(new Error("model must be a string"), { status: 400 }))
          return
        }
        resolve(parsed)
      } catch (error) {
        const wrapped = new Error(`Invalid JSON body: ${error instanceof Error ? error.message : String(error)}`)
        wrapped.status = 400
        reject(wrapped)
      }
    })
    req.on("error", reject)
  })
}

function tokenMatches(value, token) {
  const actual = Buffer.from(String(value ?? ""))
  const expected = Buffer.from(String(token ?? ""))
  return actual.length === expected.length && actual.length > 0 && crypto.timingSafeEqual(actual, expected)
}

function authorized(req, token) {
  // Fail closed: a gateway with no configured token is not open to everyone.
  if (typeof token !== "string" || token.length === 0) return false
  const authorization = String(req.headers.authorization ?? "")
  if (authorization.startsWith("Bearer ") && tokenMatches(authorization.slice(7), token)) return true
  return tokenMatches(req.headers["x-api-key"], token)
}

function fallbackSessionId(body) {
  try {
    const messages = Array.isArray(body?.messages) ? body.messages : []
    const firstUser = messages.find((message) => message?.role === "user")
    const seed = JSON.stringify(firstUser ?? messages[0] ?? body?.model ?? "opencode")
    const digest = crypto.createHash("sha256").update(seed).digest("hex").slice(0, 24)
    return `ses_${digest}`
  } catch {
    return `ses_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`
  }
}

function normalizeSessionId(value) {
  const raw = String(value ?? "").trim()
  if (!raw) return ""
  if (/^ses_[A-Za-z0-9_-]+$/.test(raw)) return raw
  return `ses_${crypto.createHash("sha256").update(raw).digest("hex").slice(0, 24)}`
}

function sessionIdFor(req, body) {
  // ATool's direct mode sends one fixed ID for everything, and programs opened back then
  // keep sending it. It does not tell conversations apart.
  const shared = String(req.headers["x-opencode-session"] || "").startsWith("ses_atool_")
  const header =
    (!shared && req.headers["x-opencode-session"]) ||
    req.headers["session-id"] ||
    req.headers["thread-id"] ||
    req.headers["x-antigravity-conversation-id"] ||
    req.headers["x-antigravity-session-id"] ||
    req.headers["x-claude-code-session-id"] ||
    req.headers["x-session-affinity"] ||
    body?.prompt_cache_key ||
    body?.client_metadata?.thread_id ||
    body?.client_metadata?.threadId
  if (typeof header === "string" && header.trim()) return normalizeSessionId(header)
  return fallbackSessionId(body)
}

function anthropicSystemText(system) {
  if (typeof system === "string") return system
  if (!Array.isArray(system)) return ""
  return system
    .map((block) => (block && typeof block === "object" && typeof block.text === "string" ? block.text : ""))
    .filter(Boolean)
    .join("\n")
}

/** Turns attachments this model does not accept into text it can read. */
function fitPart(part, inputs) {
  if (part.kind === "text" || part.kind === "unknown" || attachmentText(part) !== undefined) return part
  return inputs.has(part.kind === "file" ? "pdf" : part.kind) ? part : { kind: "text", text: attachmentAsText(part) }
}

/** Whether a Messages request only carries attachments its model accepts. */
function fitsNatively(body, inputs) {
  const fits = (content) =>
    !Array.isArray(content) ||
    content.every((block) => (block?.type === "tool_result" ? fits(block.content) : readParts([block]).every((part) => fitPart(part, inputs) === part)))
  return (Array.isArray(body?.messages) ? body.messages : []).every((message) => fits(message?.content))
}

// Chat Completions tool messages only carry text, so attachments returned by tools
// travel in a user message placed right after the tool results.
function splitToolOutput(content, inputs) {
  if (typeof content === "string") return { text: content, attachments: [] }
  if (!Array.isArray(content)) return { text: content == null ? "" : JSON.stringify(content), attachments: [] }
  const texts = []
  const attachments = []
  for (const item of content) {
    for (const part of readParts([item]).map((read) => fitPart(read, inputs))) {
      if (part.kind === "unknown") texts.push(JSON.stringify(item))
      else if (part.kind === "text" || attachmentText(part) !== undefined) texts.push(attachmentAsText(part))
      else {
        attachments.push(part)
        texts.push(`[${part.name || part.kind} attached in the next message]`)
      }
    }
  }
  return { text: texts.join("\n"), attachments }
}

function toolAttachmentParts(attachments) {
  return attachments.length > 0 ? [{ kind: "text", text: TOOL_ATTACHMENTS_TEXT }, ...attachments] : []
}

function anthropicMessagesToOpenAI(body, inputs) {
  const messages = []
  const system = anthropicSystemText(body?.system).trim()
  if (system) messages.push({ role: "system", content: system })
  for (const message of Array.isArray(body?.messages) ? body.messages : []) {
    if (!message || typeof message !== "object") continue
    const role = message.role === "assistant" ? "assistant" : message.role === "system" ? "system" : "user"
    if (typeof message.content === "string") {
      if (message.content.trim()) messages.push({ role, content: message.content })
      continue
    }
    if (!Array.isArray(message.content)) continue
    const blocks = message.content.filter((block) => block && typeof block === "object")
    if (role === "assistant") {
      const assistant = { role: "assistant", content: textOf(blocks) || null }
      const toolCalls = blocks
        .filter((block) => block.type === "tool_use")
        .map((block) => ({
          id: block.id || `toolu_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`,
          type: "function",
          function: { name: String(block.name || "tool"), arguments: JSON.stringify(block.input ?? {}) },
        }))
      if (toolCalls.length > 0) assistant.tool_calls = toolCalls
      for (const block of blocks) {
        const field = block.type === "thinking" ? reasoningFieldFor(block.signature, body.model) : undefined
        if (field && block.thinking) assistant[field] = (assistant[field] || "") + block.thinking
      }
      if (assistant.content !== null || toolCalls.length > 0) messages.push(assistant)
      continue
    }
    const attachments = []
    for (const block of blocks.filter((item) => item.type === "tool_result")) {
      const output = splitToolOutput(block.content, inputs)
      attachments.push(...output.attachments)
      messages.push({
        role: "tool",
        tool_call_id: String(block.tool_use_id || block.id || ""),
        content: output.text,
        ...(block.is_error === true ? { is_error: true } : {}),
      })
    }
    const own = readParts(blocks.filter((item) => item.type !== "tool_result")).map((part) => fitPart(part, inputs))
    const parts = [...toolAttachmentParts(attachments), ...own]
    if (parts.length > 0) messages.push({ role, content: chatContent(parts) })
  }
  return messages
}

function anthropicToolsToOpenAI(tools) {
  const out = []
  for (const tool of Array.isArray(tools) ? tools : []) {
    if (!tool || typeof tool !== "object") continue
    if (tool.type && tool.type !== "custom" && !tool.name) continue
    if (typeof tool.name !== "string" || !tool.name.trim()) continue
    const schema =
      tool.input_schema && typeof tool.input_schema === "object"
        ? tool.input_schema
        : { type: "object", properties: {} }
    out.push({
      type: "function",
      function: {
        name: tool.name,
        ...(typeof tool.description === "string" ? { description: tool.description } : {}),
        parameters: schema,
        ...(typeof tool.strict === "boolean" ? { strict: tool.strict } : {}),
      },
    })
  }
  return out
}

function anthropicToolChoiceToOpenAI(toolChoice) {
  if (!toolChoice || typeof toolChoice !== "object") return undefined
  if (toolChoice.type === "auto") return "auto"
  if (toolChoice.type === "any") return "required"
  if (toolChoice.type === "none") return "none"
  if (toolChoice.type === "tool" && typeof toolChoice.name === "string") {
    return { type: "function", function: { name: toolChoice.name } }
  }
  return undefined
}

function buildOpenAIFromAnthropic(body, inputs, entry) {
  const request = {
    model: String(body?.model ?? ""),
    messages: anthropicMessagesToOpenAI(body, inputs),
    stream: body?.stream === true,
  }
  // Many providers only report streaming usage when asked.
  if (request.stream) request.stream_options = { include_usage: true }
  if (Number.isFinite(Number(body?.max_tokens))) request.max_tokens = Number(body.max_tokens)
  if (Number.isFinite(Number(body?.temperature))) request.temperature = Number(body.temperature)
  if (Number.isFinite(Number(body?.top_p))) request.top_p = Number(body.top_p)
  if (Array.isArray(body?.stop_sequences) && body.stop_sequences.length > 0) request.stop = body.stop_sequences
  const effort =
    typeof body?.output_config?.effort === "string" && body.output_config.effort.trim()
      ? body.output_config.effort.trim()
      : typeof body?.reasoning_effort === "string" && body.reasoning_effort.trim()
        ? body.reasoning_effort.trim()
        : ""
  if (effort) request.reasoning_effort = effort
  const tools = anthropicToolsToOpenAI(body?.tools)
  if (tools.length > 0) request.tools = tools
  const toolChoice = anthropicToolChoiceToOpenAI(body?.tool_choice)
  if (toolChoice !== undefined) request.tool_choice = toolChoice
  if (tools.length > 0 && body?.tool_choice?.disable_parallel_tool_use === true) request.parallel_tool_calls = false
  const format = body?.output_config?.format ?? body?.output_format
  if (format?.type === "json_schema" && format.schema) {
    request.response_format = { type: "json_schema", json_schema: { name: "answer", schema: format.schema } }
  }
  // Not a Chat Completions field, so strict compatible providers reject it.
  if (entry && entry.protocol !== "openai-chat" && Number.isFinite(body?.top_k)) request.top_k = body.top_k
  return request
}

function anthropicStopReason(finishReason, hasToolUse) {
  // A call cut by the output limit has incomplete arguments, so the limit wins.
  if (finishReason === "length") return "max_tokens"
  if (hasToolUse || finishReason === "tool_calls" || finishReason === "function_call") return "tool_use"
  return finishReason === "content_filter" ? "refusal" : "end_turn"
}

const REASONING_FIELDS = ["reasoning_content", "reasoning", "reasoning_text"]

/** Reasoning in a message or delta, with the field name its provider uses. */
function findReasoning(message) {
  const field = REASONING_FIELDS.find((name) => typeof message?.[name] === "string" && message[name])
  return field ? { field, text: message[field] } : undefined
}

function generatedImageNote(image) {
  const url = String(image?.image_url?.url || "")
  return url.startsWith("data:") ? "[The model returned an image that this app cannot show]" : `[Image: ${url}]`
}

/** Text of an answer, naming the images this app has no way to display. */
function answerText(message) {
  const images = Array.isArray(message?.images) ? message.images.map(generatedImageNote) : []
  return [typeof message?.content === "string" ? message.content : textOf(message?.content), ...images].filter(Boolean).join("\n")
}

function wantsThinking(body) {
  return body?.thinking?.type === "enabled" || body?.thinking?.type === "adaptive"
}

// OpenAI counts cached tokens inside prompt_tokens; Anthropic reports them apart.
function anthropicUsageFromChat(usage) {
  const prompt = Number(usage?.prompt_tokens) || 0
  const cached = Math.min(prompt, Number(usage?.prompt_tokens_details?.cached_tokens) || 0)
  return {
    input_tokens: prompt - cached,
    cache_read_input_tokens: cached,
    output_tokens: Number(usage?.completion_tokens) || 0,
  }
}

function openAIResponseToAnthropic(responseBody, requestedModel, thinking) {
  const choice = responseBody?.choices?.[0]
  const message = choice?.message && typeof choice.message === "object" ? choice.message : {}
  const content = []
  const reasoning = thinking ? findReasoning(message) : undefined
  if (reasoning) content.push({ type: "thinking", thinking: reasoning.text, signature: atoolSignature(reasoning.field, requestedModel) })
  const text = answerText(message)
  if (text) content.push({ type: "text", text })
  for (const toolCall of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
    const rawArguments = toolCall?.function?.arguments
    let input = {}
    if (typeof rawArguments === "string" && rawArguments.trim()) {
      try {
        const parsed = JSON.parse(rawArguments)
        input = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : { value: parsed }
      } catch {
        input = { raw: rawArguments }
      }
    }
    content.push({
      type: "tool_use",
      id: toolCall?.id || `toolu_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`,
      name: String(toolCall?.function?.name || "tool"),
      input,
    })
  }
  const hasToolUse = content.some((block) => block.type === "tool_use")
  return {
    id: `msg_${crypto.randomUUID().replace(/-/g, "")}`,
    type: "message",
    role: "assistant",
    model: requestedModel || responseBody?.model || "",
    content,
    stop_reason: anthropicStopReason(choice?.finish_reason, hasToolUse),
    stop_sequence: null,
    usage: anthropicUsageFromChat(responseBody?.usage),
  }
}

function upstreamFailure(status, text) {
  let message = text || `Upstream returned ${status}`
  try {
    const parsed = JSON.parse(text)
    message = parsed?.error?.message || parsed?.message || message
  } catch {}
  return String(message).slice(0, 500)
}

async function relayOpenAIToAnthropicStream({ upstream, res, requestedModel, thinking }) {
  if (!upstream.ok) {
    const text = await upstream.text().catch(() => "")
    sendJson(res, upstream.status || 502, {
      type: "error",
      error: { type: "api_error", message: upstreamFailure(upstream.status, text) },
    })
    return
  }
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    connection: "keep-alive",
  })
  const send = (type, payload) => {
    if (!res.writableEnded && !res.destroyed) res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`)
  }
  send("message_start", {
    message: {
      id: `msg_${crypto.randomUUID().replace(/-/g, "")}`,
      type: "message",
      role: "assistant",
      model: requestedModel,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 0 },
    },
  })
  // Models can think for minutes without writing anything.
  const ping = setInterval(() => send("ping", {}), 15_000)
  ping.unref?.()
  let blocks = 0
  let open
  const closeOpen = () => {
    if (!open) return
    if (open.type === "thinking") send("content_block_delta", { index: open.index, delta: { type: "signature_delta", signature: open.signature } })
    send("content_block_stop", { index: open.index })
    open = undefined
  }
  const write = (type, text, signature) => {
    if (open?.type !== type) {
      closeOpen()
      open = { type, index: blocks++, signature }
      send("content_block_start", { index: open.index, content_block: type === "thinking" ? { type, thinking: "", signature: "" } : { type, text: "" } })
    }
    send("content_block_delta", { index: open.index, delta: type === "thinking" ? { type: "thinking_delta", thinking: text } : { type: "text_delta", text } })
  }
  const calls = new Map()
  const startCall = (call) => {
    call.started = true
    call.index = blocks++
    send("content_block_start", { index: call.index, content_block: { type: "tool_use", id: call.id, name: call.name || "tool", input: {} } })
  }
  let finishReason = null
  let usage
  try {
    for await (const chunk of readChatStream(upstream)) {
      if (chunk.usage && typeof chunk.usage === "object") usage = chunk.usage
      for (const { delta, finish_reason: reason } of chunk.choices) {
        if (reason) finishReason = reason
        const reasoning = thinking ? findReasoning(delta) : undefined
        if (reasoning) write("thinking", reasoning.text, atoolSignature(reasoning.field, requestedModel))
        const text = answerText(delta)
        if (text) write("text", text)
        for (const toolDelta of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
          const key = toolCallKey(toolDelta, calls)
          let call = calls.get(key)
          if (!call) {
            closeOpen()
            call = { id: `toolu_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`, name: "", started: false }
            calls.set(key, call)
          }
          const fn = toolDelta?.function && typeof toolDelta.function === "object" ? toolDelta.function : {}
          if (typeof toolDelta?.id === "string" && toolDelta.id) call.id = toolDelta.id
          // Names can come in pieces, but some providers repeat the whole name.
          if (typeof fn.name === "string" && fn.name !== call.name) call.name += fn.name
          // Wait for the arguments (or the end) before announcing the block.
          if (typeof fn.arguments === "string" && fn.arguments) {
            if (!call.started) startCall(call)
            send("content_block_delta", { index: call.index, delta: { type: "input_json_delta", partial_json: fn.arguments } })
          }
        }
      }
      await drained(res)
      if (res.destroyed) return
    }
    closeOpen()
    for (const call of calls.values()) {
      if (!call.started) startCall(call)
      send("content_block_stop", { index: call.index })
    }
    send("message_delta", {
      delta: { stop_reason: anthropicStopReason(finishReason, calls.size > 0), stop_sequence: null },
      usage: anthropicUsageFromChat(usage),
    })
    send("message_stop", {})
  } catch (error) {
    send("error", { error: { type: "api_error", message: error instanceof Error ? error.message : String(error) } })
  } finally {
    clearInterval(ping)
    if (!res.writableEnded) res.end()
  }
}

/**
 * Sends a Messages request unchanged to a provider that speaks Messages. Returns
 * false when the provider rejects the request, to retry it in the reduced form.
 */
async function relayNativeAnthropic(req, res, body, entry) {
  const controller = new AbortController()
  res.on("close", () => {
    if (!res.writableEnded) controller.abort()
  })
  const request = buildNativeAnthropicRequest(entry, body, req.headers, sessionIdFor(req, body))
  let upstream
  try {
    upstream = await fetch(request.url, {
      method: "POST",
      headers: request.headers,
      body: JSON.stringify(request.body),
      signal: controller.signal,
    })
  } catch (error) {
    if (controller.signal.aborted) return true
    sendJson(res, 502, {
      type: "error",
      error: { type: "api_error", message: `Could not reach ${entry.providerLabel || entry.providerId}: ${error instanceof Error ? error.message : String(error)}` },
    })
    return true
  }
  if (upstream.status === 400 || upstream.status === 422) {
    debug("native messages request rejected", { model: entry.id, detail: (await upstream.text().catch(() => "")).slice(0, 300) })
    return false
  }
  if (!upstream.ok) {
    const text = await upstream.text().catch(() => "")
    sendJson(res, answerStatus(upstream.status, text), { type: "error", error: { type: "api_error", message: upstreamFailure(upstream.status, text) } })
    return true
  }
  await relayRawResponse({
    upstream,
    res,
    stream: body.stream === true,
    controller,
    debug,
    requiredEnd: "message_stop",
    errorFrame: (message) => `event: error\ndata: ${JSON.stringify({ type: "error", error: { type: "api_error", message } })}\n\n`,
  })
  return true
}

// Stops upstream work (and plan usage) when the calling app cancels.
function clientAbortSignal(res) {
  const controller = new AbortController()
  res.on("close", () => {
    if (!res.writableEnded) controller.abort()
  })
  return controller.signal
}

// Set when this gateway serves one app over a private socket instead of a port.
let privateSocket = ""

function ownChatHost(req) {
  const raw = String(req.socket.localAddress || "127.0.0.1").replace(/^::ffff:/, "")
  if (raw === "0.0.0.0") return "127.0.0.1"
  if (raw === "::") return "[::1]"
  return raw.includes(":") ? `[${raw}]` : raw
}

/** Calls this gateway's own Chat Completions route over the transport it is listening on. */
function fetchOwnChatRoute(req, init) {
  const route = "/v1/chat/completions"
  if (!privateSocket) return fetch(`http://${ownChatHost(req)}:${req.socket.localPort}${route}`, init)
  if (process.versions.bun) return fetch(`http://atool.invalid${route}`, { ...init, unix: privateSocket })
  return new Promise((resolve, reject) => {
    const request = http.request(
      { socketPath: privateSocket, path: route, method: init.method, headers: init.headers, signal: init.signal },
      (response) => {
        const headers = Object.entries(response.headers).filter(([, value]) => typeof value === "string")
        resolve(new Response(Readable.toWeb(response), { status: response.statusCode, headers }))
      },
    )
    request.on("error", reject)
    request.end(init.body)
  })
}

async function handleAnthropicMessages(req, res, body, { token, entry, inputs }) {
  const requestedModel = String(body?.model ?? "").trim()
  if (!requestedModel) {
    sendJson(res, 400, {
      type: "error",
      error: { type: "invalid_request_error", message: "model is required" },
    })
    return
  }
  const openAIBody = buildOpenAIFromAnthropic(body, inputs, entry)
  if (!Array.isArray(openAIBody.messages) || openAIBody.messages.length === 0) {
    sendJson(res, 400, {
      type: "error",
      error: { type: "invalid_request_error", message: "messages are required" },
    })
    return
  }
  if (req.method === "POST" && req.url?.includes("/count_tokens")) {
    // Base64 media costs far fewer tokens than its text length suggests.
    const estimated = JSON.stringify(body, (key, value) =>
      key === "data" && typeof value === "string" && value.length > 6400 ? "x".repeat(6400) : value,
    )
    const approx = Math.max(1, Math.ceil(estimated.length / 4))
    sendJson(res, 200, { input_tokens: approx })
    return
  }
  if (entry?.protocol === "anthropic-messages" && fitsNatively(body, inputs) && (await relayNativeAnthropic(req, res, body, entry))) return
  const headers = { "Content-Type": "application/json" }
  if (token) headers.Authorization = `Bearer ${token}`
  let upstream
  try {
    upstream = await fetchOwnChatRoute(req, {
      method: "POST",
      headers,
      body: JSON.stringify(openAIBody),
      signal: clientAbortSignal(res),
    })
  } catch (error) {
    sendJson(res, 502, {
      type: "error",
      error: {
        type: "api_error",
        message: `Could not reach local gateway route: ${error instanceof Error ? error.message : String(error)}`,
      },
    })
    return
  }
  if (body.stream === true) {
    await relayOpenAIToAnthropicStream({ upstream, res, requestedModel, thinking: wantsThinking(body) })
    return
  }
  const text = await upstream.text().catch(() => "")
  if (!upstream.ok) {
    sendJson(res, upstream.status || 502, {
      type: "error",
      error: { type: "api_error", message: upstreamFailure(upstream.status, text) },
    })
    return
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    sendJson(res, 502, { type: "error", error: { type: "api_error", message: "Invalid upstream JSON" } })
    return
  }
  sendJson(res, 200, openAIResponseToAnthropic(parsed, requestedModel, wantsThinking(body)))
}

// ---------------------------------------------------------------------------
// OpenAI Responses API (Codex CLI / Codex Desktop custom provider)
// ---------------------------------------------------------------------------

function responsesInputToOpenAIMessages(body, inputs, toolMap) {
  const messages = []
  let toolAttachments = []
  let reasoning
  const flushToolAttachments = () => {
    if (toolAttachments.length > 0) messages.push({ role: "user", content: chatContent(toolAttachmentParts(toolAttachments)) })
    toolAttachments = []
  }
  const pushAssistant = (message) => {
    messages.push({ role: "assistant", ...message, ...reasoning })
    reasoning = undefined
    return messages.at(-1)
  }
  if (typeof body?.instructions === "string" && body.instructions.trim()) {
    messages.push({ role: "system", content: body.instructions })
  }
  const input = body?.input
  if (typeof input === "string") {
    if (input.trim()) messages.push({ role: "user", content: input })
    return messages
  }
  for (const item of Array.isArray(input) ? input : []) {
    if (!item) continue
    if (typeof item === "string") {
      if (item.trim()) messages.push({ role: "user", content: item })
      continue
    }
    if (typeof item !== "object") continue
    const type = String(item.type ?? "")
    if (!["function_call_output", "custom_tool_call_output", "tool_search_output"].includes(type)) flushToolAttachments()
    if (type === "function_call" || type === "custom_tool_call" || type === "tool_search_call" || (!type && item.call_id && item.name)) {
      let assistant = messages[messages.length - 1]
      if (!assistant || assistant.role !== "assistant" || !Array.isArray(assistant.tool_calls)) {
        assistant = pushAssistant({ content: null, tool_calls: [] })
      }
      assistant.tool_calls.push({
        id: String(item.call_id || item.id || `call_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`),
        type: "function",
        function: {
          name: type === "tool_search_call" ? TOOL_SEARCH : toolMap.chatName(item.name, item.namespace),
          arguments:
            type === "custom_tool_call"
              ? JSON.stringify({ input: String(item.input ?? "") })
              : typeof item.arguments === "string" ? item.arguments : JSON.stringify(item.arguments ?? {}),
        },
      })
      continue
    }
    if (type === "function_call_output" || type === "custom_tool_call_output") {
      const output = splitToolOutput(item.output, inputs)
      toolAttachments.push(...output.attachments)
      messages.push({
        role: "tool",
        tool_call_id: String(item.call_id || item.id || ""),
        content: output.text,
      })
      continue
    }
    if (type === "tool_search_output") {
      const found = toolMap.namesIn(item.tools)
      messages.push({
        role: "tool",
        tool_call_id: String(item.call_id || item.id || ""),
        content: found.length > 0 ? `You can call these tools now: ${found.join(", ")}` : "No tools were found.",
      })
      continue
    }
    if (type === "reasoning") {
      const field = reasoningFieldFor(item.encrypted_content, body.model)
      const text = field ? textOf(item.summary) : ""
      if (text) reasoning = { [field]: text }
      continue
    }
    if (type === "message" || (!type && typeof item.role === "string")) {
      const role =
        item.role === "assistant"
          ? "assistant"
          : item.role === "system" || item.role === "developer"
            ? "system"
            : "user"
      if (role === "assistant") {
        const text = textOf(item.content).trim()
        if (text) pushAssistant({ content: text })
        continue
      }
      const parts = readParts(item.content).map((part) => fitPart(part, inputs))
      const content = chatContent(parts)
      if (typeof content === "string" ? content.trim() : content.length > 0) messages.push({ role, content })
    }
  }
  flushToolAttachments()
  return messages
}

// Codex sends tools in body.tools or in additional_tools input items, grouped in
// namespaces, and some take free-form text (type "custom"). Chat Completions only
// has flat functions, so remember how each flat name maps back.
//
// Codex keeps the tools of apps and MCP servers out of the request, which can be hundreds
// of KB, and offers `tool_search` to load the ones a task needs. It is a plain function here.
const TOOL_SEARCH = "tool_search"

function collectResponsesTools(body) {
  const tools = []
  const byChatName = new Map()
  const chatNames = new Map()
  const add = (tool, namespace) => {
    if (!tool || typeof tool !== "object") return
    if (tool.type === "namespace") {
      for (const nested of Array.isArray(tool.tools) ? tool.tools : []) add(nested, String(tool.name || ""))
      return
    }
    const search = tool.type === TOOL_SEARCH && tool.execution === "client"
    const name = search ? TOOL_SEARCH : typeof tool.name === "string" ? tool.name.trim() : ""
    if (!name || (!search && tool.type !== "function" && tool.type !== "custom")) return
    const key = `${namespace || ""}\n${name}`
    if (chatNames.has(key)) return
    let chatName = name
    if (byChatName.has(chatName)) chatName = `${namespace || "tool"}__${name}`.replace(/[^\w-]/g, "_").slice(0, 64)
    if (byChatName.has(chatName)) return
    const custom = tool.type === "custom"
    chatNames.set(key, chatName)
    byChatName.set(chatName, { name, namespace, custom, search })
    const description = typeof tool.description === "string" ? tool.description : ""
    const schema = tool.parameters && typeof tool.parameters === "object" ? tool.parameters : { type: "object", properties: {} }
    tools.push({
      type: "function",
      function: {
        name: chatName,
        ...(description ? { description } : {}),
        parameters: custom
          ? {
              type: "object",
              properties: { input: { type: "string", description: "The complete raw input for this tool." } },
              required: ["input"],
            }
          : schema,
        ...(!custom && typeof tool.strict === "boolean" ? { strict: tool.strict } : {}),
      },
    })
  }
  for (const tool of Array.isArray(body?.tools) ? body.tools : []) add(tool)
  for (const item of Array.isArray(body?.input) ? body.input : []) {
    if (item?.type === "additional_tools" || item?.type === "tool_search_output") for (const tool of Array.isArray(item.tools) ? item.tools : []) add(tool)
  }
  const chatName = (name, namespace) => chatNames.get(`${namespace || ""}\n${name}`) || String(name || "tool")
  const namesIn = (list, namespace) =>
    (Array.isArray(list) ? list : []).flatMap((tool) =>
      tool?.type === "namespace" ? namesIn(tool.tools, tool.name) : tool?.name ? [chatName(tool.name, namespace)] : [],
    )
  return { tools, byChatName, chatName, namesIn }
}

// Turns a finished Chat Completions tool call back into the item Codex expects.
function responsesToolCallItem(toolMap, { callId, chatName, args }) {
  const route = toolMap.byChatName.get(chatName) || { name: chatName }
  const common = {
    status: "completed",
    call_id: callId,
    name: route.name,
    ...(route.namespace ? { namespace: route.namespace } : {}),
  }
  const suffix = crypto.randomUUID().replace(/-/g, "")
  if (route.search) {
    let query
    try {
      query = JSON.parse(args)
    } catch {}
    const found = isObject(query) ? query : { query: String(args || "") }
    return { id: `tsc_${suffix}`, type: "tool_search_call", status: "completed", call_id: callId, execution: "client", arguments: found }
  }
  if (!route.custom) return { id: `fc_${suffix}`, type: "function_call", ...common, arguments: args || "{}" }
  let input = args
  try {
    const parsed = JSON.parse(args)
    if (typeof parsed === "string") input = parsed
    else if (typeof parsed?.input === "string") input = parsed.input
  } catch {}
  return { id: `ctc_${suffix}`, type: "custom_tool_call", ...common, input }
}

function responsesToolChoiceToOpenAI(toolChoice, toolMap) {
  if (typeof toolChoice === "string") {
    return ["auto", "none", "required"].includes(toolChoice) ? toolChoice : undefined
  }
  if (!toolChoice || typeof toolChoice !== "object") return undefined
  if (toolChoice.type === "function" || toolChoice.type === "custom") {
    const name =
      typeof toolChoice.name === "string"
        ? toolChoice.name
        : toolChoice.function && typeof toolChoice.function.name === "string"
          ? toolChoice.function.name
          : ""
    if (name.trim()) {
      return { type: "function", function: { name: toolMap.chatName(name.trim(), toolChoice.namespace) } }
    }
  }
  if (toolChoice.type === "auto" || toolChoice.type === "none" || toolChoice.type === "required") {
    return toolChoice.type
  }
  return undefined
}

function buildOpenAIFromResponses(body, inputs, toolMap) {
  const request = {
    model: String(body?.model ?? "").trim(),
    messages: responsesInputToOpenAIMessages(body, inputs, toolMap),
    stream: body?.stream === true,
  }
  if (request.stream) request.stream_options = { include_usage: true }
  const maxOutput = Number(body?.max_output_tokens)
  if (Number.isFinite(maxOutput) && maxOutput > 0) request.max_tokens = Math.round(maxOutput)
  for (const name of ["temperature", "top_p"]) if (Number.isFinite(body?.[name])) request[name] = body[name]
  const format = body?.text?.format
  if (format?.type === "json_object") request.response_format = { type: "json_object" }
  else if (format?.type === "json_schema" && format.schema) {
    const { type, ...schema } = format
    request.response_format = { type, json_schema: { ...schema, name: format.name || "answer" } }
  }
  if (typeof body?.reasoning?.effort === "string" && body.reasoning.effort.trim()) {
    request.reasoning_effort = body.reasoning.effort.trim()
  }
  if (toolMap.tools.length > 0) {
    request.tools = toolMap.tools
    const toolChoice = responsesToolChoiceToOpenAI(body?.tool_choice, toolMap)
    if (toolChoice !== undefined) request.tool_choice = toolChoice
    if (typeof body?.parallel_tool_calls === "boolean") request.parallel_tool_calls = body.parallel_tool_calls
  }
  return request
}

function responsesUsageFromChat(usage) {
  const input = Number(usage?.prompt_tokens ?? usage?.input_tokens ?? 0) || 0
  const output = Number(usage?.completion_tokens ?? usage?.output_tokens ?? 0) || 0
  const total = Number(usage?.total_tokens ?? input + output) || input + output
  return {
    input_tokens: input,
    input_tokens_details: {
      cached_tokens: Number(usage?.prompt_tokens_details?.cached_tokens ?? 0) || 0,
    },
    output_tokens: output,
    output_tokens_details: {
      reasoning_tokens: Number(usage?.completion_tokens_details?.reasoning_tokens ?? 0) || 0,
    },
    total_tokens: total,
  }
}

function responsesItemId(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "")}`
}

// Codex sends these items back, so the reasoning can return to the same model.
function responsesReasoningItem(id, text, field, model) {
  return { id, type: "reasoning", summary: text ? [{ type: "summary_text", text }] : [], encrypted_content: atoolSignature(field, model) }
}

function responsesMessageItem(id, text) {
  return { id, type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] }
}

function wantsReasoning(body) {
  const summary = body?.reasoning?.summary
  return typeof summary === "string" && summary !== "none"
}

const CUT_NOTE = "\n\n[The answer was cut because the model reached its output limit.]"

/** How a Responses answer ends for each Chat Completions finish reason. */
function responsesEnding(finishReason, codexClient) {
  const reason = { length: "max_output_tokens", content_filter: "content_filter" }[finishReason]
  if (!reason) return { status: "completed" }
  // Codex repeats the whole request after an incomplete answer, spending the plan
  // again to reach the same limit, so it gets the text with a visible note.
  if (reason === "max_output_tokens" && codexClient) return { status: "completed", note: CUT_NOTE }
  return { status: "incomplete", incomplete_details: { reason } }
}

function isCodexClient(req) {
  return /codex/i.test(`${req.headers.originator || ""} ${req.headers["user-agent"] || ""}`)
}

function responsesOutputItemsFromChatMessage(message, toolMap, { reasoning, model, note }) {
  const items = []
  const thought = reasoning ? findReasoning(message) : undefined
  if (thought) items.push(responsesReasoningItem(responsesItemId("rs"), thought.text, thought.field, model))
  const text = answerText(message).trim() + (note || "")
  if (text) items.push(responsesMessageItem(responsesItemId("msg"), text))
  for (const call of Array.isArray(message?.tool_calls) ? message.tool_calls : []) {
    const args =
      typeof call?.function?.arguments === "string"
        ? call.function.arguments
        : JSON.stringify(call?.function?.arguments ?? {})
    items.push(
      responsesToolCallItem(toolMap, {
        callId: String(call?.id || `call_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`),
        chatName: String(call?.function?.name || "tool"),
        args,
      }),
    )
  }
  return items
}

function responsesObject({ id, model, status, output, usage, ...extra }) {
  return {
    id,
    object: "response",
    created_at: Math.floor(Date.now() / 1000),
    status,
    model,
    output,
    usage,
    ...extra,
  }
}

async function relayChatStreamToResponses(upstream, res, requestedModel, toolMap, { reasoning, codexClient }) {
  if (!upstream.ok) {
    const text = await upstream.text().catch(() => "")
    sendJson(res, upstream.status || 502, { error: { type: "api_error", message: upstreamFailure(upstream.status, text) } })
    return
  }
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
  })
  const send = (type, payload) => {
    if (!res.writableEnded && !res.destroyed) res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`)
  }
  const base = { id: responsesItemId("resp"), model: requestedModel }
  send("response.created", { response: responsesObject({ ...base, status: "in_progress", output: [], usage: null }) })
  const keepAlive = setInterval(() => {
    if (!res.writableEnded && !res.destroyed) res.write(": keep-alive\n\n")
  }, 15_000)
  keepAlive.unref?.()

  const output = []
  let open
  const closeOpen = () => {
    if (!open) return
    const { kind, id, text, field } = open
    const at = { item_id: id, output_index: output.length }
    let item
    if (kind === "message") {
      item = responsesMessageItem(id, text)
      send("response.output_text.done", { ...at, content_index: 0, text })
      send("response.content_part.done", { ...at, content_index: 0, part: item.content[0] })
    } else {
      item = responsesReasoningItem(id, text, field, requestedModel)
      send("response.reasoning_summary_text.done", { ...at, summary_index: 0, text })
      send("response.reasoning_summary_part.done", { ...at, summary_index: 0, part: item.summary[0] })
    }
    send("response.output_item.done", { output_index: output.length, item })
    output.push(item)
    open = undefined
  }
  const write = (kind, delta, field) => {
    if (open?.kind !== kind) {
      closeOpen()
      open = { kind, field, text: "", id: responsesItemId(kind === "message" ? "msg" : "rs") }
      const at = { item_id: open.id, output_index: output.length }
      if (kind === "message") {
        send("response.output_item.added", { output_index: output.length, item: { id: open.id, type: "message", role: "assistant", status: "in_progress", content: [] } })
        send("response.content_part.added", { ...at, content_index: 0, part: { type: "output_text", text: "", annotations: [] } })
      } else {
        send("response.output_item.added", { output_index: output.length, item: { id: open.id, type: "reasoning", summary: [] } })
        send("response.reasoning_summary_part.added", { ...at, summary_index: 0, part: { type: "summary_text", text: "" } })
      }
    }
    open.text += delta
    const at = { item_id: open.id, output_index: output.length }
    if (kind === "message") send("response.output_text.delta", { ...at, content_index: 0, delta })
    else send("response.reasoning_summary_text.delta", { ...at, summary_index: 0, delta })
  }

  const calls = new Map()
  let usage = responsesUsageFromChat(undefined)
  let finishReason
  try {
    for await (const chunk of readChatStream(upstream)) {
      if (chunk.usage && typeof chunk.usage === "object") usage = responsesUsageFromChat(chunk.usage)
      for (const { delta, finish_reason: reason } of chunk.choices) {
        if (reason) finishReason = reason
        const thought = reasoning ? findReasoning(delta) : undefined
        if (thought) write("reasoning", thought.text, thought.field)
        const text = answerText(delta)
        if (text) write("message", text)
        for (const toolDelta of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
          const key = toolCallKey(toolDelta, calls)
          let call = calls.get(key)
          if (!call) {
            call = { id: `call_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`, name: "", arguments: "" }
            calls.set(key, call)
          }
          const fn = toolDelta?.function && typeof toolDelta.function === "object" ? toolDelta.function : {}
          if (typeof toolDelta?.id === "string" && toolDelta.id) call.id = toolDelta.id
          if (typeof fn.name === "string" && fn.name !== call.name) call.name += fn.name
          if (typeof fn.arguments === "string") call.arguments += fn.arguments
        }
      }
      await drained(res)
      if (res.destroyed) return
    }
    const { note, ...ending } = responsesEnding(finishReason, codexClient)
    if (note) write("message", note)
    closeOpen()
    for (const [, call] of [...calls.entries()].sort((a, b) => a[0] - b[0])) {
      // A call cut by a limit has incomplete arguments and must not run.
      if (finishReason === "length") break
      const item = responsesToolCallItem(toolMap, { callId: call.id, chatName: call.name || "tool", args: call.arguments })
      if (item.type === "tool_search_call") {
        send("response.output_item.added", { output_index: output.length, item: { ...item, status: "in_progress" } })
        send("response.output_item.done", { output_index: output.length, item })
        output.push(item)
        continue
      }
      const custom = item.type === "custom_tool_call"
      const field = custom ? "input" : "arguments"
      const event = custom ? "response.custom_tool_call_input" : "response.function_call_arguments"
      const at = { item_id: item.id, output_index: output.length }
      send("response.output_item.added", { output_index: output.length, item: { ...item, status: "in_progress", [field]: "" } })
      send(`${event}.delta`, { ...at, delta: item[field] })
      send(`${event}.done`, { ...at, ...(custom ? {} : { name: item.name }), [field]: item[field] })
      send("response.output_item.done", { output_index: output.length, item })
      output.push(item)
    }
    send(`response.${ending.status}`, { response: responsesObject({ ...base, ...ending, output, usage }) })
  } catch (error) {
    send("response.failed", {
      response: responsesObject({
        ...base,
        status: "failed",
        output: [],
        usage,
        error: { code: "api_error", message: error instanceof Error ? error.message : String(error) },
      }),
    })
  } finally {
    clearInterval(keepAlive)
    if (!res.writableEnded) res.end()
  }
}

async function handleResponses(req, res, body, { token, inputs }) {
  const requestedModel = String(body?.model ?? "").trim()
  if (!requestedModel) {
    sendJson(res, 400, { error: { type: "invalid_request_error", message: "model is required" } })
    return
  }
  if (body.previous_response_id) {
    // Answers are not stored, and going on without the history would be worse.
    sendJson(res, 400, {
      error: { type: "invalid_request_error", message: "previous_response_id is not supported; send the whole conversation in input." },
    })
    return
  }
  const toolMap = collectResponsesTools(body)
  const openAIBody = buildOpenAIFromResponses(body, inputs, toolMap)
  if (!Array.isArray(openAIBody.messages) || openAIBody.messages.length === 0) {
    sendJson(res, 400, { error: { type: "invalid_request_error", message: "input is required" } })
    return
  }
  const headers = {
    "Content-Type": "application/json",
    "x-opencode-session": sessionIdFor(req, body),
  }
  if (token) headers.Authorization = `Bearer ${token}`
  let upstream
  try {
    upstream = await fetchOwnChatRoute(req, {
      method: "POST",
      headers,
      body: JSON.stringify(openAIBody),
      signal: clientAbortSignal(res),
    })
  } catch (error) {
    sendJson(res, 502, {
      error: {
        type: "api_error",
        message: `Could not reach local gateway route: ${error instanceof Error ? error.message : String(error)}`,
      },
    })
    return
  }
  if (body.stream === true) {
    await relayChatStreamToResponses(upstream, res, requestedModel, toolMap, { reasoning: wantsReasoning(body), codexClient: isCodexClient(req) })
    return
  }
  const text = await upstream.text().catch(() => "")
  if (!upstream.ok) {
    sendJson(res, upstream.status || 502, { error: { type: "api_error", message: upstreamFailure(upstream.status, text) } })
    return
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    sendJson(res, 502, { error: { type: "api_error", message: "Invalid upstream JSON" } })
    return
  }
  const message = parsed?.choices?.[0]?.message && typeof parsed.choices[0].message === "object" ? parsed.choices[0].message : {}
  const { note, ...ending } = responsesEnding(parsed?.choices?.[0]?.finish_reason, isCodexClient(req))
  const output = responsesOutputItemsFromChatMessage(message, toolMap, { reasoning: wantsReasoning(body), model: requestedModel, note })
  sendJson(
    res,
    200,
    responsesObject({
      id: `resp_${crypto.randomUUID().replace(/-/g, "")}`,
      model: requestedModel,
      ...ending,
      output,
      usage: responsesUsageFromChat(parsed?.usage),
    }),
  )
}

const CATALOG_MAX_AGE_MS = 5 * 60_000

/** `loadCatalog` keeps a long-running gateway up to date with the providers in OpenCode. */
function createGatewayServer({ token, options, catalog, loadCatalog }) {
  let modelById = new Map(catalog.map((entry) => [entry.id, entry]))
  let loadedAt = 0
  let loading
  const reload = () => {
    loading ??= loadCatalog()
      .then((next) => {
        catalog = next
        modelById = new Map(catalog.map((entry) => [entry.id, entry]))
        loadedAt = Date.now()
      })
      .finally(() => {
        loading = undefined
      })
    return loading
  }
  const catalogFor = async (requested) => {
    if (!loadCatalog) return
    if (!loadedAt || (requested && !findModel(requested))) await reload()
    else if (Date.now() - loadedAt > CATALOG_MAX_AGE_MS) reload().catch((error) => debug("catalog refresh failed", String(error)))
  }
  const findModel = (requested) => {
    const raw = String(requested ?? "").trim()
    const exact = modelById.get(raw)
    if (exact) return exact
    const hashIdx = raw.indexOf("#")
    const id = hashIdx > 0 ? raw.slice(0, hashIdx).trim() : raw
    const hashVariant = hashIdx > 0 ? raw.slice(hashIdx + 1).trim().toLowerCase() : ""
    const byBase = modelById.get(id)
    if (byBase) return hashVariant ? { ...byBase, variant: hashVariant } : byBase
    const candidates = catalog.filter((item) => item.upstreamId === id || `${item.providerId}/${item.upstreamId}` === id)
    if (candidates.length === 1) return hashVariant ? { ...candidates[0], variant: hashVariant } : candidates[0]
    return undefined
  }
  const isDisabled = (entry) => options.provider === ALL_PROVIDERS && readDisabledProviders().has(entry.providerId)
  /** The model a Messages or Responses request goes to and the attachments it takes. */
  const target = (requested) => {
    const entry = findModel(requested)
    return {
      entry: entry && !isDisabled(entry) ? entry : undefined,
      inputs: new Set(isTextOnlyBridge(entry) ? [] : (entry?.inputs ?? ATTACHMENT_KINDS)),
    }
  }
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      if (req.method === "GET" && (url.pathname === "/health" || url.pathname === "/")) {
        // Unauthenticated callers only learn that the gateway is alive.
        const details = { ok: true, service: SERVICE_NAME }
        if (authorized(req, token)) {
          details.provider = options.provider
          details.providers = uniqueStrings(catalog.map((entry) => entry.providerId))
          details.models = catalog.length
        }
        sendJson(res, 200, details)
        return
      }
      if (!authorized(req, token)) {
        sendJson(res, 401, { error: { message: "Invalid or missing gateway token", type: "authentication_error" } })
        return
      }
      if (
        req.method === "GET" &&
        (url.pathname === "/v1/models" ||
          url.pathname === "/models" ||
          url.pathname === "/v1beta/models" ||
          url.pathname === "/v1/codex-models" ||
          url.pathname === "/v1/chatgpt-models")
      ) {
        await catalogFor()
        const onlyProvider = { "/v1/codex-models": CODEX_PROVIDER_ID, "/v1/chatgpt-models": CHATGPT_PROVIDER_ID }[
          url.pathname
        ]
        const listed = onlyProvider ? catalog.filter((entry) => entry.providerId === onlyProvider) : catalog
        const data = listed.map((entry) => ({
          id: onlyProvider ? entry.upstreamId : entry.antigravity.modelId,
          type: "model",
          object: "model",
          created: 0,
          created_at: new Date(0).toISOString(),
          owned_by: entry.providerId || "opencode",
          display_name: entry.antigravity.displayName,
          description: entry.antigravity.description,
        }))
        sendJson(res, 200, {
          object: "list",
          data,
          has_more: false,
          first_id: data[0]?.id ?? null,
          last_id: data.at(-1)?.id ?? null,
        })
        return
      }
      if (
        req.method === "POST" &&
        (url.pathname === "/v1/messages" ||
          url.pathname === "/messages" ||
          url.pathname === "/v1/messages/count_tokens" ||
          url.pathname === "/messages/count_tokens")
      ) {
        const body = await readJsonBody(req)
        await catalogFor(body.model)
        await handleAnthropicMessages(req, res, body, { token, ...target(body.model) })
        return
      }
      if (req.method === "POST" && (url.pathname === "/v1/responses" || url.pathname === "/responses")) {
        const body = await readJsonBody(req)
        await catalogFor(body.model)
        await handleResponses(req, res, body, { token, ...target(body.model) })
        return
      }
      if (
        req.method === "POST" &&
        (url.pathname === "/v1/chat/completions" || url.pathname === "/chat/completions")
      ) {
        const body = await readJsonBody(req)
        const requestedModel = String(body.model ?? "").trim()
        if (!requestedModel) {
          sendJson(res, 400, { error: { message: "model is required", type: "invalid_request_error" } })
          return
        }
        await catalogFor(requestedModel)
        const entry = findModel(requestedModel)
        if (!entry) {
          sendJson(res, 404, {
            error: {
              message: `Unknown model '${requestedModel}'. Run with --list-models to see configured gateway IDs.`,
              type: "not_found_error",
            },
          })
          return
        }
        if (isDisabled(entry)) {
          sendJson(res, 403, {
            error: {
              message: `Provider '${entry.providerId}' is disabled in the ATool gateway. Enable it with --enable-provider ${entry.providerId} and restart the gateway.`,
              type: "provider_disabled",
            },
          })
          return
        }
        if (entry.protocol === "antigravity-acp") {
          debug("antigravity-acp request", {
            model: requestedModel,
            upstreamModel: entry.upstreamId,
            provider: entry.providerId,
            stream: body.stream === true,
            messages: Array.isArray(body.messages) ? body.messages.length : 0,
            acpMode: entry.acpMode,
          })
          await handleAntigravityAcpChat({
            entry,
            body,
            res,
            sessionId: sessionIdFor(req, body),
            signal: clientAbortSignal(res),
            debug,
          })
          return
        }
        if (entry.protocol === "chatgpt-responses") {
          debug("chatgpt request", {
            model: requestedModel,
            stream: body.stream === true,
            tools: Array.isArray(body.tools) ? body.tools.length : 0,
            messages: Array.isArray(body.messages) ? body.messages.length : 0,
          })
          await handleChatGptChat({ entry, body, res, signal: clientAbortSignal(res), debug })
          return
        }
        if (entry.protocol === "codex-app-server") {
          debug("codex-app-server request", {
            model: requestedModel,
            upstreamModel: entry.upstreamId,
            provider: entry.providerId,
            stream: body.stream === true,
            tools: Array.isArray(body.tools) ? body.tools.length : 0,
            messages: Array.isArray(body.messages) ? body.messages.length : 0,
          })
          await handleCodexHarnessChat({
            entry,
            body,
            res,
            sessionId: sessionIdFor(req, body),
            signal: clientAbortSignal(res),
            debug,
          })
          return
        }
        if (entry.protocol === "opencode-session") {
          try {
            debug("opencode-session request", {
              model: requestedModel,
              upstreamModel: entry.upstreamId,
              provider: entry.providerId,
              stream: body.stream === true,
              tools: Array.isArray(body.tools) ? body.tools.length : 0,
              messages: Array.isArray(body.messages) ? body.messages.length : 0,
            })
            const service = await readOpenCodeService()
            await handleOpenCodeHarnessChat({ entry, body, res, service, signal: clientAbortSignal(res), debug })
          } catch (error) {
            if (!res.writableEnded && !res.destroyed) {
              const status = Number(error?.status) === 400 ? 400 : 502
              sendJson(res, status, {
                error: {
                  message: `OpenCode session provider '${entry.providerId}' failed: ${
                    error instanceof Error ? error.message : String(error)
                  }`,
                  type: "upstream_error",
                },
              })
            }
          }
          return
        }
        const sessionId = sessionIdFor(req, body)
        const requestSpec = buildUpstreamRequest(entry, body, sessionId)
        debug("chat request", {
          model: requestedModel,
          upstreamModel: entry.upstreamId,
          provider: entry.providerId,
          protocol: entry.protocol,
          stream: body.stream === true,
          tools: Array.isArray(body.tools) ? body.tools.length : 0,
          messages: Array.isArray(body.messages) ? body.messages.length : 0,
          session: sessionId.slice(0, 64),
        })
        const controller = new AbortController()
        res.on("close", () => {
          if (!res.writableEnded) controller.abort()
        })
        let upstream
        try {
          upstream = await fetch(requestSpec.url, {
            method: "POST",
            headers: requestSpec.headers,
            body: JSON.stringify(requestSpec.body),
            signal: controller.signal,
          })
        } catch (error) {
          if (controller.signal.aborted) return
          sendJson(res, 502, {
            error: {
              message: `Could not reach ${entry.providerLabel || entry.providerId} upstream: ${
                error instanceof Error ? error.message : String(error)
              }`,
              type: "upstream_error",
            },
          })
          return
        }
        await relayUpstreamResponse({
          descriptor: entry,
          requestBody: body,
          upstream,
          res,
          controller,
          debug,
        })
        return
      }
      sendJson(res, 404, { error: { message: `Not found: ${req.method} ${url.pathname}`, type: "not_found_error" } })
    } catch (error) {
      // Absurdly nested bodies overflow the stack and broken paths are not URLs.
      const badRequest = error instanceof RangeError || error?.code === "ERR_INVALID_URL"
      const status = Number(error?.status) || (badRequest ? 400 : 500)
      if (!res.headersSent) sendJson(res, status, { error: { message: error instanceof Error ? error.message : String(error) } })
      else if (!res.writableEnded) res.end()
    }
  })
}

function listen(server, port, host) {
  if (port === 0) return listenOnSafePort(server, host)
  return new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(port, host, () => {
      server.off("error", reject)
      const address = server.address()
      resolve(typeof address === "object" && address ? address.port : port)
    })
  })
}

function closeServer(server) {
  disposeAntigravityAcpRuntime()
  try {
    void Promise.resolve(closeAllCodexHarnessSessions()).catch(() => {})
  } catch {}
  return new Promise((resolve) => {
    if (!server) {
      resolve()
      return
    }
    server.close(() => resolve())
    setTimeout(() => {
      try {
        server.closeAllConnections?.()
      } catch {}
      resolve()
    }, 500).unref?.()
  })
}

// ---------------------------------------------------------------------------
// Antigravity configuration
// ---------------------------------------------------------------------------

function timestamp() {
  const now = new Date()
  const pad = (value) => String(value).padStart(2, "0")
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

function readAntigravityConfig() {
  const file = antigravityConfigFile()
  if (!fs.existsSync(file)) return {}
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"))
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}
  } catch (error) {
    throw new Error(`Could not parse ${file}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function isOurGatewayUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl ?? ""))
    const host = parsed.hostname
    const pathname = parsed.pathname.replace(/\/+$/, "") || "/"
    const loopback = host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]"
    return loopback && (pathname === "/" || pathname === "/v1")
  } catch {
    return false
  }
}

function isOwnAntigravityConfig(config, saved) {
  const gateway = config?.gateway
  return Boolean(
    gateway?.enabled === true &&
      typeof gateway.apiKey === "string" &&
      gateway.apiKey === saved.token &&
      isOurGatewayUrl(gateway.url) &&
      Number(saved.port) > 0,
  )
}

// Rewrites the app's model list after its selection changes, only where ATool
// already configured that app. Returns false when there is nothing to refresh.
function refreshAppModels(app, catalog, options) {
  const saved = readGatewayState()
  if (app === "antigravity") {
    if (!isOwnAntigravityConfig(readAntigravityConfig(), saved)) return false
    const host = typeof saved.host === "string" && saved.host.trim() ? saved.host.trim() : "127.0.0.1"
    writeAntigravityConfig({ port: Number(saved.port), token: saved.token, catalog, options: { ...options, host } })
    return true
  }
  if (app === "claude") {
    const info = saved.claudeDirect
    const env = readClaudeSettings().settings.env || {}
    if (info?.provider !== "opencode-gateway" || env.ANTHROPIC_BASE_URL !== info.baseURL || !env.ANTHROPIC_AUTH_TOKEN) return false
    const url = new URL(info.baseURL)
    writeClaudeGatewaySettings({
      host: url.hostname,
      port: Number(url.port),
      token: env.ANTHROPIC_AUTH_TOKEN,
      catalog,
      options: { ...options, directModel: info.model },
    })
    return true
  }
  const info = saved.codexProfile
  if (!info?.baseURL || !fs.existsSync(codexProfileFile())) return false
  const token = fs.readFileSync(codexProfileFile(), "utf8").match(/^experimental_bearer_token = (".*")$/m)?.[1]
  if (!token) return false
  const url = new URL(info.baseURL)
  const keepsModel = visibleCatalog("codex", catalog, options).some((entry) => entry.id === info.model)
  writeCodexProfile({
    host: url.hostname,
    port: Number(url.port),
    token: JSON.parse(token),
    catalog,
    options: { ...options, codexModel: keepsModel ? info.model : "" },
  })
  return true
}

async function runVisibilityCommand(options) {
  const saving = options.select !== undefined
  if (saving && !VISIBILITY_APPS[options.app]) throw new Error("--select needs --app antigravity, claude or codex")
  const clean = { ...options, provider: ALL_PROVIDERS, includeAntigravity: true, providersFilter: [], excludeProviders: [], modelsFilter: [], maxModels: Infinity }
  await ensureOpenCodeService()
  const { catalog, summaries, skipped } = await discoverOpenCodeCatalog(clean)
  const forApp = (app) => filterAppCatalog(app, catalog)
  if (saving) {
    const { name, limit } = VISIBILITY_APPS[options.app]
    const selection = options.select.length === 1 && options.select[0] === "all" ? null : uniqueStrings(options.select)
    if (selection) {
      const available = forApp(options.app)
      const unknown = selection.filter((item) => selectModels(available, [item]).length === 0)
      if (selection.length === 0) throw new Error("Select at least one model.")
      if (unknown.length > 0) throw new Error(`Unknown model(s) for ${name}: ${unknown.join(", ")}. See --visible-models.`)
      const count = selectModels(available, selection).length
      if (limit && count > limit) throw new Error(`${name} accepts up to ${limit} models and ${count} are selected.`)
    }
    const state = readGatewayState()
    const visibleModels = { ...state.visibleModels }
    if (selection) visibleModels[options.app] = selection
    else delete visibleModels[options.app]
    writePrivateJson(gatewayStateFile(), { ...state, visibleModels, updatedAt: new Date().toISOString() })
    const count = selectModels(forApp(options.app), selection).length
    console.log(`${name}: ${limit ? `${Math.min(count, limit)} of ${limit}` : count} models visible.`)
    console.log(
      // Only the gateway of --connect-antigravity always serves Antigravity's own models.
      refreshAppModels(options.app, state.antigravityModels ? catalog.map(asGoogleModel) : catalog.filter((entry) => entry.providerId !== ANTIGRAVITY_PROVIDER_ID), clean)
        ? `Restart ${name} to see the change.`
        : `Saved. It applies when you connect ${name} to the gateway.`,
    )
    return 0
  }
  const report = {
    apps: Object.fromEntries(
      Object.entries(VISIBILITY_APPS).map(([app, info]) => [app, { ...info, selection: visibleSelection(app) }]),
    ),
    skipped,
    providers: summaries.map((summary) => {
      const entries = catalog.filter((entry) => entry.providerId === summary.id)
      return {
        id: summary.id,
        name: summary.name,
        textOnly: entries.every(isTextOnlyBridge),
        models: entries.map((entry) => ({
          id: entry.id,
          name: entry.antigravity.displayName.split(" \u00b7 ").slice(1).join(" \u00b7 ") || entry.id,
          protocol: entry.protocol,
        })),
      }
    }),
  }
  if (options.json) {
    console.log(JSON.stringify(report))
    return 0
  }
  for (const [app, info] of Object.entries(report.apps)) {
    const count = selectModels(forApp(app), info.selection).length
    console.log(`${info.name} (${app}): ${count}${info.limit ? ` of ${info.limit}` : ""} models - ${info.selection?.join(", ") || "all"}`)
  }
  for (const provider of report.providers) {
    console.log(`  ${provider.id}/*  ${provider.name}: ${provider.models.length} models${provider.textOnly ? " (text only, no app tools)" : ""}`)
  }
  return 0
}

function writeAntigravityConfig({ port, token, catalog, options }) {
  const file = antigravityConfigFile()
  const config = readAntigravityConfig()
  const existingGateway = config.gateway && typeof config.gateway === "object" ? config.gateway : undefined
  const sameToken = typeof existingGateway?.apiKey === "string" && existingGateway.apiKey === token
  if (
    existingGateway &&
    existingGateway.enabled === true &&
    existingGateway.url &&
    (!isOurGatewayUrl(existingGateway.url) || !sameToken) &&
    !options.forceConfig
  ) {
    throw new Error(
      `Antigravity already has a different gateway configured (${existingGateway.url}). Re-run with --force-config to replace it.`,
    )
  }
  const visible = visibleCatalog("antigravity", catalog, options)
  warnAntigravityLimit(visible.length)
  const mapped = visible
    .map((entry) => entry.antigravity)
    .filter(Boolean)
    .slice(0, Math.min(options.maxModels, MAX_ANTIGRAVITY_MODELS))
  if (mapped.length === 0) throw new Error("No OpenCode chat models were found to expose to Antigravity.")
  const requestedDefault = process.env.ATOOL_OPENCODE_GATEWAY_DEFAULT_MODEL?.trim()
  const preferredDefault = mapped.some((model) => model.modelId === PREFERRED_DEFAULT_MODEL)
    ? PREFERRED_DEFAULT_MODEL
    : mapped[0].modelId
  const defaultModelId =
    requestedDefault && mapped.some((model) => model.modelId === requestedDefault) ? requestedDefault : preferredDefault
  let backup
  if (fs.existsSync(file)) {
    backup = `${file}.atool-${timestamp()}.bak`
    try {
      copyBackupFile(file, backup)
    } catch {
      backup = undefined
    }
  }
  const next = {
    ...config,
    gateway: {
      enabled: true,
      url: gatewayBaseUrl(options.host, port),
      apiKey: token,
      wireProtocol: "openai",
    },
    models: {
      defaultModelId,
      list: mapped,
    },
  }
  writePrivateJson(file, next)
  return { file, backup, models: mapped, defaultModelId }
}

/** Starts OpenCode's background service when it is closed, so its providers can be read. */
async function ensureOpenCodeService() {
  const answers = async () => {
    try {
      await openCodeServiceGet(await readOpenCodeService(), "/api/provider")
      return true
    } catch {
      return false
    }
  }
  if (process.env.ATOOL_OPENCODE_SERVICE_FILE?.trim() || (await answers())) return
  const binary = resolveOpenCodeBinary(process.env)
  if (!binary) throw new Error("OpenCode is not installed or was not found.")
  spawnPortable(binary, ["service", "start"], { cwd: homeDir(), stdio: "ignore", windowsHide: true }).on("error", () => {})
  for (let attempt = 0; attempt < 40; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 500))
    if (await answers()) return
  }
  throw new Error("OpenCode did not start. Open it once and try again.")
}

function portIsFree(port, host) {
  return new Promise((resolve) => {
    const probe = http.createServer()
    probe.once("error", () => resolve(false))
    probe.listen(port, host, () => probe.close(() => resolve(true)))
  })
}

async function isOurGatewayRunning(port, host) {
  try {
    const response = await fetch(`${gatewayBaseUrl(host, port)}/health`, { signal: AbortSignal.timeout(2000) })
    return (await response.json()).service === SERVICE_NAME
  } catch {
    return false
  }
}

/** Puts the models of every connected OpenCode provider in Antigravity's picker. */
/** Antigravity's own models, as its picker should show them next to the others. */
function asGoogleModel(entry) {
  if (entry.providerId !== ANTIGRAVITY_PROVIDER_ID) return entry
  const { antigravity } = entry
  const description = "Your Google account through Antigravity CLI: edits files without asking and does not run commands"
  return { ...entry, antigravity: { ...antigravity, displayName: antigravity.displayName.replace(/^Antigravity/, "Google"), description } }
}

async function connectAntigravity(options) {
  await ensureOpenCodeService()
  const scoped = { ...options, provider: ALL_PROVIDERS, includeAntigravity: true, host: "127.0.0.1", modelsFilter: [], providersFilter: [], maxModels: Infinity }
  const { catalog: found } = await discoverOpenCodeCatalog(scoped)
  const catalog = found.map(asGoogleModel)
  const available = new Set(filterAppCatalog("antigravity", catalog).map((entry) => entry.id))
  const chosen = uniqueStrings(options.modelsFilter)
  const unknown = chosen.filter((id) => !available.has(id))
  if (unknown.length > 0) throw new Error(`Unknown model(s): ${unknown.join(", ")}. See --visible-models.`)
  if (chosen.length > MAX_ANTIGRAVITY_MODELS) {
    throw new Error(`Antigravity accepts up to ${MAX_ANTIGRAVITY_MODELS} models and ${chosen.length} are selected.`)
  }
  // Leaves the direct mode first, which also restores the user variable it needs.
  if (readGatewayState().mode === "direct") removeAntigravityConfig()
  const saved = readGatewayState()
  const { token, port: preferred } = resolveTokenAndPort({ ...options, port: options.port || undefined }, false)
  let port = preferred
  if (!(await portIsFree(port, scoped.host)) && !(await isOurGatewayRunning(port, scoped.host))) {
    const probe = http.createServer()
    port = await listenOnSafePort(probe, scoped.host)
    await new Promise((resolve) => probe.close(resolve))
  }
  writePrivateJson(gatewayStateFile(), {
    ...saved,
    provider: ALL_PROVIDERS,
    host: scoped.host,
    port,
    token,
    antigravityModels: true,
    ...(chosen.length > 0 ? { visibleModels: { ...saved.visibleModels, antigravity: chosen } } : {}),
    updatedAt: new Date().toISOString(),
  })
  return writeAntigravityConfig({ port, token, catalog, options: scoped })
}

/** Runs as the plugin's MCP server: serves the gateway while Antigravity is open. */
async function serveAntigravity(options) {
  // Antigravity reads stdout, so nothing else may write there.
  console.log = (...parts) => console.error(...parts)
  const stop = new AbortController()
  serveEmptyMcp({ name: "atool-models", version: "1.0.0", onClose: () => stop.abort() })
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => stop.abort())
  // OpenCode sessions made for these models belong here, not to the user's projects.
  const workdir = path.join(path.dirname(gatewayStateFile()), "atool-gateway")
  await keepServer({
    signal: stop.signal,
    log: (text) => process.stderr.write(`atool-models: ${text}\n`),
    wanted: () => {
      const saved = readGatewayState()
      if (!isOwnAntigravityConfig(readAntigravityConfig(), saved)) return undefined
      return { host: saved.host || "127.0.0.1", port: Number(saved.port), token: saved.token }
    },
    start: async ({ host, port, token }) => {
      fs.mkdirSync(workdir, { recursive: true, mode: 0o700 })
      process.chdir(workdir)
      const scoped = { ...options, provider: ALL_PROVIDERS, includeAntigravity: true, host, port, modelsFilter: [], providersFilter: [], maxModels: Infinity }
      const loadCatalog = async () => {
        await ensureOpenCodeService()
        return (await discoverOpenCodeCatalog(scoped)).catalog
      }
      const server = createGatewayServer({ token, options: scoped, catalog: [], loadCatalog })
      await listen(server, port, host)
      return { close: () => closeServer(server) }
    },
  })
  process.exit(0)
}

function removeAntigravityConfig() {
  const file = antigravityConfigFile()
  if (!fs.existsSync(file)) return { changed: false, file }
  const config = readAntigravityConfig()
  const existingGateway = config.gateway && typeof config.gateway === "object" ? config.gateway : undefined
  const saved = readGatewayState()
  const directOwned =
    saved.mode === "direct" &&
    existingGateway &&
    existingGateway.enabled === true &&
    existingGateway.url === saved.directUrl &&
    typeof saved.directToken === "string" &&
    saved.directToken &&
    existingGateway.apiKey === saved.directToken
  const localTokenMismatch =
    typeof existingGateway?.apiKey === "string" &&
    typeof saved.token === "string" &&
    saved.token &&
    existingGateway.apiKey !== saved.token
  const localOwned =
    Boolean(existingGateway && existingGateway.enabled === true && existingGateway.url) &&
    isOurGatewayUrl(existingGateway.url) &&
    !localTokenMismatch
  if (existingGateway && existingGateway.enabled === true && existingGateway.url && !directOwned && !localOwned) {
    throw new Error(`Refusing to remove a different Antigravity gateway (${existingGateway.url}).`)
  }
  const changed = Boolean(config.gateway || config.models)
  delete config.gateway
  delete config.models
  if (changed) writePrivateJson(file, config)
  let envCleaned = false
  if (saved.mode === "direct") {
    if (saved.directEnvManaged) {
      const current = readPersistedUserEnv(DIRECT_HEADER_ENV)
      const expected = saved.directHeaders ? JSON.stringify(saved.directHeaders) : ""
      if (!current || current === expected) {
        if (typeof saved.directEnvPrevious === "string" && saved.directEnvPrevious) {
          const restored = setPersistedUserEnv(DIRECT_HEADER_ENV, saved.directEnvPrevious)
          envCleaned = restored.ok || restored.skipped
        } else {
          const removed = removePersistedUserEnv(DIRECT_HEADER_ENV)
          envCleaned = removed.ok || removed.skipped
        }
      }
    }
    const nextState = { ...saved }
    delete nextState.mode
    delete nextState.directUrl
    delete nextState.directHeaders
    delete nextState.directSessionId
    delete nextState.directToken
    delete nextState.directEnvManaged
    delete nextState.directEnvPrevious
    nextState.updatedAt = new Date().toISOString()
    writePrivateJson(gatewayStateFile(), nextState)
  }
  return { changed, file, envCleaned }
}

// ---------------------------------------------------------------------------
// Direct Native Mode (native config only: no localhost server, plugin, skill or MCP)
// ---------------------------------------------------------------------------

function claudeSettingsFile() {
  return process.env.ATOOL_CLAUDE_SETTINGS?.trim()
    ? path.resolve(process.env.ATOOL_CLAUDE_SETTINGS.trim())
    : path.join(homeDir(), ".claude", "settings.json")
}

function environmentDFile() {
  return path.join(homeDir(), ".config", "environment.d", "90-atool-opencode-gateway.conf")
}

function readPersistedUserEnv(name) {
  if (process.env.ATOOL_DIRECT_NO_USER_ENV === "1") return undefined
  try {
    if (process.platform === "win32") {
      const result = spawnSync("reg", ["query", "HKCU\\Environment", "/v", name], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 5000,
      })
      if (result.status !== 0) return undefined
      const line = String(result.stdout || "")
        .split(/\r?\n/)
        .find((entry) => entry.trim().startsWith(name))
      if (!line) return undefined
      const index = line.indexOf("REG_SZ")
      return index >= 0 ? line.slice(index + 6).trim() : ""
    }
    if (process.platform === "darwin") {
      const result = spawnSync("launchctl", ["getenv", name], { encoding: "utf8", timeout: 5000 })
      if (result.status !== 0) return undefined
      const value = String(result.stdout || "").trim()
      return value || undefined
    }
    if (process.platform === "linux") {
      const file = environmentDFile()
      if (!fs.existsSync(file)) return undefined
      const line = fs
        .readFileSync(file, "utf8")
        .split(/\r?\n/)
        .find((entry) => entry.startsWith(`${name}=`))
      if (!line) return undefined
      let value = line.slice(name.length + 1).trim()
      if (
        (value.startsWith("'") && value.endsWith("'")) ||
        (value.startsWith('"') && value.endsWith('"'))
      ) {
        value = value.slice(1, -1)
      }
      return value || undefined
    }
  } catch {}
  return undefined
}

function setPersistedUserEnv(name, value) {
  if (process.env.ATOOL_DIRECT_NO_USER_ENV === "1") {
    return { ok: true, skipped: true, message: "skipped by ATOOL_DIRECT_NO_USER_ENV=1" }
  }
  try {
    if (process.platform === "win32") {
      if (String(value).length > 1024) {
        return { ok: false, message: "value exceeds setx 1024-character limit" }
      }
      // Keep the secret out of process command lines: PowerShell reads the name/value from its environment.
      const systemRoot = process.env.SystemRoot || process.env.windir || "C:\\Windows"
      const powershell = path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
      const shell = fs.existsSync(powershell) ? powershell : "powershell.exe"
      const ps = spawnSync(
        shell,
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "[Environment]::SetEnvironmentVariable($env:ATOOL_PERSIST_NAME, $env:ATOOL_PERSIST_VALUE, 'User')",
        ],
        {
          windowsHide: true,
          encoding: "utf8",
          timeout: 8000,
          env: { ...process.env, ATOOL_PERSIST_NAME: name, ATOOL_PERSIST_VALUE: String(value) },
        },
      )
      if (ps.status === 0) return { ok: true, message: "stored in Windows user environment (new processes)" }
      return { ok: false, message: "PowerShell SetEnvironmentVariable failed; set the variable manually" }
    }
    if (process.platform === "darwin") {
      const result = spawnSync("launchctl", ["setenv", name, String(value)], { windowsHide: true, timeout: 5000 })
      return result.status === 0
        ? { ok: true, message: "set via launchctl for the current GUI session (re-export after reboot)" }
        : { ok: false, message: "launchctl setenv failed" }
    }
    if (process.platform === "linux") {
      const file = environmentDFile()
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      const current = fs.existsSync(file)
        ? fs.readFileSync(file, "utf8").split(/\r?\n/).filter((line) => line.trim() && !line.startsWith(`${name}=`))
        : []
      if (!current.includes("# Managed by ATool direct mode")) current.unshift("# Managed by ATool direct mode")
      const escaped = String(value).replace(/'/g, "'\\''")
      current.push(`${name}='${escaped}'`)
      fs.writeFileSync(file, `${current.join("\n")}\n`, { encoding: "utf8", mode: 0o600 })
      try {
        fs.chmodSync(file, 0o600)
      } catch {}
      return { ok: true, message: `written to ${file} (relogin for user session env)` }
    }
  } catch {}
  return { ok: false, message: "unsupported platform; set the variable manually" }
}

function removePersistedUserEnv(name) {
  if (process.env.ATOOL_DIRECT_NO_USER_ENV === "1") {
    return { ok: true, skipped: true, message: "skipped by ATOOL_DIRECT_NO_USER_ENV=1" }
  }
  try {
    if (process.platform === "win32") {
      const result = spawnSync("reg", ["delete", "HKCU\\Environment", "/v", name, "/f"], {
        windowsHide: true,
        encoding: "utf8",
        timeout: 5000,
      })
      return { ok: result.status === 0, message: result.status === 0 ? "removed from Windows user environment" : "not set" }
    }
    if (process.platform === "darwin") {
      const result = spawnSync("launchctl", ["unsetenv", name], { windowsHide: true, timeout: 5000 })
      return { ok: result.status === 0, message: "removed from launchctl session" }
    }
    if (process.platform === "linux") {
      const file = environmentDFile()
      if (fs.existsSync(file)) {
        const kept = fs
          .readFileSync(file, "utf8")
          .split(/\r?\n/)
          .filter((line) => line.trim() && !line.startsWith(`${name}=`))
        const variables = kept.filter((line) => !line.startsWith("#"))
        if (variables.length === 0) {
          fs.rmSync(file, { force: true })
        } else {
          fs.writeFileSync(file, `${kept.join("\n")}\n`, { encoding: "utf8", mode: 0o600 })
          try {
            fs.chmodSync(file, 0o600)
          } catch {}
        }
      }
      return { ok: true, message: "removed environment.d entry" }
    }
  } catch {}
  return { ok: false, message: "unsupported platform" }
}

function effectiveUserEnv(name) {
  return process.env[name] || readPersistedUserEnv(name) || ""
}

function readJsonFileSafe(file) {
  if (!fs.existsSync(file)) return { value: {}, exists: false, error: undefined }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""))
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { value: undefined, exists: true, error: "expected a JSON object" }
    }
    return { value: parsed, exists: true, error: undefined }
  } catch (error) {
    return { value: undefined, exists: true, error: error instanceof Error ? error.message : String(error) }
  }
}

function directProviderId(provider) {
  const value = String(provider ?? "").trim()
  if (!PROVIDER_DEFAULTS[value]) {
    throw new Error(
      "Direct mode supports OpenCode cloud providers --provider opencode-go (default) or --provider opencode; use the local gateway for --provider all or custom providers.",
    )
  }
  return value
}

function directOpenAiBaseUrl(credentials) {
  const base = String(credentials.baseURL || "").replace(/\/+$/, "")
  return base.replace(/\/v1beta$/i, "").replace(/\/v1$/i, "")
}

function directAnthropicBaseUrl(credentials) {
  const base = directOpenAiBaseUrl(credentials)
  if (/\/openai$/i.test(base)) return base.replace(/\/openai$/i, "/anthropic")
  if (/\/v1beta$/i.test(base)) return base.replace(/\/v1beta$/i, "/anthropic")
  throw new Error(`Provider '${credentials.provider}' does not expose an OpenCode Anthropic-compatible endpoint.`)
}

function headerNameMatches(name, wanted) {
  return String(name).toLowerCase() === String(wanted).toLowerCase()
}

function directHeaderMap(credentials, sessionId) {
  const headers = {}
  for (const [key, value] of Object.entries(credentials.headers || {})) {
    if (typeof value !== "string" || !value) continue
    if (/^(authorization|proxy-authorization|x-api-key|api-key|cookie)$/i.test(key)) continue
    headers[key] = value
  }
  const sessionKey = Object.keys(headers).find((key) => headerNameMatches(key, DIRECT_SESSION_HEADER)) || DIRECT_SESSION_HEADER
  headers[sessionKey] = sessionId
  return headers
}

function parseHeadersEnv(value) {
  if (!value) return undefined
  try {
    const parsed = JSON.parse(value)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined
    const headers = {}
    for (const [key, val] of Object.entries(parsed)) {
      if (typeof val === "string") headers[key] = val
    }
    return headers
  } catch {
    return undefined
  }
}

function hasHeader(headers, name) {
  return Object.keys(headers || {}).some((key) => headerNameMatches(key, name) && String(headers[key] || "").trim())
}

// The saved choice for one direct provider. Falls back to that provider's entries in
// the all-provider selection (--app antigravity --select). null means automatic.
function savedDirectSelection(providerId) {
  const saved = readGatewayState().directSelection?.[providerId]
  if (Array.isArray(saved) && saved.length > 0) return saved.includes("*") ? null : saved.map(String)
  const prefix = `${providerId}/`
  const own = (visibleSelection("antigravity") || []).filter((id) => id.startsWith(prefix)).map((id) => id.slice(prefix.length))
  return own.length > 0 && !own.includes("*") ? own : null
}

function chooseDirectModels(providerId, available, options) {
  const prefix = `${providerId}/`
  const requested = uniqueStrings(options.modelsFilter).map((id) => (id.startsWith(prefix) ? id.slice(prefix.length) : id))
  const pick = (ids) => available.filter((model) => ids.includes(String(model?.id ?? "")))
  if (requested.includes("all") || requested.includes("*")) return { models: available, selection: null }
  if (requested.length > 0) {
    const models = pick(requested)
    if (models.length === 0) throw new Error(`None of the requested models are available from '${providerId}'. See --direct-models.`)
    if (models.length > MAX_ANTIGRAVITY_MODELS) {
      throw new Error(`Antigravity accepts up to ${MAX_ANTIGRAVITY_MODELS} models and ${models.length} are selected.`)
    }
    return { models, selection: models.map((model) => String(model.id)) }
  }
  const saved = savedDirectSelection(providerId)
  const models = saved ? pick(saved) : []
  return models.length > 0 ? { models, selection: undefined } : { models: available, selection: undefined }
}

async function runDirectModelsCommand(options) {
  const providers = await Promise.all(
    ["opencode-go", "opencode"].map(async (id) => {
      const entry = { id, name: PROVIDER_DEFAULTS[id]?.label || id, models: [], selection: savedDirectSelection(id) }
      try {
        const scoped = { ...options, provider: id, modelsFilter: [] }
        const upstream = filterUpstreamModels(await fetchUpstreamModels(await resolveProviderCredentials(id), scoped), scoped)
        entry.models = upstream.map((model) => ({ id: String(model.id), name: String(model.name || model.id) }))
        const usable = entry.selection?.filter((id) => entry.models.some((model) => model.id === id)) || []
        entry.selection = usable.length > 0 ? usable : null
      } catch (error) {
        entry.error = error instanceof Error ? error.message : String(error)
      }
      return entry
    }),
  )
  if (options.json) {
    console.log(JSON.stringify({ limit: MAX_ANTIGRAVITY_MODELS, providers }))
    return 0
  }
  for (const entry of providers) {
    console.log(`${entry.name} (${entry.id}): ${entry.error || `${entry.models.length} models, ${entry.selection ? `${entry.selection.length} selected` : "automatic selection"}`}`)
    for (const model of entry.models) console.log(`  ${model.id}  ${model.name}`)
  }
  return 0
}

function directCatalogModels(providerId, credentials, models, options) {
  const seen = new Set()
  const mapped = []
  for (const model of models) {
    const modelId = String(model?.id ?? "").trim()
    if (!modelId || seen.has(modelId)) continue
    seen.add(modelId)
    const antigravity = mapAntigravityModel(providerId, model)
    mapped.push({ ...antigravity, modelId })
    if (mapped.length >= Math.min(options.maxModels, MAX_ANTIGRAVITY_MODELS)) break
  }
  if (mapped.length === 0) throw new Error("No OpenCode chat models were found to expose directly to Antigravity.")
  return mapped
}

function writeDirectAntigravityConfig({ credentials, models, selection, options }) {
  const directUrl = directOpenAiBaseUrl(credentials)
  const file = antigravityConfigFile()
  const config = readAntigravityConfig()
  const saved = readGatewayState()
  const existingGateway = config.gateway && typeof config.gateway === "object" ? config.gateway : undefined
  const sameDirect =
    Boolean(existingGateway && existingGateway.enabled === true && existingGateway.url === directUrl) &&
    existingGateway.apiKey === credentials.token
  // ATool's own direct config for another provider (Go <-> Console) can be replaced.
  const directOwned =
    saved.mode === "direct" &&
    Boolean(saved.directToken) &&
    existingGateway?.url === saved.directUrl &&
    existingGateway?.apiKey === saved.directToken
  const localOwned =
    Boolean(existingGateway && existingGateway.enabled === true && existingGateway.url) &&
    isOurGatewayUrl(existingGateway.url) &&
    typeof saved.token === "string" &&
    saved.token &&
    existingGateway.apiKey === saved.token
  if (
    existingGateway &&
    existingGateway.enabled === true &&
    existingGateway.url &&
    !sameDirect &&
    !directOwned &&
    !localOwned &&
    !options.forceConfig
  ) {
    throw new Error(
      `Antigravity already has a different gateway configured (${existingGateway.url}). Re-run with --force-config to replace it.`,
    )
  }
  const mapped = directCatalogModels(credentials.provider, credentials, models, options)
  const requested = process.env.ATOOL_OPENCODE_GATEWAY_DEFAULT_MODEL?.trim()
  const requestedRaw = requested && requested.includes("/") ? requested.slice(requested.indexOf("/") + 1) : requested
  const preferredDefault = mapped.some((model) => model.modelId === "deepseek-v4.1-flash")
    ? "deepseek-v4.1-flash"
    : mapped[0].modelId
  const defaultModelId = requestedRaw && mapped.some((model) => model.modelId === requestedRaw) ? requestedRaw : preferredDefault
  const sessionId =
    typeof saved.directSessionId === "string" && saved.directSessionId.trim()
      ? saved.directSessionId.trim()
      : `ses_atool_${crypto.randomBytes(12).toString("hex")}`
  const headers = directHeaderMap(credentials, sessionId)
  const headersJson = JSON.stringify(headers)
  const previousEnv = readPersistedUserEnv(DIRECT_HEADER_ENV)
  const wasManaged = saved.mode === "direct" && saved.directEnvManaged
  const previousHeadersJson = saved.directHeaders ? JSON.stringify(saved.directHeaders) : undefined
  let directEnvPrevious = saved.directEnvPrevious
  if (!wasManaged || (previousEnv !== undefined && previousEnv !== previousHeadersJson)) {
    directEnvPrevious = previousEnv
  }
  const envResult = setPersistedUserEnv(DIRECT_HEADER_ENV, headersJson)
  let backup
  if (fs.existsSync(file)) {
    backup = `${file}.atool-${timestamp()}.bak`
    try {
      copyBackupFile(file, backup)
    } catch {
      backup = undefined
    }
  }
  const next = {
    ...config,
    gateway: {
      enabled: true,
      url: directUrl,
      apiKey: credentials.token,
      wireProtocol: "openai",
      customHeaders: headers,
    },
    models: {
      defaultModelId,
      list: mapped,
    },
  }
  writePrivateJson(file, next)
  const directSelection = { ...saved.directSelection }
  if (selection) directSelection[credentials.provider] = selection
  // "all" is stored as "*" so it also overrides the all-provider selection.
  else if (selection === null) directSelection[credentials.provider] = ["*"]
  const nextState = {
    ...saved,
    directSelection,
    mode: "direct",
    provider: credentials.provider,
    providers: [credentials.provider],
    directUrl,
    directHeaders: headers,
    directSessionId: sessionId,
    directToken: credentials.token,
    directEnvManaged: !envResult.skipped || Boolean(saved.directEnvManaged),
    ...(typeof directEnvPrevious === "string" && directEnvPrevious ? { directEnvPrevious } : {}),
    maxModels: options.maxModels,
    updatedAt: new Date().toISOString(),
  }
  writePrivateJson(gatewayStateFile(), nextState)
  return {
    file,
    backup,
    directUrl,
    models: mapped,
    defaultModelId,
    sessionId,
    headers,
    headersJson,
    envResult,
    previousEnv,
  }
}

function readClaudeSettings() {
  const file = claudeSettingsFile()
  const parsed = readJsonFileSafe(file)
  if (parsed.error) throw new Error(`Could not parse ${file}: ${parsed.error}`)
  return { file, exists: parsed.exists, settings: parsed.value || {} }
}

function buildClaudeModelPicker(rows) {
  const options = []
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== "object") continue
    const model = typeof row.model === "string" ? row.model.trim() : ""
    if (!model) continue
    const entry = { model }
    if (typeof row.label === "string" && row.label.trim()) entry.label = row.label.trim()
    if (typeof row.description === "string" && row.description.trim()) entry.description = row.description.trim()
    if (typeof row.behavesAs === "string" && row.behavesAs.trim()) entry.behavesAs = row.behavesAs.trim()
    options.push(entry)
  }
  if (options.length === 0) return undefined
  return { replaceBuiltInOptions: true, options }
}

function claudeAgentBehavesAs(entry) {
  if (!entry || entry.providerId !== "claude-agent") return undefined
  const upstream = String(entry.upstreamId || "").toLowerCase()
  const haystack = `${upstream} ${String(entry.antigravity?.displayName || "").toLowerCase()}`
  if (upstream === "sonnet" || /sonnet 5\.6/.test(haystack)) return "claude-sonnet-5-6"
  if (upstream === "opus" || /opus 5\.6/.test(haystack)) return "claude-opus-5-6"
  if (upstream === "fable" || /fable 5\.2/.test(haystack)) return "claude-fable-5-2"
  if (upstream === "haiku" || /haiku 5\.5/.test(haystack)) return "claude-haiku-5-5"
  if (/^claude-(sonnet|opus|haiku|fable)-[a-z0-9-]+$/.test(upstream)) return upstream
  return undefined
}

function gatewayClaudeModelPicker(entries) {
  return buildClaudeModelPicker(
    entries.map((entry) => {
      const model = String(entry?.antigravity?.modelId || entry?.id || "").trim()
      const label = String(entry?.antigravity?.displayName || model).trim()
      const description =
        typeof entry?.antigravity?.description === "string" && entry.antigravity.description.trim()
          ? entry.antigravity.description.trim()
          : `OpenCode ${entry?.providerId || "provider"} model ${entry?.upstreamId || model}`
      return { model, label, description, behavesAs: claudeAgentBehavesAs(entry) }
    }),
  )
}

function directClaudeModelPicker(models) {
  return buildClaudeModelPicker(
    models.map((model) => {
      const id = String(model?.id ?? "").trim()
      const label = typeof model?.name === "string" && model.name.trim() ? model.name.trim() : id
      return { model: id, label }
    }),
  )
}

function writeDirectClaudeSettings({ credentials, models, options }) {
  const anthropicUrl = directAnthropicBaseUrl(credentials)
  const modelIds = models.map((model) => String(model?.id ?? "").trim()).filter(Boolean)
  if (modelIds.length === 0) throw new Error("No OpenCode chat models were found to configure for Claude Code.")
  const requested = String(options.directModel || "").trim()
  if (requested && !modelIds.includes(requested)) {
    throw new Error(
      `Model '${requested}' is not available from ${credentials.provider}. Available: ${modelIds.slice(0, 12).join(", ")}${modelIds.length > 12 ? ", ..." : ""}`,
    )
  }
  const pick = (pattern) => modelIds.find((id) => pattern.test(id))
  const haikuModel = pick(/haiku/i)
  const sonnetModel = pick(/sonnet/i)
  const opusModel = pick(/opus/i)
  const defaultModel =
    requested ||
    haikuModel ||
    (modelIds.includes("deepseek-v4.1-flash") ? "deepseek-v4.1-flash" : modelIds[0])
  const saved = readGatewayState()
  const sessionId =
    typeof saved.claudeDirectSessionId === "string" && saved.claudeDirectSessionId.trim()
      ? saved.claudeDirectSessionId.trim()
      : `ses_atool_cc_${crypto.randomBytes(12).toString("hex")}`
  const headers = directHeaderMap(credentials, sessionId)
  const customHeaders = Object.entries(headers)
    .map(([key, value]) => `${key}: ${value}`)
    .join("\n")
  const desired = {
    ANTHROPIC_BASE_URL: anthropicUrl,
    ANTHROPIC_AUTH_TOKEN: credentials.token,
    ANTHROPIC_CUSTOM_HEADERS: customHeaders,
    ANTHROPIC_MODEL: defaultModel,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: haikuModel || defaultModel,
    ANTHROPIC_DEFAULT_SONNET_MODEL: sonnetModel || defaultModel,
    ANTHROPIC_DEFAULT_OPUS_MODEL: opusModel || defaultModel,
    ANTHROPIC_SMALL_FAST_MODEL: haikuModel || defaultModel,
  }
  const { file, exists, settings } = readClaudeSettings()
  const existingEnv = settings.env && typeof settings.env === "object" && !Array.isArray(settings.env) ? settings.env : {}
  const previousInfo = saved.claudeDirect?.previous && typeof saved.claudeDirect.previous === "object" ? saved.claudeDirect.previous : undefined
  const previous = {}
  for (const key of CLAUDE_DIRECT_ENV_KEYS) {
    if (previousInfo && Object.prototype.hasOwnProperty.call(previousInfo, key)) previous[key] = previousInfo[key]
    else previous[key] = Object.prototype.hasOwnProperty.call(existingEnv, key) ? existingEnv[key] : null
  }
  const conflicts = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"].filter(
    (key) => Object.prototype.hasOwnProperty.call(existingEnv, key) && existingEnv[key],
  )
  let backup
  if (exists) {
    backup = `${file}.atool-${timestamp()}.bak`
    try {
      copyBackupFile(file, backup)
    } catch {
      backup = undefined
    }
  }
  const modelPicker = directClaudeModelPicker(models)
  const previousDirect = saved.claudeDirect && typeof saved.claudeDirect === "object" ? saved.claudeDirect : undefined
  const previousModelPicker = Object.prototype.hasOwnProperty.call(previousDirect || {}, "previousModelPicker")
    ? previousDirect.previousModelPicker
    : Object.prototype.hasOwnProperty.call(settings, "modelPicker")
      ? settings.modelPicker
      : null
  const next = {
    ...settings,
    env: {
      ...existingEnv,
      ...desired,
    },
    ...(modelPicker ? { modelPicker } : {}),
  }
  writePrivateJson(file, next)
  const nextState = {
    ...saved,
    claudeDirectSessionId: sessionId,
    claudeDirect: {
      provider: credentials.provider,
      baseURL: anthropicUrl,
      model: defaultModel,
      envKeys: [...CLAUDE_DIRECT_ENV_KEYS],
      previous,
      previousModelPicker,
      appliedAt: new Date().toISOString(),
    },
    updatedAt: new Date().toISOString(),
  }
  writePrivateJson(gatewayStateFile(), nextState)
  return {
    file,
    backup,
    anthropicUrl,
    defaultModel,
    haikuModel: desired.ANTHROPIC_DEFAULT_HAIKU_MODEL,
    sonnetModel: desired.ANTHROPIC_DEFAULT_SONNET_MODEL,
    opusModel: desired.ANTHROPIC_DEFAULT_OPUS_MODEL,
    headers,
    conflicts,
  }
}

function writeClaudeGatewaySettings({ host, port, token, catalog, options }) {
  const baseURL = gatewayBaseUrl(host, port)
  const entries = visibleCatalog("claude", catalog, options).filter((entry) => entry?.antigravity?.modelId)
  if (entries.length === 0) throw new Error("No OpenCode gateway models were found for Claude Code.")
  const requested = String(options.directModel || "").trim()
  const requestedMatch = requested
    ? entries.find((entry) => entry.antigravity.modelId === requested || entry.id === requested || entry.upstreamId === requested)
    : undefined
  // Aliases and the default need a model that can use Claude Code's tools.
  const aliasEntries = entries.some((entry) => !isTextOnlyBridge(entry))
    ? entries.filter((entry) => !isTextOnlyBridge(entry))
    : entries
  const findId = (pattern) =>
    aliasEntries.find((entry) => pattern.test(entry.id) || pattern.test(entry.upstreamId))?.antigravity.modelId
  const sonnetModel = findId(/^claude-agent\/sonnet$/i) || findId(/sonnet/i) || findId(/^opencode-go\/deepseek-v4\.1-flash$/i)
  const haikuModel = findId(/^claude-agent\/haiku$/i) || findId(/haiku/i)
  const opusModel = findId(/^claude-agent\/opus$/i) || findId(/opus/i)
  const defaultModel =
    requestedMatch?.antigravity.modelId ||
    sonnetModel ||
    (aliasEntries.some((entry) => entry.id === PREFERRED_DEFAULT_MODEL)
      ? PREFERRED_DEFAULT_MODEL
      : aliasEntries[0].antigravity.modelId)
  const desired = {
    ANTHROPIC_BASE_URL: baseURL,
    ANTHROPIC_AUTH_TOKEN: token,
    ANTHROPIC_CUSTOM_HEADERS: "",
    ANTHROPIC_MODEL: defaultModel,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: haikuModel || defaultModel,
    ANTHROPIC_DEFAULT_SONNET_MODEL: sonnetModel || defaultModel,
    ANTHROPIC_DEFAULT_OPUS_MODEL: opusModel || defaultModel,
    ANTHROPIC_SMALL_FAST_MODEL: haikuModel || defaultModel,
    CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "1",
  }
  const { file, exists, settings } = readClaudeSettings()
  const existingEnv = settings.env && typeof settings.env === "object" && !Array.isArray(settings.env) ? settings.env : {}
  const saved = readGatewayState()
  const previousInfo =
    saved.claudeDirect?.previous && typeof saved.claudeDirect.previous === "object" ? saved.claudeDirect.previous : undefined
  const previous = {}
  for (const key of CLAUDE_DIRECT_ENV_KEYS) {
    if (previousInfo && Object.prototype.hasOwnProperty.call(previousInfo, key)) previous[key] = previousInfo[key]
    else previous[key] = Object.prototype.hasOwnProperty.call(existingEnv, key) ? existingEnv[key] : null
  }
  const conflicts = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"].filter(
    (key) => Object.prototype.hasOwnProperty.call(existingEnv, key) && existingEnv[key],
  )
  let backup
  if (exists) {
    backup = `${file}.atool-${timestamp()}.bak`
    try {
      copyBackupFile(file, backup)
    } catch {
      backup = undefined
    }
  }
  const modelPicker = gatewayClaudeModelPicker(entries)
  const previousDirect = saved.claudeDirect && typeof saved.claudeDirect === "object" ? saved.claudeDirect : undefined
  const previousModelPicker = Object.prototype.hasOwnProperty.call(previousDirect || {}, "previousModelPicker")
    ? previousDirect.previousModelPicker
    : Object.prototype.hasOwnProperty.call(settings, "modelPicker")
      ? settings.modelPicker
      : null
  writePrivateJson(file, {
    ...settings,
    env: { ...existingEnv, ...desired },
    ...(modelPicker ? { modelPicker } : {}),
  })
  const nextState = {
    ...saved,
    claudeDirect: {
      provider: "opencode-gateway",
      baseURL,
      model: defaultModel,
      envKeys: [...CLAUDE_DIRECT_ENV_KEYS],
      previous,
      previousModelPicker,
      appliedAt: new Date().toISOString(),
    },
    updatedAt: new Date().toISOString(),
  }
  writePrivateJson(gatewayStateFile(), nextState)
  return {
    file,
    backup,
    baseURL,
    defaultModel,
    haikuModel: desired.ANTHROPIC_DEFAULT_HAIKU_MODEL,
    sonnetModel: desired.ANTHROPIC_DEFAULT_SONNET_MODEL,
    opusModel: desired.ANTHROPIC_DEFAULT_OPUS_MODEL,
    conflicts,
    models: entries.map((entry) => entry.antigravity.modelId),
  }
}

function removeDirectClaudeSettings() {
  const file = claudeSettingsFile()
  const saved = readGatewayState()
  const info = saved.claudeDirect && typeof saved.claudeDirect === "object" ? saved.claudeDirect : undefined
  const parsed = readJsonFileSafe(file)
  if (parsed.error) throw new Error(`Could not parse ${file}: ${parsed.error}`)
  const settings = parsed.value || {}
  const env = settings.env && typeof settings.env === "object" && !Array.isArray(settings.env) ? settings.env : {}
  let envChanged = false
  const keys = Array.isArray(info?.envKeys) && info.envKeys.length > 0 ? info.envKeys : CLAUDE_DIRECT_ENV_KEYS
  const oursWithoutState = (() => {
    try {
      return new URL(String(env.ANTHROPIC_BASE_URL || "")).hostname === "opencode.ai"
    } catch {
      return false
    }
  })()
  if (info || oursWithoutState) {
    const previous = info?.previous && typeof info.previous === "object" ? info.previous : {}
    for (const key of keys) {
      if (!Object.prototype.hasOwnProperty.call(env, key)) continue
      if (info && Object.prototype.hasOwnProperty.call(previous, key)) {
        if (previous[key] === null) delete env[key]
        else env[key] = previous[key]
      } else {
        delete env[key]
      }
      envChanged = true
    }
  }
  const next = { ...settings }
  if (envChanged) {
    if (Object.keys(env).length > 0) next.env = env
    else delete next.env
  }
  let pickerChanged = false
  if (info && Object.prototype.hasOwnProperty.call(info, "previousModelPicker")) {
    const previousPicker = info.previousModelPicker
    if (previousPicker === null) {
      if (Object.prototype.hasOwnProperty.call(next, "modelPicker")) {
        delete next.modelPicker
        pickerChanged = true
      }
    } else if (JSON.stringify(next.modelPicker) !== JSON.stringify(previousPicker)) {
      next.modelPicker = previousPicker
      pickerChanged = true
    }
  }
  const changed = envChanged || pickerChanged
  let backup
  if (changed) {
    if (parsed.exists) {
      backup = `${file}.atool-${timestamp()}.bak`
      try {
        copyBackupFile(file, backup)
      } catch {
        backup = undefined
      }
    }
    writePrivateJson(file, next)
  }
  if (info) {
    const nextState = { ...saved }
    delete nextState.claudeDirect
    nextState.updatedAt = new Date().toISOString()
    writePrivateJson(gatewayStateFile(), nextState)
  }
  return { changed, file, backup }
}

function codexHomeDir() {
  return process.env.CODEX_HOME?.trim() ? path.resolve(process.env.CODEX_HOME.trim()) : path.join(homeDir(), ".codex")
}

function codexProfileFile() {
  return path.join(codexHomeDir(), "atool-opencode.config.toml")
}

function codexBaseConfigFile() {
  return path.join(codexHomeDir(), "config.toml")
}

function tomlString(value) {
  return JSON.stringify(String(value ?? ""))
}

function codexModelCatalogFile() {
  return path.join(path.dirname(codexProfileFile()), "atool-opencode.models.json")
}

const CODEX_PROVIDER_BLOCK_BEGIN = "# >>> ATool managed Codex provider (remove with: atool gateway --remove-codex)"
const CODEX_PROVIDER_BLOCK_END = "# <<< ATool managed Codex provider"

function findCodexTopLevelKey(lines, key) {
  for (let index = 0; index < lines.length; index += 1) {
    if (/^\s*\[/.test(lines[index])) break
    if (new RegExp(`^${key}\\s*=`).test(lines[index])) return index
  }
  return -1
}

function setCodexTopLevelKey(lines, key, line) {
  const index = findCodexTopLevelKey(lines, key)
  if (index >= 0) {
    lines[index] = line
    return
  }
  const firstTable = lines.findIndex((entry) => /^\s*\[/.test(entry))
  if (firstTable >= 0) lines.splice(firstTable, 0, line)
  else lines.push(line)
}

function stripCodexManagedProviderBlock(text) {
  const begin = text.indexOf(CODEX_PROVIDER_BLOCK_BEGIN)
  if (begin < 0) return text
  const end = text.indexOf(CODEX_PROVIDER_BLOCK_END, begin)
  if (end < 0) return text
  const before = text.slice(0, begin).replace(/\r?\n+$/, "")
  const after = text.slice(end + CODEX_PROVIDER_BLOCK_END.length).replace(/^\r?\n+/, "")
  return [before, after].filter((part) => part.length > 0).join("\n\n")
}

function codexProviderBlock({ name, baseURL, token, directHeaders }) {
  const lines = [
    "[model_providers.atool-opencode]",
    `name = ${tomlString(name)}`,
    `base_url = ${tomlString(baseURL)}`,
    `experimental_bearer_token = ${tomlString(token)}`,
    'wire_api = "responses"',
    "requires_openai_auth = false",
  ]
  if (directHeaders && Object.keys(directHeaders).length > 0) {
    lines.push("", "[model_providers.atool-opencode.http_headers]")
    for (const [key, value] of Object.entries(directHeaders)) lines.push(`${tomlString(key)} = ${tomlString(value)}`)
  }
  return lines.join("\n")
}

function captureCodexBaseSnapshot() {
  const file = codexBaseConfigFile()
  const existed = fs.existsSync(file)
  const text = existed ? fs.readFileSync(file, "utf8") : ""
  const lines = text.split(/\r?\n/)
  const keys = {}
  for (const key of ["model", "model_provider", "model_catalog_json"]) {
    const index = findCodexTopLevelKey(lines, key)
    keys[key] = index >= 0 ? lines[index] : null
  }
  let backup = null
  if (existed) {
    backup = `${file}.atool-${timestamp()}.bak`
    try {
      copyBackupFile(file, backup)
    } catch {
      backup = null
    }
  }
  return { file, existed, backup, keys }
}

function writeCodexBaseConfig({ model, modelCatalog, providerBlock, baseInfo }) {
  const file = baseInfo.file
  const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : ""
  let text = stripCodexManagedProviderBlock(current)
  const lines = text.split(/\r?\n/)
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop()
  setCodexTopLevelKey(lines, "model", `model = ${tomlString(model)}`)
  setCodexTopLevelKey(lines, "model_provider", 'model_provider = "atool-opencode"')
  if (modelCatalog) setCodexTopLevelKey(lines, "model_catalog_json", `model_catalog_json = ${tomlString(modelCatalog)}`)
  else {
    const index = findCodexTopLevelKey(lines, "model_catalog_json")
    if (index >= 0) lines.splice(index, 1)
  }
  const clean = lines.join("\n").replace(/^\s*\n/, "").replace(/\s+$/, "")
  const block = `${CODEX_PROVIDER_BLOCK_BEGIN}\n${providerBlock}\n${CODEX_PROVIDER_BLOCK_END}`
  writePrivateText(file, `${clean ? `${clean}\n\n` : ""}${block}\n`)
}

function restoreCodexBaseConfig(baseInfo) {
  const file = baseInfo?.file || codexBaseConfigFile()
  if (!fs.existsSync(file)) return false
  const current = fs.readFileSync(file, "utf8")
  const hadBlock = current.includes(CODEX_PROVIDER_BLOCK_BEGIN)
  let text = stripCodexManagedProviderBlock(current)
  let changed = hadBlock
  const lines = text.split(/\r?\n/)
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop()
  for (const key of ["model", "model_provider", "model_catalog_json"]) {
    const previous = baseInfo?.keys && Object.prototype.hasOwnProperty.call(baseInfo.keys, key) ? baseInfo.keys[key] : undefined
    if (previous === undefined) continue
    const index = findCodexTopLevelKey(lines, key)
    if (previous !== null) {
      if (index >= 0) lines[index] = previous
      else {
        const firstTable = lines.findIndex((entry) => /^\s*\[/.test(entry))
        if (firstTable >= 0) lines.splice(firstTable, 0, previous)
        else lines.push(previous)
      }
      changed = true
    } else if (index >= 0) {
      lines.splice(index, 1)
      changed = true
    }
  }
  const clean = lines.join("\n").replace(/^\s*\n/, "").replace(/\s+$/, "")
  if (!clean) {
    if (baseInfo && baseInfo.existed === false) {
      try {
        fs.rmSync(file, { force: true })
      } catch {}
      return true
    }
    writePrivateText(file, "\n")
    return true
  }
  writePrivateText(file, `${clean}\n`)
  if (baseInfo?.backup && fs.existsSync(baseInfo.backup)) {
    try {
      fs.rmSync(baseInfo.backup, { force: true })
    } catch {}
  }
  return changed
}

// Codex only lists models from its own catalog format. Copy an entry from the
// installed CLI so prompts and tools match that version, then describe each model.
function writeCodexModelCatalog(entries, { file = codexModelCatalogFile(), toolSearch = true } = {}) {
  const bundled = readBundledCodexCatalog(process.env).filter((model) => model?.base_instructions)
  const template =
    bundled.find((model) => model.visibility === "list" && model.multi_agent_version !== "v2") ||
    bundled.find((model) => model.visibility === "list") ||
    bundled[0]
  if (!template) {
    fs.rmSync(file, { force: true })
    return undefined
  }
  const {
    model_messages,
    tool_mode,
    multi_agent_version,
    comp_hash,
    upgrade,
    availability_nux,
    available_access_programs,
    default_reasoning_level,
    ...base
  } = template
  const models = entries.map((entry, index) => ({
    ...base,
    slug: entry.antigravity.modelId,
    display_name: entry.antigravity.displayName,
    description: entry.antigravity.description,
    base_instructions: template.base_instructions.replace(/an agent based on GPT-\w+(?:\.\w+)*/, "a coding agent"),
    supported_reasoning_levels: [],
    visibility: "list",
    supported_in_api: true,
    priority: index + 1,
    additional_speed_tiers: [],
    service_tiers: [],
    support_verbosity: false,
    // Without it, Codex sends every tool of every connected app in each request.
    supports_search_tool: toolSearch && template.supports_search_tool === true,
    use_responses_lite: false,
    experimental_supported_tools: [],
    context_window: entry.antigravity.maxTokens,
    max_context_window: entry.antigravity.maxTokens,
    input_modalities: entry.antigravity.supportsImages && !isTextOnlyBridge(entry) ? ["text", "image"] : ["text"],
  }))
  writePrivateJson(file, { models })
  return file
}

function writeCodexProfile({ host, port, token, catalog, options, direct }) {
  const file = codexProfileFile()
  // codex/* would run Codex inside Codex.
  const entries = (direct ? catalog : visibleCatalog("codex", catalog, options)).filter(
    (entry) => entry?.antigravity?.modelId && entry.providerId !== CODEX_PROVIDER_ID,
  )
  if (entries.length === 0) throw new Error("No OpenCode gateway models were found for Codex.")
  const requested = String(options.codexModel || process.env.ATOOL_OPENCODE_GATEWAY_DEFAULT_MODEL || "").trim()
  const resolveModel = (raw) => {
    const value = String(raw || "").trim()
    if (!value) return undefined
    const match = entries.find(
      (entry) =>
        entry.antigravity.modelId === value || entry.id === value || entry.upstreamId === value,
    )
    return match?.antigravity.modelId
  }
  let model = resolveModel(requested)
  if (requested && !model) {
    throw new Error(
      `Model '${requested}' is not exposed by this gateway. Available: ${entries
        .slice(0, 12)
        .map((entry) => entry.antigravity.modelId)
        .join(", ")}${entries.length > 12 ? ", ..." : ""}`,
    )
  }
  if (!model) {
    model =
      resolveModel(PREFERRED_DEFAULT_MODEL) ||
      (entries.find((entry) => !isTextOnlyBridge(entry)) || entries[0]).antigravity.modelId
  }
  const baseURL = direct?.baseURL ?? `${gatewayBaseUrl(host, port)}/v1`
  const saved = readGatewayState()
  const previousInfo =
    saved.codexProfile && typeof saved.codexProfile === "object" ? saved.codexProfile : undefined
  let backup = typeof previousInfo?.backup === "string" ? previousInfo.backup : undefined
  let existed = previousInfo && typeof previousInfo.existed === "boolean" ? previousInfo.existed : fs.existsSync(file)
  if (!previousInfo) {
    backup = undefined
    if (fs.existsSync(file)) {
      backup = `${file}.atool-${timestamp()}.bak`
      try {
        copyBackupFile(file, backup)
      } catch {
        backup = undefined
      }
    }
  }
  // Only this gateway translates tool search; OpenCode's own servers get plain tools.
  const modelCatalog = writeCodexModelCatalog(entries, { toolSearch: !direct })
  const providerName = direct?.name ?? "ATool OpenCode Gateway"
  const providerTable = codexProviderBlock({
    name: providerName,
    baseURL,
    token,
    directHeaders: direct?.headers,
  })
  const content = [
    "# ATool OpenCode gateway profile for Codex (generated; restore with --remove-codex)",
    `model = ${tomlString(model)}`,
    'model_provider = "atool-opencode"',
    ...(modelCatalog ? [`model_catalog_json = ${tomlString(modelCatalog)}`] : []),
    "",
    providerTable,
    "",
  ].join("\n")
  writePrivateText(file, content)
  // Plain `codex` reads config.toml, not the named profile: apply the same
  // provider there so its /model picker shows ATool's models directly.
  const previousBase =
    previousInfo?.baseConfig && typeof previousInfo.baseConfig === "object" ? previousInfo.baseConfig : captureCodexBaseSnapshot()
  writeCodexBaseConfig({ model, modelCatalog, providerBlock: providerTable, baseInfo: previousBase })
  const nextState = {
    ...saved,
    codexProfile: {
      file,
      baseURL,
      model,
      backup: backup ?? null,
      existed,
      baseConfig: previousBase,
      appliedAt: new Date().toISOString(),
    },
    updatedAt: new Date().toISOString(),
  }
  writePrivateJson(gatewayStateFile(), nextState)
  return {
    file,
    backup,
    baseURL,
    model,
    models: entries.map((entry) => entry.antigravity.modelId),
  }
}

function removeCodexProfile() {
  fs.rmSync(codexModelCatalogFile(), { force: true })
  const file = codexProfileFile()
  const saved = readGatewayState()
  const info = saved.codexProfile && typeof saved.codexProfile === "object" ? saved.codexProfile : undefined
  let changed = false
  let restored = false
  if (info) {
    if (info.baseConfig && typeof info.baseConfig === "object") restoreCodexBaseConfig(info.baseConfig)
    else {
      const base = codexBaseConfigFile()
      if (fs.existsSync(base) && fs.readFileSync(base, "utf8").includes(CODEX_PROVIDER_BLOCK_BEGIN)) {
        restoreCodexBaseConfig({ file: base })
      }
    }
    if (typeof info.backup === "string" && info.backup && fs.existsSync(info.backup)) {
      fs.copyFileSync(info.backup, file)
      try {
        fs.rmSync(info.backup, { force: true })
      } catch {}
      changed = true
      restored = true
    } else if (fs.existsSync(file)) {
      fs.rmSync(file, { force: true })
      changed = true
    }
    const nextState = { ...saved }
    delete nextState.codexProfile
    nextState.updatedAt = new Date().toISOString()
    writePrivateJson(gatewayStateFile(), nextState)
  } else if (fs.existsSync(file)) {
    try {
      if (fs.readFileSync(file, "utf8").includes("ATool OpenCode gateway profile for Codex")) {
        fs.rmSync(file, { force: true })
        changed = true
      }
    } catch {}
  }
  return { changed, restored, file }
}

function openCodeConfigFile() {
  const override = process.env.ATOOL_OPENCODE_CONFIG?.trim()
  if (override) return path.resolve(override)
  const dir = process.env.OPENCODE_CONFIG_DIR?.trim()
    ? path.resolve(process.env.OPENCODE_CONFIG_DIR.trim())
    : process.env.ATOOL_CONFIG_DIR?.trim()
      ? path.resolve(process.env.ATOOL_CONFIG_DIR.trim())
      : path.join(homeDir(), ".config", "opencode")
  const jsonc = path.join(dir, "opencode.jsonc")
  const json = path.join(dir, "opencode.json")
  if (fs.existsSync(jsonc)) return jsonc
  if (fs.existsSync(json)) return json
  return json
}

const OPENCODE_BRIDGES = {
  codex: { id: "codex", name: "Codex (ChatGPT)", path: "/v1/codex-models", stateKey: "opencodeCodexProvider" },
  chatgpt: { id: "chatgpt", name: "ChatGPT plan", path: "/v1/chatgpt-models", stateKey: "opencodeChatGptProvider" },
}

function writeOpenCodeBridgeProvider(bridge, { host, port, token }) {
  const file = openCodeConfigFile()
  let config = {}
  if (fs.existsSync(file)) {
    try {
      config = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""))
    } catch (error) {
      throw new Error(`Could not parse ${file}: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (!config || typeof config !== "object" || Array.isArray(config)) {
      throw new Error(`${file} must contain a JSON object`)
    }
  }
  const saved = readGatewayState()
  const previousInfo =
    saved[bridge.stateKey] && typeof saved[bridge.stateKey] === "object"
      ? saved[bridge.stateKey]
      : undefined
  const providers =
    config.providers && typeof config.providers === "object" && !Array.isArray(config.providers)
      ? { ...config.providers }
      : {}
  const previous = previousInfo && Object.prototype.hasOwnProperty.call(previousInfo, "previous")
    ? previousInfo.previous
    : Object.prototype.hasOwnProperty.call(providers, bridge.id)
      ? providers[bridge.id]
      : null
  const baseURL = `${gatewayBaseUrl(host, port)}/v1`
  providers[bridge.id] = {
    name: bridge.name,
    package: "@opencode/ai/providers/openai-compatible",
    settings: {
      baseURL,
      apiKey: token,
    },
    discovery: { format: "openai", path: bridge.path },
  }
  const next = { ...config, providers }
  let backup
  if (fs.existsSync(file)) {
    backup = `${file}.atool-${timestamp()}.bak`
    try {
      copyBackupFile(file, backup)
    } catch {
      backup = undefined
    }
  }
  writePrivateJson(file, next)
  const nextState = {
    ...saved,
    [bridge.stateKey]: {
      file,
      baseURL,
      previous,
      appliedAt: new Date().toISOString(),
    },
    updatedAt: new Date().toISOString(),
  }
  writePrivateJson(gatewayStateFile(), nextState)
  return { file, backup, baseURL, hadPrevious: previous !== null }
}

function removeOpenCodeBridgeProvider(bridge) {
  const file = openCodeConfigFile()
  const saved = readGatewayState()
  const info =
    saved[bridge.stateKey] && typeof saved[bridge.stateKey] === "object"
      ? saved[bridge.stateKey]
      : undefined
  if (!fs.existsSync(file)) return { changed: false, file }
  let config
  try {
    config = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""))
  } catch (error) {
    throw new Error(`Could not parse ${file}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error(`${file} must contain a JSON object`)
  }
  const providers =
    config.providers && typeof config.providers === "object" && !Array.isArray(config.providers)
      ? { ...config.providers }
      : {}
  let changed = false
  if (info) {
    if (info.previous !== null && info.previous !== undefined) {
      if (JSON.stringify(providers[bridge.id]) !== JSON.stringify(info.previous)) changed = true
      providers[bridge.id] = info.previous
    } else if (Object.prototype.hasOwnProperty.call(providers, bridge.id)) {
      delete providers[bridge.id]
      changed = true
    }
  } else if (Object.prototype.hasOwnProperty.call(providers, bridge.id)) {
    const current = providers[bridge.id]
    if (
      current &&
      current.package === "@opencode/ai/providers/openai-compatible" &&
      current.discovery?.path === bridge.path
    ) {
      delete providers[bridge.id]
      changed = true
    }
  }
  let backup
  if (changed) {
    backup = `${file}.atool-${timestamp()}.bak`
    try {
      copyBackupFile(file, backup)
    } catch {
      backup = undefined
    }
    const next = { ...config }
    if (Object.keys(providers).length > 0) next.providers = providers
    else delete next.providers
    writePrivateJson(file, next)
  }
  if (info) {
    const nextState = { ...saved }
    delete nextState[bridge.stateKey]
    nextState.updatedAt = new Date().toISOString()
    writePrivateJson(gatewayStateFile(), nextState)
  }
  return { changed, file, backup }
}

function parseClaudeCustomHeaders(value) {
  const headers = {}
  for (const line of String(value || "").split(/\r?\n/)) {
    const index = line.indexOf(":")
    if (index <= 0) continue
    headers[line.slice(0, index).trim()] = line.slice(index + 1).trim()
  }
  return headers
}

async function buildDoctorReport() {
  const savedState = readGatewayState()
  const report = {
    tool: SERVICE_NAME,
    version: "0.5.7",
    platform: process.platform,
    noAtoolServerRequired: true,
    openCode: { available: false },
    antigravity: { configFile: antigravityConfigFile(), configured: false },
    claudeCode: { settingsFile: claudeSettingsFile(), mode: "native-login" },
    codex: { profileFile: codexProfileFile(), configured: false },
    directions: {},
    limitations: {},
    optionalBridges: {
      antigravityPluginInstalled: fs.existsSync(path.join(homeDir(), ".gemini", "config", "plugins", "atool-opencode-bridge")),
      claudeCodeSkillPluginInstalled: fs.existsSync(path.join(homeDir(), ".claude", "skills", "atool-bridge")),
    },
  }
  try {
    const service = await readOpenCodeService()
    const providers = await openCodeServiceGet(service, "/api/provider")
    const list = Array.isArray(providers)
      ? providers
      : providers && typeof providers === "object"
        ? Object.values(providers)
        : []
    const byId = new Map()
    for (const entry of list) {
      if (!entry || typeof entry !== "object") continue
      const id = String(entry.id || entry.providerID || entry.providerId || "")
      if (id) byId.set(id, entry)
    }
    const antigravityProvider = byId.get("antigravity")
    report.openCode = {
      available: true,
      antigravityProvider: antigravityProvider
        ? {
            configured: true,
            package: antigravityProvider.package,
            activation: antigravityProvider.activation,
          }
        : { configured: false },
      opencodeGo: byId.has("opencode-go"),
      opencodeConsole: byId.has("opencode"),
    }
  } catch (error) {
    report.openCode = { available: false, error: error instanceof Error ? error.message : String(error) }
  }
  try {
    const config = readAntigravityConfig()
    const gateway = config.gateway && typeof config.gateway === "object" ? config.gateway : undefined
    if (gateway && gateway.enabled !== false && gateway.url) {
      let host = ""
      let mode = "custom"
      try {
        host = new URL(String(gateway.url)).hostname
      } catch {}
      const matchesDirectState =
        savedState.mode === "direct" &&
        savedState.directUrl === String(gateway.url) &&
        typeof savedState.directToken === "string" &&
        savedState.directToken &&
        gateway.apiKey === savedState.directToken
      if (host === "opencode.ai" || matchesDirectState) mode = "direct-remote"
      else if (isOurGatewayUrl(gateway.url)) mode = "local-gateway"
      const envHeaders = parseHeadersEnv(effectiveUserEnv(DIRECT_HEADER_ENV)) || {}
      const configHeaders =
        gateway.customHeaders && typeof gateway.customHeaders === "object" && !Array.isArray(gateway.customHeaders)
          ? gateway.customHeaders
          : {}
      report.antigravity = {
        configFile: antigravityConfigFile(),
        configured: true,
        url: String(gateway.url),
        host,
        mode,
        wireProtocol: gateway.wireProtocol || "",
        models: Array.isArray(config.models?.list) ? config.models.list.length : 0,
        defaultModelId: config.models?.defaultModelId || "",
        sessionHeader:
          hasHeader(configHeaders, DIRECT_SESSION_HEADER) || hasHeader(envHeaders, DIRECT_SESSION_HEADER),
        configHeadersPresent: hasHeader(configHeaders, DIRECT_SESSION_HEADER),
        headerEnvVarPresent: Boolean(effectiveUserEnv(DIRECT_HEADER_ENV)),
      }
    }
  } catch (error) {
    report.antigravity = {
      configFile: antigravityConfigFile(),
      configured: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
  try {
    const parsed = readJsonFileSafe(claudeSettingsFile())
    const settingsEnv =
      parsed.value?.env && typeof parsed.value.env === "object" && !Array.isArray(parsed.value.env)
        ? parsed.value.env
        : {}
    const baseURL = String(settingsEnv.ANTHROPIC_BASE_URL || process.env.ANTHROPIC_BASE_URL || "")
    let host = ""
    let mode = "native-login"
    if (baseURL) {
      try {
        host = new URL(baseURL).hostname
      } catch {}
      const matchesClaudeDirectState =
        Boolean(savedState.claudeDirect && savedState.claudeDirect.baseURL === baseURL)
      if (host === "opencode.ai" || matchesClaudeDirectState) mode = "direct-remote"
      else if (host === "127.0.0.1" || host === "localhost" || host === "::1") mode = "local-gateway"
      else mode = "custom-gateway"
    }
    const customHeaders = parseClaudeCustomHeaders(
      settingsEnv.ANTHROPIC_CUSTOM_HEADERS || process.env.ANTHROPIC_CUSTOM_HEADERS || "",
    )
    report.claudeCode = {
      settingsFile: claudeSettingsFile(),
      configured: parsed.exists,
      mode,
      baseURL: baseURL || undefined,
      host: host || undefined,
      model: settingsEnv.ANTHROPIC_MODEL || process.env.ANTHROPIC_MODEL || undefined,
      sessionHeader: hasHeader(customHeaders, DIRECT_SESSION_HEADER),
      settingsApiKeyConflict: Boolean(settingsEnv.ANTHROPIC_API_KEY),
      settingsOauthConflict: Boolean(settingsEnv.CLAUDE_CODE_OAUTH_TOKEN),
    }
  } catch (error) {
    report.claudeCode = {
      settingsFile: claudeSettingsFile(),
      mode: "unknown",
      error: error instanceof Error ? error.message : String(error),
    }
  }
  try {
    const file = codexProfileFile()
    if (fs.existsSync(file)) {
      const text = fs.readFileSync(file, "utf8")
      const modelMatch = /^\s*model\s*=\s*"([^"]+)"/m.exec(text)
      const urlMatch = /^\s*base_url\s*=\s*"([^"]+)"/m.exec(text)
      const requiresOpenAIAuth = /^\s*requires_openai_auth\s*=\s*true\b/m.test(text)
      let mode = "custom-gateway"
      let host = ""
      try {
        host = urlMatch ? new URL(urlMatch[1]).hostname : ""
      } catch {}
      if (host === "127.0.0.1" || host === "localhost" || host === "::1") mode = "local-gateway"
      report.codex = {
        profileFile: file,
        configured: true,
        mode,
        baseURL: urlMatch ? urlMatch[1] : undefined,
        model: modelMatch ? modelMatch[1] : undefined,
        requiresOpenAIAuth,
      }
    }
  } catch (error) {
    report.codex = {
      profileFile: codexProfileFile(),
      configured: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
  const antigravityModelsInOpenCode = Boolean(report.openCode.antigravityProvider?.configured)
  const openCodeInAntigravity =
    report.antigravity.mode === "direct-remote" && report.antigravity.sessionHeader
      ? "direct"
      : report.antigravity.mode === "local-gateway"
        ? "local-gateway"
        : report.antigravity.configured
          ? "incomplete"
          : "not-configured"
  const openCodeInClaudeCode =
    report.claudeCode.mode === "direct-remote" && report.claudeCode.sessionHeader
      ? "direct"
      : report.claudeCode.mode === "local-gateway"
        ? "local-gateway"
        : report.claudeCode.mode === "direct-remote"
          ? "incomplete"
          : report.claudeCode.mode
  report.directions = {
    "Antigravity models in OpenCode": {
      direct: antigravityModelsInOpenCode,
      status: antigravityModelsInOpenCode ? "direct" : "missing",
      mechanism: "OpenCode provider aisdk:antigravity-local (in-process, no ATool localhost)",
    },
    "OpenCode models in Antigravity": {
      direct: openCodeInAntigravity === "direct",
      status: openCodeInAntigravity,
      mechanism:
        openCodeInAntigravity === "direct"
          ? "Antigravity native gateway config -> https://opencode.ai remote OpenAI endpoint"
          : openCodeInAntigravity === "local-gateway"
            ? "Every OpenCode provider, served by ATool's plugin on this computer while Antigravity is open"
            : "Run --connect-antigravity (every OpenCode provider) or --direct-antigravity (OpenCode Go or Console, no local server)",
    },
    "OpenCode models in Claude Code": {
      direct: openCodeInClaudeCode === "direct",
      status: openCodeInClaudeCode,
      mechanism:
        openCodeInClaudeCode === "direct"
          ? "Claude Code ~/.claude/settings.json env -> https://opencode.ai remote Anthropic endpoint"
          : "Run --direct-claude (writes ~/.claude/settings.json env)",
    },
    "OpenCode models in Codex": {
      direct: false,
      status: report.codex.mode === "local-gateway" ? "local-gateway" : report.codex.configured ? "custom-gateway" : "not-configured",
      mechanism:
        "Run --launch-codex (every OpenCode provider in one session) or --direct-codex (profile atool-opencode, OpenCode Go or Console, no local server; undo with --remove-codex)",
    },
    "Antigravity models in Claude Code": {
      direct: false,
      status: "per-session",
      mechanism: "Run --launch-claude: Antigravity models run in the official agy acp, with Antigravity's own tools (needs the agy CLI)",
    },
    "Claude Code models in Antigravity": {
      direct: false,
      status: report.antigravity.mode === "local-gateway" ? "local-gateway" : "not-configured",
      mechanism: "Run --connect-antigravity: claude-agent/* models run through OpenCode with your own Claude Code sign-in",
    },
  }
  report.limitations = {
    antigravityModelPicker: "Antigravity accepts one model source at a time and up to 32 models. --connect-antigravity lists Google and OpenCode models together by running the Google ones in Antigravity CLI.",
    localServer: "Antigravity and Codex only accept HTTP addresses, so using every OpenCode provider in them needs a server on this computer while they are open.",
  }
  return report
}

function printDoctorReport(report) {
  const mark = (status) =>
    status === "direct"
      ? "[ok]"
      : status === "local-gateway"
        ? "[gateway]"
        : status === "missing" || status === "incomplete"
          ? "[warn]"
          : "[info]"
  console.log("ATool Native Mode doctor (no ATool localhost required for direct paths)")
  console.log("")
  console.log("Direct model directions:")
  for (const [label, info] of Object.entries(report.directions)) {
    console.log(`  ${mark(info.status)} ${label}: ${info.status}`)
    console.log(`       ${info.mechanism}`)
  }
  console.log("")
  console.log("OpenCode service:")
  if (report.openCode.available) {
    console.log(`  antigravity provider: ${report.openCode.antigravityProvider?.configured ? "configured" : "missing"}`)
  } else {
    console.log(`  unavailable: ${report.openCode.error || "unknown error"}`)
  }
  console.log("")
  console.log("Antigravity:")
  if (report.antigravity.configured) {
    console.log(`  mode=${report.antigravity.mode} url=${report.antigravity.url} models=${report.antigravity.models} sessionHeader=${report.antigravity.sessionHeader}`)
  } else {
    console.log(`  not configured${report.antigravity.error ? ` (${report.antigravity.error})` : ""}`)
  }
  console.log("")
  console.log("Claude Code:")
  console.log(
    `  mode=${report.claudeCode.mode}${report.claudeCode.baseURL ? ` baseURL=${report.claudeCode.baseURL}` : ""}${report.claudeCode.model ? ` model=${report.claudeCode.model}` : ""} sessionHeader=${report.claudeCode.sessionHeader}${report.claudeCode.error ? ` error=${report.claudeCode.error}` : ""}`,
  )
  if (report.claudeCode.settingsApiKeyConflict) {
    console.log("  [!] ~/.claude/settings.json env contains ANTHROPIC_API_KEY; it may take precedence over the direct OpenCode AUTH_TOKEN.")
  }
  console.log("")
  console.log("Codex:")
  if (report.codex.configured) {
    console.log(
      `  mode=${report.codex.mode} baseURL=${report.codex.baseURL} model=${report.codex.model} requiresOpenAIAuth=${report.codex.requiresOpenAIAuth}`,
    )
  } else {
    console.log(`  not configured${report.codex.error ? ` (${report.codex.error})` : ""}`)
  }
  console.log("")
  console.log(
    `Optional delegation plugins present: Antigravity=${report.optionalBridges.antigravityPluginInstalled ? "yes" : "no"}, Claude Code=${report.optionalBridges.claudeCodeSkillPluginInstalled ? "yes" : "no"} (not required for model access).`,
  )
}

// ---------------------------------------------------------------------------
// Launch helpers
// ---------------------------------------------------------------------------

function isExecutable(file) {
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile()) return false
    if (process.platform !== "win32") fs.accessSync(file, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

// Environment for one agy session that talks to OpenCode directly. Antigravity's saved
// config is not touched, so the desktop app keeps its Google sign-in and Remote Control.
function directAgyEnv({ credentials, models }) {
  const env = { ...process.env }
  // Set when this runs from the Antigravity desktop panel; agy must not inherit them.
  for (const key of Object.keys(env)) {
    if (key === "ELECTRON_RUN_AS_NODE" || key.startsWith("ANTIGRAVITY_")) delete env[key]
  }
  const sessionId = `ses_atool_${crypto.randomBytes(12).toString("hex")}`
  env.AGY_LLM_GATEWAY_URL = directOpenAiBaseUrl(credentials)
  env.AGY_LLM_GATEWAY_API_KEY = credentials.token
  env.AGY_LLM_GATEWAY_WIRE_PROTOCOL = "openai"
  env.AGY_LLM_GATEWAY_MODELS = models.slice(0, MAX_ANTIGRAVITY_MODELS).map((model) => String(model.id)).join(",")
  env[DIRECT_HEADER_ENV] = JSON.stringify(directHeaderMap(credentials, sessionId))
  return env
}

function runAgy(env, args) {
  const binary = resolveAgyBinary(process.env)
  const child = spawnPortable(binary, args, { stdio: "inherit", env, windowsHide: true })
  return new Promise((resolve) => {
    child.on("error", (error) => {
      process.stderr.write(`opencode-gateway: could not start agy (${binary}): ${error.message}\n`)
      resolve(1)
    })
    child.on("close", (exitCode) => resolve(exitCode ?? 0))
  })
}

const CLOSE_AND_REOPEN_APP = `
$open = @(Get-Process Antigravity -ErrorAction SilentlyContinue | Where-Object MainWindowHandle -ne 0)
if (-not $open) { exit }
$exe = $open[0].Path
$open | ForEach-Object { [void]$_.CloseMainWindow() }
for ($i = 0; $i -lt 40 -and (Get-Process Antigravity -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 500 }
if (-not (Get-Process Antigravity -ErrorAction SilentlyContinue)) { Start-Process explorer.exe $exe }`

// Antigravity reads its model setup when its language server starts. The app starts
// that server again at once, with its window open, when it ends with exit code 42
// (its own restart code). What the old server had started is closed too, because
// Windows would leave it running. If no new server appears, the app is reopened.
const RELOAD_APP_MODELS = `
$all = Get-CimInstance Win32_Process
$apps = @($all | Where-Object Name -eq 'Antigravity.exe').ProcessId
$servers = @($all | Where-Object { $_.Name -eq 'language_server.exe' -and $apps -contains $_.ParentProcessId })
if (-not $servers) { exit }
function Children($id) { $all | Where-Object { $_.ParentProcessId -eq $id -and $_.ProcessId -ne $id } | ForEach-Object { $_; Children $_.ProcessId } }
$old = @($servers | ForEach-Object { Children $_.ProcessId })
Add-Type -Namespace ATool -Name Native -MemberDefinition '[DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint access, bool inherit, uint id); [DllImport("kernel32.dll")] public static extern bool TerminateProcess(IntPtr handle, uint code);'
$servers | ForEach-Object { [void][ATool.Native]::TerminateProcess([ATool.Native]::OpenProcess(1, $false, $_.ProcessId), 42) }
foreach ($item in $old) {
  $now = Get-CimInstance Win32_Process -Filter "ProcessId=$($item.ProcessId)"
  if ($now -and $now.CreationDate -eq $item.CreationDate) { Stop-Process -Id $item.ProcessId -Force -ErrorAction SilentlyContinue }
}
for ($i = 0; $i -lt 40; $i++) {
  if (Get-Process language_server -ErrorAction SilentlyContinue | Where-Object { $servers.ProcessId -notcontains $_.Id }) { exit }
  Start-Sleep -Milliseconds 500
}${CLOSE_AND_REOPEN_APP}`

// ATool's panel runs inside Antigravity and closes with it, so Windows itself starts
// the helper. A reopened app also gets the updated user variables that way.
function runOutsideAntigravity(helper) {
  if (process.platform !== "win32") throw new Error("This works on Windows only. Quit and reopen Antigravity.")
  const encoded = Buffer.from(helper, "utf16le").toString("base64")
  const result = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$s=New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ShowWindow=[uint16]0};" +
        `exit (Invoke-CimMethod Win32_Process Create -Arguments @{CommandLine='powershell.exe -NoProfile -EncodedCommand ${encoded}';ProcessStartupInformation=$s}).ReturnValue`,
    ],
    { encoding: "utf8", windowsHide: true, timeout: 20_000 },
  )
  if (result.status !== 0) throw new Error(`Antigravity could not be updated. Quit and reopen it. ${result.stderr.trim()}`)
}

async function writeDirectCodexProfile(options) {
  const providerId = directProviderId(options.provider)
  if (!envOverrideToken(providerId)) {
    try {
      await ensureOpenCodeService()
    } catch {}
  }
  const credentials = await resolveProviderCredentials(providerId)
  const models = filterUpstreamModels(await fetchUpstreamModels(credentials, options), options)
  if (models.length === 0) throw new Error(`OpenCode provider '${providerId}' returned no supported chat models.`)
  // The remote endpoint takes OpenCode's own model IDs, without a provider prefix.
  const catalog = models.map((model) => {
    const id = String(model.id)
    return { id: `${providerId}/${id}`, upstreamId: id, providerId, antigravity: { ...mapAntigravityModel(providerId, model), modelId: id } }
  })
  const result = writeCodexProfile({
    token: credentials.token,
    catalog,
    options,
    direct: {
      name: credentials.label,
      baseURL: `${directOpenAiBaseUrl(credentials)}/v1`,
      headers: directHeaderMap(credentials, `ses_atool_${crypto.randomBytes(12).toString("hex")}`),
    },
  })
  return { result, credentials }
}

/**
 * Every OpenCode provider for one Codex session. Codex only accepts HTTP addresses for its
 * providers, so this uses a random local port with a random key that closes with Codex.
 */
async function codexSessionGateway({ options, token, model, catalogFile }) {
  const scoped = { ...options, provider: ALL_PROVIDERS, host: "127.0.0.1", maxModels: Infinity, includeAntigravity: false }
  const { catalog } = await discoverOpenCodeCatalog(scoped)
  // This list replaces Codex's own models in the session, so it includes them.
  const entries = [
    ...catalog.filter((entry) => entry.providerId === CODEX_PROVIDER_ID),
    ...visibleCatalog("codex", catalog, scoped).filter((entry) => entry.providerId !== ANTIGRAVITY_PROVIDER_ID),
  ]
  const wanted =
    entries.find((entry) => entry.id === model) ||
    entries.find((entry) => entry.upstreamId === model) ||
    entries.find((entry) => entry.id === PREFERRED_DEFAULT_MODEL) ||
    entries[0]
  const server = createGatewayServer({ token, options: scoped, catalog })
  const port = await listenOnSafePort(server, scoped.host)
  const modelCatalog = writeCodexModelCatalog(entries, { file: catalogFile })
  return {
    server,
    profile: {
      model: wanted.id,
      model_provider: "atool-opencode",
      ...(modelCatalog ? { model_catalog_json: modelCatalog } : {}),
      model_providers: {
        "atool-opencode": {
          name: "OpenCode",
          base_url: `${gatewayBaseUrl(scoped.host, port)}/v1`,
          experimental_bearer_token: token,
          wire_api: "responses",
          requires_openai_auth: false,
        },
      },
    },
  }
}

async function launchCodex(options) {
  // Codex talks WebSocket over the socket, which only Bun serves without extra packages.
  if (!process.versions.bun) return relaunchWithBun(fileURLToPath(import.meta.url), process.argv.slice(2))
  delete process.env.BUN_BE_BUN
  const models = discoverAntigravityModels().map((model) => ({ ...model, id: `${ANTIGRAVITY_PROVIDER_ID}/${model.id}`, upstreamId: model.id }))
  const saved = readGatewayState().codexLaunch ?? {}
  saved.model = options.directModel || saved.model || models[0]?.id || ""
  const isAntigravity = models.some((model) => model.id === saved.model)
  let overrides = { args: [], env: {} }
  const { dir, socket, token } = createPrivateSocket()
  let server
  try {
    await ensureOpenCodeService()
    if (options.providerChosen && options.provider !== ALL_PROVIDERS) {
      const { result } = await writeDirectCodexProfile({ ...options, directModel: "" })
      const profile = globalThis.Bun.TOML.parse(fs.readFileSync(result.file, "utf8"))
      overrides = profileOverrides(profile, result.models.includes(saved.model) ? saved.model : "")
    } else {
      const session = await codexSessionGateway({ options, token, model: saved.model, catalogFile: path.join(dir, "models.json") })
      server = session.server
      overrides = profileOverrides(session.profile)
    }
  } catch (error) {
    if (models.length === 0) throw error
    console.error(`OpenCode models are not available in this session: ${error.message}`)
  }
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true })
  process.on("exit", cleanup)
  for (const signal of ["SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(0))
  const code = await runCodex({
    socket,
    env: process.env,
    overrides,
    models,
    ownDefaults: overrides.args.length > 0,
    preferred: isAntigravity ? saved : {},
    onChosen: (choice) => writePrivateJson(gatewayStateFile(), { ...readGatewayState(), codexLaunch: choice }),
    store: createTurnStore(path.join(path.dirname(gatewayStateFile()), "atool-codex-turns")),
    runTurn: runAntigravityTurn,
    args: options.agyArgs,
  }).finally(() => closeServer(server))
  process.exit(code)
}

async function launchClaude(options) {
  if (needsBunRuntime()) return relaunchWithBun(fileURLToPath(import.meta.url), process.argv.slice(2))
  // The programs this gateway starts must run as themselves, not as Bun.
  delete process.env.BUN_BE_BUN
  const scoped = {
    ...options,
    provider: ALL_PROVIDERS,
    includeAntigravity: true,
    // Claude Code already has Claude; `claude` keeps the user's own account.
    excludeProviders: uniqueStrings([...options.excludeProviders, "claude-agent"]),
  }
  await ensureOpenCodeService()
  const { catalog } = await discoverOpenCodeCatalog(scoped)
  // Antigravity first, then each provider together, so /model reads as one group per app.
  const visible = visibleCatalog("claude", catalog, scoped).filter((entry) => entry?.antigravity?.modelId)
  const providers = uniqueStrings(["antigravity", ...visible.map((entry) => entry.providerId)])
  // agy runs its own tools, so Claude Code's permission prompts do not cover them.
  const agyTools = {
    plan: "Antigravity's own tools, read-only",
    "accept-edits": "Antigravity's own tools: edits files without asking",
    auto: "Antigravity's own tools: edits files and runs commands without asking",
  }
  const entries = providers
    .flatMap((id) => visible.filter((entry) => entry.providerId === id))
    .map((entry) =>
      entry.providerId === "antigravity" && agyTools[entry.acpMode]
        ? { ...entry, antigravity: { ...entry.antigravity, description: agyTools[entry.acpMode] } }
        : entry,
    )
  if (entries.length === 0) throw new Error("No models are available for Claude Code.")
  const ids = new Set(entries.map((entry) => entry.antigravity.modelId))
  const requested = options.directModel || readGatewayState().claudeLaunchModel
  if (options.directModel && !ids.has(options.directModel)) {
    throw new Error(`Model '${options.directModel}' is not available. Use one of: ${[...ids].slice(0, 12).join(", ")}, ...`)
  }
  const main = ids.has(requested) ? requested : [...ids][0]

  const { dir, socket, token } = createPrivateSocket()
  const server = createGatewayServer({ token, options: scoped, catalog })
  let restoreModel = () => {}
  const cleanup = () => {
    restoreModel()
    fs.rmSync(dir, { recursive: true, force: true })
  }
  process.on("exit", cleanup)
  for (const signal of ["SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(0))
  privateSocket = socket
  await listenOnSocket(server, socket)
  restoreModel = keepClaudeDefaultModel({
    file: claudeSettingsFile(),
    isAtoolModel: (model) => ids.has(model),
    onChosen: (model) => writePrivateJson(gatewayStateFile(), { ...readGatewayState(), claudeLaunchModel: model }),
  })
  const code = await runClaude({
    dir,
    env: claudeSessionEnv({ socket, token, models: { main, fast: main } }),
    modelPicker: gatewayClaudeModelPicker(entries),
    args: options.agyArgs,
  }).finally(() => closeServer(server))
  process.exit(code)
}

// The new console inherits the environment, so the key never appears in a command line.
function openAgyWindow(env) {
  if (process.platform !== "win32") {
    throw new Error("--new-window works on Windows only. Run this in a terminal instead: node opencode-gateway.mjs --direct-antigravity --launch-agy")
  }
  const binary = resolveAgyBinary(process.env)
  // cmd.exe parses &, |, <, >, ^, %, ! and newlines even inside arguments.
  if (/["&|<>^%!\r\n]/.test(binary)) {
    throw new Error("AGY_BIN contains characters cmd.exe cannot open safely in a new window.")
  }
  const child = spawn("cmd.exe", ["/d", "/c", "start", "OpenCode in Antigravity CLI", binary], {
    cwd: homeDir(),
    env,
    stdio: "ignore",
    windowsHide: true,
  })
  return new Promise((resolve, reject) => {
    child.on("error", reject)
    child.on("close", (code) => (code === 0 ? resolve(0) : reject(new Error(`Could not open a terminal for agy (exit ${code}).`))))
  })
}

function resolveAgyBinary(env = process.env) {
  const override = env.AGY_BIN?.trim()
  if (override) return override
  const names = process.platform === "win32" ? ["agy.exe", "agy.cmd", "agy"] : ["agy"]
  const pathValue = env.PATH ?? env.Path ?? ""
  for (const dir of pathValue.split(path.delimiter).filter(Boolean)) {
    for (const name of names) {
      const candidate = path.join(dir, name)
      if (isExecutable(candidate)) return candidate
    }
  }
  const home = env.HOME || env.USERPROFILE || os.homedir()
  const localAppData = env.LOCALAPPDATA || (home ? path.join(home, "AppData", "Local") : undefined)
  const fallbacks =
    process.platform === "win32"
      ? [
          ...(localAppData ? [path.join(localAppData, "agy", "bin", "agy.exe")] : []),
          ...(home ? [path.join(home, ".local", "bin", "agy.exe")] : []),
        ]
      : [
          ...(home ? [path.join(home, ".local", "bin", "agy"), path.join(home, "bin", "agy")] : []),
          "/opt/homebrew/bin/agy",
          "/usr/local/bin/agy",
          "/opt/Antigravity/bin/agy",
          "/usr/bin/agy",
        ]
  for (const candidate of fallbacks) if (isExecutable(candidate)) return candidate
  return "agy"
}

function antigravityCatalogPath() {
  const override = process.env.ATOOL_ANTIGRAVITY_MODEL_CATALOG?.trim()
  if (override) return path.resolve(override)
  const configDir = process.env.OPENCODE_CONFIG_DIR?.trim()
  if (configDir) return path.join(path.resolve(configDir), "antigravity-model-catalog.json")
  return path.join(homeDir(), ".config", "opencode", "antigravity-model-catalog.json")
}

async function syncAntigravityCatalogIfNeeded({ force = false, quiet = false } = {}) {
  if (!hasAgyBinary()) return { synced: false, models: 0, reason: "agy is not installed" }
  const existing = discoverAntigravityModels({ env: process.env }).length
  if (!force && existing > 0) return { synced: false, models: existing, existing: true }
  const file = antigravityCatalogPath()
  const previous = process.env.ANTIGRAVITY_MODEL_CATALOG_FILE
  process.env.ANTIGRAVITY_MODEL_CATALOG_FILE = file
  try {
    const mod = await import("../provider/antigravity-catalog.mjs")
    const result = await mod.syncAntigravityCatalog({ cwd: homeDir(), env: process.env, timeoutMs: 30_000 })
    const count = discoverAntigravityModels({ env: process.env }).length
    if (!quiet && count > 0) {
      console.log(`Synced ${count} Antigravity model(s) to ${file}${result.tier ? ` (${result.tier})` : ""}.`)
    }
    return { synced: true, models: count, tier: result.tier }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    debug("antigravity catalog sync failed", error)
    if (!quiet) console.log(`[!] Could not sync Antigravity models: ${message}. Install/sign in to the Antigravity CLI (agy login).`)
    return { synced: false, models: existing, error: message }
  } finally {
    if (previous === undefined) delete process.env.ANTIGRAVITY_MODEL_CATALOG_FILE
    else process.env.ANTIGRAVITY_MODEL_CATALOG_FILE = previous
  }
}

const AGENT_CONNECTORS = {
  hermes: {
    label: "Hermes Agent",
    stateKey: "hermesProvider",
    configure: configureHermes,
    remove: removeHermes,
    removeDelegation: removeHermesDelegation,
  },
  openclaw: {
    label: "OpenClaw",
    stateKey: "openclawProvider",
    configure: configureOpenClaw,
    remove: removeOpenClaw,
    removeDelegation: removeOpenClawDelegation,
  },
  pi: {
    label: "Pi",
    stateKey: "piProvider",
    configure: configurePi,
    remove: removePi,
    removeDelegation: removePiDelegation,
  },
}

function directApiKeyEnvName(providerId) {
  return providerId === "opencode-go" ? "ATOOL_OPENCODE_GO_API_KEY" : "ATOOL_OPENCODE_API_KEY"
}

function keyFingerprint(token) {
  return crypto.createHash("sha256").update(String(token || "")).digest("hex").slice(0, 16)
}

function prepareDirectKeyEnv(providerId, token, saved) {
  const baseName = directApiKeyEnvName(providerId)
  const tokenText = String(token)
  const existingEnvs = isObject(saved.directApiKeyEnvs) ? { ...saved.directApiKeyEnvs } : {}
  let envName = ""
  let owned = true
  // Reuse a variable ATool already manages for this provider.
  for (const name of Object.keys(existingEnvs)) {
    if (name === baseName || (name.startsWith(`${baseName}_`) && /^\d+$/.test(name.slice(baseName.length + 1)))) {
      envName = name
      owned = existingEnvs[name]?.owned !== false
      break
    }
  }
  if (!envName) {
    const candidates = [baseName]
    for (let suffix = 2; suffix <= 20; suffix += 1) candidates.push(`${baseName}_${suffix}`)
    for (const candidate of candidates) {
      const current = readPersistedUserEnv(candidate)
      if (current === undefined || current === null || current === "") {
        envName = candidate
        owned = true
        break
      }
      if (String(current) === tokenText) {
        envName = candidate
        owned = false
        break
      }
    }
    if (!envName) {
      return {
        envName: baseName,
        envResult: { ok: false, message: "too many existing ATOOL key environment variables" },
        envState: isObject(saved.directApiKeyEnvs) ? existingEnvs : undefined,
        keyHash: keyFingerprint(token),
        useEnv: false,
      }
    }
  }
  const current = readPersistedUserEnv(envName)
  const alreadyStored = String(current ?? "") === tokenText
  let result
  if (!owned) {
    result = alreadyStored
      ? { ok: true, skipped: false, message: "using existing environment variable" }
      : { ok: false, message: `existing environment variable ${envName} has a different value` }
  } else if (alreadyStored) {
    result = { ok: true, skipped: false, message: "already stored" }
  } else {
    result = setPersistedUserEnv(envName, tokenText)
  }
  if (!result.ok && !result.skipped) {
    return {
      envName,
      envResult: result,
      envState: isObject(saved.directApiKeyEnvs) ? existingEnvs : undefined,
      keyHash: keyFingerprint(token),
      useEnv: false,
    }
  }
  existingEnvs[envName] = { owned }
  try {
    process.env[envName] = tokenText
  } catch {}
  return {
    envName,
    envResult: result,
    envState: existingEnvs,
    keyHash: keyFingerprint(token),
    useEnv: true,
  }
}

function cleanupDirectKeyEnvs(nextState) {
  const envs = isObject(nextState.directApiKeyEnvs) ? { ...nextState.directApiKeyEnvs } : null
  if (!envs) return undefined
  const used = new Set()
  for (const app of AGENT_APP_IDS) {
    const info = nextState[AGENT_CONNECTORS[app].stateKey]
    if (info && typeof info === "object" && info.direct && info.apiKeyEnv) used.add(info.apiKeyEnv)
  }
  for (const [name, info] of Object.entries(envs)) {
    if (used.has(name)) continue
    // Variables that existed before ATool and already held the same key are left untouched.
    if (!isObject(info) || info.owned !== false) removePersistedUserEnv(name)
    delete envs[name]
  }
  return Object.keys(envs).length > 0 ? envs : undefined
}

function atoolMcpScriptPath() {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), "atool-mcp.mjs")
}

function mcpConfigForApp(app) {
  return {
    command: process.execPath,
    args: [atoolMcpScriptPath()],
    env: { ATOOL_MCP_CLIENT: app },
    timeout: 900,
  }
}

function delegateOptionFor(options, app) {
  if (options.delegate) return mcpConfigForApp(app)
  if (options.noDelegate) return null
  return undefined
}

function agentGatewayTarget(options, saved, flag) {
  const host =
    (typeof options.host === "string" && options.host.trim()) ||
    (typeof saved.host === "string" && saved.host.trim()) ||
    "127.0.0.1"
  const port =
    options.port !== undefined
      ? Math.round(Number(options.port))
      : Number.isFinite(Number(saved.port)) && Number(saved.port) > 0
        ? Math.round(Number(saved.port))
        : DEFAULT_PORT
  if (!Number.isFinite(port) || port <= 0) throw new Error(`${flag} requires a valid gateway port`)
  const token =
    (typeof options.token === "string" && options.token.trim()) ||
    (typeof saved.token === "string" && saved.token.trim()) ||
    `atool-oc-${crypto.randomBytes(18).toString("base64url")}`
  return { host, port, token }
}

function connectorStateSignature(info) {
  return JSON.stringify({
    models: info.models,
    model: info.model,
    provider: info.provider,
    baseURL: info.baseURL,
    direct: Boolean(info.direct),
    hybrid: Boolean(info.hybrid),
    apiKeyEnv: info.apiKeyEnv,
    keyHash: info.keyHash,
    gateway: info.gateway ? { baseURL: info.gateway.baseURL, models: info.gateway.models } : null,
    delegated: Boolean(info.delegated),
  })
}

function readConnectorFileSnapshot(info) {
  const files = new Set(Array.isArray(info?.files) ? info.files : info?.file ? [info.file] : [])
  const map = new Map()
  for (const file of files) {
    if (!file) continue
    try {
      map.set(file, fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null)
    } catch {
      map.set(file, null)
    }
  }
  return map
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function gatewayLogFile() {
  const file = gatewayStateFile()
  return path.join(path.dirname(file), `${path.basename(file).replace(/\.json$/i, "")}.log`)
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === "EPERM"
  }
}

async function configureAgentConnector(app, options, { announce = true } = {}) {
  const connector = AGENT_CONNECTORS[app]
  if (!connector) throw new Error(`Unknown agent connector '${app}'.`)
  const saved = readGatewayState()
  const { host, port, token } = agentGatewayTarget(options, saved, `--configure-${app}`)
  const scoped = {
    ...options,
    provider: ALL_PROVIDERS,
    includeAntigravity: true,
    host,
    modelsFilter: options.modelsFilter || [],
  }
  await syncAntigravityCatalogIfNeeded()
  await ensureOpenCodeService()
  const discovery = await discoverOpenCodeCatalog(scoped)
  const { models, defaultModel } = connectorModels(discovery.catalog, {
    defaultModel: options.agentModel || process.env.ATOOL_OPENCODE_GATEWAY_DEFAULT_MODEL || "",
  })
  const baseURL = `${gatewayBaseUrl(host, port)}/v1`
  const previousInfo = saved[connector.stateKey]
  const result = connector.configure({
    models,
    defaultModel,
    baseURL,
    token,
    delegate: delegateOptionFor(options, app),
    previousInfo,
    env: process.env,
  })
  const nextState = {
    ...readGatewayState(),
    token,
    port,
    host,
    [connector.stateKey]: {
      file: result.file,
      files: result.files,
      baseURL,
      model: result.model,
      ...(result.modelRef ? { modelRef: result.modelRef } : {}),
      models: result.models,
      backup: result.backup || null,
      snapshot: result.snapshot,
      delegated: Boolean(result.snapshot?.mcp),
      appliedAt: new Date().toISOString(),
    },
    updatedAt: new Date().toISOString(),
  }
  const envs = cleanupDirectKeyEnvs(nextState)
  if (envs) nextState.directApiKeyEnvs = envs
  else delete nextState.directApiKeyEnvs
  writePrivateJson(gatewayStateFile(), nextState)
  const files = result.files?.length > 1 ? result.files.join(", ") : result.file
  if (announce) {
    console.log(`${connector.label} configured for the ATool gateway: ${files}${result.backup ? ` (backup ${result.backup})` : ""}`)
    console.log(`  Gateway: ${baseURL} (OpenAI Chat Completions; /v1/models lists model IDs)`)
    console.log(
      `  Models exposed: ${result.models.length}; default=${result.model}${result.modelRef ? ` (OpenClaw ref ${result.modelRef})` : ""}`,
    )
    if (result.snapshot?.mcp) console.log("  Delegation: ATool MCP server added (opencode_delegate, claude_code_delegate, antigravity_delegate, codex_delegate).")
    console.log(`  Keep the gateway running on ${gatewayBaseUrl(host, port)}: node opencode-gateway.mjs --serve-background`)
    console.log(`  Restore with: node opencode-gateway.mjs --remove-${app}`)
  }
  return { result, baseURL, host, port, token, models: result.models, model: result.model }
}

function directAgentCatalog(providerId, models) {
  return models.map((model) => {
    const meta = mapAntigravityModel(providerId, model)
    const cost = openCodeCatalogCost(model)
    return {
      id: meta.modelId,
      upstreamId: String(model.id),
      providerId,
      textOnly: false,
      antigravity: { ...meta, ...(cost ? { cost } : {}) },
    }
  })
}

async function configureDirectAgentConnector(app, options, { announce = true } = {}) {
  const connector = AGENT_CONNECTORS[app]
  if (!connector) throw new Error(`Unknown agent connector '${app}'.`)
  const providerId = directProviderId(options.provider)
  if (!envOverrideToken(providerId)) {
    try {
      await ensureOpenCodeService()
    } catch {}
  }
  const credentials = await resolveProviderCredentials(providerId)
  const scoped = { ...options, provider: providerId }
  const upstream = filterUpstreamModels(await fetchUpstreamModels(credentials, scoped), scoped)
  if (upstream.length === 0) throw new Error(`OpenCode provider '${providerId}' returned no supported chat models.`)
  const built = directAgentCatalog(providerId, upstream)
  const requested = String(options.agentModel || process.env.ATOOL_OPENCODE_GATEWAY_DEFAULT_MODEL || "").trim()
  const rawRequested = requested.startsWith(`${providerId}/`) ? requested.slice(providerId.length + 1) : requested
  const { models, defaultModel } = connectorModels(built, { defaultModel: rawRequested, rawIds: true })
  const saved = readGatewayState()
  const sessions = isObject(saved.directAgentSessions) ? { ...saved.directAgentSessions } : {}
  const sessionId =
    typeof sessions[app] === "string" && sessions[app].trim()
      ? sessions[app].trim()
      : `ses_atool_${app}_${crypto.randomBytes(12).toString("hex")}`
  sessions[app] = sessionId
  const headers = directHeaderMap(credentials, sessionId)
  const baseURL = `${directOpenAiBaseUrl(credentials)}/v1`
  const keyEnv = prepareDirectKeyEnv(providerId, credentials.token, saved)
  const previousInfo = saved[connector.stateKey]
  const result = connector.configure({
    models,
    defaultModel,
    baseURL,
    token: credentials.token,
    tokenEnv: keyEnv.useEnv ? keyEnv.envName : undefined,
    headers,
    delegate: delegateOptionFor(options, app),
    previousInfo,
    env: process.env,
  })
  const nextState = {
    ...readGatewayState(),
    directAgentSessions: sessions,
    ...(keyEnv.useEnv ? { directApiKeyEnvs: keyEnv.envState } : {}),
    [connector.stateKey]: {
      file: result.file,
      files: result.files,
      baseURL,
      model: result.model,
      ...(result.modelRef ? { modelRef: result.modelRef } : {}),
      models: result.models,
      backup: result.backup || null,
      snapshot: result.snapshot,
      direct: true,
      provider: providerId,
      apiKeyEnv: keyEnv.useEnv ? keyEnv.envName : null,
      keyHash: keyEnv.keyHash,
      delegated: Boolean(result.snapshot?.mcp),
      appliedAt: new Date().toISOString(),
    },
    updatedAt: new Date().toISOString(),
  }
  const envs = cleanupDirectKeyEnvs(nextState)
  if (envs) nextState.directApiKeyEnvs = envs
  else delete nextState.directApiKeyEnvs
  writePrivateJson(gatewayStateFile(), nextState)
  const files = result.files?.length > 1 ? result.files.join(", ") : result.file
  if (announce) {
    console.log(`${connector.label} configured directly for ${credentials.label} (${providerId}) — no localhost:`)
    console.log(`  Config: ${files}${result.backup ? ` (backup ${result.backup})` : ""}`)
    console.log(`  Endpoint: ${baseURL} (remote HTTPS)`)
    console.log(
      `  Models exposed: ${result.models.length}; default=${result.model}${result.modelRef ? ` (OpenClaw ref ${result.modelRef})` : ""}`,
    )
    if (keyEnv.useEnv) {
      console.log(`  API key: stored in user environment variable ${keyEnv.envName} (restart ${connector.label} or open a new terminal).`)
    } else {
      console.log(`  [!] Could not persist ${keyEnv.envName} (${keyEnv.envResult.message}); the API key is stored in the app config instead.`)
    }
    if (result.snapshot?.mcp) console.log("  Delegation: ATool MCP server added (opencode_delegate, claude_code_delegate, antigravity_delegate, codex_delegate).")
    console.log("  No ATool server or port is used; the app talks to the remote endpoint with your OpenCode credential and headers.")
    console.log(`  Restore with: node opencode-gateway.mjs --remove-${app}`)
  }
  return {
    result,
    baseURL,
    providerId,
    headers,
    token: credentials.token,
    models: result.models,
    model: result.model,
    keyEnv,
  }
}

async function configureHybridAgentConnector(app, options, { announce = true } = {}) {
  const connector = AGENT_CONNECTORS[app]
  if (!connector) throw new Error(`Unknown agent connector '${app}'.`)
  const providerId = directProviderId(options.provider)
  const credentials = await resolveProviderCredentials(providerId)
  const directScoped = { ...options, provider: providerId }
  const upstream = filterUpstreamModels(await fetchUpstreamModels(credentials, directScoped), directScoped)
  if (upstream.length === 0) throw new Error(`OpenCode provider '${providerId}' returned no supported chat models.`)
  const directBuilt = directAgentCatalog(providerId, upstream)
  const requested = String(options.agentModel || process.env.ATOOL_OPENCODE_GATEWAY_DEFAULT_MODEL || "").trim()
  const rawRequested = requested.startsWith(`${providerId}/`) ? requested.slice(providerId.length + 1) : requested
  const directPick = connectorModels(directBuilt, { defaultModel: rawRequested, rawIds: true })

  const saved = readGatewayState()
  const { host, port, token } = agentGatewayTarget(options, saved, `--hybrid-${app}`)
  await syncAntigravityCatalogIfNeeded()
  await ensureOpenCodeService()
  const gatewayScoped = {
    ...options,
    provider: ALL_PROVIDERS,
    includeAntigravity: true,
    host,
    modelsFilter: options.modelsFilter || [],
  }
  const discovery = await discoverOpenCodeCatalog(gatewayScoped)
  const gatewayEntries = discovery.catalog.filter((entry) => entry.providerId !== providerId)
  if (gatewayEntries.length === 0) {
    throw new Error(
      `No gateway-only models are available for ${connector.label} besides '${providerId}'; use --direct instead or connect more providers in OpenCode.`,
    )
  }
  const gatewayPick = connectorModels(gatewayEntries, { defaultModel: "" })

  const sessions = isObject(saved.directAgentSessions) ? { ...saved.directAgentSessions } : {}
  const sessionId =
    typeof sessions[app] === "string" && sessions[app].trim()
      ? sessions[app].trim()
      : `ses_atool_${app}_${crypto.randomBytes(12).toString("hex")}`
  sessions[app] = sessionId
  const headers = directHeaderMap(credentials, sessionId)
  const baseURL = `${directOpenAiBaseUrl(credentials)}/v1`
  const gatewayBaseURL = `${gatewayBaseUrl(host, port)}/v1`
  const keyEnv = prepareDirectKeyEnv(providerId, credentials.token, saved)
  const previousInfo = saved[connector.stateKey]
  const result = connector.configure({
    models: directPick.models,
    defaultModel: directPick.defaultModel,
    baseURL,
    token: credentials.token,
    tokenEnv: keyEnv.useEnv ? keyEnv.envName : undefined,
    headers,
    gateway: { models: gatewayPick.models, baseURL: gatewayBaseURL, token },
    delegate: delegateOptionFor(options, app),
    previousInfo,
    env: process.env,
  })
  const nextState = {
    ...readGatewayState(),
    token,
    port,
    host,
    directAgentSessions: sessions,
    ...(keyEnv.useEnv ? { directApiKeyEnvs: keyEnv.envState } : {}),
    [connector.stateKey]: {
      file: result.file,
      files: result.files,
      baseURL,
      model: result.model,
      ...(result.modelRef ? { modelRef: result.modelRef } : {}),
      models: result.models,
      gateway: {
        baseURL: gatewayBaseURL,
        models: gatewayPick.models.map((model) => model.id),
      },
      backup: result.backup || null,
      snapshot: result.snapshot,
      direct: true,
      hybrid: true,
      provider: providerId,
      apiKeyEnv: keyEnv.useEnv ? keyEnv.envName : null,
      keyHash: keyEnv.keyHash,
      delegated: Boolean(result.snapshot?.mcp),
      appliedAt: new Date().toISOString(),
    },
    updatedAt: new Date().toISOString(),
  }
  const envs = cleanupDirectKeyEnvs(nextState)
  if (envs) nextState.directApiKeyEnvs = envs
  else delete nextState.directApiKeyEnvs
  writePrivateJson(gatewayStateFile(), nextState)
  const files = result.files?.length > 1 ? result.files.join(", ") : result.file
  if (announce) {
    console.log(`${connector.label} configured in hybrid mode (direct HTTPS + local gateway):`)
    console.log(`  Config: ${files}${result.backup ? ` (backup ${result.backup})` : ""}`)
    console.log(
      `  Direct ${credentials.label} (${providerId}): ${result.models.length} models, default=${result.model}${result.modelRef ? ` (OpenClaw ref ${result.modelRef})` : ""}`,
    )
    console.log(`  Direct endpoint: ${baseURL} (remote HTTPS; no localhost for the default provider)`)
    console.log(`  Gateway provider 'atool-gateway': ${gatewayPick.models.length} models via ${gatewayBaseURL}`)
    if (keyEnv.useEnv) {
      console.log(`  API key: stored in user environment variable ${keyEnv.envName} (restart ${connector.label} or open a new terminal).`)
    } else {
      console.log(`  [!] Could not persist ${keyEnv.envName} (${keyEnv.envResult.message}); the API key is stored in the app config instead.`)
    }
    if (result.snapshot?.mcp) console.log("  Delegation: ATool MCP server added (opencode_delegate, claude_code_delegate, antigravity_delegate, codex_delegate).")
    console.log(`  Keep the gateway running on ${gatewayBaseUrl(host, port)}: node opencode-gateway.mjs --serve-background`)
    console.log(`  Restore with: node opencode-gateway.mjs --remove-${app}`)
  }
  return {
    result,
    baseURL,
    gatewayBaseURL,
    providerId,
    headers,
    token: credentials.token,
    models: result.models,
    gatewayModels: gatewayPick.models.map((model) => model.id),
    model: result.model,
    keyEnv,
  }
}

async function refreshAgentConnector(app, options) {
  const connector = AGENT_CONNECTORS[app]
  if (!connector) throw new Error(`Unknown agent connector '${app}'.`)
  const oldInfo = readGatewayState()[connector.stateKey]
  if (!oldInfo || typeof oldInfo !== "object") {
    console.log(`No ATool ${connector.label} configuration was recorded; use: atool connect ${app} [--direct|--hybrid]`)
    return 0
  }
  const beforeFiles = readConnectorFileSnapshot(oldInfo)
  const refreshOptions = {
    ...options,
    provider: oldInfo.provider || options.provider,
    agentModel: options.agentModel || oldInfo.model || "",
    delegate: Boolean(oldInfo.delegated),
    noDelegate: false,
  }
  if (oldInfo.hybrid) await configureHybridAgentConnector(app, refreshOptions, { announce: false })
  else if (oldInfo.direct) await configureDirectAgentConnector(app, refreshOptions, { announce: false })
  else await configureAgentConnector(app, refreshOptions, { announce: false })
  const afterInfo = readGatewayState()[connector.stateKey] || {}
  const afterFiles = readConnectorFileSnapshot(afterInfo)
  let filesChanged = false
  for (const [file, content] of beforeFiles) {
    if ((afterFiles.get(file) ?? null) !== content) filesChanged = true
  }
  for (const [file, content] of afterFiles) {
    if (!beforeFiles.has(file) && content !== null) filesChanged = true
  }
  const changed = connectorStateSignature(oldInfo) !== connectorStateSignature(afterInfo) || filesChanged
  const parts = []
  if (afterInfo.hybrid) {
    parts.push(`hybrid (${afterInfo.models?.length || 0} direct + ${afterInfo.gateway?.models?.length || 0} gateway)`)
  } else if (afterInfo.direct) {
    parts.push(`direct (${afterInfo.models?.length || 0} models)`)
  } else {
    parts.push(`gateway (${afterInfo.models?.length || 0} models)`)
  }
  if (afterInfo.delegated) parts.push("delegation")
  console.log(`${connector.label}: ${changed ? "updated" : "up to date"} — ${parts.join(", ")}`)
  if (afterInfo.direct && oldInfo.keyHash !== afterInfo.keyHash) {
    console.log(
      afterInfo.apiKeyEnv
        ? `  API key updated in user environment variable ${afterInfo.apiKeyEnv}.`
        : "  API key updated in the app config.",
    )
  }
  return 0
}

function removeAgentConnector(app) {
  const connector = AGENT_CONNECTORS[app]
  if (!connector) throw new Error(`Unknown agent connector '${app}'.`)
  const saved = readGatewayState()
  const info = saved[connector.stateKey]
  if (!info || typeof info !== "object") {
    console.log(`No ATool ${connector.label} configuration was recorded in ${gatewayStateFile()}.`)
    return 0
  }
  const result = connector.remove({ previousInfo: info, env: process.env })
  const nextState = { ...saved }
  delete nextState[connector.stateKey]
  const envs = cleanupDirectKeyEnvs(nextState)
  if (envs) nextState.directApiKeyEnvs = envs
  else delete nextState.directApiKeyEnvs
  nextState.updatedAt = new Date().toISOString()
  writePrivateJson(gatewayStateFile(), nextState)
  console.log(
    result.changed
      ? `Removed ATool from ${connector.label}: ${result.file}${result.backup ? ` (backup ${result.backup})` : ""}`
      : `No ATool ${connector.label} configuration found at ${result.file}`,
  )
  return 0
}

function removeAgentDelegation(app) {
  const connector = AGENT_CONNECTORS[app]
  if (!connector) throw new Error(`Unknown agent connector '${app}'.`)
  const saved = readGatewayState()
  const info = saved[connector.stateKey]
  if (!info || typeof info !== "object" || !isObject(info.snapshot?.mcp)) {
    console.log(`No ATool delegation MCP server is configured for ${connector.label}.`)
    return 0
  }
  const result = connector.removeDelegation({ previousInfo: info, env: process.env })
  const nextState = {
    ...saved,
    [connector.stateKey]: {
      ...info,
      snapshot: result.snapshot,
      delegated: Boolean(result.snapshot?.mcp),
    },
    updatedAt: new Date().toISOString(),
  }
  writePrivateJson(gatewayStateFile(), nextState)
  console.log(
    result.changed
      ? `Removed ATool delegation MCP server from ${connector.label}: ${result.file}${result.backup ? ` (backup ${result.backup})` : ""}`
      : `No ATool delegation MCP server found for ${connector.label}`,
  )
  return 0
}

function backgroundGatewayPid() {
  const saved = readGatewayState()
  const pid = Number(saved.backgroundPid)
  return Number.isInteger(pid) && pid > 0 ? pid : 0
}

async function serveBackground() {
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
      fileURLToPath(import.meta.url),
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

async function stopBackground() {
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

async function backgroundGatewayStatus() {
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

async function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`opencode-gateway: ${error instanceof Error ? error.message : String(error)}\n\n${usage()}\n`)
    return 2
  }
  if (options.help) {
    process.stdout.write(`${usage()}\n`)
    return 0
  }
  if (options.serveBackground) return serveBackground()
  if (options.stopBackground) return stopBackground()
  if (options.backgroundStatus) return backgroundGatewayStatus()
  if (options.serveAntigravity) return serveAntigravity(options)
  if (options.connectAntigravity) {
    const written = await connectAntigravity(options)
    console.log(`Antigravity shows ${written.models.length} models from your OpenCode providers (default: ${written.defaultModelId}).`)
    console.log("ATool's plugin serves them on this computer only, while Antigravity is open. Restart Antigravity to load them.")
    console.log("Go back to Google with: --remove-antigravity-config")
    return 0
  }
  if (options.directModels) return runDirectModelsCommand(options)
  if (options.visibleModels || options.select !== undefined) return runVisibilityCommand(options)
  if (options.removeHermes) return removeAgentConnector("hermes")
  if (options.removeOpenClaw) return removeAgentConnector("openclaw")
  if (options.removePi) return removeAgentConnector("pi")
  if (options.undelegateHermes) return removeAgentDelegation("hermes")
  if (options.undelegateOpenClaw) return removeAgentDelegation("openclaw")
  if (options.undelegatePi) return removeAgentDelegation("pi")
  if (options.removeDirectClaude) {
    const result = removeDirectClaudeSettings()
    console.log(
      result.changed
        ? `Removed ATool direct Claude Code settings env from ${result.file}${result.backup ? ` (backup ${result.backup})` : ""}`
        : `No ATool direct Claude Code settings env found in ${result.file}`,
    )
    return 0
  }
  if (options.removeCodex) {
    const result = removeCodexProfile()
    console.log(
      result.changed
        ? result.restored
          ? `Removed ATool Codex profile and restored the previous Codex profile and config: ${result.file}`
          : `Removed ATool Codex profile: ${result.file}`
        : `No ATool Codex profile found at ${result.file}`,
    )
    return 0
  }
  if (options.removeOpenCodeCodex) {
    const result = removeOpenCodeBridgeProvider(OPENCODE_BRIDGES.codex)
    console.log(
      result.changed
        ? `Removed ATool Codex provider from OpenCode config: ${result.file}${result.backup ? ` (backup ${result.backup})` : ""}`
        : `No ATool Codex provider found in OpenCode config: ${result.file}`,
    )
    return 0
  }
  if (options.chatGptStatus) {
    const status = chatGptStatus()
    if (status.planEnabled) console.log(`Using ChatGPT plan${status.email ? ` (${status.email})` : ""}`)
    else if (status.connected) console.log("Signed in, but permission to use the ChatGPT plan was not granted. Run --chatgpt-login.")
    else console.log("ChatGPT plan: not connected. Run --chatgpt-login.")
    console.log(`  Manage usage: ${CHATGPT_USAGE_URL}`)
    return 0
  }
  if (options.chatGptLogin) {
    const result = await signInWithChatGpt()
    if (!result.planEnabled) {
      console.log("Signed in, but permission to use your ChatGPT plan was not granted. Run --chatgpt-login again and allow it.")
      return 1
    }
    console.log(`You're using your ChatGPT plan${result.email ? ` (${result.email})` : ""}`)
    if (result.firstSignIn) console.log("  Requests to chatgpt/* models in ATool use your ChatGPT plan.")
    console.log(`  Manage usage: ${CHATGPT_USAGE_URL}`)
    return 0
  }
  if (options.chatGptLogout) {
    const result = await signOutOfChatGpt({ forget: options.chatGptForget })
    console.log(result.changed ? "ChatGPT plan disconnected from ATool." : "ChatGPT plan was not connected.")
    if (result.changed && !result.revoked) {
      console.log("  [!] OpenAI did not confirm the sign-out. Disconnect ATool in ChatGPT Settings to be sure.")
    }
    return 0
  }
  if (options.removeOpenCodeChatGpt) {
    const result = removeOpenCodeBridgeProvider(OPENCODE_BRIDGES.chatgpt)
    console.log(
      result.changed
        ? `Removed ATool ChatGPT provider from OpenCode config: ${result.file}${result.backup ? ` (backup ${result.backup})` : ""}`
        : `No ATool ChatGPT provider found in OpenCode config: ${result.file}`,
    )
    return 0
  }
  if (options.configureOpenCodeChatGpt) {
    const { token, port } = resolveTokenAndPort(options, false)
    const models = await discoverChatGptModels()
    writePrivateJson(gatewayStateFile(), { ...readGatewayState(), token, port, host: options.host })
    const result = writeOpenCodeBridgeProvider(OPENCODE_BRIDGES.chatgpt, { host: options.host, port, token })
    console.log(`OpenCode ChatGPT provider configured: ${result.file}${result.backup ? ` (backup ${result.backup})` : ""}`)
    console.log(`  Models: ${models.map((model) => `chatgpt/${model.id}`).join(", ")}`)
    console.log(`  Keep the gateway running: node opencode-gateway.mjs --provider chatgpt --port ${port}`)
    console.log("  Restore with: node opencode-gateway.mjs --remove-opencode-chatgpt")
    return 0
  }
  if (options.configureOpenCodeCodex) {
    const saved = readGatewayState()
    const port =
      options.port !== undefined
        ? Math.round(Number(options.port))
        : Number.isFinite(Number(saved.port)) && Number(saved.port) > 0
          ? Math.round(Number(saved.port))
          : DEFAULT_PORT
    const host =
      (typeof options.host === "string" && options.host.trim()) ||
      (typeof saved.host === "string" && saved.host.trim()) ||
      "127.0.0.1"
    const token =
      (typeof options.token === "string" && options.token.trim()) ||
      (typeof saved.token === "string" && saved.token.trim()) ||
      ""
    if (!token) {
      throw new Error(
        "No gateway token is saved yet. Start/configure the gateway once (for example `--provider all --configure-antigravity`) or pass --token.",
      )
    }
    const codexModels = await discoverCodexModels({ env: process.env, timeoutMs: 12_000 }).catch((error) => {
      throw new Error(
        `Codex models unavailable: ${error instanceof Error ? error.message : String(error)}. Install/sign in to Codex CLI (codex login).`,
      )
    })
    const result = writeOpenCodeBridgeProvider(OPENCODE_BRIDGES.codex, { host, port, token })
    console.log(`OpenCode Codex provider configured: ${result.file}${result.backup ? ` (backup ${result.backup})` : ""}`)
    console.log(`  Gateway: ${result.baseURL} (discovery /v1/codex-models)`)
    console.log(`  Models discovered: ${codexModels.map((model) => `codex/${model.id}`).join(", ")}`)
    console.log("  Keep the local gateway running with --provider all (or --provider codex).")
    console.log("  Select them in OpenCode as codex/gpt-6-luna, codex/gpt-5.6-luna, ... (restart/reload OpenCode).")
    console.log("  Restore with: node opencode-gateway.mjs --remove-opencode-codex")
    return 0
  }
  if (options.syncAntigravityCatalog) {
    if (!hasAgyBinary()) throw new Error("The Antigravity CLI (agy) is not installed.")
    const synced = await syncAntigravityCatalogIfNeeded({ force: true, quiet: true })
    if (synced.error) throw new Error(`Could not sync Antigravity models: ${synced.error}`)
    console.log(`Synced ${synced.models} Antigravity model(s) to ${antigravityCatalogPath()}${synced.tier ? ` (${synced.tier})` : ""}.`)
    return synced.models > 0 ? 0 : 1
  }
  if (options.configureHermes) {
    await configureAgentConnector("hermes", options)
    return 0
  }
  if (options.configureOpenClaw) {
    await configureAgentConnector("openclaw", options)
    return 0
  }
  if (options.configurePi) {
    await configureAgentConnector("pi", options)
    return 0
  }
  if (options.directHermes) {
    await configureDirectAgentConnector("hermes", options)
    return 0
  }
  if (options.directOpenClaw) {
    await configureDirectAgentConnector("openclaw", options)
    return 0
  }
  if (options.directPi) {
    await configureDirectAgentConnector("pi", options)
    return 0
  }
  if (options.hybridHermes) {
    await configureHybridAgentConnector("hermes", options)
    return 0
  }
  if (options.hybridOpenClaw) {
    await configureHybridAgentConnector("openclaw", options)
    return 0
  }
  if (options.hybridPi) {
    await configureHybridAgentConnector("pi", options)
    return 0
  }
  if (options.refreshHermes) return refreshAgentConnector("hermes", options)
  if (options.refreshOpenClaw) return refreshAgentConnector("openclaw", options)
  if (options.refreshPi) return refreshAgentConnector("pi", options)
  if (options.doctor) {
    const report = await buildDoctorReport()
    if (options.json) console.log(JSON.stringify(report, null, 2))
    else printDoctorReport(report)
    return 0
  }
  if (options.restartAntigravity) {
    runOutsideAntigravity(CLOSE_AND_REOPEN_APP)
    console.log("Antigravity is restarting.")
    return 0
  }
  if (options.reloadAntigravity) {
    runOutsideAntigravity(RELOAD_APP_MODELS)
    console.log("Antigravity is loading its models again. Its window stays open.")
    return 0
  }
  if (options.shortcuts || options.removeShortcuts) {
    const names = options.shortcuts ? createShortcuts(path.dirname(fileURLToPath(import.meta.url))) : removeShortcuts()
    console.log(`${options.shortcuts ? "Start menu shortcuts" : "Shortcuts removed"}: ${names.join(", ") || "none"}`)
    return 0
  }
  if (options.directCodex) {
    const { result, credentials } = await writeDirectCodexProfile(options)
    console.log(`Codex profile connected directly to ${credentials.label}: ${result.file}`)
    console.log(`  Remote endpoint: ${result.baseURL} (no localhost, no open port)`)
    console.log(`  Models: ${result.models.length}; default=${result.model}`)
    console.log("  Plain codex now uses ATool by default (/model lists these models); codex -p atool-opencode also works")
    console.log("  Undo with: node opencode-gateway.mjs --remove-codex (restores the previous Codex config)")
    return 0
  }
  if (options.configureCodex) {
    const saved = readGatewayState()
    const port =
      options.port !== undefined
        ? Math.round(Number(options.port))
        : Number.isFinite(Number(saved.port)) && Number(saved.port) > 0
          ? Math.round(Number(saved.port))
          : DEFAULT_PORT
    if (!Number.isFinite(port) || port <= 0) throw new Error("--configure-codex requires a valid gateway port")
    const host =
      (typeof options.host === "string" && options.host.trim()) ||
      (typeof saved.host === "string" && saved.host.trim()) ||
      "127.0.0.1"
    const token =
      (typeof options.token === "string" && options.token.trim()) ||
      (typeof saved.token === "string" && saved.token.trim()) ||
      ""
    if (!token) {
      throw new Error(
        "No gateway token is saved yet. Start/configure the gateway once (for example `--provider all --configure-antigravity`) or pass --token.",
      )
    }
    const discovery = await discoverOpenCodeCatalog({
      ...options,
      provider: ALL_PROVIDERS,
      maxModels: options.maxModels,
    })
    const result = writeCodexProfile({ host, port, token, catalog: discovery.catalog, options })
    console.log(`Codex profile configured: ${result.file}${result.backup ? ` (backup ${result.backup})` : ""}`)
    console.log(`  Gateway: ${result.baseURL} (OpenAI Responses API)`)
    console.log(`  Models exposed: ${result.models.length}; default=${result.model}`)
    if (!options.includeAntigravity) console.log("  Add --include-antigravity to include Antigravity models in Codex.")
    console.log("  Uses the local OpenCode gateway credential; requires_openai_auth=false (no Codex/OpenAI account needed).")
    console.log("  Launch: codex   (plain Codex uses the ATool provider; override with: codex -m <gateway-model-id>)")
    console.log(`  Keep the gateway running on ${gatewayBaseUrl(host, port)}.`)
    console.log("  Restore with: node opencode-gateway.mjs --remove-codex")
    return 0
  }
  if (options.gatewayClaude) {
    const saved = readGatewayState()
    const port =
      options.port !== undefined
        ? Math.round(Number(options.port))
        : Number.isFinite(Number(saved.port)) && Number(saved.port) > 0
          ? Math.round(Number(saved.port))
          : DEFAULT_PORT
    if (!Number.isFinite(port) || port <= 0) throw new Error("--gateway-claude requires a valid gateway port")
    const host =
      (typeof options.host === "string" && options.host.trim()) ||
      (typeof saved.host === "string" && saved.host.trim()) ||
      "127.0.0.1"
    const token =
      (typeof options.token === "string" && options.token.trim()) ||
      (typeof saved.token === "string" && saved.token.trim()) ||
      ""
    if (!token) {
      throw new Error(
        "No gateway token is saved yet. Start/configure the gateway once (for example `--provider all --configure-antigravity`) or pass --token.",
      )
    }
    const discovery = await discoverOpenCodeCatalog({
      ...options,
      provider: options.provider === CHATGPT_PROVIDER_ID ? CHATGPT_PROVIDER_ID : ALL_PROVIDERS,
      maxModels: options.maxModels,
    })
    const result = writeClaudeGatewaySettings({ host, port, token, catalog: discovery.catalog, options })
    console.log(`Claude Code gateway settings configured: ${result.baseURL}`)
    console.log(`  Settings updated: ${result.file}${result.backup ? ` (backup ${result.backup})` : ""}`)
    console.log(`  Models exposed: ${result.models.length}; default=${result.defaultModel}`)
    console.log(
      `  Aliases: sonnet=${result.sonnetModel}, haiku=${result.haikuModel}, opus=${result.opusModel}`,
    )
    console.log("  Gateway model discovery enabled (CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1).")
    console.log(`  Keep the gateway running on ${result.baseURL} (node opencode-gateway.mjs --provider ${options.provider === CHATGPT_PROVIDER_ID ? CHATGPT_PROVIDER_ID : ALL_PROVIDERS} --port ${port}).`)
    console.log("  Restart Claude Code / open a new terminal, then use /model to inspect available models.")
    console.log("  Restore Claude Code settings with: node opencode-gateway.mjs --remove-direct-claude")
    return 0
  }
  if (options.directClaude) {
    const providerId = directProviderId(options.provider)
    const credentials = await resolveProviderCredentials(providerId)
    const upstreamModels = await fetchUpstreamModels(credentials, options)
    const filtered = filterUpstreamModels(upstreamModels, options)
    if (filtered.length === 0) throw new Error(`OpenCode provider '${providerId}' returned no supported chat models.`)
    const result = writeDirectClaudeSettings({ credentials, models: filtered, options })
    console.log(`Claude Code direct Native Mode configured: ${credentials.label} (${providerId})`)
    console.log(`  Anthropic endpoint: ${result.anthropicUrl} (remote, no ATool localhost)`)
    console.log(`  Settings updated: ${result.file}${result.backup ? ` (backup ${result.backup})` : ""}`)
    console.log(
      `  Models: default=${result.defaultModel}, haiku=${result.haikuModel}, sonnet=${result.sonnetModel}, opus=${result.opusModel}`,
    )
    for (const conflict of result.conflicts) {
      console.log(`  [!] Existing settings.env ${conflict} differs and may take precedence; review ${result.file}.`)
    }
    console.log("  No local server was started and no port was opened.")
    console.log("  Restart Claude Code (new terminal) to use it; Claude Code now uses OpenCode instead of its native login.")
    console.log("  Restore native Claude Code login with: node opencode-gateway.mjs --remove-direct-claude")
    return 0
  }
  if (options.directAntigravity) {
    const providerId = directProviderId(options.provider)
    const credentials = await resolveProviderCredentials(providerId)
    const scoped = { ...options, provider: providerId, modelsFilter: [] }
    const available = filterUpstreamModels(await fetchUpstreamModels(credentials, scoped), scoped)
    if (available.length === 0) throw new Error(`OpenCode provider '${providerId}' returned no supported chat models.`)
    const chosen = chooseDirectModels(providerId, available, options)
    if (chosen.models.length > MAX_ANTIGRAVITY_MODELS) {
      console.log(`[!] Antigravity accepts ${MAX_ANTIGRAVITY_MODELS} models, so ${chosen.models.length - MAX_ANTIGRAVITY_MODELS} are hidden. Choose which ones with --models LIST.`)
    }
    if (options.launchAgy) {
      const env = directAgyEnv({ credentials, models: chosen.models })
      if (options.newWindow) {
        await openAgyWindow(env)
        console.log(`Opened agy with ${credentials.label} models. Antigravity's saved config is unchanged.`)
        return 0
      }
      return runAgy(env, options.agyArgs)
    }
    const result = writeDirectAntigravityConfig({ credentials, ...chosen, options })
    console.log(`Antigravity direct Native Mode configured: ${credentials.label} (${providerId})`)
    console.log(`  Remote OpenAI endpoint: ${result.directUrl} (no ATool localhost)`)
    console.log(`  Antigravity config updated: ${result.file}${result.backup ? ` (backup ${result.backup})` : ""}`)
    console.log(`  Models exposed: ${result.models.length} (default: ${result.defaultModelId})`)
    for (const model of result.models.slice(0, 8)) console.log(`    - ${model.modelId}  ${model.displayName}`)
    if (result.models.length > 8) console.log(`    ... +${result.models.length - 8} more`)
    console.log(`  Header env: ${DIRECT_HEADER_ENV}=${result.headersJson}`)
    console.log(`  Env persistence: ${result.envResult.message}`)
    if (!result.envResult.ok) {
      console.log(
        `  [!] Set ${DIRECT_HEADER_ENV} manually before starting Antigravity, or direct requests fail with MissingSessionID.`,
      )
    }
    console.log("  No local server was started and no port was opened.")
    console.log("  Fully quit and restart Antigravity CLI/App, then pick an OpenCode model.")
    console.log("  While configured, Antigravity uses this remote endpoint instead of Google sign-in.")
    console.log("  Restore normal sign-in with: node opencode-gateway.mjs --remove-antigravity-config")
    return 0
  }
  if (options.removeConfig) {
    const result = removeAntigravityConfig()
    console.log(
      result.changed
        ? `Removed ATool gateway/models keys from ${result.file}`
        : `No ATool gateway/models keys found in ${result.file}`,
    )
    return 0
  }

  if (options.enableProviders.length > 0 && options.disableProviders.length > 0) {
    throw new Error("Use --enable-provider or --disable-provider, not both in one command.")
  }
  const isToggleCommand = options.enableProviders.length > 0 || options.disableProviders.length > 0
  if (options.providersStatus || isToggleCommand) {
    const statusOptions = {
      ...options,
      provider: ALL_PROVIDERS,
      providersFilter: [],
      excludeProviders: [],
      modelsFilter: [],
      maxModels: Infinity,
      ignoreDisabledProviders: true,
      listModels: false,
      configureAntigravity: false,
      configureOnly: false,
      launchAgy: false,
      removeConfig: false,
      providersStatus: false,
      enableProviders: [],
      disableProviders: [],
    }
    const discovery = await discoverOpenCodeCatalog(statusOptions)
    const disabled = readDisabledProviders()
    const knownProviderIds = uniqueStrings([
      ...discovery.summaries.map((summary) => summary.id),
      ...discovery.skipped.map((skip) => skip.id),
    ])
    if (options.providersStatus) {
      const summaryIds = new Set(discovery.summaries.map((summary) => summary.id))
      console.log("Configured providers:")
      for (const summary of discovery.summaries) {
        const label = disabled.has(summary.id) ? "disabled" : "enabled"
        console.log(
          `  [${label}] ${summary.name} (${summary.id}): ${summary.compatible} compatible model(s)${
            summary.protocol ? `, ${summary.protocol}` : ""
          }`,
        )
      }
      for (const skip of discovery.skipped) {
        if (summaryIds.has(skip.id)) continue
        console.log(`  [skipped] ${skip.id}: ${skip.reason}`)
      }
      console.log("")
      console.log("Toggle with --enable-provider <id> / --disable-provider <id> (applies to --provider all).")
      return 0
    }
    const requestedIds = [...options.enableProviders, ...options.disableProviders]
    const unknownIds = requestedIds.filter((id) => !knownProviderIds.includes(id))
    if (unknownIds.length > 0) {
      throw new Error(
        `unknown provider(s): ${uniqueStrings(unknownIds).join(", ")} (configured: ${knownProviderIds.join(", ") || "none"})`,
      )
    }
    const nextDisabled = new Set(disabled)
    for (const id of options.enableProviders) nextDisabled.delete(id)
    for (const id of options.disableProviders) nextDisabled.add(id)
    writeDisabledProviders(nextDisabled)
    console.log(
      nextDisabled.size > 0
        ? `Disabled providers: ${[...nextDisabled].sort().join(", ")}`
        : "All configured providers are enabled.",
    )
    const saved = readGatewayState()
    let existingConfig
    try {
      existingConfig = readAntigravityConfig()
    } catch {
      existingConfig = undefined
    }
    const configIsOurs = isOwnAntigravityConfig(existingConfig, saved)
    if (!configIsOurs) {
      console.log(
        "Antigravity gateway config is not active; changes apply next time you run --configure-antigravity (with --provider all).",
      )
    } else {
      const effectiveOptions = {
        ...options,
        provider: ALL_PROVIDERS,
        providersFilter: [],
        excludeProviders: [],
        modelsFilter: [],
        maxModels:
          Number.isFinite(Number(saved.maxModels)) && Number(saved.maxModels) > 0
            ? Math.round(Number(saved.maxModels))
            : options.maxModels,
        host: typeof saved.host === "string" && saved.host.trim() ? saved.host.trim() : "127.0.0.1",
        ignoreDisabledProviders: false,
        listModels: false,
        configureAntigravity: true,
        configureOnly: true,
        launchAgy: false,
        removeConfig: false,
        providersStatus: false,
        enableProviders: [],
        disableProviders: [],
      }
      try {
        const refreshed = await discoverOpenCodeCatalog(effectiveOptions)
        const written = writeAntigravityConfig({
          port: Math.round(Number(saved.port)),
          token: saved.token,
          catalog: refreshed.catalog,
          options: effectiveOptions,
        })
        console.log(
          `Antigravity config updated: ${written.file}${written.backup ? ` (backup ${written.backup})` : ""}`,
        )
        console.log(`Models exposed: ${written.models.length} (default: ${written.defaultModelId})`)
      } catch (error) {
        console.log(
          `[!] Could not refresh Antigravity config: ${
            error instanceof Error ? error.message : String(error)
          }. Enable at least one provider and rerun --configure-antigravity.`,
        )
      }
    }
    console.log("Restart the running gateway process (if any) and Antigravity to refresh the model picker.")
    return 0
  }

  if (options.launchClaude) return launchClaude(options)
  if (options.launchCodex) return launchCodex(options)

  const ephemeral = options.launchAgy || options.listModels
  const { token, port } = resolveTokenAndPort(options, ephemeral)
  const legacyProvider = options.provider !== ALL_PROVIDERS && Boolean(PROVIDER_DEFAULTS[options.provider])
  let credentials
  let catalog
  let totalMatches
  let summaries = []
  let skipped = []

  if (legacyProvider) {
    credentials = await resolveProviderCredentials(options.provider)
    debug("credentials", { provider: credentials.provider, source: credentials.source, baseURL: credentials.baseURL })
    const upstreamModels = await fetchUpstreamModels(credentials, options)
    const filtered = filterUpstreamModels(upstreamModels, options)
    if (filtered.length === 0) {
      throw new Error(
        `OpenCode provider '${options.provider}' returned no supported chat models (check --models or sign in/subscription).`,
      )
    }
    const exposedCount = Math.min(filtered.length, options.maxModels)
    totalMatches = filtered.length
    catalog = filtered.slice(0, exposedCount).map((model) => {
      const antigravity = mapAntigravityModel(options.provider, model)
      return {
        id: antigravity.modelId,
        upstreamId: String(model.id),
        protocol: "openai-chat",
        providerId: options.provider,
        providerLabel: credentials.label,
        baseURL: credentials.baseURL,
        apiKey: credentials.token,
        authType: "bearer",
        headers: credentials.headers || {},
        body: {},
        compatibility: {},
        limit: isObject(model.limit) ? model.limit : {},
        antigravity,
      }
    })
    summaries = [
      {
        id: options.provider,
        name: credentials.label,
        protocol: "openai-chat",
        compatible: filtered.length,
        selected: exposedCount,
        total: filtered.length,
        baseURL: credentials.baseURL,
        source: credentials.source,
      },
    ]
  } else {
    const discovery = await discoverOpenCodeCatalog(options)
    catalog = discovery.catalog
    totalMatches = discovery.totalMatches
    summaries = discovery.summaries
    skipped = discovery.skipped
    debug(
      "discovered providers",
      summaries.map((summary) => ({
        id: summary.id,
        protocol: summary.protocol,
        selected: summary.selected,
        compatible: summary.compatible,
      })),
    )
    debug("skipped providers", skipped)
  }

  const describeProviders = () =>
    summaries
      .map(
        (summary) =>
          `${summary.name} (${summary.id}, ${summary.selected}/${summary.compatible} models${
            summary.protocol ? `, ${summary.protocol}` : ""
          }${summary.source ? `, ${summary.source}` : ""})`,
      )
      .join("; ")
  const printSkipped = () => {
    for (const skip of skipped) console.log(`Skipped ${skip.id}: ${skip.reason}`)
  }
  // Antigravity accepts 32 gateway models; always include the one being launched.
  const modelFlag = options.agyArgs.findIndex((arg) => arg === "--model" || arg.startsWith("--model="))
  const launchModel = modelFlag < 0 ? "" : options.agyArgs[modelFlag].slice("--model=".length) || options.agyArgs[modelFlag + 1]
  const launchIds = options.launchAgy ? visibleCatalog("antigravity", catalog, options).map((entry) => entry.id) : []
  const catalogModelIds = uniqueStrings([
    ...catalog.map((entry) => entry.id).filter((id) => id === launchModel),
    ...(options.launchAgy ? launchIds : catalog.map((entry) => entry.id)),
  ]).slice(0, MAX_ANTIGRAVITY_MODELS)
  if (options.launchAgy) warnAntigravityLimit(launchIds.length)

  if (options.listModels) {
    if (legacyProvider) {
      console.log(`Provider: ${credentials.label} (${credentials.provider}) -> ${credentials.baseURL}`)
      for (const entry of catalog) console.log(`${entry.id}\t${entry.antigravity.displayName}`)
      if (totalMatches > catalog.length) console.log(`... +${totalMatches - catalog.length} more upstream models`)
      return 0
    }
    console.log(`Providers: ${describeProviders() || "none"}`)
    for (const entry of catalog) console.log(`${entry.id}\t${entry.antigravity.displayName}`)
    if (totalMatches > catalog.length) {
      console.log(
        `... +${totalMatches - catalog.length} more compatible models (raise --max-models to include them)`,
      )
    }
    printSkipped()
    return 0
  }

  if (options.configureOnly && port === 0) {
    throw new Error("--configure-only requires a fixed port (cannot use --port 0)")
  }

  let server
  let resolvedPort = port
  if (!options.configureOnly) {
    server = createGatewayServer({ token, options, catalog })
    resolvedPort = await listen(server, port, options.host)
  }
  const baseUrl = gatewayBaseUrl(options.host, resolvedPort)

  let written
  if (options.configureAntigravity) {
    try {
      written = writeAntigravityConfig({ port: resolvedPort, token, catalog, options })
    } catch (error) {
      await closeServer(server)
      throw error
    }
  }

  if (!ephemeral) {
    const savedState = readGatewayState()
    const nextState = {
      ...savedState,
      provider: options.provider,
      providers: uniqueStrings(catalog.map((entry) => entry.providerId)),
      host: options.host,
      port: resolvedPort,
      maxModels: options.maxModels,
      token,
      updatedAt: new Date().toISOString(),
    }
    writePrivateJson(gatewayStateFile(), nextState)
  }

  if (options.configureAntigravity) {
    console.log(
      options.configureOnly
        ? `Antigravity gateway config written for ${baseUrl}`
        : `OpenCode gateway listening on ${baseUrl}`,
    )
    if (legacyProvider) console.log(`Provider: ${credentials.label} (${credentials.provider}) using ${credentials.source}`)
    else console.log(`Providers: ${describeProviders() || "none"}`)
    console.log(
      `Antigravity config updated: ${written.file}${written.backup ? ` (backup ${written.backup})` : ""}`,
    )
    console.log(`Models exposed: ${written.models.length} (default: ${written.defaultModelId})`)
    for (const model of written.models.slice(0, 8)) console.log(`  - ${model.modelId}  ${model.displayName}`)
    if (written.models.length > 8) console.log(`  ... +${written.models.length - 8} more`)
    if (!legacyProvider) printSkipped()
    console.log("")
    if (options.configureOnly) {
      console.log("Start the gateway with: node opencode-gateway.mjs")
      console.log("It will reuse the saved port and token.")
    } else {
      console.log("Keep this process running, then fully quit and restart Antigravity CLI/App, and pick an OpenCode model.")
    }
    console.log("While configured, Antigravity runs in gateway mode instead of Google sign-in.")
    console.log("Run 'node opencode-gateway.mjs --remove-antigravity-config' to restore normal sign-in.")
    if (options.configureOnly) return 0
  } else if (!options.launchAgy) {
    console.log(`OpenCode gateway listening on ${baseUrl}`)
    if (legacyProvider) console.log(`Provider: ${credentials.label} (${credentials.provider}) using ${credentials.source}`)
    else console.log(`Providers: ${describeProviders() || "none"}`)
    const quietStart = process.env.ATOOL_OPENCODE_GATEWAY_QUIET_START === "1"
    if (!quietStart) console.log(`Bearer token: ${token}`)
    console.log(`Models: ${catalog.length}`)
    if (!legacyProvider) printSkipped()
    if (!quietStart) {
      console.log("")
      console.log("Antigravity CLI example (PowerShell):")
      console.log(`  $env:AGY_LLM_GATEWAY_URL = "${baseUrl}"`)
      console.log(`  $env:AGY_LLM_GATEWAY_API_KEY = "${token}"`)
      console.log('  $env:AGY_LLM_GATEWAY_WIRE_PROTOCOL = "openai"')
      console.log(`  $env:AGY_LLM_GATEWAY_MODELS = "${catalogModelIds.join(",")}"`)
      console.log("  agy")
      console.log("")
      console.log("Or run: node opencode-gateway.mjs --configure-antigravity")
    }
  }

  if (options.launchAgy) {
    const env = { ...process.env }
    env.AGY_LLM_GATEWAY_URL = baseUrl
    env.AGY_LLM_GATEWAY_API_KEY = token
    env.AGY_LLM_GATEWAY_WIRE_PROTOCOL = "openai"
    env.AGY_LLM_GATEWAY_MODELS = catalogModelIds.join(",")
    console.log(`Launching agy through ATool OpenCode gateway on ${baseUrl}`)
    if (legacyProvider) console.log(`Provider: ${credentials.label} (${catalog.length} models)`)
    else {
      console.log(`Providers: ${describeProviders() || "none"}`)
      printSkipped()
    }
    console.log("Gateway mode applies to this agy process only; saved Antigravity config is unchanged.")
    const code = await runAgy(env, options.agyArgs)
    await closeServer(server)
    return code
  }

  if (!options.configureOnly) {
    const shutdown = () => {
      void closeServer(server).then(() => process.exit(0))
    }
    process.on("SIGINT", shutdown)
    process.on("SIGTERM", shutdown)
    return new Promise(() => {})
  }
  return 0
}

main()
  .then((code) => {
    if (typeof code === "number") process.exitCode = code
  })
  .catch((error) => {
    process.stderr.write(`opencode-gateway: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
