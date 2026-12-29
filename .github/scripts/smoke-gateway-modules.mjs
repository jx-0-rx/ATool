// Static and load-time integrity checks for the modular gateway under
// app/scripts/gateway/ and its CLI entry point opencode-gateway.mjs.

import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const GATEWAY_DIR = path.join(ROOT, "app", "scripts", "gateway")
const GATEWAY_ENTRY = path.join(ROOT, "app", "scripts", "opencode-gateway.mjs")

function stripCode(source) {
  let out = ""
  let i = 0
  const isIdent = (c) => /[A-Za-z0-9_$]/.test(c)

  function readCode(stopAtBrace) {
    let depth = 0
    while (i < source.length) {
      const c = source[i]
      const n = source[i + 1]
      if (c === "/" && n === "/") {
        i += 2
        while (i < source.length && source[i] !== "\n") i++
        out += "\n"
        continue
      }
      if (c === "/" && n === "*") {
        i += 2
        while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i++
        i = Math.min(source.length, i + 2)
        out += " "
        continue
      }
      if (c === '"' || c === "'") {
        const quote = c
        i++
        while (i < source.length) {
          if (source[i] === "\\") {
            i += 2
            continue
          }
          if (source[i] === quote) {
            i++
            break
          }
          if (source[i] === "\n") break
          i++
        }
        out += " "
        continue
      }
      if (c === "`") {
        i++
        while (i < source.length) {
          if (source[i] === "\\") {
            i += 2
            continue
          }
          if (source[i] === "`") {
            i++
            break
          }
          if (source[i] === "$" && source[i + 1] === "{") {
            i += 2
            out += " "
            readCode(true)
            out += " "
            continue
          }
          i++
        }
        out += " "
        continue
      }
      if (stopAtBrace) {
        if (c === "{") depth++
        else if (c === "}") {
          if (depth === 0) {
            i++
            return
          }
          depth--
        }
      }
      if (isIdent(c)) {
        let id = ""
        while (i < source.length && isIdent(source[i])) id += source[i++]
        out += id
        continue
      }
      out += c
      i++
    }
  }

  readCode(false)
  return out
}

function parseImports(source) {
  const imported = new Set()
  const relativeGatewayImports = []
  for (const match of source.matchAll(/import\s+(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g)) {
    const stmt = match[0]
    const specifier = match[1]
    const braces = stmt.match(/\{([\s\S]*?)\}/)
    const names = []
    if (braces) {
      for (const raw of braces[1].split(",")) {
        const cleaned = raw.trim()
        if (!cleaned) continue
        const [original, local = original] = cleaned.split(/\s+as\s+/)
        imported.add(local.trim())
        names.push(original.trim())
      }
    }
    const defaultMatch = stmt.match(/^import\s+([A-Za-z_$][\w$]*)\s*(?:,|from)/)
    if (defaultMatch) imported.add(defaultMatch[1])
    relativeGatewayImports.push({ specifier, names })
  }
  return { imported, relativeGatewayImports }
}

function topLevelDeclarations(stripped) {
  const names = new Set()
  for (const match of stripped.matchAll(/(?:^|[;{}\n])\s*(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g)) {
    names.add(match[1])
  }
  for (const match of stripped.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g)) {
    names.add(match[1])
  }
  return names
}

function referencedIdentifiers(stripped) {
  const withoutKeys = stripped
    .replace(/\.[A-Za-z_$][\w$]*/g, ".")
    .replace(/([{,]\s*)[A-Za-z_$][\w$]*(\s*:)/g, "$1$2")
  const names = new Set()
  for (const match of withoutKeys.matchAll(/[A-Za-z_$][\w$]*/g)) names.add(match[0])
  return names
}

const files = fs
  .readdirSync(GATEWAY_DIR)
  .filter((name) => name.endsWith(".mjs"))
  .sort()
assert.ok(files.length >= 10, "gateway modules are present")

const exportsByFile = new Map()
for (const file of files) {
  const mod = await import(pathToFileURL(path.join(GATEWAY_DIR, file)).href)
  const names = new Set(Object.keys(mod))
  assert.ok(names.size > 0, `${file} exports at least one binding`)
  exportsByFile.set(file, names)
}
for (const [file, expected] of Object.entries({
  "args.mjs": ["parseArgs", "usage"],
  "antigravity.mjs": ["connectAntigravity", "writeAntigravityConfig", "removeAntigravityConfig"],
  "anthropic.mjs": ["handleAnthropicMessages"],
  "catalog.mjs": ["discoverOpenCodeCatalog", "isTextOnlyBridge"],
  "conformance.mjs": ["buildConformanceMatrix", "formatConformanceMatrix", "validateConformanceMatrix"],
  "constants.mjs": ["ALL_PROVIDERS", "CODEX_PROVIDER_ID", "SERVICE_NAME"],
  "gemini-inbound.mjs": ["handleGeminiGenerate", "parseGeminiModelPath"],
  "http-util.mjs": ["authorized", "readJsonBody", "sessionIdFor"],
  "local-providers.mjs": ["loadFallbackProviders", "parseJsonc", "readLocalProviderConfig"],
  "models.mjs": ["openCodeCatalogCost", "mapOpenCodeCatalogModel"],
  "responses-upstream.mjs": ["buildResponsesUpstreamRequest", "relayResponsesUpstream"],
  "persisted-env.mjs": ["setPersistedUserEnv", "readJsonFileSafe"],
  "providers.mjs": ["resolveProviderCredentials", "detectProviderProtocol"],
  "responses.mjs": ["handleResponses"],
  "server.mjs": ["createGatewayServer", "listen", "closeServer"],
  "state.mjs": ["readGatewayState", "gatewayBaseUrl"],
  "util.mjs": ["wildcardPattern", "tomlString"],
})) {
  for (const name of expected) assert.ok(exportsByFile.get(file)?.has(name), `${file} exports ${name}`)
}

const allExports = new Map()
for (const [file, names] of exportsByFile) {
  for (const name of names) {
    assert.ok(!allExports.has(name), `duplicate gateway export ${name} in ${file}`)
    allExports.set(name, file)
  }
}

const checkFiles = [
  ...files.map((file) => ({ file, full: path.join(GATEWAY_DIR, file), label: `gateway/${file}` })),
  { file: "opencode-gateway.mjs", full: GATEWAY_ENTRY, label: "opencode-gateway.mjs" },
]
for (const { file, full, label } of checkFiles) {
  const source = fs.readFileSync(full, "utf8")
  const stripped = stripCode(source)
  const { imported, relativeGatewayImports } = parseImports(source)
  for (const { specifier, names } of relativeGatewayImports) {
    const target =
      file !== "opencode-gateway.mjs"
        ? specifier.startsWith("./") && fs.existsSync(path.join(GATEWAY_DIR, specifier))
          ? specifier.slice(2)
          : null
        : specifier.startsWith("./gateway/")
          ? specifier.slice("./gateway/".length)
          : null
    if (!target) continue
    const targetExports = exportsByFile.get(target)
    assert.ok(targetExports, `${label} imports an existing gateway module ${specifier}`)
    for (const name of names) assert.ok(targetExports.has(name), `${label} imports ${name} from ${specifier}`)
  }
  const declared = topLevelDeclarations(stripped)
  const referenced = referencedIdentifiers(stripped)
  for (const [name, owner] of allExports) {
    if (owner === file) continue
    if (!referenced.has(name)) continue
    if (imported.has(name) || declared.has(name)) continue
    assert.fail(`${label} uses ${name} from ${owner} without importing it`)
  }
}

const workflow = fs.readFileSync(path.join(ROOT, ".github", "workflows", "validate.yml"), "utf8")
assert.match(workflow, /for file in app\/scripts\/gateway\/\*\.mjs; do node --check "\$file"; done/, "validate.yml syntax-checks every gateway module")
assert.ok(workflow.includes("node .github/scripts/smoke-gateway-modules.mjs"), "validate.yml runs the gateway module integrity smoke test")
for (const file of files) {
  assert.ok(workflow.includes(`'app/scripts/gateway/${file}'`), `validate.yml required files include gateway/${file}`)
}

// Every module must be reachable from the CLI entry point.
const entrySource = fs.readFileSync(GATEWAY_ENTRY, "utf8")
const reachable = new Set()
function visit(source, isEntry) {
  for (const match of source.matchAll(/from\s+["'](.+?)["']/g)) {
    const specifier = match[1]
    let file = null
    if (isEntry && specifier.startsWith("./gateway/")) file = specifier.slice("./gateway/".length)
    else if (!isEntry && specifier.startsWith("./")) file = specifier.slice(2)
    if (!file || !exportsByFile.has(file) || reachable.has(file)) continue
    reachable.add(file)
    visit(fs.readFileSync(path.join(GATEWAY_DIR, file), "utf8"), false)
  }
}
visit(entrySource, true)
for (const file of files) assert.ok(reachable.has(file), `gateway/${file} is imported from opencode-gateway.mjs (directly or transitively)`)

// Behaviour checks for the CLI parser, including flags not covered by the
// end-to-end gateway smoke test (platform-only actions and connector toggles).
const { parseArgs, usage } = await import(pathToFileURL(path.join(GATEWAY_DIR, "args.mjs")).href)
const { detectProviderProtocol, resolveCatalogRoute, resolveProviderCredentials } = await import(pathToFileURL(path.join(GATEWAY_DIR, "providers.mjs")).href)
const { isLocalBaseUrl, resolveTemplateString, tomlString, wildcardPattern } = await import(pathToFileURL(path.join(GATEWAY_DIR, "util.mjs")).href)
const { parseJsonc } = await import(pathToFileURL(path.join(GATEWAY_DIR, "local-providers.mjs")).href)

const savedEnv = { ...process.env }
const parseEnvKeys = [
  "ATOOL_OPENCODE_GATEWAY_PROVIDER",
  "ATOOL_OPENCODE_GATEWAY_MODELS",
  "ATOOL_OPENCODE_GATEWAY_PROVIDERS",
  "ATOOL_OPENCODE_GATEWAY_EXCLUDE_PROVIDERS",
  "ATOOL_ANTIGRAVITY_ACP_MODE",
  "ATOOL_CODEX_MODEL",
  "ATOOL_AGENT_MODEL",
  "ATOOL_INCLUDE_ANTIGRAVITY",
  "ATOOL_ANTIGRAVITY_MODEL_ONLY",
  "ATOOL_DIRECT_CLAUDE_MODEL",
  "ATOOL_OPENCODE_GATEWAY_API_KEY",
  "ATOOL_OPENCODE_GATEWAY_BASE_URL",
  "ATOOL_OPENCODE_GATEWAY_ORG_ID",
]
try {
  for (const key of parseEnvKeys) delete process.env[key]
  const defaults = parseArgs([])
  assert.equal(defaults.provider, "opencode-go")
  assert.equal(defaults.host, "127.0.0.1")
  assert.equal(defaults.maxModels, Infinity)
  assert.equal(defaults.antigravityAcpMode, "accept-edits")
  assert.equal(defaults.delegate, false)
  assert.equal(defaults.noDelegate, false)

  const coverageFlags = parseArgs([
    "--antigravity-acp-mode", "plan",
    "--antigravity-model-only",
    "--opencode-acp",
    "--conformance",
    "--exclude-providers", "lmstudio,anthropic",
    "--max-models", "3",
    "--new-window",
    "--reload-antigravity",
    "--restart-antigravity",
    "--shortcuts",
    "--remove-shortcuts",
    "--refresh-openclaw",
    "--undelegate-openclaw",
    "--no-delegate",
    "--sync-antigravity-catalog",
    "--delegate",
    "--mcp-roots", `root-a${path.delimiter}root-b`,
    "--json",
    "--doctor",
    "--provider", "all",
    "--models", "a,b",
    "--providers", "x,y",
  ])
  assert.equal(coverageFlags.antigravityAcpMode, "plan")
  assert.equal(coverageFlags.antigravityModelOnly, true)
  assert.equal(coverageFlags.openCodeAcp, true)
  assert.equal(coverageFlags.conformance, true)
  assert.deepEqual(coverageFlags.excludeProviders, ["lmstudio", "anthropic"])
  assert.equal(coverageFlags.maxModels, 3)
  assert.equal(coverageFlags.newWindow, true)
  assert.equal(coverageFlags.reloadAntigravity, true)
  assert.equal(coverageFlags.restartAntigravity, true)
  assert.equal(coverageFlags.shortcuts, true)
  assert.equal(coverageFlags.removeShortcuts, true)
  assert.equal(coverageFlags.refreshOpenClaw, true)
  assert.equal(coverageFlags.undelegateOpenClaw, true)
  assert.equal(coverageFlags.noDelegate, true)
  assert.equal(coverageFlags.syncAntigravityCatalog, true)
  assert.equal(coverageFlags.delegate, true)
  assert.equal(coverageFlags.mcpRoots, `root-a${path.delimiter}root-b`)
  assert.equal(coverageFlags.json, true)
  assert.equal(coverageFlags.doctor, true)
  assert.equal(coverageFlags.provider, "all")
  assert.deepEqual(coverageFlags.modelsFilter, ["a", "b"])
  assert.deepEqual(coverageFlags.providersFilter, ["x", "y"])

  // Each flag must be accepted on its own (not only when combined).
  for (const [flag, property] of Object.entries({
    "--antigravity-model-only": "antigravityModelOnly",
    "--opencode-acp": "openCodeAcp",
    "--conformance": "conformance",
    "--new-window": "newWindow",
    "--reload-antigravity": "reloadAntigravity",
    "--restart-antigravity": "restartAntigravity",
    "--shortcuts": "shortcuts",
    "--remove-shortcuts": "removeShortcuts",
    "--refresh-openclaw": "refreshOpenClaw",
    "--undelegate-openclaw": "undelegateOpenClaw",
    "--no-delegate": "noDelegate",
    "--sync-antigravity-catalog": "syncAntigravityCatalog",
  })) {
    const parsed = parseArgs([flag])
    assert.equal(parsed[property], true, `${flag} sets ${property}`)
  }

  const withEnv = { ...process.env }
  try {
    process.env.ATOOL_OPENCODE_GATEWAY_PROVIDER = "opencode"
    process.env.ATOOL_OPENCODE_GATEWAY_MODELS = "m1,m2"
    process.env.ATOOL_OPENCODE_GATEWAY_PROVIDERS = "lmstudio,acme"
    process.env.ATOOL_OPENCODE_GATEWAY_EXCLUDE_PROVIDERS = "anthropic"
    process.env.ATOOL_ANTIGRAVITY_ACP_MODE = "auto"
    process.env.ATOOL_ANTIGRAVITY_MODEL_ONLY = "1"
    process.env.ATOOL_CODEX_MODEL = "codex/gpt-6-luna"
    process.env.ATOOL_AGENT_MODEL = "lmstudio/local-model"
    process.env.ATOOL_INCLUDE_ANTIGRAVITY = "1"
    process.env.ATOOL_DIRECT_CLAUDE_MODEL = "deepseek-v4.1-flash"
    process.env.ATOOL_OPENCODE_GATEWAY_API_KEY = "env-token"
    process.env.ATOOL_OPENCODE_GATEWAY_BASE_URL = "https://env.example.test/v1"
    process.env.ATOOL_OPENCODE_GATEWAY_ORG_ID = "env-org"
    const fromEnv = parseArgs([])
    assert.equal(fromEnv.provider, "opencode")
    assert.deepEqual(fromEnv.modelsFilter, ["m1", "m2"])
    assert.deepEqual(fromEnv.providersFilter, ["lmstudio", "acme"])
    assert.deepEqual(fromEnv.excludeProviders, ["anthropic"])
    assert.equal(fromEnv.antigravityAcpMode, "auto")
    assert.equal(fromEnv.antigravityModelOnly, true)
    assert.equal(fromEnv.codexModel, "codex/gpt-6-luna")
    assert.equal(fromEnv.agentModel, "lmstudio/local-model")
    assert.equal(fromEnv.includeAntigravity, true)
    assert.equal(fromEnv.directModel, "deepseek-v4.1-flash")
    const creds = await resolveProviderCredentials("opencode-go")
    assert.equal(creds.source, "environment")
    assert.equal(creds.token, "env-token")
    assert.equal(creds.baseURL, "https://env.example.test/v1")
    assert.equal(creds.headers["x-opencode-org-id"], "env-org")
  } finally {
    for (const key of parseEnvKeys) {
      if (withEnv[key] === undefined) delete process.env[key]
      else process.env[key] = withEnv[key]
    }
  }

  assert.throws(() => parseArgs(["--nope"]), /unknown argument/)
  assert.throws(() => parseArgs(["--provider", "bad provider"]), /invalid provider/)
  assert.throws(() => parseArgs(["--max-models", "0"]), /--max-models requires a number >= 1/)
  assert.throws(() => parseArgs(["--antigravity-acp-mode", "bogus"]), /Invalid --antigravity-acp-mode/)
  assert.throws(() => parseArgs(["--mcp-roots"]), /--mcp-roots requires/)
  assert.deepEqual(parseArgs(["--launch-agy", "--", "--print=hi"]).agyArgs, ["--print=hi"])
  const helpText = usage()
  assert.match(helpText, /--antigravity-acp-mode MODE/)
  assert.match(helpText, /--sync-antigravity-catalog/)
} finally {
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key]
  Object.assign(process.env, savedEnv)
}

// Pure provider/util behaviour checks that do not need a mock server.
assert.deepEqual(detectProviderProtocol("claude-agent", {}, {}, {}), { protocol: "opencode-session" })
assert.equal(detectProviderProtocol("antigravity", {}, {}, {}).protocol, "unsupported")
assert.equal(detectProviderProtocol("anthropic", {}, {}, {}).protocol, "anthropic-messages")
assert.equal(detectProviderProtocol("google", {}, {}, {}).protocol, "google-gemini")
assert.equal(detectProviderProtocol("opencode-go", {}, {}, {}).protocol, "openai-chat")
assert.equal(detectProviderProtocol("openrouter", {}, {}, {}).protocol, "openai-chat")
assert.equal(resolveCatalogRoute({
  providerId: "claude-agent",
  protocolInfo: { protocol: "opencode-session" },
  providerConfig: {},
  configProvider: {},
  model: {},
  activeCredentials: new Map(),
}).protocol, "opencode-session")
assert.equal(isLocalBaseUrl("http://127.0.0.1:1234/v1"), true)
assert.equal(isLocalBaseUrl("https://api.example.com/v1"), false)
assert.equal(resolveTemplateString("{env:MISSING_VAR}", {}).unresolved, true)
assert.equal(resolveTemplateString("${TEST_TEMPLATE_VALUE}", { TEST_TEMPLATE_VALUE: "ok" }).value, "ok")
assert.equal(tomlString('a "b" \\ c'), '"a \\"b\\" \\\\ c"')
assert.equal(wildcardPattern("opencode-go/*").test("opencode-go/deepseek-v4.1-flash"), true)
assert.deepEqual(
  parseJsonc(`{
    // JSON5-lite: comments, single quotes, unquoted keys, trailing commas
    providers: { acme: { name: 'Acme', models: [ 'one', 'two', ], enabled: true, }, },
  }`),
  { providers: { acme: { name: "Acme", models: ["one", "two"], enabled: true } } },
)
assert.throws(() => parseJsonc("{ broken: "), /Unexpected end|Expected/)

console.log(`OK gateway modules (${files.length} modules)`)
