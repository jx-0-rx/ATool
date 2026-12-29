// Command-line help text and argument parsing for opencode-gateway.mjs.

import { resolveAntigravityAcpMode } from "../antigravity-harness.mjs"
import { ALL_PROVIDERS, DEFAULT_PROVIDER } from "./constants.mjs"
import { splitList } from "./util.mjs"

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
    "  --antigravity-model-only      Serve antigravity/* through Cloud Code as model-only",
    "                         (the calling app keeps its system prompt, tools and permissions)",
    "  --opencode-acp         Serve OpenCode session models through official `opencode acp`",
    "                         (delegated harness; no ATool plugin RPC needed)",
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
    "  --conformance          Print the inbound/upstream protocol conformance matrix (add --json)",
    "  --json                 JSON output for --doctor/--conformance/--direct-models",
    "  --help, -h             Show this help",
    "",
    "Provider toggles are saved in gateway state and applied to --provider all; an explicit",
    "single --provider ID bypasses them. Toggling rewrites Antigravity config when active and",
    "hot-reloads the running gateway catalog; restart Antigravity to refresh its picker.",
    "",
    "Direct Native Mode (no ATool localhost, plugin, skill or MCP needed for model access):",
    "  --direct-antigravity   Point Antigravity gateway mode at a compatible OpenCode provider's",
    "                         remote OpenAI endpoint direct (any provider with a static endpoint/key;",
    "                         default opencode-go; add --models LIST to choose up to 32; saved per provider,",
    "                         'all' resets; --launch-agy uses it only in a new agy session, no config change)",
    "  --direct-models        List direct-capable providers, protocols, endpoints and models (add --json)",
    "  --launch-claude [-- claude args]  Open Claude Code with Antigravity, OpenCode and Codex models",
    "                         through a private socket: no localhost, no open port, no settings change",
    "  --launch-codex [-- codex args]  Open Codex with Antigravity and every OpenCode provider. Codex needs an",
    "                         HTTP address, so this session uses a random local port with a random key.",
    "                         Add --provider opencode-go or opencode to connect without any port.",
    "                         Plain codex keeps its own settings",
    "  --reload-antigravity   Load a new model setup in the open Antigravity app, without closing it (Windows)",
    "  --restart-antigravity  Close and reopen the Antigravity app so it loads a new setup (Windows)",
    "  --direct-codex         Write Codex profile ~/.codex/atool-opencode.config.toml for a provider with a",
    "                         verified Responses endpoint (OpenCode Go/Console, OpenAI; codex -p atool-opencode)",
    "  --shortcuts            Add 'Claude Code + ATool' and 'Codex + ATool' to the Windows Start menu",
    "  --remove-shortcuts     Remove them",
    "  --direct-claude        Configure Claude Code env for any Anthropic Messages-compatible OpenCode provider",
    "  --gateway-claude       Configure Claude Code to use the local all-provider gateway (+ modelPicker)",
    "  --direct-model ID      Default model for --direct-claude/--gateway-claude",
    "  --remove-direct-claude Remove ATool's Claude Code direct/gateway settings env and modelPicker",
    "  --configure-codex      Write Codex profile ~/.codex/atool-opencode.config.toml for this gateway",
    "  --codex-model ID       Default model for --configure-codex (default: a model that can use Codex's tools)",
    "  --remove-codex         Remove ATool's Codex profile and restore any previous profile",
    "  --restore-codex-base   Undo the old v0.6.5 base config.toml patch; plain codex keeps its own models",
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
    "  --direct-hermes        Hermes uses any OpenAI-compatible OpenCode provider directly over HTTPS",
    "  --direct-openclaw      OpenClaw uses any OpenAI-compatible OpenCode provider directly over HTTPS",
    "  --direct-pi            Pi uses any OpenAI-compatible OpenCode provider directly over HTTPS",
    "                         Direct mode takes --provider ID (default opencode-go) and --models LIST",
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
    "  --mcp-roots DIRS       Allowed root folders for delegation MCP workdir (OS path separator)",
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
    "  Anthropic Messages, Google Gemini and OpenAI Responses upstreams are translated;",
    "  the gateway accepts OpenAI Chat, Anthropic Messages, OpenAI Responses and native",
    "  Gemini generateContent/streamGenerateContent requests. See --conformance.",
    "  Local providers also resolve from opencode.jsonc, a metadata-only catalog snapshot",
    "  and provider environment keys when the OpenCode service is not running.",
    "  Native Codex/ChatGPT models (codex/gpt-6-luna, codex/gpt-5.6-luna, ...) are",
    "  discovered and run through `codex app-server` (strict model-only via",
    "  isolatedDynamicTools, preserving the calling harness's prompt and tools; older",
    "  Codex builds without it fail cleanly instead of running Codex's own tools)",
    "  using the local Codex login (--provider codex or --provider all);",
    "  --configure-opencode-codex adds an OpenCode 'codex' provider via /v1/codex-models.",
    "  Antigravity models (--provider antigravity or --include-antigravity) run via",
    "  official `agy acp` (ACP) for Claude Code and Codex (never listed inside agy),",
    "  or as model-only via Cloud Code with --antigravity-model-only (host keeps tools).",
    "  Claude Agent models, signed providers and free OpenCode Console-tier models",
    "  are bridged through OpenCode's local session API + ATool plugin context hook",
    "  (host prompt/tools preserved), or through official `opencode acp` with",
    "  --opencode-acp (delegated harness, no plugin RPC). Only Antigravity itself",
    "  (self-reference) is skipped.",
    "",
    "Environment:",
    "  ATOOL_OPENCODE_GATEWAY_API_KEY / OPENCODE_GO_API_KEY / OPENCODE_API_KEY",
    "  ATOOL_OPENCODE_GATEWAY_BASE_URL / ATOOL_OPENCODE_GATEWAY_ORG_ID",
    "  ATOOL_OPENCODE_GATEWAY_PROVIDER=opencode-go|opencode|all|<provider-id>",
    "  ATOOL_OPENCODE_GATEWAY_PROVIDERS=id1,id2 / ATOOL_OPENCODE_GATEWAY_EXCLUDE_PROVIDERS=id1",
    "  ATOOL_OPENCODE_GATEWAY_MODELS=id1,provider/* (allowlist/filter)",
    "  ATOOL_OPENCODE_GATEWAY_DEFAULT_MODEL=opencode-go/<id> (config mode)",
    "  ATOOL_OPENCODE_GATEWAY_STATE / ATOOL_ANTIGRAVITY_CONFIG (path overrides)",
    "  ATOOL_OPENCODE_CONFIG (opencode.json path for local providers and --configure/remove-opencode-codex)",
    "  ATOOL_OPENCODE_GATEWAY_CATALOG (catalog snapshot file written after service discovery)",
    "  ATOOL_ANTIGRAVITY_MODEL_ONLY=1 (same as --antigravity-model-only)",
    "  ATOOL_OPENCODE_ACP=1 (same as --opencode-acp)",
    "  ANTIGRAVITY_DIRECT_ENDPOINT / ANTIGRAVITY_ACCESS_TOKEN (Direct testing overrides)",
    "  ATOOL_CODEX_BIN / CODEX_CLI_PATH (Codex CLI override)",
    "  ATOOL_CODEX_GATEWAY_TIMEOUT_SEC=10..600 (default 180)",
    "  ATOOL_CODEX_GATEWAY_REASONING_EFFORT=low|medium|high|... (optional)",
    "  ATOOL_MCP_ROOTS=dir1<pathsep>dir2 (allowed folders for MCP delegation; or --mcp-roots)",
    "  ATOOL_OPENCODE_GATEWAY_DEBUG=1 logs request metadata (no prompts/tokens).",
    "",
    "Gateway mode replaces Google sign-in in Antigravity while configured: keep this",
    "process running and remove the config with --remove-antigravity-config to go back.",
    "Use --launch-agy for a one-off CLI session without touching Antigravity's config.",
  ].join("\n")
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
    conformance: false,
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
    restoreCodexBase: false,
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
    mcpRoots: process.env.ATOOL_MCP_ROOTS?.trim() || "",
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
    antigravityModelOnly: process.env.ATOOL_ANTIGRAVITY_MODEL_ONLY === "1",
    openCodeAcp: process.env.ATOOL_OPENCODE_ACP === "1",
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
    if (arg === "--restore-codex-base") {
      options.restoreCodexBase = true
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
    if (arg === "--mcp-roots") {
      const value = String(argv[index + 1] ?? "").trim()
      if (!value) throw new Error("--mcp-roots requires a non-empty folder list")
      options.mcpRoots = value
      index += 2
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
    if (arg === "--antigravity-model-only") {
      options.antigravityModelOnly = true
      index += 1
      continue
    }
    if (arg === "--opencode-acp") {
      options.openCodeAcp = true
      index += 1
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
    if (arg === "--conformance") {
      options.conformance = true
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

export { usage, parseArgs }
