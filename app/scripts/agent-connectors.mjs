// Native config connectors for external agent harnesses (Hermes Agent, OpenClaw, Pi).
// ATool's gateway serves every model over OpenAI Chat Completions; these helpers
// write each app's own provider/model config with timestamped backups and return
// a snapshot so --remove-* can restore what was there before without touching
// unrelated settings. Direct mode can keep the API key in an environment variable
// (tokenEnv) and hybrid mode adds an `atool-gateway` provider beside `atool`.
// Optional delegation installs ATool's stdio MCP server (`atool-mcp.mjs`) in the
// same config files.

import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { parseJsonc } from "./gateway/local-providers.mjs"

export const AGENT_APP_IDS = ["hermes", "openclaw", "pi"]

export function connectorHomeDir(env = process.env) {
  return env.HOME || env.USERPROFILE || os.homedir()
}

function windowsHome(env) {
  return env.USERPROFILE || env.HOME || os.homedir()
}

function timestamp() {
  const now = new Date()
  const pad = (value) => String(value).padStart(2, "0")
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

function hasOwn(target, key) {
  return Boolean(target) && Object.prototype.hasOwnProperty.call(target, key)
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function cloneJson(value) {
  if (value === undefined) return undefined
  return JSON.parse(JSON.stringify(value))
}

function positiveInt(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.round(number) : fallback
}

function validCost(cost) {
  if (!isPlainObject(cost)) return undefined
  const input = Number(cost.input)
  const output = Number(cost.output)
  if (!Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) return undefined
  const read = (value) => {
    const number = Number(value)
    return Number.isFinite(number) && number >= 0 ? number : 0
  }
  return { input, output, cacheRead: read(cost.cacheRead), cacheWrite: read(cost.cacheWrite) }
}

export function hermesConfigFile(env = process.env) {
  const override = String(env.ATOOL_HERMES_CONFIG || "").trim()
  if (override) return path.resolve(override)
  const home = windowsHome(env)
  const hermesHome = String(env.HERMES_HOME || "").trim()
  if (hermesHome) return path.join(path.resolve(hermesHome), "config.yaml")
  if (process.platform === "win32") {
    const localAppData = String(env.LOCALAPPDATA || "").trim() || path.join(home, "AppData", "Local")
    return path.join(localAppData, "hermes", "config.yaml")
  }
  return path.join(home, ".hermes", "config.yaml")
}

export function openclawConfigFile(env = process.env) {
  const override = String(env.ATOOL_OPENCLAW_CONFIG || "").trim()
  if (override) return path.resolve(override)
  const explicit = String(env.OPENCLAW_CONFIG_PATH || "").trim()
  if (explicit) return path.resolve(explicit)
  const stateDir = String(env.OPENCLAW_STATE_DIR || "").trim()
  if (stateDir) return path.join(path.resolve(stateDir), "openclaw.json")
  return path.join(connectorHomeDir(env), ".openclaw", "openclaw.json")
}

export function piAgentDir(env = process.env) {
  const override = String(env.ATOOL_PI_AGENT_DIR || "").trim()
  if (override) return path.resolve(override)
  const explicit = String(env.PI_CODING_AGENT_DIR || "").trim()
  if (explicit) return path.resolve(explicit)
  return path.join(connectorHomeDir(env), ".pi", "agent")
}

export function piModelsFile(env = process.env) {
  return path.join(piAgentDir(env), "models.json")
}

export function piSettingsFile(env = process.env) {
  return path.join(piAgentDir(env), "settings.json")
}

export function piMcpFile(env = process.env) {
  return path.join(piAgentDir(env), "mcp.json")
}

// ---------------------------------------------------------------------------
// Shared model catalog view
// ---------------------------------------------------------------------------

const PREFERRED_DEFAULT_MODEL = "opencode-go/deepseek-v4.1-flash"

/**
 * Turns gateway catalog entries into the common model shape used by all three
 * app configs. `defaultModel` accepts a gateway id, upstream id or provider/*
 * selection; empty picks a sensible tool-capable default.
 */
export function connectorModels(catalog, { defaultModel = "", rawIds = false } = {}) {
  const models = []
  const seen = new Set()
  for (const entry of Array.isArray(catalog) ? catalog : []) {
    const meta = isPlainObject(entry?.antigravity) ? entry.antigravity : {}
    const gatewayId = String(meta.modelId || entry?.id || "").trim()
    const upstreamId = String(entry?.upstreamId || gatewayId).trim()
    const id = rawIds ? upstreamId : gatewayId
    if (!id || seen.has(id)) continue
    seen.add(id)
    const images = meta.supportsImages === true && entry?.textOnly !== true
    models.push({
      id,
      upstreamId,
      providerId: String(entry?.providerId || ""),
      name: String(meta.displayName || id).trim() || id,
      description: String(meta.description || "").trim(),
      contextWindow: positiveInt(meta.maxTokens, 128000),
      maxTokens: positiveInt(meta.maxOutputTokens, 32768),
      reasoning: meta.supportsThinking === true,
      reasoningEfforts: Array.isArray(meta.reasoningEfforts)
        ? [...new Set(meta.reasoningEfforts.map((value) => String(value).trim()).filter(Boolean))]
        : [],
      images,
      tools: entry?.textOnly !== true,
      cost: validCost(meta.cost),
      ...(isPlainObject(entry?.harness) ? { harness: cloneJson(entry.harness) } : {}),
      ...(isPlainObject(entry?.capabilities) ? { capabilities: cloneJson(entry.capabilities) } : {}),
    })
  }
  if (models.length === 0) throw new Error("No compatible ATool gateway models were found for this app.")
  const requested = String(defaultModel || "").trim()
  const preferredRaw = PREFERRED_DEFAULT_MODEL.slice(PREFERRED_DEFAULT_MODEL.indexOf("/") + 1)
  const match = (value) => {
    const text = String(value || "").trim()
    if (!text) return undefined
    return models.find(
      (model) => model.id === text || model.upstreamId === text || `${model.providerId}/*` === text,
    )
  }
  let picked
  if (requested) {
    picked = match(requested)
    if (!picked) {
      throw new Error(
        `Model '${requested}' is not exposed by this provider. Available: ${models
          .slice(0, 12)
          .map((model) => model.id)
          .join(", ")}${models.length > 12 ? ", ..." : ""}`,
      )
    }
  }
  picked =
    picked ||
    models.find((model) => model.id === PREFERRED_DEFAULT_MODEL || (rawIds && model.upstreamId === preferredRaw)) ||
    models.find((model) => model.tools) ||
    models[0]
  return { models, defaultModel: picked.id }
}

// ---------------------------------------------------------------------------
// File helpers
// ---------------------------------------------------------------------------

function writeTextPrivate(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString("hex")}`
  try {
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

function writeJsonPrivate(file, value, { eol = "\n", bom = "", trailingNewline = true } = {}) {
  writeTextPrivate(file, `${bom}${JSON.stringify(value, null, 2).replace(/\n/g, eol)}${trailingNewline ? eol : ""}`)
}

function backUpFile(file) {
  if (!fs.existsSync(file)) return null
  const base = `${file}.atool-${timestamp()}`
  for (let n = 0; n < 1000; n += 1) {
    const backup = n === 0 ? `${base}.bak` : `${base}-${n}.bak`
    try {
      fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL)
      if (process.platform !== "win32") {
        try {
          fs.chmodSync(backup, 0o600)
        } catch {}
      }
      return backup
    } catch (error) {
      if (error && error.code === "EEXIST") continue
      return null
    }
  }
  return null
}

function readJsonDocument(file, { missing = {} } = {}) {
  if (!fs.existsSync(file)) return { value: cloneJson(missing), eol: "\n", bom: "", trailingNewline: true }
  const raw = fs.readFileSync(file, "utf8")
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : ""
  const eol = raw.includes("\r\n") ? "\r\n" : "\n"
  const trailingNewline = /\r?\n$/.test(raw)
  let parsed
  try {
    parsed = parseJsonc(raw.replace(/^\uFEFF/, ""))
  } catch (error) {
    throw new Error(
      `Could not parse ${file} as JSON/JSONC: ${error instanceof Error ? error.message : String(error)}.`,
    )
  }
  if (!isPlainObject(parsed)) throw new Error(`${file} must contain a JSON object`)
  return { value: parsed, eol, bom, trailingNewline }
}

function ensureObject(parent, key, file) {
  if (!hasOwn(parent, key) || parent[key] === undefined || parent[key] === null) {
    parent[key] = {}
    return parent[key]
  }
  if (!isPlainObject(parent[key])) throw new Error(`${file}: '${key}' must be an object to add the ATool provider`)
  return parent[key]
}

function cleanHeaders(headers) {
  if (!isPlainObject(headers)) return []
  return Object.entries(headers).filter(
    ([key, value]) => typeof key === "string" && key.trim() && typeof value === "string" && value !== "",
  )
}

function apiKeyReference(tokenEnv, token, style) {
  if (!tokenEnv) return token
  if (style === "hermes") return tokenEnv
  if (style === "openclaw") return `\${${tokenEnv}}`
  return `\${${tokenEnv}}`
}

/** A fixed value as each app reads it: these treat `$`, and Pi a leading `!`, as something to run or replace. */
function literalValue(value, style) {
  if (style === "openclaw") return value.replace(/\$(?=\{)/g, "$$$$")
  if (style === "pi") return value.replace(/\$/g, "$$$$").replace(/^!/, "$!")
  return value
}

/** Provider headers, with a reference instead of the value for those kept in a variable. */
function providerHeaders(headers, headerEnvs, style) {
  return cleanHeaders(headers).map(([name, value]) => [
    name,
    headerEnvs?.[name] ? `\${${headerEnvs[name]}}` : literalValue(value, style),
  ])
}

function modelHarnesses(models) {
  const out = {}
  for (const model of Array.isArray(models) ? models : []) {
    if (model?.id && isPlainObject(model.harness)) out[model.id] = cloneJson(model.harness)
  }
  return out
}

function mcpEntry(mcp) {
  const command = String(mcp?.command || "").trim()
  if (!command) throw new Error("ATool MCP server command is missing.")
  const args = Array.isArray(mcp?.args) ? mcp.args.map((arg) => String(arg)) : []
  const envEntries = cleanHeaders(mcp?.env)
  return {
    command,
    args,
    ...(envEntries.length > 0 ? { env: Object.fromEntries(envEntries) } : {}),
    timeout: positiveInt(mcp?.timeout, 900),
  }
}

// ---------------------------------------------------------------------------
// Hermes Agent (config.yaml)
// ---------------------------------------------------------------------------

function yamlQuote(value) {
  return JSON.stringify(String(value ?? ""))
}

function parseYamlDoc(text) {
  const raw = String(text ?? "")
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : ""
  const body = bom ? raw.slice(1) : raw
  const eol = body.includes("\r\n") ? "\r\n" : "\n"
  const finalNewline = /\r?\n$/.test(body)
  const lines = body === "" ? [] : body.replace(/\r?\n$/, "").split(/\r?\n/)
  return { bom, eol, finalNewline, lines }
}

function serializeYamlDoc(doc) {
  const body = doc.lines.join(doc.eol)
  return `${doc.bom}${body}${doc.lines.length > 0 ? doc.eol : ""}`
}

function lineInfo(line) {
  const indentText = (line.match(/^[ \t]*/) || [""])[0]
  const trimmed = line.trim()
  return {
    indent: indentText.length,
    indentText,
    trimmed,
    blank: trimmed === "",
    comment: trimmed.startsWith("#"),
  }
}

function topKeyName(line) {
  if (/^[ \t]/.test(line)) return null
  const match = line.match(/^([A-Za-z_][A-Za-z0-9_-]*)\s*:(?:\s|$)/)
  return match ? match[1] : null
}

function childKeyName(line) {
  const match = line.trim().match(/^(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_.-]+))\s*:(?:\s|$)/)
  return match ? match[1] || match[2] || match[3] : null
}

function findTopBlock(lines, key) {
  const start = lines.findIndex((line) => topKeyName(line) === key)
  if (start < 0) return null
  let end = lines.length
  for (let index = start + 1; index < lines.length; index += 1) {
    if (topKeyName(lines[index])) {
      end = index
      break
    }
  }
  return { start, end }
}

function firstChildIndent(lines, block) {
  for (let index = block.start + 1; index < block.end; index += 1) {
    const info = lineInfo(lines[index])
    if (!info.blank && !info.comment && info.indent > 0) return info.indent
  }
  return 2
}

function findChildBlock(lines, block, key) {
  const childIndent = firstChildIndent(lines, block)
  for (let index = block.start + 1; index < block.end; index += 1) {
    const info = lineInfo(lines[index])
    if (info.blank || info.comment || info.indent !== childIndent) continue
    if (childKeyName(lines[index]) !== key) continue
    let end = index + 1
    for (let scan = index + 1; scan < block.end; scan += 1) {
      const next = lineInfo(lines[scan])
      if (next.blank) continue
      if (next.comment && next.indent <= childIndent) break
      if (next.indent <= childIndent) break
      end = scan + 1
    }
    while (end > index + 1 && lineInfo(lines[end - 1]).blank) end -= 1
    return { start: index, end, indent: childIndent }
  }
  return null
}

function lastBlockContentIndex(lines, block) {
  for (let index = block.end - 1; index > block.start; index -= 1) {
    const info = lineInfo(lines[index])
    if (!info.blank && info.indent > 0) return index
  }
  return block.start
}

function splitFlowEntries(text) {
  const entries = []
  let current = ""
  let quote = ""
  let escaped = false
  let depth = 0
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quote) {
      current += char
      if (escaped) escaped = false
      else if (char === "\\") escaped = true
      else if (char === quote) quote = ""
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      current += char
      continue
    }
    if (char === "{" || char === "[") depth += 1
    else if (char === "}" || char === "]") depth -= 1
    if (char === "," && depth === 0) {
      entries.push(current.trim())
      current = ""
      continue
    }
    current += char
  }
  if (current.trim()) entries.push(current.trim())
  return entries
}

function unquoteYamlKey(raw) {
  const value = String(raw || "").trim()
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1)
  }
  return value
}

/** Strips a trailing ` # comment` that sits outside single/double quotes. */
function stripYamlComment(text) {
  let quote = ""
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quote === '"') {
      if (char === "\\") index += 1
      else if (char === '"') quote = ""
      continue
    }
    if (quote === "'") {
      if (char === "'" && text[index + 1] === "'") index += 1
      else if (char === "'") quote = ""
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === "#" && index > 0 && /\s/.test(text[index - 1] || "")) return text.slice(0, index).trimEnd()
  }
  return text
}

/**
 * Expands a simple top-level YAML flow mapping (`model: { provider: "x", default: "y" }`)
 * into block form so existing block editors can update/restore it safely. Complex
 * nested flow maps are left alone and refused later by normalizeTopLine.
 */
function expandSimpleFlowMapping(lines, key, file) {
  const block = findTopBlock(lines, key)
  if (!block) return lines
  const line = lines[block.start]
  const colon = line.indexOf(":")
  const after = line.slice(colon + 1)
  const withoutComment = stripYamlComment(after).trim()
  if (!withoutComment.startsWith("{") || !withoutComment.endsWith("}")) {
    if (withoutComment === "") return lines
    if (withoutComment === "{}" || withoutComment === "[]") {
      lines[block.start] = `${key}:`
      return lines
    }
    return lines
  }
  const inner = withoutComment.slice(1, -1).trim()
  if (!inner) {
    lines[block.start] = `${key}:`
    return lines
  }
  const entries = []
  for (const entry of splitFlowEntries(inner)) {
    const match = /^((?:"[^"]*"|'[^']*'|[A-Za-z0-9_.-]+))\s*:\s*([\s\S]+)$/.exec(entry)
    if (!match) return lines
    const value = match[2].trim()
    if (!value || value.startsWith("{") || value.startsWith("[")) return lines
    entries.push([unquoteYamlKey(match[1]), value])
  }
  if (entries.length === 0) return lines
  lines.splice(block.start, 1, `${key}:`, ...entries.map(([entryKey, value]) => `  ${entryKey}: ${value}`))
  return lines
}

function normalizeTopLine(lines, block, key, file) {
  const line = lines[block.start]
  const colon = line.indexOf(":")
  const after = line.slice(colon + 1).trim()
  if (after === "" || after.startsWith("#")) return
  const withoutComment = stripYamlComment(after).trim()
  if (withoutComment === "{}" || withoutComment === "[]") {
    lines[block.start] = `${key}:`
    return
  }
  throw new Error(`Cannot safely edit ${file}: top-level '${key}:' is not a block mapping.`)
}

function replaceChildBlock(lines, topKey, childKey, replacementLines, { file, reindentGenerated = false } = {}) {
  const block = findTopBlock(lines, topKey)
  if (!block) {
    if (replacementLines !== null) {
      if (lines.length > 0 && !lineInfo(lines.at(-1)).blank) lines.push("")
      lines.push(`${topKey}:`, ...replacementLines)
    }
    return { lines, previous: null, topExisted: false }
  }
  normalizeTopLine(lines, block, topKey, file)
  // Generated Hermes lines assume a 2-space child indent; shift them to the
  // file's existing child indent so mixed-indentation files stay valid YAML.
  let generated = replacementLines
  if (generated !== null && reindentGenerated) {
    const existingIndent = firstChildIndent(lines, block)
    const delta = existingIndent > 0 ? existingIndent - 2 : 0
    if (delta !== 0) {
      const pad = " ".repeat(delta)
      generated = generated.map((line) => (/^\s*$/.test(line) ? line : `${pad}${line}`))
    }
  }
  const child = findChildBlock(lines, block, childKey)
  if (child) {
    const previous = lines.slice(child.start, child.end)
    if (generated === null) lines.splice(child.start, child.end - child.start)
    else lines.splice(child.start, child.end - child.start, ...generated)
    return { lines, previous, topExisted: true }
  }
  if (generated !== null) {
    const anchor = lastBlockContentIndex(lines, block)
    lines.splice(anchor + 1, 0, ...generated)
  }
  return { lines, previous: null, topExisted: true }
}

function scalarBlockEnd(lines, index, childIndent) {
  let end = index + 1
  while (end < lines.length) {
    const info = lineInfo(lines[end])
    if (!info.blank && info.indent > childIndent) end += 1
    else break
  }
  return end
}

function setChildScalar(lines, topKey, key, valueText, { createBlock = true, file } = {}) {
  let block = findTopBlock(lines, topKey)
  if (!block) {
    if (!createBlock) return { previous: null, createdBlock: false }
    if (lines.length > 0 && !lineInfo(lines.at(-1)).blank) lines.push("")
    const added = [`${topKey}:`, `  ${key}: ${valueText}`]
    lines.push(...added)
    return { previous: null, createdBlock: true }
  }
  normalizeTopLine(lines, block, topKey, file)
  const childIndent = firstChildIndent(lines, block)
  for (let index = block.start + 1; index < block.end; index += 1) {
    const info = lineInfo(lines[index])
    if (info.blank || info.comment || info.indent !== childIndent) continue
    if (childKeyName(lines[index]) !== key) continue
    const end = scalarBlockEnd(lines, index, childIndent)
    const previous = lines.slice(index, end).join("\n")
    lines.splice(index, end - index, `${info.indentText}${key}: ${valueText}`)
    return { previous, createdBlock: false, indent: info.indentText }
  }
  const anchor = lastBlockContentIndex(lines, block)
  const indentText = " ".repeat(childIndent)
  lines.splice(anchor + 1, 0, `${indentText}${key}: ${valueText}`)
  return { previous: null, createdBlock: false, added: true, indent: indentText }
}

function removeChildScalar(lines, topKey, key, fallback) {
  const block = findTopBlock(lines, topKey)
  if (!block) return { previous: null, changed: false }
  const childIndent = firstChildIndent(lines, block)
  for (let index = block.start + 1; index < block.end; index += 1) {
    const info = lineInfo(lines[index])
    if (info.blank || info.comment || info.indent !== childIndent) continue
    if (childKeyName(lines[index]) !== key) continue
    const end = scalarBlockEnd(lines, index, childIndent)
    const previous = lines.slice(index, end).join("\n")
    if (fallback && fallback.raw) {
      lines.splice(index, end - index, ...String(fallback.raw).split("\n"))
    } else {
      lines.splice(index, end - index)
    }
    return { previous, changed: true }
  }
  if (fallback && fallback.raw) {
    const anchor = lastBlockContentIndex(lines, block)
    lines.splice(anchor + 1, 0, fallback.raw)
    return { previous: null, changed: true }
  }
  return { previous: null, changed: false }
}

function removeTopBlock(lines, key) {
  const block = findTopBlock(lines, key)
  if (!block) return false
  for (let index = block.start + 1; index < block.end; index += 1) {
    const info = lineInfo(lines[index])
    if (!info.blank && !info.comment) return false
  }
  let end = block.end
  while (end > block.start + 1 && lineInfo(lines[end - 1]).blank) end -= 1
  lines.splice(block.start, end - block.start)
  if (
    block.start > 0 &&
    block.start <= lines.length &&
    lineInfo(lines[block.start - 1]).blank &&
    (block.start >= lines.length || lineInfo(lines[block.start]).blank)
  ) {
    lines.splice(block.start - 1, 1)
  }
  return true
}

function hermesProviderLines({ key = "atool", label = "ATool", models, baseURL, token, tokenEnv, defaultModel, headers, headerEnvs }) {
  const lines = [
    `  ${key}:`,
    `    name: ${yamlQuote(label)}`,
    `    api: ${yamlQuote(baseURL)}`,
  ]
  if (tokenEnv) {
    lines.push(`    key_env: ${yamlQuote(apiKeyReference(tokenEnv, token, "hermes"))}`)
  } else {
    lines.push(`    api_key: ${yamlQuote(token)}`)
  }
  lines.push('    transport: "chat_completions"', `    default_model: ${yamlQuote(defaultModel)}`)
  const headerEntries = providerHeaders(headers, headerEnvs, "hermes")
  if (headerEntries.length > 0) {
    lines.push("    extra_headers:")
    for (const [keyName, value] of headerEntries) lines.push(`      ${yamlQuote(keyName)}: ${yamlQuote(value)}`)
  }
  lines.push("    models:")
  for (const model of models) {
    lines.push(`      ${yamlQuote(model.id)}:`)
    lines.push(`        context_length: ${model.contextWindow}`)
    lines.push(`        supports_vision: ${model.images ? "true" : "false"}`)
    lines.push(`        supports_reasoning: ${model.reasoning ? "true" : "false"}`)
    if (model.reasoning && model.reasoningEfforts?.length > 0) {
      lines.push(`        reasoning_efforts: [${model.reasoningEfforts.map((effort) => yamlQuote(effort)).join(", ")}]`)
    }
  }
  return lines
}

function hermesMcpLines(mcp) {
  const entry = mcpEntry(mcp)
  const lines = ["  atool:", `    command: ${yamlQuote(entry.command)}`]
  if (entry.args.length > 0) {
    lines.push("    args:")
    for (const arg of entry.args) lines.push(`      - ${yamlQuote(arg)}`)
  }
  if (entry.env) {
    lines.push("    env:")
    for (const [key, value] of Object.entries(entry.env)) lines.push(`      ${yamlQuote(key)}: ${yamlQuote(value)}`)
  }
  lines.push("    enabled: true", `    timeout: ${entry.timeout}`)
  return lines
}

function applyHermesDelegation(lines, snapshot, delegate, file) {
  if (delegate === undefined) return
  if (delegate && typeof delegate === "object") {
    if (!isPlainObject(snapshot.mcp)) {
      const top = findTopBlock(lines, "mcp_servers")
      const child = top ? findChildBlock(lines, top, "atool") : null
      snapshot.mcp = {
        topExisted: Boolean(top),
        previousBlock: child ? lines.slice(child.start, child.end) : null,
      }
    }
    replaceChildBlock(lines, "mcp_servers", "atool", hermesMcpLines(delegate), { file, reindentGenerated: true })
    return
  }
  if (isPlainObject(snapshot.mcp)) {
    replaceChildBlock(
      lines,
      "mcp_servers",
      "atool",
      Array.isArray(snapshot.mcp.previousBlock) ? snapshot.mcp.previousBlock : null,
      { file },
    )
    if (!snapshot.mcp.topExisted) removeTopBlock(lines, "mcp_servers")
    delete snapshot.mcp
  }
}

export function configureHermes({
  models,
  defaultModel,
  baseURL,
  token,
  tokenEnv,
  headers,
  headerEnvs,
  gateway = null,
  delegate = undefined,
  previousInfo,
  env = process.env,
}) {
  const file = hermesConfigFile(env)
  const exists = fs.existsSync(file)
  const currentText = exists ? fs.readFileSync(file, "utf8") : ""
  const prior = isPlainObject(previousInfo?.snapshot) ? previousInfo.snapshot : null
  const doc = parseYamlDoc(currentText)
  expandSimpleFlowMapping(doc.lines, "model", file)
  expandSimpleFlowMapping(doc.lines, "providers", file)
  const originalDoc = parseYamlDoc(currentText)
  expandSimpleFlowMapping(originalDoc.lines, "model", file)
  expandSimpleFlowMapping(originalDoc.lines, "providers", file)
  let snapshot
  if (prior) {
    snapshot = { ...prior, previousAtoolGatewayBlock: prior.previousAtoolGatewayBlock ?? null }
  } else {
    const providersBlock = findTopBlock(originalDoc.lines, "providers")
    const existingAtool = providersBlock ? findChildBlock(originalDoc.lines, providersBlock, "atool") : null
    const existingGateway = providersBlock ? findChildBlock(originalDoc.lines, providersBlock, "atool-gateway") : null
    const modelBlock = findTopBlock(originalDoc.lines, "model")
    const modelChildIndent = modelBlock ? firstChildIndent(originalDoc.lines, modelBlock) : 2
    const findModelLine = (key) => {
      if (!modelBlock) return null
      for (let index = modelBlock.start + 1; index < modelBlock.end; index += 1) {
        const info = lineInfo(originalDoc.lines[index])
        if (info.blank || info.comment || info.indent !== modelChildIndent) continue
        if (childKeyName(originalDoc.lines[index]) === key) return originalDoc.lines[index]
      }
      return null
    }
    snapshot = {
      existed: exists,
      created: !exists,
      previousAtoolBlock: existingAtool ? originalDoc.lines.slice(existingAtool.start, existingAtool.end) : null,
      previousAtoolGatewayBlock: existingGateway
        ? originalDoc.lines.slice(existingGateway.start, existingGateway.end)
        : null,
      providersBlockExisted: Boolean(providersBlock),
      modelBlockExisted: Boolean(modelBlock),
      previousModelProvider: findModelLine("provider"),
      previousModelDefault: findModelLine("default"),
      backup: exists ? backUpFile(file) : null,
    }
  }
  const replacement = hermesProviderLines({
    key: "atool",
    label: "ATool",
    models,
    baseURL,
    token,
    tokenEnv,
    defaultModel,
    headers,
    headerEnvs,
  })
  replaceChildBlock(doc.lines, "providers", "atool", replacement, { file, reindentGenerated: true })
  const gatewayReplacement = gateway
    ? hermesProviderLines({
        key: "atool-gateway",
        label: "ATool Gateway",
        models: gateway.models,
        baseURL: gateway.baseURL,
        token: gateway.token,
        defaultModel: gateway.defaultModel || gateway.models[0]?.id || defaultModel,
        headers: gateway.headers,
      })
    : Array.isArray(snapshot.previousAtoolGatewayBlock)
      ? snapshot.previousAtoolGatewayBlock
      : null
  replaceChildBlock(doc.lines, "providers", "atool-gateway", gatewayReplacement, { file, reindentGenerated: true })
  setChildScalar(doc.lines, "model", "provider", yamlQuote("custom:atool"), { file })
  setChildScalar(doc.lines, "model", "default", yamlQuote(defaultModel), { file })
  applyHermesDelegation(doc.lines, snapshot, delegate, file)
  writeTextPrivate(file, serializeYamlDoc(doc))
  return {
    file,
    files: [file],
    backup: snapshot.backup || undefined,
    model: defaultModel,
    models: models.map((model) => model.id),
    harnesses: modelHarnesses(models),
    snapshot: { ...snapshot, appliedAt: new Date().toISOString() },
  }
}

export function removeHermes({ previousInfo, env = process.env }) {
  const file = hermesConfigFile(env)
  const snapshot = isPlainObject(previousInfo?.snapshot) ? previousInfo.snapshot : null
  if (!fs.existsSync(file)) return { changed: false, file }
  if (!snapshot) throw new Error(`No saved ATool Hermes config snapshot was found in the gateway state for ${file}.`)
  const currentText = fs.readFileSync(file, "utf8")
  const doc = parseYamlDoc(currentText)
  expandSimpleFlowMapping(doc.lines, "model", file)
  expandSimpleFlowMapping(doc.lines, "providers", file)
  const before = doc.lines.join("\n")
  replaceChildBlock(doc.lines, "providers", "atool", Array.isArray(snapshot.previousAtoolBlock) ? snapshot.previousAtoolBlock : null, { file })
  replaceChildBlock(
    doc.lines,
    "providers",
    "atool-gateway",
    Array.isArray(snapshot.previousAtoolGatewayBlock) ? snapshot.previousAtoolGatewayBlock : null,
    { file },
  )
  if (!snapshot.providersBlockExisted) removeTopBlock(doc.lines, "providers")
  removeChildScalar(doc.lines, "model", "provider", snapshot.previousModelProvider ? { raw: snapshot.previousModelProvider } : null)
  removeChildScalar(doc.lines, "model", "default", snapshot.previousModelDefault ? { raw: snapshot.previousModelDefault } : null)
  if (!snapshot.modelBlockExisted) removeTopBlock(doc.lines, "model")
  if (isPlainObject(snapshot.mcp)) applyHermesDelegation(doc.lines, { ...snapshot }, null, file)
  const changed = doc.lines.join("\n") !== before
  let backup
  if (changed) {
    backup = backUpFile(file)
    if (snapshot.created && doc.lines.every((line) => lineInfo(line).blank || lineInfo(line).comment)) {
      fs.rmSync(file, { force: true })
      return { changed: true, file, backup, removedFile: true }
    }
    writeTextPrivate(file, serializeYamlDoc(doc))
  }
  return { changed, file, backup }
}

export function removeHermesDelegation({ previousInfo, env = process.env }) {
  const file = hermesConfigFile(env)
  const snapshot = isPlainObject(previousInfo?.snapshot) ? previousInfo.snapshot : null
  if (!fs.existsSync(file) || !snapshot || !isPlainObject(snapshot.mcp)) return { changed: false, file, snapshot }
  const doc = parseYamlDoc(fs.readFileSync(file, "utf8"))
  expandSimpleFlowMapping(doc.lines, "mcp_servers", file)
  const before = doc.lines.join("\n")
  const nextSnapshot = { ...snapshot }
  applyHermesDelegation(doc.lines, nextSnapshot, null, file)
  const changed = doc.lines.join("\n") !== before
  let backup
  if (changed) {
    backup = backUpFile(file)
    writeTextPrivate(file, serializeYamlDoc(doc))
  }
  return { changed, file, backup, snapshot: nextSnapshot }
}

// ---------------------------------------------------------------------------
// OpenClaw (openclaw.json): models.providers.atool + agents.defaults.model.primary
// ---------------------------------------------------------------------------

function openclawProvider({ models, baseURL, token, tokenEnv, headers, headerEnvs, label }) {
  const headerEntries = providerHeaders(headers, headerEnvs, "openclaw")
  return {
    ...(label ? { name: label } : {}),
    baseUrl: baseURL,
    apiKey: tokenEnv ? apiKeyReference(tokenEnv, token, "openclaw") : literalValue(token, "openclaw"),
    api: "openai-completions",
    ...(headerEntries.length > 0 ? { headers: Object.fromEntries(headerEntries) } : {}),
    models: models.map((model) => {
      const entry = {
        id: model.id,
        name: String(model.name || model.id).slice(0, 100),
        reasoning: model.reasoning,
        input: model.images ? ["text", "image"] : ["text"],
        contextWindow: model.contextWindow,
        maxTokens: model.maxTokens,
        compat: {
          supportsDeveloperRole: false,
          supportsUsageInStreaming: true,
          ...(model.reasoning
            ? model.reasoningEfforts?.length > 0
              ? { supportedReasoningEfforts: model.reasoningEfforts }
              : {}
            : { supportsReasoningEffort: false }),
        },
      }
      if (model.cost) entry.cost = cloneJson(model.cost)
      return entry
    }),
  }
}

function applyOpenClawDelegation(config, snapshot, delegate) {
  if (delegate === undefined) return
  if (delegate && typeof delegate === "object") {
    if (!isPlainObject(snapshot.mcp)) {
      const mcpRoot = config.mcp
      const servers = isPlainObject(mcpRoot) && isPlainObject(mcpRoot.servers) ? mcpRoot.servers : undefined
      snapshot.mcp = {
        mcpExisted: isPlainObject(mcpRoot),
        serversExisted: Boolean(servers),
        hadServer: Boolean(servers && hasOwn(servers, "atool")),
        previousServer: servers && hasOwn(servers, "atool") ? cloneJson(servers.atool) : null,
      }
    }
    const mcpRoot = ensureObject(config, "mcp", "openclaw.json")
    const servers = ensureObject(mcpRoot, "servers", "openclaw.json")
    servers.atool = mcpEntry(delegate)
    return
  }
  if (!isPlainObject(snapshot.mcp)) return
  const servers = config.mcp?.servers
  if (isPlainObject(servers)) {
    if (snapshot.mcp.hadServer && snapshot.mcp.previousServer !== null && snapshot.mcp.previousServer !== undefined) {
      servers.atool = cloneJson(snapshot.mcp.previousServer)
    } else if (hasOwn(servers, "atool")) {
      delete servers.atool
    }
    if (Object.keys(servers).length === 0) delete config.mcp.servers
  }
  if (isPlainObject(config.mcp) && Object.keys(config.mcp).length === 0 && !snapshot.mcp.mcpExisted) {
    delete config.mcp
  }
  delete snapshot.mcp
}

export function configureOpenClaw({
  models,
  defaultModel,
  baseURL,
  token,
  tokenEnv,
  headers,
  headerEnvs,
  gateway = null,
  delegate = undefined,
  previousInfo,
  env = process.env,
}) {
  const file = openclawConfigFile(env)
  const existing = fs.existsSync(file)
  const document = readJsonDocument(file, { missing: {} })
  const config = document.value
  const prior = isPlainObject(previousInfo?.snapshot) ? previousInfo.snapshot : null
  let snapshot
  if (prior) {
    snapshot = {
      ...prior,
      hadGatewayProvider: prior.hadGatewayProvider ?? false,
      previousGatewayProvider: prior.previousGatewayProvider ?? null,
    }
  } else {
    const hadProvider = Boolean(config.models?.providers && hasOwn(config.models.providers, "atool"))
    const hadGatewayProvider = Boolean(config.models?.providers && hasOwn(config.models.providers, "atool-gateway"))
    const modelValue = config.agents?.defaults?.model
    let shape = "absent"
    if (modelValue !== undefined && modelValue !== null) shape = isPlainObject(modelValue) ? "object" : "other"
    snapshot = {
      existed: existing,
      backup: existing ? backUpFile(file) : null,
      hadProvider,
      previousProvider: hadProvider ? cloneJson(config.models.providers.atool) : null,
      hadGatewayProvider,
      previousGatewayProvider: hadGatewayProvider ? cloneJson(config.models.providers["atool-gateway"]) : null,
      modelShape: shape,
      previousPrimary: isPlainObject(modelValue) && hasOwn(modelValue, "primary") ? cloneJson(modelValue.primary) : null,
      hadPrimary: isPlainObject(modelValue) && hasOwn(modelValue, "primary"),
      previousModelValue: shape === "other" ? cloneJson(modelValue) : null,
    }
  }
  const modelsRoot = ensureObject(config, "models", file)
  const providers = ensureObject(modelsRoot, "providers", file)
  providers.atool = openclawProvider({ models, baseURL, token, tokenEnv, headers, headerEnvs })
  if (gateway) {
    providers["atool-gateway"] = openclawProvider({
      models: gateway.models,
      baseURL: gateway.baseURL,
      token: gateway.token,
      headers: gateway.headers,
    })
  } else if (snapshot.hadGatewayProvider && snapshot.previousGatewayProvider !== null && snapshot.previousGatewayProvider !== undefined) {
    providers["atool-gateway"] = cloneJson(snapshot.previousGatewayProvider)
  } else if (hasOwn(providers, "atool-gateway")) {
    delete providers["atool-gateway"]
  }
  const agents = ensureObject(config, "agents", file)
  const defaults = ensureObject(agents, "defaults", file)
  const ref = `atool/${defaultModel}`
  const currentModel = defaults.model
  if (currentModel === undefined || currentModel === null || typeof currentModel === "string") {
    defaults.model = { primary: ref }
  } else if (isPlainObject(currentModel)) {
    defaults.model = { ...currentModel, primary: ref }
  } else {
    throw new Error(`${file}: 'agents.defaults.model' must be an object or string`)
  }
  applyOpenClawDelegation(config, snapshot, delegate)
  writeJsonPrivate(file, config, { eol: document.eol, bom: document.bom, trailingNewline: document.trailingNewline })
  return {
    file,
    files: [file],
    backup: snapshot.backup || undefined,
    model: defaultModel,
    modelRef: ref,
    models: models.map((model) => model.id),
    harnesses: modelHarnesses(models),
    snapshot: { ...snapshot, appliedAt: new Date().toISOString() },
  }
}

export function removeOpenClaw({ previousInfo, env = process.env }) {
  const file = openclawConfigFile(env)
  const snapshot = isPlainObject(previousInfo?.snapshot) ? previousInfo.snapshot : null
  if (!fs.existsSync(file)) return { changed: false, file }
  if (!snapshot) throw new Error(`No saved ATool OpenClaw config snapshot was found in the gateway state for ${file}.`)
  const document = readJsonDocument(file, { missing: {} })
  const config = document.value
  const before = JSON.stringify(config)
  const providers = config.models?.providers
  if (isPlainObject(providers)) {
    for (const [key, hadKey, previousKey] of [
      ["atool", snapshot.hadProvider, snapshot.previousProvider],
      ["atool-gateway", snapshot.hadGatewayProvider, snapshot.previousGatewayProvider],
    ]) {
      if (hadKey && previousKey !== null && previousKey !== undefined) {
        providers[key] = cloneJson(previousKey)
      } else if (hasOwn(providers, key)) {
        delete providers[key]
      }
    }
    if (Object.keys(providers).length === 0) delete config.models.providers
    if (isPlainObject(config.models) && Object.keys(config.models).length === 0) delete config.models
  }
  const defaults = config.agents?.defaults
  if (isPlainObject(defaults)) {
    if (snapshot.modelShape === "object") {
      if (isPlainObject(defaults.model)) {
        if (snapshot.hadPrimary && snapshot.previousPrimary !== null && snapshot.previousPrimary !== undefined) {
          defaults.model.primary = cloneJson(snapshot.previousPrimary)
        } else {
          delete defaults.model.primary
        }
        if (Object.keys(defaults.model).length === 0) delete defaults.model
      }
    } else if (snapshot.modelShape === "other") {
      if (snapshot.previousModelValue !== null && snapshot.previousModelValue !== undefined) {
        defaults.model = cloneJson(snapshot.previousModelValue)
      } else {
        delete defaults.model
      }
    } else {
      delete defaults.model
    }
    if (Object.keys(defaults).length === 0) delete config.agents.defaults
    if (isPlainObject(config.agents) && Object.keys(config.agents).length === 0) delete config.agents
  }
  if (isPlainObject(snapshot.mcp)) applyOpenClawDelegation(config, { ...snapshot }, null)
  const next = JSON.stringify(config)
  let changed = next !== before
  let backup
  if (changed) backup = backUpFile(file)
  if (!snapshot.existed && Object.keys(config).length === 0) {
    fs.rmSync(file, { force: true })
    changed = true
  } else if (changed) {
    writeJsonPrivate(file, config, { eol: document.eol, bom: document.bom, trailingNewline: document.trailingNewline })
  }
  return { changed, file, backup }
}

export function removeOpenClawDelegation({ previousInfo, env = process.env }) {
  const file = openclawConfigFile(env)
  const snapshot = isPlainObject(previousInfo?.snapshot) ? previousInfo.snapshot : null
  if (!fs.existsSync(file) || !snapshot || !isPlainObject(snapshot.mcp)) return { changed: false, file, snapshot }
  const document = readJsonDocument(file, { missing: {} })
  const config = document.value
  const before = JSON.stringify(config)
  const nextSnapshot = { ...snapshot }
  applyOpenClawDelegation(config, nextSnapshot, null)
  const changed = JSON.stringify(config) !== before
  let backup
  if (changed) {
    backup = backUpFile(file)
    writeJsonPrivate(file, config, { eol: document.eol, bom: document.bom, trailingNewline: document.trailingNewline })
  }
  return { changed, file, backup, snapshot: nextSnapshot }
}

// ---------------------------------------------------------------------------
// Pi (~/.pi/agent/models.json + settings.json + mcp.json)
// ---------------------------------------------------------------------------

function piThinkingLevelMap(efforts) {
  if (!Array.isArray(efforts) || efforts.length === 0) return undefined
  const allowed = new Set(efforts.map((value) => String(value).trim()).filter(Boolean))
  if (allowed.size === 0) return undefined
  const map = {}
  for (const level of ["minimal", "low", "medium", "high", "xhigh", "max"]) {
    map[level] = allowed.has(level) ? level : null
  }
  return map
}

function piProvider({ label = "ATool", models, baseURL, token, tokenEnv, headers, headerEnvs }) {
  const headerEntries = providerHeaders(headers, headerEnvs, "pi")
  return {
    name: label,
    baseUrl: baseURL,
    api: "openai-completions",
    apiKey: tokenEnv ? apiKeyReference(tokenEnv, token, "pi") : literalValue(token, "pi"),
    ...(headerEntries.length > 0 ? { headers: Object.fromEntries(headerEntries) } : {}),
    compat: {
      supportsDeveloperRole: false,
      supportsUsageInStreaming: true,
    },
    models: models.map((model) => {
      const entry = {
        id: model.id,
        name: String(model.name || model.id),
        reasoning: model.reasoning,
        input: model.images ? ["text", "image"] : ["text"],
        contextWindow: model.contextWindow,
        maxTokens: model.maxTokens,
      }
      const thinkingLevelMap = model.reasoning ? piThinkingLevelMap(model.reasoningEfforts) : undefined
      if (thinkingLevelMap) entry.thinkingLevelMap = thinkingLevelMap
      if (model.cost) entry.cost = cloneJson(model.cost)
      return entry
    }),
  }
}

function piMcpServer(mcp) {
  const entry = mcpEntry(mcp)
  return {
    command: entry.command,
    args: entry.args,
    ...(entry.env ? { env: entry.env } : {}),
    exposure: "direct",
    timeout: entry.timeout,
  }
}

function applyPiDelegation(config, snapshot, delegate, { file, env }) {
  if (delegate === undefined) return { changed: false }
  const mcpFile = piMcpFile(env)
  if (delegate && typeof delegate === "object") {
    if (!isPlainObject(snapshot.mcp)) {
      const existed = fs.existsSync(mcpFile)
      const mcpDocument = readJsonDocument(mcpFile, { missing: { mcpServers: {} } })
      const mcpConfig = mcpDocument.value
      const servers = isPlainObject(mcpConfig.mcpServers) ? mcpConfig.mcpServers : undefined
      snapshot.mcp = {
        file: mcpFile,
        existed,
        backup: existed ? backUpFile(mcpFile) : null,
        hadMcpServers: Boolean(servers),
        hadServer: Boolean(servers && hasOwn(servers, "atool")),
        previousServer: servers && hasOwn(servers, "atool") ? cloneJson(servers.atool) : null,
      }
    }
    const mcpDocument = readJsonDocument(mcpFile, { missing: { mcpServers: {} } })
    const mcpConfig = mcpDocument.value
    if (!snapshot.mcp.existed && !hasOwn(mcpConfig, "$schema")) {
      mcpConfig.$schema = "https://pi.dev/schemas/mcp.schema.json"
    }
    const servers = ensureObject(mcpConfig, "mcpServers", mcpFile)
    servers.atool = piMcpServer(delegate)
    writeJsonPrivate(mcpFile, mcpConfig, {
      eol: mcpDocument.eol,
      bom: mcpDocument.bom,
      trailingNewline: mcpDocument.trailingNewline,
    })
    return { changed: true, mcpFile, backup: snapshot.mcp.backup }
  }
  if (!isPlainObject(snapshot.mcp)) return { changed: false }
  const targetFile = snapshot.mcp.file || piMcpFile(env)
  let changed = false
  let backup = null
  if (fs.existsSync(targetFile)) {
    const mcpDocument = readJsonDocument(targetFile, { missing: {} })
    const mcpConfig = mcpDocument.value
    const before = JSON.stringify(mcpConfig)
    const servers = mcpConfig.mcpServers
    if (isPlainObject(servers)) {
      if (snapshot.mcp.hadServer && snapshot.mcp.previousServer !== null && snapshot.mcp.previousServer !== undefined) {
        servers.atool = cloneJson(snapshot.mcp.previousServer)
      } else if (hasOwn(servers, "atool")) {
        delete servers.atool
      }
      if (Object.keys(servers).length === 0) delete mcpConfig.mcpServers
    }
    changed = JSON.stringify(mcpConfig) !== before
    if (!snapshot.mcp.existed) {
      const rest = { ...mcpConfig }
      delete rest.$schema
      if (Object.keys(rest).length === 0) {
        backup = backUpFile(targetFile)
        fs.rmSync(targetFile, { force: true })
        changed = true
      } else if (changed) {
        backup = backup || backUpFile(targetFile)
        writeJsonPrivate(targetFile, mcpConfig, {
          eol: mcpDocument.eol,
          bom: mcpDocument.bom,
          trailingNewline: mcpDocument.trailingNewline,
        })
      }
    } else if (changed) {
      backup = backUpFile(targetFile)
      writeJsonPrivate(targetFile, mcpConfig, {
        eol: mcpDocument.eol,
        bom: mcpDocument.bom,
        trailingNewline: mcpDocument.trailingNewline,
      })
    }
  }
  delete snapshot.mcp
  return { changed, mcpFile: targetFile, backup }
}

export function configurePi({
  models,
  defaultModel,
  baseURL,
  token,
  tokenEnv,
  headers,
  headerEnvs,
  gateway = null,
  delegate = undefined,
  previousInfo,
  env = process.env,
}) {
  const modelsFile = piModelsFile(env)
  const settingsFile = piSettingsFile(env)
  const mcpFile = piMcpFile(env)
  const modelsExisted = fs.existsSync(modelsFile)
  const settingsExisted = fs.existsSync(settingsFile)
  const modelsDocument = readJsonDocument(modelsFile, {
    missing: { $schema: "https://pi.dev/schemas/models.schema.json", providers: {} },
  })
  const settingsDocument = readJsonDocument(settingsFile, { missing: {} })
  const modelsConfig = modelsDocument.value
  const settings = settingsDocument.value
  const prior = isPlainObject(previousInfo?.snapshot) ? previousInfo.snapshot : null
  // Validate the MCP file before writing models/settings: a malformed mcp.json must not
  // leave the other two files overwritten without a saved restore baseline.
  const delegationTarget =
    delegate && typeof delegate === "object" ? mcpFile : isPlainObject(prior?.mcp) ? prior.mcp.file || mcpFile : null
  if (delegationTarget && fs.existsSync(delegationTarget)) {
    const mcpDocument = readJsonDocument(delegationTarget, { missing: { mcpServers: {} } })
    if (mcpDocument.value.mcpServers !== undefined && !isPlainObject(mcpDocument.value.mcpServers)) {
      throw new Error(`Expected "mcpServers" to be an object in ${delegationTarget}`)
    }
  }
  let snapshot
  if (prior) {
    snapshot = {
      ...prior,
      hadGatewayProvider: prior.hadGatewayProvider ?? false,
      previousGatewayProvider: prior.previousGatewayProvider ?? null,
    }
  } else {
    const providers = isPlainObject(modelsConfig.providers) ? modelsConfig.providers : {}
    const hadProvider = hasOwn(providers, "atool")
    const hadGatewayProvider = hasOwn(providers, "atool-gateway")
    snapshot = {
      modelsExisted,
      settingsExisted,
      hadProvider,
      previousProvider: hadProvider ? cloneJson(providers.atool) : null,
      hadGatewayProvider,
      previousGatewayProvider: hadGatewayProvider ? cloneJson(providers["atool-gateway"]) : null,
      hadDefaultProvider: hasOwn(settings, "defaultProvider"),
      previousDefaultProvider: cloneJson(settings.defaultProvider),
      hadDefaultModel: hasOwn(settings, "defaultModel"),
      previousDefaultModel: cloneJson(settings.defaultModel),
      backups: {
        models: modelsExisted ? backUpFile(modelsFile) : null,
        settings: settingsExisted ? backUpFile(settingsFile) : null,
      },
    }
  }
  if (!hasOwn(modelsConfig, "$schema")) {
    modelsConfig.$schema = "https://pi.dev/schemas/models.schema.json"
  }
  const providers = ensureObject(modelsConfig, "providers", modelsFile)
  providers.atool = piProvider({ models, baseURL, token, tokenEnv, headers, headerEnvs })
  if (gateway) {
    providers["atool-gateway"] = piProvider({
      label: "ATool Gateway",
      models: gateway.models,
      baseURL: gateway.baseURL,
      token: gateway.token,
      headers: gateway.headers,
    })
  } else if (snapshot.hadGatewayProvider && snapshot.previousGatewayProvider !== null && snapshot.previousGatewayProvider !== undefined) {
    providers["atool-gateway"] = cloneJson(snapshot.previousGatewayProvider)
  } else if (hasOwn(providers, "atool-gateway")) {
    delete providers["atool-gateway"]
  }
  settings.defaultProvider = "atool"
  settings.defaultModel = defaultModel
  writeJsonPrivate(modelsFile, modelsConfig, {
    eol: modelsDocument.eol,
    bom: modelsDocument.bom,
    trailingNewline: modelsDocument.trailingNewline,
  })
  writeJsonPrivate(settingsFile, settings, {
    eol: settingsDocument.eol,
    bom: settingsDocument.bom,
    trailingNewline: settingsDocument.trailingNewline,
  })
  const delegation = applyPiDelegation(modelsConfig, snapshot, delegate, { file: modelsFile, env })
  const files = [modelsFile, settingsFile]
  if (delegate && typeof delegate === "object") files.push(mcpFile)
  return {
    file: modelsFile,
    files,
    backup: snapshot.backups?.models || snapshot.backups?.settings || delegation.backup || undefined,
    model: defaultModel,
    models: models.map((model) => model.id),
    harnesses: modelHarnesses(models),
    snapshot: { ...snapshot, appliedAt: new Date().toISOString() },
  }
}

export function removePiDelegation({ previousInfo, env = process.env }) {
  const snapshot = isPlainObject(previousInfo?.snapshot) ? previousInfo.snapshot : null
  const mcpFile = snapshot?.mcp?.file || piMcpFile(env)
  if (!snapshot || !isPlainObject(snapshot.mcp)) return { changed: false, file: mcpFile, snapshot }
  const nextSnapshot = { ...snapshot }
  const result = applyPiDelegation({}, nextSnapshot, null, { file: piModelsFile(env), env })
  return { changed: result.changed, file: mcpFile, backup: result.backup, snapshot: nextSnapshot }
}

export function removePi({ previousInfo, env = process.env }) {
  const modelsFile = piModelsFile(env)
  const settingsFile = piSettingsFile(env)
  const snapshot = isPlainObject(previousInfo?.snapshot) ? previousInfo.snapshot : null
  if (!fs.existsSync(modelsFile) && !fs.existsSync(settingsFile)) {
    // Still clean up the delegation MCP entry when only mcp.json remains.
    if (snapshot && isPlainObject(snapshot.mcp)) {
      const delegation = applyPiDelegation({}, { ...snapshot }, null, { file: modelsFile, env })
      return { changed: delegation.changed, file: modelsFile, backup: delegation.backup }
    }
    return { changed: false, file: modelsFile }
  }
  if (!snapshot) throw new Error(`No saved ATool Pi config snapshot was found in the gateway state for ${modelsFile}.`)
  let changed = false
  let backup
  let removedModelsFile = false
  let removedSettingsFile = false
  if (fs.existsSync(modelsFile)) {
    const modelsDocument = readJsonDocument(modelsFile, { missing: {} })
    const modelsConfig = modelsDocument.value
    const before = JSON.stringify(modelsConfig)
    const providers = modelsConfig.providers
    if (isPlainObject(providers)) {
      for (const [key, hadKey, previousKey] of [
        ["atool", snapshot.hadProvider, snapshot.previousProvider],
        ["atool-gateway", snapshot.hadGatewayProvider, snapshot.previousGatewayProvider],
      ]) {
        if (hadKey && previousKey !== null && previousKey !== undefined) {
          providers[key] = cloneJson(previousKey)
        } else if (hasOwn(providers, key)) {
          delete providers[key]
        }
      }
      if (Object.keys(providers).length === 0) delete modelsConfig.providers
    }
    if (JSON.stringify(modelsConfig) !== before) changed = true
    if (!snapshot.modelsExisted) {
      const rest = { ...modelsConfig }
      delete rest.$schema
      if (Object.keys(rest).length === 0) {
        backup = backUpFile(modelsFile)
        fs.rmSync(modelsFile, { force: true })
        removedModelsFile = true
        changed = true
      }
    }
    if (!removedModelsFile && JSON.stringify(modelsConfig) !== before) {
      backup = backup || backUpFile(modelsFile)
      writeJsonPrivate(modelsFile, modelsConfig, {
        eol: modelsDocument.eol,
        bom: modelsDocument.bom,
        trailingNewline: modelsDocument.trailingNewline,
      })
    }
  }
  if (fs.existsSync(settingsFile)) {
    const settingsDocument = readJsonDocument(settingsFile, { missing: {} })
    const settings = settingsDocument.value
    const before = JSON.stringify(settings)
    if (snapshot.hadDefaultProvider && snapshot.previousDefaultProvider !== null && snapshot.previousDefaultProvider !== undefined) {
      settings.defaultProvider = cloneJson(snapshot.previousDefaultProvider)
    } else {
      delete settings.defaultProvider
    }
    if (snapshot.hadDefaultModel && snapshot.previousDefaultModel !== null && snapshot.previousDefaultModel !== undefined) {
      settings.defaultModel = cloneJson(snapshot.previousDefaultModel)
    } else {
      delete settings.defaultModel
    }
    if (JSON.stringify(settings) !== before) changed = true
    if (!snapshot.settingsExisted && Object.keys(settings).length === 0) {
      backup = backup || backUpFile(settingsFile)
      fs.rmSync(settingsFile, { force: true })
      removedSettingsFile = true
      changed = true
    } else if (!removedSettingsFile && JSON.stringify(settings) !== before) {
      backup = backup || backUpFile(settingsFile)
      writeJsonPrivate(settingsFile, settings, {
        eol: settingsDocument.eol,
        bom: settingsDocument.bom,
        trailingNewline: settingsDocument.trailingNewline,
      })
    }
  }
  if (isPlainObject(snapshot.mcp)) {
    const delegation = applyPiDelegation({}, { ...snapshot }, null, { file: modelsFile, env })
    if (delegation.changed) changed = true
    backup = backup || delegation.backup
  }
  return { changed, file: modelsFile, backup, removedModelsFile, removedSettingsFile }
}

// ---------------------------------------------------------------------------
// Status helpers (used by atool.mjs)
// ---------------------------------------------------------------------------

export function connectorFiles(app, env = process.env) {
  if (app === "hermes") return [hermesConfigFile(env)]
  if (app === "openclaw") return [openclawConfigFile(env)]
  if (app === "pi") return [piModelsFile(env), piSettingsFile(env), piMcpFile(env)]
  return []
}
