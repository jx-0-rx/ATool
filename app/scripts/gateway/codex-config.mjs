// Codex profile (`atool-opencode.config.toml`), model catalog & legacy base-config restore.

import fs from "node:fs"
import path from "node:path"
import { readBundledCodexCatalog } from "../codex-runtime.mjs"
import { isTextOnlyBridge } from "./catalog.mjs"
import { CODEX_PROVIDER_ID, PREFERRED_DEFAULT_MODEL } from "./constants.mjs"
import {
  copyBackupFile,
  gatewayBaseUrl,
  gatewayStateFile,
  homeDir,
  readGatewayState,
  visibleCatalog,
  writePrivateJson,
  writePrivateText,
} from "./state.mjs"
import { timestamp, tomlString } from "./util.mjs"

const CODEX_PROVIDER_BLOCK_BEGIN = "# >>> ATool managed Codex provider (remove with: atool gateway --remove-codex)"
const CODEX_PROVIDER_BLOCK_END = "# <<< ATool managed Codex provider"

export function codexHomeDir() {
  return process.env.CODEX_HOME?.trim() ? path.resolve(process.env.CODEX_HOME.trim()) : path.join(homeDir(), ".codex")
}

export function codexProfileFile() {
  return path.join(codexHomeDir(), "atool-opencode.config.toml")
}

export function codexModelCatalogFile() {
  return path.join(path.dirname(codexProfileFile()), "atool-opencode.models.json")
}

export function codexBaseConfigFile() {
  return path.join(codexHomeDir(), "config.toml")
}

function findCodexTopLevelKey(lines, key) {
  for (let index = 0; index < lines.length; index += 1) {
    if (/^\s*\[/.test(lines[index])) break
    if (new RegExp(`^${key}\\s*=`).test(lines[index])) return index
  }
  return -1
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

// v0.6.5 patched the base config.toml so plain `codex` used ATool. v0.6.6+ keeps
// plain Codex native; this restores the snapshot saved before that patch.
export function restoreCodexBaseConfig(baseInfo) {
  const file = baseInfo?.file || codexBaseConfigFile()
  if (!fs.existsSync(file)) return false
  const current = fs.readFileSync(file, "utf8")
  const hadBlock = current.includes(CODEX_PROVIDER_BLOCK_BEGIN)
  let text = stripCodexManagedProviderBlock(current)
  let changed = hadBlock
  const lines = text.split(/\r?\n/)
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop()
  // The forced v0.6.5 catalog made Codex write model_reasoning_effort = "none";
  // restore the original value from the pre-patch backup when it is available.
  let backupText = ""
  if (baseInfo?.backup && fs.existsSync(baseInfo.backup)) {
    try {
      backupText = fs.readFileSync(baseInfo.backup, "utf8")
    } catch {}
  }
  const backupReasoning = /^model_reasoning_effort\s*=\s*.*$/m.exec(backupText)?.[0]
  if (backupReasoning) {
    const reasoningIndex = findCodexTopLevelKey(lines, "model_reasoning_effort")
    if (reasoningIndex >= 0) {
      if (lines[reasoningIndex] !== backupReasoning) {
        lines[reasoningIndex] = backupReasoning
        changed = true
      }
    } else {
      const modelIndex = findCodexTopLevelKey(lines, "model")
      lines.splice(modelIndex >= 0 ? modelIndex + 1 : 0, 0, backupReasoning)
      changed = true
    }
  }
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

export function healLegacyCodexBaseConfig() {
  const saved = readGatewayState()
  const info = saved.codexProfile && typeof saved.codexProfile === "object" ? saved.codexProfile : undefined
  if (!info || !info.baseConfig || typeof info.baseConfig !== "object") {
    return { changed: false, file: codexBaseConfigFile() }
  }
  const changed = restoreCodexBaseConfig(info.baseConfig)
  const nextInfo = { ...info }
  delete nextInfo.baseConfig
  writePrivateJson(gatewayStateFile(), { ...saved, codexProfile: nextInfo, updatedAt: new Date().toISOString() })
  return { changed, file: info.baseConfig.file || codexBaseConfigFile() }
}

// Codex only lists models from its own catalog format. Copy an entry from the
// installed CLI so prompts and tools match that version, then describe each model.
export function writeCodexModelCatalog(entries, { file = codexModelCatalogFile(), toolSearch = true } = {}) {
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

export function writeCodexProfile({ host, port, token, catalog, options, direct }) {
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
  if (readGatewayState()?.codexProfile?.baseConfig) healLegacyCodexBaseConfig()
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
  const content = [
    "# ATool OpenCode gateway profile for Codex (generated; restore with --remove-codex)",
    `model = ${tomlString(model)}`,
    'model_provider = "atool-opencode"',
    ...(modelCatalog ? [`model_catalog_json = ${tomlString(modelCatalog)}`] : []),
    "",
    "[model_providers.atool-opencode]",
    `name = ${tomlString(direct?.name ?? "ATool OpenCode Gateway")}`,
    `base_url = ${tomlString(baseURL)}`,
    `experimental_bearer_token = ${tomlString(token)}`,
    'wire_api = "responses"',
    "requires_openai_auth = false",
    ...(direct
      ? [
          "",
          "[model_providers.atool-opencode.http_headers]",
          ...Object.entries(direct.headers).map(([key, value]) => `${tomlString(key)} = ${tomlString(value)}`),
        ]
      : []),
    "",
  ].join("\n")
  writePrivateText(file, content)
  const nextState = {
    ...saved,
    codexProfile: {
      file,
      baseURL,
      model,
      backup: backup ?? null,
      existed,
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

export function removeCodexProfile() {
  fs.rmSync(codexModelCatalogFile(), { force: true })
  const file = codexProfileFile()
  const saved = readGatewayState()
  const info = saved.codexProfile && typeof saved.codexProfile === "object" ? saved.codexProfile : undefined
  let changed = false
  let restored = false
  if (info) {
    if (info.baseConfig && typeof info.baseConfig === "object") {
      if (restoreCodexBaseConfig(info.baseConfig)) changed = true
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
