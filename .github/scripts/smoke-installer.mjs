#!/usr/bin/env node
// Cross-platform smoke test for install.mjs. Uses temporary directories only.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const INSTALLER = path.join(ROOT, "install.mjs")
const work = fs.mkdtempSync(path.join(os.tmpdir(), "atool-smoke-"))

function run(args) {
  const result = spawnSync(process.execPath, [INSTALLER, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    windowsHide: true,
  })
  if (result.status !== 0) {
    throw new Error(`install.mjs ${args.join(" ")} failed (${result.status}):\n${result.stdout}\n${result.stderr}`)
  }
  return result
}

try {
  // Installer tests run without network access; do not invoke OpenCode reload here.
  const configDir = path.join(work, "config")
  fs.mkdirSync(configDir, { recursive: true })
  const configPath = path.join(configDir, "opencode.jsonc")
  fs.writeFileSync(
    configPath,
    `{
  // existing user config with JSONC comment
  "providers": {
    "other": { "name": "Other" },
    "antigravity": {
      "name": "Antigravity",
      "package": "file:///old/antigravity-local/provider/provider.mjs",
      "settings": { "autoApprovePermissions": true },
      "models": {}
    }
  },
  "plugins": [
    "opencode-antigravity-auth@1.0.0",
    {
      "package": "opencode-antigravity-local",
      "options": {
        "tui": {
          "palette": false,
          "shortcuts": { "*": false, "mode": "<leader>m" }
        }
      }
    },
    { "package": "some-other-plugin" },
  ],
}
`,
    "utf8",
  )

  // Install with transport override.
  run(["install", "--config-dir", configDir, "--transport", "acp", "--no-reload"])
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"))
  const target = path.join(configDir, "antigravity-local")
  assert.ok(fs.existsSync(path.join(target, "provider", "provider.mjs")), "provider.mjs copied")
  assert.equal(config.providers.other.name, "Other", "unrelated provider preserved")
  assert.equal(
    config.providers.antigravity.package,
    "aisdk:antigravity-local",
    "legacy file:// provider migrated to the AI SDK provider id",
  )
  assert.deepEqual(config.providers.antigravity.models, {}, "models are dynamic")
  assert.equal(config.plugins.length, 2, "old antigravity plugins removed and other plugin preserved")
  assert.deepEqual(config.plugins[0], { package: "some-other-plugin" })
  assert.equal(config.plugins[1].options.transport, "acp")
  assert.equal(config.plugins[1].options.companionOnly, true)
  assert.deepEqual(
    config.plugins[1].options.tui,
    { palette: false, shortcuts: { "*": false, mode: "<leader>m" } },
    "custom tui options preserved across install",
  )
  assert.ok(
    fs.readdirSync(configDir).some((name) => name.startsWith("opencode.jsonc.atool-") && name.endsWith(".bak")),
    "timestamped backup created",
  )

  // Update preserves the existing transport and custom plugin options.
  run(["install", "--config-dir", configDir, "--no-reload"])
  const updated = JSON.parse(fs.readFileSync(configPath, "utf8"))
  assert.equal(updated.plugins[1].options.transport, "acp", "existing transport preserved")
  assert.deepEqual(
    updated.plugins[1].options.tui,
    { palette: false, shortcuts: { "*": false, mode: "<leader>m" } },
    "custom tui options preserved across update",
  )

  // Check exits successfully even without opencode/agy installed.
  const check = run(["check", "--config-dir", configDir])
  assert.match(check.stdout, /AI SDK plugin route/, "check recognizes the AI SDK provider package")

  // Uninstall removes the app, provider and companion plugin but keeps unrelated config.
  run(["uninstall", "--config-dir", configDir, "--no-reload"])
  const cleaned = JSON.parse(fs.readFileSync(configPath, "utf8"))
  assert.equal(cleaned.providers?.antigravity, undefined, "antigravity provider removed")
  assert.equal(cleaned.providers.other.name, "Other", "other provider preserved")
  assert.deepEqual(cleaned.plugins, [{ package: "some-other-plugin" }], "other plugins preserved")
  assert.ok(!fs.existsSync(target), "installed folder removed")
  console.log("SMOKE OK", process.platform)
} finally {
  fs.rmSync(work, { recursive: true, force: true })
}
