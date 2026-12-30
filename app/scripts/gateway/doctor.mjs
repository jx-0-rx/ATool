// Native Mode diagnostics (`--doctor` / `--doctor --json`).

import fs from "node:fs"
import path from "node:path"
import { directTokenMatches, isOurGatewayUrl, readAntigravityConfig } from "./antigravity.mjs"
import { codexProfileFile } from "./codex-config.mjs"
import { DIRECT_HEADER_ENV, DIRECT_SESSION_HEADER, SERVICE_NAME } from "./constants.mjs"
import { createHarnessInfo, harnessForProtocol } from "./descriptors.mjs"
import { localCatalogReport } from "./local-providers.mjs"
import { claudeSettingsFile, effectiveUserEnv, readJsonFileSafe } from "./persisted-env.mjs"
import { openCodeServiceGet, readOpenCodeService } from "./providers.mjs"
import { antigravityConfigFile, homeDir, readGatewayState } from "./state.mjs"
import { hasHeader, isObject, parseHeadersEnv, uniqueStrings } from "./util.mjs"
import { ATOOL_VERSION } from "./version.mjs"

export function parseClaudeCustomHeaders(value) {
  const headers = {}
  for (const line of String(value || "").split(/\r?\n/)) {
    const index = line.indexOf(":")
    if (index <= 0) continue
    headers[line.slice(0, index).trim()] = line.slice(index + 1).trim()
  }
  return headers
}

export function openCodeAntigravityTransport() {
  const configDir = process.env.OPENCODE_CONFIG_DIR?.trim()
    ? path.resolve(process.env.OPENCODE_CONFIG_DIR.trim())
    : process.env.ATOOL_CONFIG_DIR?.trim()
      ? path.resolve(process.env.ATOOL_CONFIG_DIR.trim())
      : path.join(homeDir(), ".config", "opencode")
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(configDir, "antigravity-transport.json"), "utf8"))
    return String(parsed?.transport || "").trim().toLowerCase() === "direct" ? "direct" : "acp"
  } catch {
    return "acp"
  }
}

export async function buildDoctorReport() {
  const savedState = readGatewayState()
  const report = {
    tool: SERVICE_NAME,
    version: ATOOL_VERSION,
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
        directTokenMatches(gateway.apiKey, savedState)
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
  const antigravityOpenCodeTransport = openCodeAntigravityTransport()
  const antigravityModelOnly = process.env.ATOOL_ANTIGRAVITY_MODEL_ONLY === "1"
  const hostGatewayHarness = harnessForProtocol("openai-chat")
  const hostBridgeHarness = harnessForProtocol("opencode-session")
  const hostDirectHarness = createHarnessInfo({
    owner: "host",
    mode: "direct-native",
    promptPreserved: true,
    toolsPreserved: true,
    permissions: "host",
  })
  const antigravityAcpHarness = harnessForProtocol("antigravity-acp")
  const antigravityDirectHarness = harnessForProtocol("antigravity-direct")
  const opencodeAcpHarness = harnessForProtocol("opencode-acp")
  report.localCatalog = localCatalogReport(process.env)
  const connectorKeys = { hermes: "hermesProvider", openclaw: "openclawProvider", pi: "piProvider" }
  report.agentConnectors = Object.fromEntries(
    Object.entries(connectorKeys).map(([app, key]) => {
      const info = savedState[key]
      if (!info || typeof info !== "object") return [app, { configured: false }]
      const harnesses = isObject(info.harnesses) ? info.harnesses : {}
      const harnessEntries = Object.entries(harnesses).filter(([, value]) => isObject(value))
      const harnessOwners = uniqueStrings(harnessEntries.map(([, value]) => value.owner).filter(Boolean))
      const delegatedModels = harnessEntries
        .filter(([, value]) => value.owner !== "host" || value.toolsPreserved === false)
        .map(([modelId]) => modelId)
      return [
        app,
        {
          configured: true,
          mode: info.hybrid ? "hybrid" : info.direct ? "direct" : "gateway",
          provider: typeof info.provider === "string" ? info.provider : "",
          model: typeof info.model === "string" ? info.model : "",
          models: Array.isArray(info.models) ? info.models.length : 0,
          gatewayModels: Array.isArray(info.gateway?.models) ? info.gateway.models.length : 0,
          delegated: Boolean(info.delegated),
          apiKeyEnv: typeof info.apiKeyEnv === "string" ? info.apiKeyEnv : "",
          file: typeof info.file === "string" ? info.file : "",
          harnessOwners,
          delegatedModels,
          harnesses,
        },
      ]
    }),
  )
  report.harness = {
    "opencode-http-and-api-providers": hostGatewayHarness,
    "claude-agent-bridge": hostBridgeHarness,
    "codex-app-server-bridge": harnessForProtocol("codex-app-server"),
    "chatgpt-responses": harnessForProtocol("chatgpt-responses"),
    "antigravity-acp": antigravityAcpHarness,
    "antigravity-model-only": antigravityDirectHarness,
    "opencode-acp-and-delegation": opencodeAcpHarness,
  }
  report.directions = {
    "Antigravity models in OpenCode": {
      direct: antigravityModelsInOpenCode,
      status: antigravityModelsInOpenCode ? "direct" : "missing",
      mechanism:
        antigravityOpenCodeTransport === "direct"
          ? "OpenCode Direct transport (in-process Cloud Code; OpenCode keeps its system prompt, tools and loop)"
          : "OpenCode provider aisdk:antigravity-local via agy acp (Antigravity's own agent loop and tools; /atool-mode or Tab switches to Direct)",
      harness: antigravityOpenCodeTransport === "direct" ? hostDirectHarness : antigravityAcpHarness,
    },
    "OpenCode models in Antigravity": {
      direct: openCodeInAntigravity === "direct",
      status: openCodeInAntigravity,
      mechanism:
        openCodeInAntigravity === "direct"
          ? "Antigravity native gateway config -> https://opencode.ai remote OpenAI endpoint"
          : openCodeInAntigravity === "local-gateway"
            ? "Every OpenCode provider, served by ATool's plugin on this computer while Antigravity is open (add --antigravity-model-only so antigravity/* uses Cloud Code as model-only)"
            : "Run --connect-antigravity (every OpenCode provider) or --direct-antigravity (OpenCode Go or Console, no local server)",
      harness: openCodeInAntigravity === "direct" ? hostDirectHarness : hostGatewayHarness,
    },
    "OpenCode models in Claude Code": {
      direct: openCodeInClaudeCode === "direct",
      status: openCodeInClaudeCode,
      mechanism:
        openCodeInClaudeCode === "direct"
          ? "Claude Code ~/.claude/settings.json env -> https://opencode.ai remote Anthropic endpoint"
          : "Run --direct-claude (writes ~/.claude/settings.json env)",
      harness: openCodeInClaudeCode === "direct" ? hostDirectHarness : hostGatewayHarness,
    },
    "OpenCode models in Codex": {
      direct: false,
      status: report.codex.mode === "local-gateway" ? "local-gateway" : report.codex.configured ? "custom-gateway" : "not-configured",
      mechanism:
        "Run --launch-codex (every OpenCode provider in one session) or --direct-codex (profile atool-opencode, OpenCode Go or Console, no local server; undo with --remove-codex)",
      harness: hostGatewayHarness,
    },
    "Antigravity models in Claude Code": {
      direct: false,
      status: "per-session",
      mechanism: antigravityModelOnly
        ? "Run --launch-claude with --antigravity-model-only: Antigravity models run model-only in Cloud Code; Claude Code keeps its prompt, tools and permissions"
        : "Run --launch-claude: Antigravity models run in the official agy acp with Antigravity's own tools (add --antigravity-model-only to keep Claude Code's tools)",
      harness: antigravityModelOnly ? antigravityDirectHarness : antigravityAcpHarness,
    },
    "Claude Code models in Antigravity": {
      direct: false,
      status: report.antigravity.mode === "local-gateway" ? "local-gateway" : "not-configured",
      mechanism:
        "Run --connect-antigravity: claude-agent/* models run through OpenCode with your own Claude Code sign-in while Antigravity keeps its own prompt and tools",
      harness: hostBridgeHarness,
    },
  }
  report.limitations = {
    antigravityModelPicker: "Antigravity accepts one model source at a time and up to 32 models. --connect-antigravity lists Google and OpenCode models together by running the Google ones in Antigravity CLI.",
    localServer: "Antigravity and Codex only accept HTTP addresses, so using every OpenCode provider in them needs a server on this computer while they are open.",
  }
  return report
}

export function printDoctorReport(report) {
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
    if (info.harness) {
      console.log(
        `       harness=${info.harness.owner} mode=${info.harness.mode} promptPreserved=${info.harness.promptPreserved ? "yes" : "no"} toolsPreserved=${info.harness.toolsPreserved ? "yes" : "no"}`,
      )
    }
  }
  if (report.harness && Object.keys(report.harness).length > 0) {
    console.log("")
    console.log("Harness ownership by connection type:")
    for (const [name, info] of Object.entries(report.harness)) {
      console.log(
        `  ${name}: owner=${info.owner} mode=${info.mode} promptPreserved=${info.promptPreserved ? "yes" : "no"} toolsPreserved=${info.toolsPreserved ? "yes" : "no"}`,
      )
    }
  }
  if (report.agentConnectors) {
    console.log("")
    console.log("Agent connectors:")
    for (const [app, info] of Object.entries(report.agentConnectors)) {
      if (!info.configured) {
        console.log(`  ${app}: not configured`)
        continue
      }
      console.log(
        `  ${app}: mode=${info.mode} provider=${info.provider || "default"} model=${info.model} models=${info.models}${
          info.mode === "hybrid" ? ` gatewayModels=${info.gatewayModels}` : ""
        } delegated=${info.delegated ? "yes" : "no"}${info.apiKeyEnv ? ` apiKeyEnv=${info.apiKeyEnv}` : ""}${
          info.harnessOwners?.length ? ` harnessOwners=${info.harnessOwners.join(",")}` : ""
        }${info.delegatedModels?.length ? ` delegatedModels=${info.delegatedModels.join(",")}` : ""} file=${info.file}`,
      )
    }
  }
  if (report.localCatalog) {
    const local = report.localCatalog
    console.log("")
    console.log("Local catalog:")
    console.log(
      `  source=${local.source} config=${local.configFile} ${
        local.configExists
          ? `(${local.configProviders} providers, ${local.configModels} models${local.configError ? `, error=${local.configError}` : ""})`
          : "(missing)"
      }`,
    )
    const ageSeconds = Number.isFinite(Number(local.snapshotAgeMs)) ? Math.round(Number(local.snapshotAgeMs) / 1000) : null
    console.log(
      `  snapshot=${local.snapshotFile} valid=${local.snapshotValid ? "yes" : "no"}${
        ageSeconds !== null ? ` age=${ageSeconds}s` : ""
      }${local.snapshotStale ? " (stale)" : ""}`,
    )
    if (Array.isArray(local.envProviders) && local.envProviders.length > 0) {
      console.log(`  environment providers: ${local.envProviders.join(", ")}`)
    }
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
