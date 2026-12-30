#!/usr/bin/env node
// Audits .github/workflows/validate.yml so new scripts, CLI flags and
// documented environment variables cannot silently skip CI coverage.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const workflow = fs.readFileSync(path.join(ROOT, ".github", "workflows", "validate.yml"), "utf8")

function walk(dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".git") continue
      out.push(...walk(full))
    } else {
      out.push(full)
    }
  }
  return out
}

function toPosix(file) {
  return file.split(path.sep).join("/")
}

function globToRegExp(glob) {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, ".*").replace(/\*/g, "[^/]*")
  return new RegExp(`^${escaped}$`)
}

// 1. Every smoke script must be syntax-checked and actually run by validate.yml.
const smokeDir = path.join(ROOT, ".github", "scripts")
const smokeScripts = fs
  .readdirSync(smokeDir)
  .filter((name) => /^smoke-.*\.(?:mjs|cjs)$/.test(name))
  .sort()
assert.ok(smokeScripts.length >= 15, "smoke test scripts are present")
for (const name of smokeScripts) {
  assert.ok(workflow.includes(`node --check .github/scripts/${name}`), `validate.yml syntax-checks ${name}`)
  assert.ok(workflow.includes(`run: node .github/scripts/${name}`), `validate.yml runs ${name}`)
}

// 2. Every JS-like file shipped in app/ and docs/ must be syntax-checked by
//    either an explicit line or a `for file in <dir>/*.<ext>` loop.
const loopGlobs = []
for (const match of workflow.matchAll(/for file in ([^;]+); do node --check "\$file"; done/g)) {
  loopGlobs.push(...match[1].trim().split(/\s+/).map(globToRegExp))
}
const jsFiles = [
  ...walk(path.join(ROOT, "app")),
  path.join(ROOT, "install.mjs"),
  path.join(ROOT, "atool.mjs"),
  // Vendored snippets under docs/demo/opencode/snippets are third-party bundles.
  path.join(ROOT, "docs", "site.js"),
  path.join(ROOT, "docs", "atool-bootstrap.mjs"),
  path.join(ROOT, "docs", "demo", "opencode", "sw.js"),
  path.join(ROOT, "docs", "demo", "opencode", "mock-api.js"),
  path.join(ROOT, "docs", "demo", "opencode", "mock-fixtures.js"),
]
  .filter((file) => /\.(?:mjs|cjs|js)$/.test(file))
  .map(toPosix)
const missingSyntax = jsFiles.filter((rel) => {
  const relative = toPosix(path.relative(ROOT, path.join(rel)))
  return !workflow.includes(`node --check ${relative}`) && !loopGlobs.some((regex) => regex.test(relative))
})
assert.deepEqual(missingSyntax, [], `these JS files are not syntax-checked by validate.yml: ${missingSyntax.join(", ")}`)

// 3. Every flag documented in the gateway help must be handled in parseArgs().
const argsModule = fs.readFileSync(path.join(ROOT, "app", "scripts", "gateway", "args.mjs"), "utf8")
const usageStart = argsModule.indexOf("function usage()")
const parseStart = argsModule.indexOf("function parseArgs(")
assert.ok(usageStart >= 0 && parseStart > usageStart, "args.mjs defines usage() before parseArgs()")
const usageText = argsModule.slice(usageStart, parseStart)
const parseText = argsModule.slice(parseStart)
const flags = [...new Set(usageText.match(/--[a-z][a-z0-9-]*/g) ?? [])]
assert.ok(flags.length > 40, "gateway help documents its CLI flags")
// Help prose also mentions command families as `--configure/--direct/--hybrid`.
const PROSE_PLACEHOLDERS = new Set(["--configure", "--direct", "--hybrid", "--help"])
for (const flag of flags) {
  if (PROSE_PLACEHOLDERS.has(flag)) continue
  assert.ok(parseText.includes(`"${flag}"`), `parseArgs() handles documented flag ${flag}`)
}

// 4. Every environment variable documented in gateway help must exist in code.
const sourceFiles = walk(path.join(ROOT, "app")).filter((file) => /\.(?:mjs|cjs|js|ts|tsx)$/.test(file))
const sourceText = sourceFiles.map((file) => fs.readFileSync(file, "utf8")).join("\n")
const documentedEnvs = [...new Set(usageText.match(/ATOOL_[A-Z0-9_]+/g) ?? [])]
for (const name of documentedEnvs) {
  assert.ok(sourceText.includes(name), `documented environment variable ${name} is used in code`)
}

// 6. Bundles must stay built from this repo's sources (no foreign dev-machine paths),
//    and the catalog bundle must include the shared killTree/timeout helpers.
const providerBundle = fs.readFileSync(path.join(ROOT, "app", "provider", "provider.mjs"), "utf8")
assert.ok(providerBundle.includes("getDirectManager"), "provider.mjs exports getDirectManager")
assert.ok(!providerBundle.includes("../../dev/opencode-antigravity-local"), "provider.mjs was not built from a foreign dev checkout")
const catalogBundle = fs.readFileSync(path.join(ROOT, "app", "provider", "antigravity-catalog.mjs"), "utf8")
assert.ok(catalogBundle.includes("syncAntigravityCatalog"), "antigravity-catalog.mjs exports syncAntigravityCatalog")
assert.ok(catalogBundle.includes("function killTree"), "antigravity-catalog.mjs includes the shared killTree helper")

// 5. Every smoke script must contain real assertions (not an empty placeholder).
for (const name of smokeScripts) {
  const text = fs.readFileSync(path.join(smokeDir, name), "utf8")
  assert.match(text, /\bassert\.|check\(|PASS|passed|OK/, `${name} contains test assertions`)
}

console.log(`OK validate audit (${smokeScripts.length} smoke scripts, ${jsFiles.length} JS files, ${flags.length} flags, ${documentedEnvs.length} env vars)`)
