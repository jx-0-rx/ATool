#!/usr/bin/env node
// Cross-platform smoke test for install.mjs. Uses temporary directories only.
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const INSTALLER = path.join(ROOT, "install.mjs")
const work = fs.mkdtempSync(path.join(os.tmpdir(), "atool-smoke-"))
const fakeHome = path.join(work, "home")
fs.mkdirSync(fakeHome, { recursive: true })

function run(args, env = {}) {
  const result = spawnSync(process.execPath, [INSTALLER, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome, APPDATA: path.join(fakeHome, "AppData", "Roaming"), ATOOL_NO_CLI_LINK: "1", ATOOL_NO_CONNECT: "1", ...env },
  })
  if (result.status !== 0) {
    throw new Error(`install.mjs ${args.join(" ")} failed (${result.status}):\n${result.stdout}\n${result.stderr}`)
  }
  return result
}

function runAsync(args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [INSTALLER, ...args], { cwd: ROOT, env, windowsHide: true })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk) => (stdout += chunk))
    child.stderr.on("data", (chunk) => (stderr += chunk))
    child.on("error", reject)
    child.on("close", (status) => resolve({ status, stdout, stderr }))
  })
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

  // The welcome intro marker is kept across installs, updates and uninstalls:
  // the intro is shown once ever.
  const introMarker = path.join(configDir, "antigravity-intro.json")
  fs.writeFileSync(introMarker, '{"version":1,"shown":true,"shownVersion":"0.5.1"}\n', "utf8")
  // An unrelated personal Claude Code skill must survive install/uninstall.
  const otherClaudeSkill = path.join(fakeHome, ".claude", "skills", "other-skill", "SKILL.md")
  fs.mkdirSync(path.dirname(otherClaudeSkill), { recursive: true })
  fs.writeFileSync(otherClaudeSkill, "---\nname: other-skill\ndescription: keep me\n---\n", "utf8")
  // An unrelated personal Codex skill must survive install/uninstall too.
  const otherCodexSkill = path.join(fakeHome, ".codex", "skills", "other-skill", "SKILL.md")
  fs.mkdirSync(path.dirname(otherCodexSkill), { recursive: true })
  fs.writeFileSync(otherCodexSkill, "---\nname: other-skill\ndescription: keep me\n---\n", "utf8")
  // Fresh install without --transport defaults to ACP (official agy acp); Direct is opt-in.
  run(["install", "--config-dir", configDir, "--no-reload"])
  assert.ok(fs.existsSync(introMarker) && fs.readFileSync(introMarker, "utf8").includes("0.5.1"), "install keeps the intro marker so the intro is not shown again")
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"))
  const target = path.join(configDir, "antigravity-local")
  const guiLink = path.join(configDir, "node_modules", "opencode-antigravity-local")
  assert.ok(fs.existsSync(path.join(target, "provider", "provider.mjs")), "provider.mjs copied")
  assert.ok(fs.existsSync(path.join(target, "gui", "plugin.toml")), "Desktop GUI manifest copied")
  assert.ok(fs.existsSync(path.join(target, "src", "gateway-bridge.ts")), "OpenCode gateway bridge plugin copied")
  assert.ok(fs.existsSync(path.join(target, "src", "inprocess-chat-model.ts")), "In-process AI SDK chat model adapter copied")
  assert.ok(fs.existsSync(path.join(target, "src", "inprocess-providers.ts")), "In-process Codex/ChatGPT providers copied")
  assert.ok(fs.existsSync(path.join(target, "scripts", "opencode-delegate.mjs")), "OpenCode delegation wrapper copied")
  assert.ok(fs.existsSync(path.join(target, "scripts", "antigravity-delegate.mjs")), "Antigravity delegation wrapper copied")
  assert.ok(fs.existsSync(path.join(target, "scripts", "claude-code-delegate.mjs")), "Claude Code delegation wrapper copied")
  assert.ok(fs.existsSync(path.join(target, "scripts", "codex-delegate.mjs")), "Codex delegation wrapper copied")
  assert.ok(fs.existsSync(path.join(target, "scripts", "codex-atool.mjs")), "Codex ATool launcher copied")
  assert.ok(fs.existsSync(path.join(target, "scripts", "codex-runtime.mjs")), "Codex runtime copied")
  assert.ok(fs.existsSync(path.join(target, "scripts", "codex-harness.mjs")), "Codex full-harness bridge copied")
  assert.ok(fs.existsSync(path.join(target, "scripts", "opencode-harness.mjs")), "OpenCode full-harness bridge copied")
  assert.ok(fs.existsSync(path.join(target, "scripts", "antigravity-harness.mjs")), "Antigravity ACP bridge copied")
  assert.ok(fs.existsSync(path.join(target, "scripts", "agy-google-dir.mjs")), "Antigravity Google directory helper copied")
  assert.ok(fs.existsSync(path.join(target, "scripts", "claude-launch.mjs")), "Claude Code launcher copied")
  assert.ok(fs.existsSync(path.join(target, "scripts", "codex-launch.mjs")), "Codex launcher copied")
  assert.ok(fs.existsSync(path.join(target, "scripts", "opencode-gateway.mjs")), "OpenCode gateway script copied")
  assert.ok(fs.existsSync(path.join(target, "scripts", "opencode-gateway-adapters.mjs")), "OpenCode gateway adapters copied")
  const bridgePlugin = path.join(fakeHome, ".gemini", "config", "plugins", "atool-opencode-bridge")
  assert.ok(fs.existsSync(path.join(bridgePlugin, "plugin.json")), "Antigravity bridge plugin installed in the user plugins root")
  const bridgeSkill = fs.readFileSync(path.join(bridgePlugin, "skills", "opencode-delegate", "SKILL.md"), "utf8")
  assert.ok(bridgeSkill.includes(path.join(target, "scripts", "opencode-delegate.mjs").replace(/\\/g, "/")), "bridge skill points at the installed wrapper")
  assert.ok(!bridgeSkill.includes("{{OPENCODE_DELEGATE_WRAPPER}}"), "bridge skill placeholders replaced")
  const claudeAgySkill = fs.readFileSync(path.join(bridgePlugin, "skills", "claude-code-delegate", "SKILL.md"), "utf8")
  assert.ok(claudeAgySkill.includes(path.join(target, "scripts", "claude-code-delegate.mjs").replace(/\\/g, "/")), "Antigravity Claude Code skill points at the installed wrapper")
  assert.ok(!claudeAgySkill.includes("{{CLAUDE_CODE_DELEGATE_WRAPPER}}"), "Antigravity Claude Code skill placeholders replaced")
  const codexAgySkill = fs.readFileSync(path.join(bridgePlugin, "skills", "codex-delegate", "SKILL.md"), "utf8")
  assert.ok(codexAgySkill.includes(path.join(target, "scripts", "codex-delegate.mjs").replace(/\\/g, "/")), "Antigravity Codex skill points at the installed wrapper")
  assert.ok(!codexAgySkill.includes("{{CODEX_DELEGATE_WRAPPER}}"), "Antigravity Codex skill placeholders replaced")
  const agyIntroSkill = fs.readFileSync(path.join(bridgePlugin, "skills", "atool-intro", "SKILL.md"), "utf8")
  assert.ok(agyIntroSkill.includes("Star ATool on GitHub") && !agyIntroSkill.includes("{{ATOOL_INTRO}}"), "Antigravity intro skill has the ATool overview and star link")
  const providersAgySkill = fs.readFileSync(path.join(bridgePlugin, "skills", "opencode-providers", "SKILL.md"), "utf8")
  assert.ok(providersAgySkill.includes(path.join(target, "scripts", "opencode-gateway.mjs").replace(/\\/g, "/")), "Antigravity providers skill points at the installed gateway wrapper")
  assert.ok(!providersAgySkill.includes("{{OPENCODE_GATEWAY_WRAPPER}}"), "Antigravity providers skill placeholders replaced")
assert.ok(!providersAgySkill.includes("{{ATOOL_SIDECAR_SCRIPT}}"), "Antigravity providers skill points at the installed panel")
const providersPanel = path.join(bridgePlugin, "sidecars", "atool_providers")
for (const file of ["main.mjs", "index.html", "mobile.html", "package.json", "sidecar.json"]) {
  assert.ok(fs.existsSync(path.join(providersPanel, file)), `Antigravity providers panel includes ${file}`)
}
assert.ok(!fs.readFileSync(path.join(providersPanel, "sidecar.json"), "utf8").includes("{{"), "Antigravity providers panel placeholders replaced")
  const claudeBridge = path.join(fakeHome, ".claude", "skills", "atool-bridge")
const claudeMod = /^const SCRIPT = '(.+)'$/m.exec(fs.readFileSync(path.join(claudeBridge, "hooks", "models.js"), "utf8"))?.[1]
assert.ok(claudeMod && fs.existsSync(claudeMod), "Claude Code mod points at the installed script")
  assert.ok(fs.existsSync(path.join(claudeBridge, ".claude-plugin", "plugin.json")), "Claude Code bridge plugin installed in the skills directory")
  const claudeAgyWrapperSkill = fs.readFileSync(path.join(claudeBridge, "skills", "antigravity-delegate", "SKILL.md"), "utf8")
  assert.ok(claudeAgyWrapperSkill.includes(path.join(target, "scripts", "antigravity-delegate.mjs").replace(/\\/g, "/")), "Claude Code Antigravity skill points at the installed wrapper")
  assert.ok(!claudeAgyWrapperSkill.includes("{{ANTIGRAVITY_DELEGATE_WRAPPER}}"), "Claude Code Antigravity skill placeholders replaced")
  const claudeOpenCodeSkill = fs.readFileSync(path.join(claudeBridge, "skills", "opencode-delegate", "SKILL.md"), "utf8")
  assert.ok(claudeOpenCodeSkill.includes(path.join(target, "scripts", "opencode-delegate.mjs").replace(/\\/g, "/")), "Claude Code OpenCode skill points at the installed wrapper")
  assert.ok(!claudeOpenCodeSkill.includes("{{OPENCODE_DELEGATE_WRAPPER}}"), "Claude Code OpenCode skill placeholders replaced")
  const claudeCodexSkill = fs.readFileSync(path.join(claudeBridge, "skills", "codex-delegate", "SKILL.md"), "utf8")
  assert.ok(claudeCodexSkill.includes(path.join(target, "scripts", "codex-delegate.mjs").replace(/\\/g, "/")), "Claude Code Codex skill points at the installed wrapper")
  assert.ok(!claudeCodexSkill.includes("{{CODEX_DELEGATE_WRAPPER}}"), "Claude Code Codex skill placeholders replaced")
  const claudeIntroSkill = fs.readFileSync(path.join(claudeBridge, "skills", "atool-intro", "SKILL.md"), "utf8")
  assert.ok(claudeIntroSkill.includes("Star ATool on GitHub") && !claudeIntroSkill.includes("{{ATOOL_INTRO}}"), "Claude Code intro skill has the ATool overview and star link")
  const codexSkillRoot = path.join(fakeHome, ".codex", "skills")
  for (const skill of ["opencode-delegate", "antigravity-delegate", "claude-code-delegate", "atool-conversations", "atool-intro"]) {
    assert.ok(fs.existsSync(path.join(codexSkillRoot, skill, "agents", "openai.yaml")), `${skill} has Codex /skills metadata`)
  }
  const codexOpenCodeSkill = fs.readFileSync(path.join(codexSkillRoot, "opencode-delegate", "SKILL.md"), "utf8")
  assert.ok(codexOpenCodeSkill.includes(path.join(target, "scripts", "opencode-delegate.mjs").replace(/\\/g, "/")), "Codex OpenCode skill points at the installed wrapper")
  assert.ok(!codexOpenCodeSkill.includes("{{OPENCODE_DELEGATE_WRAPPER}}"), "Codex OpenCode skill placeholders replaced")
  const codexIntroSkill = fs.readFileSync(path.join(codexSkillRoot, "atool-intro", "SKILL.md"), "utf8")
  assert.ok(codexIntroSkill.includes("Star ATool on GitHub") && !codexIntroSkill.includes("{{ATOOL_INTRO}}"), "Codex intro skill has the ATool overview and star link")
  const codexAgyWrapperSkill = fs.readFileSync(path.join(codexSkillRoot, "antigravity-delegate", "SKILL.md"), "utf8")
  assert.ok(codexAgyWrapperSkill.includes(path.join(target, "scripts", "antigravity-delegate.mjs").replace(/\\/g, "/")), "Codex Antigravity skill points at the installed wrapper")
  assert.ok(!codexAgyWrapperSkill.includes("{{ANTIGRAVITY_DELEGATE_WRAPPER}}"), "Codex Antigravity skill placeholders replaced")
  const codexClaudeSkill = fs.readFileSync(path.join(codexSkillRoot, "claude-code-delegate", "SKILL.md"), "utf8")
  assert.ok(codexClaudeSkill.includes(path.join(target, "scripts", "claude-code-delegate.mjs").replace(/\\/g, "/")), "Codex Claude Code skill points at the installed wrapper")
  assert.ok(!codexClaudeSkill.includes("{{CLAUDE_CODE_DELEGATE_WRAPPER}}"), "Codex Claude Code skill placeholders replaced")
  const conversationsScript = path.join(target, "scripts", "conversations.mjs")
  assert.ok(fs.existsSync(conversationsScript), "conversations command copied")
  for (const file of fs.readdirSync(path.join(ROOT, "app", "scripts", "conversations"))) {
    assert.ok(fs.existsSync(path.join(target, "scripts", "conversations", file)), `conversations/${file} copied`)
  }
  assert.ok(fs.existsSync(path.join(providersPanel, "conversations.html")), "conversations panel copied")
  for (const root of [path.join(bridgePlugin, "skills"), path.join(claudeBridge, "skills"), codexSkillRoot]) {
    const skill = fs.readFileSync(path.join(root, "atool-conversations", "SKILL.md"), "utf8")
    assert.ok(skill.includes(conversationsScript.replace(/\\/g, "/")), `conversations skill in ${root} points at the installed command`)
    assert.ok(!skill.includes("{{"), `conversations skill placeholders replaced in ${root}`)
  }
  for (const hooks of [path.join(bridgePlugin, "hooks.json"), path.join(claudeBridge, "hooks", "hooks.json")]) {
    const text = fs.readFileSync(hooks, "utf8")
    JSON.parse(text)
    assert.ok(!text.includes("{{"), `hook placeholders replaced in ${hooks}`)
    assert.ok(fs.existsSync(path.join(path.dirname(hooks), hooks.startsWith(bridgePlugin) ? "hooks" : "", "conversations-hook.mjs")), "conversations hook copied")
  }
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

  // Opt-in Direct transport works and is preserved across updates.
  run(["install", "--config-dir", configDir, "--transport", "direct", "--no-reload"])
  const optedDirect = JSON.parse(fs.readFileSync(configPath, "utf8"))
  assert.equal(optedDirect.plugins[1].options.transport, "direct", "explicit --transport direct opts into Direct mode")
  run(["install", "--config-dir", configDir, "--no-reload"])
  const updated = JSON.parse(fs.readFileSync(configPath, "utf8"))
  assert.equal(updated.plugins[1].options.transport, "direct", "existing opt-in transport preserved")
  assert.deepEqual(
    updated.plugins[1].options.tui,
    { palette: false, shortcuts: { "*": false, mode: "<leader>m" } },
    "custom tui options preserved across update",
  )

  // Simulate ATool's Antigravity gateway config so uninstall can restore it.
  const fakeAgyConfigPath = path.join(fakeHome, ".gemini", "config", "config.json")
  fs.mkdirSync(path.dirname(fakeAgyConfigPath), { recursive: true })
  fs.writeFileSync(
    fakeAgyConfigPath,
    `${JSON.stringify(
      {
        plugins: { swarm: { enabled: true } },
        gateway: {
          enabled: true,
          url: "http://127.0.0.1:8788",
          apiKey: "atool-oc-smoke-token",
          wireProtocol: "openai",
        },
        models: { defaultModelId: "opencode-go/deepseek-v4.1-flash", list: [{ modelId: "opencode-go/deepseek-v4.1-flash" }] },
      },
      null,
      2,
    )}\n`,
    "utf8",
  )
  const fakeGatewayState = path.join(fakeHome, ".config", "opencode", "atool-opencode-gateway.json")
  fs.mkdirSync(path.dirname(fakeGatewayState), { recursive: true })
  fs.writeFileSync(fakeGatewayState, `${JSON.stringify({ token: "atool-oc-smoke-token", port: 8788 })}\n`, "utf8")
  const fakeCodexProfile = path.join(fakeHome, ".codex", "atool-opencode.config.toml")
  fs.writeFileSync(
    fakeCodexProfile,
    '# ATool OpenCode gateway profile for Codex (generated; restore with --remove-codex)\nmodel = "claude-agent/sonnet"\n',
    "utf8",
  )

  // Simulate ATool's OpenCode Codex provider so check/uninstall cover it.
  const configWithCodex = JSON.parse(fs.readFileSync(configPath, "utf8"))
  configWithCodex.providers.codex = {
    name: "Codex (ChatGPT)",
    package: "@opencode/ai/providers/openai-compatible",
    settings: { baseURL: "http://127.0.0.1:8788/v1", apiKey: "atool-oc-smoke-token" },
    discovery: { format: "openai", path: "/v1/codex-models" },
  }
  fs.writeFileSync(configPath, `${JSON.stringify(configWithCodex, null, 2)}\n`, "utf8")

  const conversationsState = path.join(fakeHome, ".config", "opencode", "atool-conversations")
  fs.mkdirSync(conversationsState, { recursive: true })
  fs.writeFileSync(path.join(conversationsState, "links.json"), JSON.stringify({ links: [{ sync: true }, { sync: false }] }), "utf8")
  const userConversation = path.join(fakeHome, ".claude", "projects", "p", "conversation.jsonl")
  fs.mkdirSync(path.dirname(userConversation), { recursive: true })
  fs.writeFileSync(userConversation, "{}\n", "utf8")

  // Check exits successfully even without opencode/agy installed.
  const check = run(["check", "--config-dir", configDir])
  assert.match(check.stdout, /AI SDK plugin route/, "check recognizes the AI SDK provider package")
  assert.match(check.stdout, /Desktop GUI plugin linked/, "check reports the Desktop GUI package link")
  assert.match(check.stdout, /Antigravity OpenCode bridge installed/, "check reports the Antigravity bridge plugin")
  assert.match(check.stdout, /Claude Code bridge plugin installed/, "check reports the Claude Code bridge plugin")
  assert.match(check.stdout, /Codex bridge skills installed/, "check reports the Codex bridge skills")
  assert.match(check.stdout, /Conversations across apps installed \(1 synced\)/, "check reports conversations")
  assert.match(check.stdout, /Codex ATool gateway profile configured/, "check reports the Codex gateway profile")
  assert.match(check.stdout, /OpenCode gateway script installed/, "check reports the OpenCode gateway script")
  assert.match(check.stdout, /Codex runtime installed/, "check reports the Codex runtime")
  assert.match(check.stdout, /OpenCode Codex provider configured/, "check reports the OpenCode Codex provider")
  assert.match(check.stdout, /Antigravity gateway mode configured/, "check reports active Antigravity gateway config")
  const gatewayHelp = run(["gateway", "--help"])
  assert.match(gatewayHelp.stdout, /--configure-antigravity/, "install.mjs gateway forwards to opencode-gateway.mjs")
  assert.match(gatewayHelp.stdout, /--provider codex/, "gateway help documents --provider codex")
  assert.match(gatewayHelp.stdout, /--configure-opencode-codex/, "gateway help documents OpenCode Codex provider")
  assert.match(gatewayHelp.stdout, /--remove-opencode-codex/, "gateway help documents OpenCode Codex provider removal")

  // Uninstall removes the app, provider and companion plugin but keeps unrelated config.
  fs.writeFileSync(introMarker, '{"version":1,"shown":true,"shownVersion":"0.5.2"}\n', "utf8")
  const uninstall = run(["uninstall", "--config-dir", configDir, "--no-reload"])
  assert.match(uninstall.stdout, /OpenCode Codex provider removed/, "uninstall reports the OpenCode Codex provider cleanup")
  assert.ok(fs.existsSync(introMarker) && fs.readFileSync(introMarker, "utf8").includes("0.5.2"), "uninstall keeps the intro marker so reinstalling does not show the intro again")
  const cleaned = JSON.parse(fs.readFileSync(configPath, "utf8"))
  assert.equal(cleaned.providers?.antigravity, undefined, "antigravity provider removed")
  assert.equal(cleaned.providers?.codex, undefined, "ATool OpenCode Codex provider removed")
  assert.equal(cleaned.providers.other.name, "Other", "other provider preserved")
  assert.deepEqual(cleaned.plugins, [{ package: "some-other-plugin" }], "other plugins preserved")
  assert.ok(!fs.existsSync(target), "installed folder removed")
  assert.ok(!fs.existsSync(guiLink), "Desktop GUI package link removed")
  assert.ok(!fs.existsSync(bridgePlugin), "Antigravity bridge plugin removed on uninstall")
  assert.ok(!fs.existsSync(claudeBridge), "Claude Code bridge plugin removed on uninstall")
  assert.ok(!fs.existsSync(path.join(codexSkillRoot, "opencode-delegate")), "Codex OpenCode skill removed on uninstall")
  assert.ok(!fs.existsSync(path.join(codexSkillRoot, "antigravity-delegate")), "Codex Antigravity skill removed on uninstall")
  assert.ok(!fs.existsSync(path.join(codexSkillRoot, "claude-code-delegate")), "Codex Claude Code skill removed on uninstall")
  assert.ok(!fs.existsSync(path.join(codexSkillRoot, "atool-conversations")), "Codex conversations skill removed on uninstall")
  assert.ok(!fs.existsSync(path.join(codexSkillRoot, "atool-intro")), "Codex intro skill removed on uninstall")
  assert.ok(!fs.existsSync(path.join(bridgePlugin, "skills", "atool-intro")), "Antigravity intro skill removed on uninstall")
  assert.ok(!fs.existsSync(path.join(claudeBridge, "skills", "atool-intro")), "Claude Code intro skill removed on uninstall")
  assert.ok(!fs.existsSync(conversationsState), "conversation sync state removed on uninstall")
  assert.ok(fs.existsSync(userConversation), "conversations stay in place on uninstall")
  assert.ok(fs.existsSync(otherCodexSkill), "unrelated personal Codex skill preserved")
  assert.ok(!fs.existsSync(fakeCodexProfile), "ATool Codex gateway profile removed on uninstall")
  assert.ok(fs.existsSync(otherClaudeSkill), "unrelated personal Claude Code skill preserved")
  assert.ok(!fs.existsSync(path.join(configDir, "node_modules")), "empty node_modules folder removed")
  const cleanedAgyConfig = JSON.parse(fs.readFileSync(fakeAgyConfigPath, "utf8"))
  assert.equal(cleanedAgyConfig.gateway, undefined, "ATool Antigravity gateway config removed on uninstall")
  assert.equal(cleanedAgyConfig.models, undefined, "ATool Antigravity gateway models removed on uninstall")
  assert.deepEqual(cleanedAgyConfig.plugins?.swarm, { enabled: true }, "unrelated Antigravity config preserved")
  assert.ok(!fs.existsSync(fakeGatewayState), "gateway state removed on uninstall")

  // Native-only install + direct Native Mode cleanup (Antigravity remote config and Claude Code settings).
  const nativeConfigDir = path.join(work, "config-native")
  fs.mkdirSync(nativeConfigDir, { recursive: true })
  run(["install", "--config-dir", nativeConfigDir, "--native-only", "--no-reload"])
  const nativeTarget = path.join(nativeConfigDir, "antigravity-local")
  assert.ok(fs.existsSync(path.join(nativeTarget, "provider", "provider.mjs")), "native-only install copies the OpenCode provider")
  assert.ok(!fs.existsSync(bridgePlugin), "native-only install skips the Antigravity bridge plugin")
  assert.ok(!fs.existsSync(claudeBridge), "native-only install skips the Claude Code bridge plugin")
  assert.ok(!fs.existsSync(path.join(codexSkillRoot, "opencode-delegate")), "native-only install skips the Codex bridge skills")
  const directConfigPath = path.join(fakeHome, ".gemini", "config", "config.json")
  fs.writeFileSync(
    directConfigPath,
    `${JSON.stringify(
      {
        keep: "yes",
        gateway: {
          enabled: true,
          url: "https://opencode.ai/inference/go/openai",
          apiKey: "opencode-direct-token",
          wireProtocol: "openai",
        },
        models: { defaultModelId: "deepseek-v4.1-flash", list: [{ modelId: "deepseek-v4.1-flash" }] },
      },
      null,
      2,
    )}\n`,
    "utf8",
  )
  const directStatePath = path.join(fakeHome, ".config", "opencode", "atool-opencode-gateway.json")
  fs.mkdirSync(path.dirname(directStatePath), { recursive: true })
  fs.writeFileSync(
    directStatePath,
    `${JSON.stringify(
      {
        mode: "direct",
        directUrl: "https://opencode.ai/inference/go/openai",
        directToken: "opencode-direct-token",
        directEnvManaged: false,
        directHeaders: { "x-opencode-session": "ses_atool_smoke" },
        claudeDirect: {
          envKeys: [
            "ANTHROPIC_BASE_URL",
            "ANTHROPIC_AUTH_TOKEN",
            "ANTHROPIC_CUSTOM_HEADERS",
            "ANTHROPIC_MODEL",
            "ANTHROPIC_DEFAULT_HAIKU_MODEL",
            "ANTHROPIC_DEFAULT_SONNET_MODEL",
            "ANTHROPIC_DEFAULT_OPUS_MODEL",
            "ANTHROPIC_SMALL_FAST_MODEL",
          ],
          previous: {
            ANTHROPIC_BASE_URL: null,
            ANTHROPIC_AUTH_TOKEN: null,
            ANTHROPIC_CUSTOM_HEADERS: null,
            ANTHROPIC_MODEL: "old-model",
            ANTHROPIC_DEFAULT_HAIKU_MODEL: null,
            ANTHROPIC_DEFAULT_SONNET_MODEL: null,
            ANTHROPIC_DEFAULT_OPUS_MODEL: null,
            ANTHROPIC_SMALL_FAST_MODEL: null,
          },
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  )
  const claudeSettingsPath = path.join(fakeHome, ".claude", "settings.json")
  fs.writeFileSync(
    claudeSettingsPath,
    `${JSON.stringify(
      {
        theme: "dark",
        env: {
          KEEP_ME: "1",
          ANTHROPIC_BASE_URL: "https://opencode.ai/inference/go/anthropic",
          ANTHROPIC_AUTH_TOKEN: "opencode-direct-token",
          ANTHROPIC_MODEL: "claude-haiku-5-5",
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  )
  run(["uninstall", "--config-dir", nativeConfigDir, "--no-reload"])
  const nativeCleaned = JSON.parse(fs.readFileSync(directConfigPath, "utf8"))
  assert.equal(nativeCleaned.gateway, undefined, "direct Antigravity gateway config removed on uninstall")
  assert.equal(nativeCleaned.models, undefined, "direct Antigravity models removed on uninstall")
  assert.equal(nativeCleaned.keep, "yes", "unrelated Antigravity config preserved in direct uninstall")
  assert.ok(!fs.existsSync(directStatePath), "direct gateway state removed on uninstall")
  const restoredClaudeSettings = JSON.parse(fs.readFileSync(claudeSettingsPath, "utf8"))
  assert.equal(restoredClaudeSettings.theme, "dark", "unrelated Claude Code settings preserved")
  assert.deepEqual(
    restoredClaudeSettings.env,
    { KEEP_ME: "1", ANTHROPIC_MODEL: "old-model" },
    "Claude Code direct settings restored on uninstall",
  )
  // Folders chosen with environment variables may hold the user's files: uninstall
  // removes only what ATool made there, and nothing from a home or a real .gemini.
  const put = (file, content = "") => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content, "utf8")
    return file
  }
  const shared = path.join(work, "shared")
  const kept = [
    put(path.join(shared, "notes.txt"), "mine"),
    put(path.join(shared, "claude", "mine.txt"), "mine"),
    put(path.join(work, "google", "notes.txt"), "mine"),
    put(path.join(fakeHome, "documents", "mine.txt"), "mine"),
    put(path.join(fakeHome, ".gemini", "antigravity-cli", "conversation.db"), "mine"),
    put(path.join(fakeHome, ".gemini", "GEMINI.md"), "mine"),
  ]
  const gone = [
    put(path.join(shared, "links.json"), '{"links":[]}'),
    put(path.join(shared, "claude", "listening", "abc")),
    put(path.join(work, "google", "config", "config.json"), "{}"),
    put(path.join(work, "state", "atool-codex-turns", "turn.json"), "{}"),
    path.join(work, "google", "antigravity-cli"),
  ]
  fs.symlinkSync(path.join(fakeHome, ".gemini", "antigravity-cli"), gone.at(-1), process.platform === "win32" ? "junction" : "dir")
  const gatewayState = put(path.join(work, "state", "gateway.json"), JSON.stringify({ token: "atool-oc-custom" }))
  const agyConfig = put(path.join(work, "agy", "config", "config.json"), JSON.stringify({
    keep: "yes", gateway: { enabled: true, url: "http://127.0.0.1:8788", apiKey: "atool-oc-custom" }, models: {},
  }))
  const customEnv = { ATOOL_OPENCODE_GATEWAY_STATE: gatewayState, ATOOL_ANTIGRAVITY_CONFIG: agyConfig }
  const customConfig = path.join(work, "config-custom")
  fs.mkdirSync(customConfig, { recursive: true })
  run(["uninstall", "--config-dir", customConfig, "--no-reload"], {
    ...customEnv, ATOOL_CONVERSATIONS_DIR: shared, ATOOL_ANTIGRAVITY_GOOGLE_DIR: path.join(work, "google"),
  })
  for (const file of gone) assert.ok(!fs.lstatSync(file, { throwIfNoEntry: false }), `removed on uninstall: ${file}`)
  assert.ok(!fs.existsSync(gatewayState), "custom gateway state removed on uninstall")
  assert.deepEqual(JSON.parse(fs.readFileSync(agyConfig, "utf8")), { keep: "yes" }, "custom Antigravity config restored on uninstall")
  for (const dir of [fakeHome, path.dirname(fakeHome), path.parse(fakeHome).root, path.join(fakeHome, ".gemini"), customConfig]) {
    const guarded = run(["uninstall", "--config-dir", customConfig, "--no-reload"], { ATOOL_CONVERSATIONS_DIR: dir, ATOOL_ANTIGRAVITY_GOOGLE_DIR: dir })
    assert.match(guarded.stdout, /also holds other files/, dir)
  }
  for (const file of kept) assert.equal(fs.readFileSync(file, "utf8"), "mine", `kept on uninstall: ${file}`)

  // Default install connects the seven harnesses: Codex CLI/app and Hermes Agent,
  // OpenClaw and Pi. Codex CLI uses the all-provider background gateway; Hermes,
  // OpenClaw and Pi stay direct HTTPS with MCP delegation. Isolated home and fake upstream.
  {
    const autoHome = path.join(work, "auto-home")
    const autoConfig = path.join(work, "auto-config")
    const autoLocal = path.join(autoHome, "AppData", "Local")
    const autoAppData = path.join(autoHome, "AppData", "Roaming")
    fs.mkdirSync(autoConfig, { recursive: true })
    fs.mkdirSync(autoAppData, { recursive: true })
    const hermesFile = process.platform === "win32" ? path.join(autoLocal, "hermes", "config.yaml") : path.join(autoHome, ".hermes", "config.yaml")
    fs.mkdirSync(path.dirname(hermesFile), { recursive: true })
    fs.writeFileSync(hermesFile, 'model:\n  default: "old-model"\n  provider: "auto"\n', "utf8")
    const openclawFile = path.join(autoHome, ".openclaw", "openclaw.json")
    fs.mkdirSync(path.dirname(openclawFile), { recursive: true })
    fs.writeFileSync(openclawFile, `${JSON.stringify({ keep: true }, null, 2)}\n`, "utf8")
    const piDir = path.join(autoHome, ".pi", "agent")
    fs.mkdirSync(piDir, { recursive: true })
    fs.writeFileSync(path.join(piDir, "models.json"), `${JSON.stringify({ providers: {} }, null, 2)}\n`, "utf8")
    fs.writeFileSync(path.join(piDir, "settings.json"), `${JSON.stringify({ defaultProvider: "other", defaultModel: "foo" }, null, 2)}\n`, "utf8")
    const fakeBin = path.join(work, "auto-bin")
    fs.mkdirSync(fakeBin, { recursive: true })
    const fakeCodexScript = path.join(work, "auto-codex.cjs")
    fs.writeFileSync(
      fakeCodexScript,
      `const args = process.argv.slice(2)
if (args[0] === "debug") {
  process.stdout.write(JSON.stringify({ models: [{ slug: "gpt-x", display_name: "GPT-X", description: "Test", visibility: "list", base_instructions: "You are Codex, an agent based on GPT-6. Work.", tool_mode: "code_mode_only" }] }))
  process.exit(0)
}
if (args[0] === "app-server") {
  const readline = require("node:readline")
  const rl = readline.createInterface({ input: process.stdin })
  const write = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n")
  rl.on("line", (line) => {
    let msg
    try { msg = JSON.parse(line) } catch { return }
    if (msg.method === "initialize") { write({ jsonrpc: "2.0", id: msg.id, result: { userAgent: "fake-codex" } }); return }
    if (msg.method === "model/list") {
      write({ jsonrpc: "2.0", id: msg.id, result: { data: [{ model: "gpt-6-luna", displayName: "GPT-6-Luna", description: "Test", supportedReasoningEfforts: [], inputModalities: ["text"] }], nextCursor: null } })
      setTimeout(() => process.exit(0), 20)
    }
  })
  return
}
console.log("codex-cli 9.9.9")
`,
      "utf8",
    )
    if (process.platform === "win32") {
      fs.writeFileSync(path.join(fakeBin, "codex.cmd"), `@echo off\r\n"${process.execPath}" "${fakeCodexScript}" %*\r\n`, "utf8")
    } else {
      fs.writeFileSync(path.join(fakeBin, "codex"), `#!/bin/sh\nexec "${process.execPath}" "${fakeCodexScript}" "$@"\n`, { mode: 0o755 })
    }

    const autoServicePassword = "auto-service-password"
    const autoServiceFile = path.join(autoHome, ".local", "state", "opencode", "service.json")
    fs.mkdirSync(path.dirname(autoServiceFile), { recursive: true })
    const server = http.createServer((req, res) => {
      const json = (status, payload) => {
        res.writeHead(status, { "content-type": "application/json" })
        res.end(JSON.stringify({ data: payload }))
      }
      if (req.method === "GET" && req.url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            object: "list",
            data: [
              {
                id: "deepseek-v4.1-flash",
                object: "model",
                type: "chat",
                name: "DeepSeek V4.1 Flash 1214",
                modalities: { input: ["text"], output: ["text"] },
                capabilities: { tools: { supported: true }, reasoning: { supported: true, effort: ["low", "high", "max"] } },
                limit: { context: 1000000, output: 384000 },
              },
            ],
          }),
        )
        return
      }
      const baseURL = `http://${req.headers.host}/v1`
      if (req.method === "GET" && req.url === "/api/provider") {
        json(200, [
          {
            id: "opencode-go",
            integrationID: "opencode",
            name: "OpenCode Go",
            activation: "enabled",
            package: "@opencode/ai/providers/openai-compatible",
            settings: { baseURL },
            headers: {},
          },
          { id: "claude-agent", name: "Claude Agent", activation: "auto", package: "aisdk:@opencode/claude-agent", settings: {}, headers: {} },
        ])
        return
      }
      if (req.method === "GET" && req.url === "/api/model") {
        json(200, [
          {
            id: "deepseek-v4.1-flash",
            modelID: "deepseek-v4.1-flash",
            providerID: "opencode-go",
            type: "chat",
            package: "@opencode/ai/providers/openai-compatible",
            name: "DeepSeek V4.1 Flash 1214",
            enabled: true,
            limit: { context: 1000000, output: 384000 },
            capabilities: { tools: true, input: ["text"], output: ["text"], reasoning: { supported: true, effort: ["low", "high", "max"] } },
            settings: { baseURL },
            headers: {},
            cost: [],
          },
          {
            id: "opus",
            modelID: "opus",
            providerID: "claude-agent",
            type: "chat",
            package: "aisdk:@opencode/claude-agent",
            name: "Claude Opus 5.6",
            enabled: true,
            limit: { context: 432000, output: 0 },
            capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
            settings: {},
            headers: {},
            cost: [],
          },
          {
            id: "deepseek-v4.1-flash-free",
            modelID: "deepseek-v4.1-flash-free",
            providerID: "opencode",
            type: "chat",
            package: "@opencode/ai/providers/openai-compatible",
            name: "DeepSeek Free",
            enabled: true,
            limit: { context: 200000, output: 32000 },
            capabilities: { tools: true, input: ["text"], output: ["text"] },
            settings: { baseURL },
            headers: {},
            cost: [{ input: 0, output: 0 }],
          },
        ])
        return
      }
      if (req.method === "GET" && req.url === "/api/credential") {
        json(200, [{ integrationID: "opencode", active: true, value: { type: "key", key: "auto-connect-token" } }])
        return
      }
      if (req.method === "GET" && req.url === "/api/config") {
        json(200, [])
        return
      }
      res.writeHead(404, { "content-type": "application/json" })
      res.end("{}")
    })
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
    let autoStateFile = ""
    try {
      const directBase = `http://127.0.0.1:${server.address().port}/v1`
      fs.writeFileSync(autoServiceFile, JSON.stringify({ url: `http://127.0.0.1:${server.address().port}`, password: autoServicePassword }), "utf8")
      const gatewayPort = await new Promise((resolve, reject) => {
        const probe = net.createServer()
        probe.on("error", reject)
        probe.listen(0, "127.0.0.1", () => {
          const port = probe.address().port
          probe.close(() => resolve(port))
        })
      })
      autoStateFile = path.join(autoHome, ".config", "opencode", "atool-opencode-gateway.json")
      fs.mkdirSync(path.dirname(autoStateFile), { recursive: true })
      fs.writeFileSync(autoStateFile, JSON.stringify({ token: "atool-oc-auto-test", port: gatewayPort, host: "127.0.0.1" }), "utf8")
      const autoEnv = {
        ...process.env,
        HOME: autoHome,
        USERPROFILE: autoHome,
        APPDATA: autoAppData,
        LOCALAPPDATA: autoLocal,
        PATH: `${fakeBin}${path.delimiter}${process.env.PATH || ""}`,
        ATOOL_NO_CLI_LINK: "1",
        ATOOL_NO_CONNECT: "",
        ATOOL_DIRECT_NO_USER_ENV: "1",
        ATOOL_OPENCODE_GATEWAY_STATE: autoStateFile,
        ATOOL_OPENCODE_SERVICE_FILE: autoServiceFile,
        ATOOL_OPENCODE_GATEWAY_BASE_URL: directBase,
        ATOOL_OPENCODE_GATEWAY_API_KEY: "auto-connect-token",
        ATOOL_ANTIGRAVITY_MODEL_CATALOG: path.join(work, "auto-empty-antigravity.json"),
        ATOOL_ANTIGRAVITY_ACP_BIN: path.join(work, "missing-agy.exe"),
        ATOOL_CODEX_APP_BIN: path.join(work, "missing-codex-app.exe"),
      }
      const installed = await runAsync(["install", "--config-dir", autoConfig, "--no-reload"], autoEnv)
      assert.equal(installed.status, 0, `default auto-connect install failed:\n${installed.stdout}\n${installed.stderr}`)
      assert.match(installed.stdout, /\[OK\] Codex CLI connected with all ATool models/, installed.stdout)
      assert.match(installed.stdout, /\[OK\] Hermes Agent/, installed.stdout)
      assert.match(installed.stdout, /\[OK\] OpenClaw/, installed.stdout)
      assert.match(installed.stdout, /\[OK\] Pi/, installed.stdout)
      const target = path.join(autoConfig, "antigravity-local")
      const mcpScript = path.join(target, "scripts", "atool-mcp.mjs")
      // On macOS the temp folder is a symlink (/var -> /private/var), so Node may
      // record the real path of the installed script.
      const mcpScripts = [mcpScript, path.join(fs.realpathSync(target), "scripts", "atool-mcp.mjs")]
      const hermesText = fs.readFileSync(hermesFile, "utf8")
      assert.ok(hermesText.includes("deepseek-v4.1-flash") && hermesText.includes("atool-mcp.mjs"), hermesText)
      const openclaw = JSON.parse(fs.readFileSync(openclawFile, "utf8"))
      assert.equal(openclaw.keep, true)
      assert.equal(openclaw.models.providers.atool.baseUrl, directBase)
      assert.ok(openclaw.mcp.servers.atool.args.some((arg) => mcpScripts.includes(arg)), `openclaw MCP args: ${JSON.stringify(openclaw.mcp.servers.atool.args)}`)
      const piModels = JSON.parse(fs.readFileSync(path.join(piDir, "models.json"), "utf8"))
      assert.equal(piModels.providers.atool.baseUrl, directBase)
      const piMcp = JSON.parse(fs.readFileSync(path.join(piDir, "mcp.json"), "utf8"))
      assert.ok(piMcp.mcpServers.atool.args.some((arg) => mcpScripts.includes(arg)), `Pi MCP args: ${JSON.stringify(piMcp.mcpServers.atool.args)}`)
      const gatewayBase = `http://127.0.0.1:${gatewayPort}/v1`
      const codexProfile = path.join(autoHome, ".codex", "atool-opencode.config.toml")
      assert.ok(fs.existsSync(codexProfile), "Codex CLI profile created by default")
      assert.ok(fs.readFileSync(codexProfile, "utf8").includes(`base_url = "${gatewayBase}"`))
      const codexBase = path.join(autoHome, ".codex", "config.toml")
      assert.ok(fs.existsSync(codexBase), "plain Codex CLI base config uses ATool by default")
      assert.match(fs.readFileSync(codexBase, "utf8"), /^model_provider = "atool-opencode"$/m)
      assert.ok(fs.readFileSync(codexBase, "utf8").includes(`base_url = "${gatewayBase}"`))
      const codexCatalog = JSON.parse(fs.readFileSync(path.join(autoHome, ".codex", "atool-opencode.models.json"), "utf8")).models
      const codexSlugs = codexCatalog.map((model) => model.slug)
      assert.ok(codexSlugs.includes("opencode-go/deepseek-v4.1-flash"), "Codex includes OpenCode Go models")
      assert.ok(codexSlugs.includes("claude-agent/opus"), "Codex includes Claude Agent models from the all-provider gateway")
      assert.ok(codexSlugs.includes("codex/gpt-6-luna"), "Codex includes native Codex/ChatGPT models from the all-provider gateway")
      assert.ok(!codexSlugs.some((slug) => slug.startsWith("opencode/")), "OpenCode-only free models are not proxied to Codex")
      const autoState = JSON.parse(fs.readFileSync(autoStateFile, "utf8"))
      assert.ok(Number.isInteger(autoState.backgroundPid) && autoState.backgroundPid > 0, "background gateway kept running for Codex")
      assert.equal(autoState.hermesProvider.direct, true)
      assert.equal(autoState.hermesProvider.delegated, true)
      assert.equal(autoState.openclawProvider.direct, true)
      assert.equal(autoState.piProvider.direct, true)

      const removed = await runAsync(["uninstall", "--config-dir", autoConfig, "--no-reload"], autoEnv)
      assert.equal(removed.status, 0, `auto-connect uninstall failed:\n${removed.stdout}\n${removed.stderr}`)
      assert.match(removed.stdout, /ATool gateway stopped/, "uninstall stops the background gateway it started")
      assert.ok(!fs.existsSync(codexProfile), "Codex CLI profile removed on uninstall")
      assert.ok(!fs.existsSync(codexBase), "Codex CLI base config restored on uninstall")
      assert.match(fs.readFileSync(hermesFile, "utf8"), /old-model/)
      assert.ok(!fs.readFileSync(hermesFile, "utf8").includes("atool"))
      const openclawAfter = JSON.parse(fs.readFileSync(openclawFile, "utf8"))
      assert.equal(openclawAfter.keep, true)
      assert.equal(openclawAfter.models?.providers?.atool, undefined)
      assert.equal(openclawAfter.mcp?.servers?.atool, undefined)
      const piModelsAfter = fs.existsSync(path.join(piDir, "models.json")) ? JSON.parse(fs.readFileSync(path.join(piDir, "models.json"), "utf8")) : {}
      assert.equal(piModelsAfter.providers?.atool, undefined)
      const piMcpAfter = fs.existsSync(path.join(piDir, "mcp.json")) ? JSON.parse(fs.readFileSync(path.join(piDir, "mcp.json"), "utf8")) : {}
      assert.equal(piMcpAfter.mcpServers?.atool, undefined)
    } finally {
      try {
        const state = autoStateFile && fs.existsSync(autoStateFile) ? JSON.parse(fs.readFileSync(autoStateFile, "utf8")) : {}
        const pid = Number(state.backgroundPid)
        if (Number.isInteger(pid) && pid > 0) process.kill(pid)
      } catch {}
      server.close()
    }
  }

  // Bridge files stay valid JSON, and the hook runs, when the home folder has unusual characters.
  if (process.platform !== "win32") {
    const oddHome = path.join(work, 'odd "home" $HOME `id`')
    const oddConfig = path.join(oddHome, "config")
    fs.mkdirSync(oddConfig, { recursive: true })
    run(["install", "--config-dir", oddConfig, "--no-reload"], { HOME: oddHome, USERPROFILE: oddHome, CODEX_HOME: path.join(oddHome, ".codex") })
    const oddBridge = path.join(oddHome, ".gemini", "config", "plugins", "atool-opencode-bridge")
    const sidecar = JSON.parse(fs.readFileSync(path.join(oddBridge, "sidecars", "atool_providers", "sidecar.json"), "utf8"))
    assert.ok(fs.existsSync(sidecar.env.ATOOL_GATEWAY_SCRIPT), sidecar.env.ATOOL_GATEWAY_SCRIPT)
    const keeper = JSON.parse(fs.readFileSync(path.join(oddBridge, "mcp_config.json"), "utf8")).mcpServers["atool-models"]
    assert.ok(fs.existsSync(keeper.args[0]), keeper.args[0])
    assert.equal(keeper.args[1], "--serve-antigravity")
    const hook = JSON.parse(fs.readFileSync(path.join(oddBridge, "hooks.json"), "utf8"))["atool-conversations"].PreInvocation[0].command
    const hookRun = spawnSync("/bin/sh", ["-c", hook], { input: "{}", encoding: "utf8", env: { ...process.env, PATH: `${path.dirname(process.execPath)}:${process.env.PATH}` } })
    assert.equal(hookRun.stdout, "{}", hookRun.stderr)
  }
  console.log("SMOKE OK", process.platform)
} finally {
  try {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (error) {
    console.error(`[!] smoke-installer temp cleanup skipped: ${error instanceof Error ? error.message : String(error)}`)
  }
}
