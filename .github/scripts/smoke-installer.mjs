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
const fakeHome = path.join(work, "home")
fs.mkdirSync(fakeHome, { recursive: true })

function run(args) {
  const result = spawnSync(process.execPath, [INSTALLER, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome },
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

  // A stale intro marker is cleared by install so the welcome intro appears
  // once after installation/update.
  const introMarker = path.join(configDir, "antigravity-intro.json")
  fs.writeFileSync(introMarker, '{"version":1,"lastShownVersion":"0.5.1"}\n', "utf8")
  // Install with transport override.
  run(["install", "--config-dir", configDir, "--transport", "acp", "--no-reload"])
  assert.ok(!fs.existsSync(introMarker), "install clears the intro marker so the intro shows once after install")
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"))
  const target = path.join(configDir, "antigravity-local")
  const guiLink = path.join(configDir, "node_modules", "opencode-antigravity-local")
  assert.ok(fs.existsSync(path.join(target, "provider", "provider.mjs")), "provider.mjs copied")
  assert.ok(fs.existsSync(path.join(target, "gui", "plugin.toml")), "Desktop GUI manifest copied")
  assert.ok(fs.existsSync(path.join(target, "scripts", "opencode-delegate.mjs")), "OpenCode delegation wrapper copied")
  const bridgePlugin = path.join(fakeHome, ".gemini", "config", "plugins", "atool-opencode-bridge")
  assert.ok(fs.existsSync(path.join(bridgePlugin, "plugin.json")), "Antigravity bridge plugin installed in the user plugins root")
  const bridgeSkill = fs.readFileSync(path.join(bridgePlugin, "skills", "opencode-delegate", "SKILL.md"), "utf8")
  assert.ok(bridgeSkill.includes(path.join(target, "scripts", "opencode-delegate.mjs").replace(/\\/g, "/")), "bridge skill points at the installed wrapper")
  assert.ok(!bridgeSkill.includes("{{OPENCODE_DELEGATE_WRAPPER}}"), "bridge skill placeholders replaced")
  assert.ok(fs.lstatSync(guiLink).isSymbolicLink(), "Desktop GUI package link created")
  assert.equal(
    path.resolve(fs.realpathSync(guiLink)),
    path.resolve(fs.realpathSync(target)),
    "Desktop GUI link resolves to the installed copy",
  )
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
  assert.match(check.stdout, /Desktop GUI plugin linked/, "check reports the Desktop GUI package link")
  assert.match(check.stdout, /Antigravity OpenCode bridge installed/, "check reports the Antigravity bridge plugin")

  // Uninstall removes the app, provider and companion plugin but keeps unrelated config.
  fs.writeFileSync(introMarker, '{"version":1,"lastShownVersion":"0.5.2"}\n', "utf8")
  run(["uninstall", "--config-dir", configDir, "--no-reload"])
  assert.ok(!fs.existsSync(introMarker), "uninstall removes the intro marker")
  const cleaned = JSON.parse(fs.readFileSync(configPath, "utf8"))
  assert.equal(cleaned.providers?.antigravity, undefined, "antigravity provider removed")
  assert.equal(cleaned.providers.other.name, "Other", "other provider preserved")
  assert.deepEqual(cleaned.plugins, [{ package: "some-other-plugin" }], "other plugins preserved")
  assert.ok(!fs.existsSync(target), "installed folder removed")
  assert.ok(!fs.existsSync(guiLink), "Desktop GUI package link removed")
  assert.ok(!fs.existsSync(bridgePlugin), "Antigravity bridge plugin removed on uninstall")
  assert.ok(!fs.existsSync(path.join(configDir, "node_modules")), "empty node_modules folder removed")
  console.log("SMOKE OK", process.platform)
} finally {
  fs.rmSync(work, { recursive: true, force: true })
}
