// Shared ATool overview used by every app's intro: OpenCode CLI/App,
// Antigravity 2.0/CLI/IDE, Claude Code/Claude app and Codex CLI/App.
export const ATOOL_REPOSITORY_URL = "https://github.com/jx-0-rx/ATool"
export const ATOOL_WEBSITE_URL = "https://jx-0-rx.github.io/ATool/"

export function atoolIntroMarkdown() {
  return [
    "# Welcome to ATool",
    "",
    "ATool is the local hub for **OpenCode**, **Google Antigravity**, **Claude Code / Claude app** and **Codex / Codex app**. They share models and conversations while each app keeps its own harness, tools and permissions.",
    "",
    "## Use other apps' models",
    "- **Claude Code, the Claude app and Remote Control:** `/use` lets OpenCode or Antigravity models answer in the conversation; `/use all` lists every model, `/use <number or name>` chooses one and `/use claude` goes back. The Claude app also shows a **Model** menu above the message box.",
    "- **Antigravity chat:** `/use` gives a short list, `/use all` lists every model, `/use <number or name>` chooses one and `/use google` goes back. Your Google sign-in, models and Remote Control stay as they are.",
    "- **Codex app (Windows):** `atool connect codex-app` adds Antigravity and OpenCode models to its menu; Claude Code, Codex and Antigravity also have delegate skills for each other.",
    "- **Antigravity 2.0/IDE:** the ATool Providers panel switches to **All providers** (Codex, Claude, API keys, local servers and more) or connects a new provider.",
    "- **Hermes Agent, OpenClaw and Pi:** `atool connect all` adds every ATool gateway model to all three apps and starts the background gateway (`atool gateway start|stop|status`); add `--direct` to use OpenCode Go/Console over HTTPS with no localhost, `--hybrid` for direct default + gateway harness models, and `--delegate` for MCP delegation tools to OpenCode, Claude Code, Antigravity and Codex. `atool refresh all` updates them when OpenCode changes; `atool disconnect all` restores their previous configuration.",
    "- **Conversations:** shared across the four apps (import, export, send and keep in sync).",
    "",
    "## Commands",
    "- **OpenCode:** `/atool-intro`, `/atool-mode`, `/atool-task`, `/atool-usage`, `/atool-update`, `/atool-status`, `/atool-ui` and `/atool-providers`; the old `/agy-*` names remain aliases.",
    "- **Antigravity:** `/atool-intro`, `/use`, `/opencode-providers` and the delegate skills.",
    "- **Claude Code / Claude app:** `/atool-intro`, `/use` and the `antigravity-delegate`, `opencode-delegate`, `codex-delegate` and `atool-conversations` skills.",
    "- **Codex CLI / Codex app:** `/skills` lists the `atool-intro`, `opencode-delegate`, `antigravity-delegate`, `claude-code-delegate` and `atool-conversations` skills with their ATool display names, and `$` mentions them explicitly (`$atool-intro`, `$opencode-delegate`, etc.). Codex does not support custom `/atool-*` slash commands; `/skills` and `$` are its command surface.",
    "",
    "## Install and requirements",
    "- **Node.js 18+ is the only hard requirement.** `agy` is optional and needed only for Antigravity's own models in OpenCode, Claude Code and Codex. ATool works in desktop apps and CLIs.",
    "- Install from **GitHub Releases**: `ATool-Setup.exe`, `install.cmd`, `install-online.ps1`, `install-online.sh`, `atool-bootstrap.mjs`, `ATool.zip` / `ATool.tar.gz` + SHA-256. The website configurator has every method.",
    "",
    "★ **Star ATool on GitHub:** " + ATOOL_REPOSITORY_URL,
    "Website and docs: " + ATOOL_WEBSITE_URL,
  ].join("\n")
}

export function atoolIntroText(version = "") {
  return [
    (version ? "ATool v" + version : "ATool") + " - local hub for OpenCode, Google Antigravity, Claude Code / Claude app and Codex / Codex app.",
    "",
    "What it does",
    "- Shares models and conversations across the four apps; each app keeps its own harness, tools and permissions.",
    "- /use in Claude Code, the Claude app, Remote Control and Antigravity chat: OpenCode and Antigravity models answer in the conversation. The Claude app also gets a Model menu above the message box.",
    "- Codex app (Windows): atool connect codex-app adds Antigravity and OpenCode models to its menu.",
    "- Antigravity 2.0/IDE: the ATool Providers panel switches to All providers or connects a new provider.",
    "- Hermes Agent, OpenClaw and Pi: atool connect all adds every ATool gateway model to all three apps and starts the background gateway; --direct uses OpenCode Go/Console over HTTPS with no localhost; atool disconnect all restores them.",
    "- Shared conversations across all four apps; import, export, send and sync.",
    "",
    "Commands",
    "- OpenCode: /atool-intro, /atool-mode, /atool-task, /atool-usage, /atool-update, /atool-status, /atool-ui, /atool-providers.",
    "- Antigravity: /atool-intro, /use, /opencode-providers.",
    "- Claude Code / Claude app: /atool-intro, /use and delegate skills.",
    "- Codex: /skills lists ATool: Intro, ATool: Conversations and ATool: Delegate to OpenCode/Antigravity/Claude Code with their ATool display names; type $ to mention them (for example $atool-intro or $opencode-delegate). Codex does not support custom /atool-* slash commands.",
    "",
    "Requirements",
    "- Node.js 18+ is the only hard requirement. agy is optional and needed only for Antigravity's own models in OpenCode, Claude Code and Codex. Desktop apps and CLIs are supported.",
    "- Install from GitHub Releases: ATool-Setup.exe, install.cmd, install-online.ps1, install-online.sh, atool-bootstrap.mjs, ATool.zip / ATool.tar.gz + SHA-256.",
    "",
    "★ Star ATool on GitHub: " + ATOOL_REPOSITORY_URL,
    "Website and docs: " + ATOOL_WEBSITE_URL,
    "",
    "ATool is an unofficial community project, not affiliated with Google or OpenCode.",
  ].join("\n")
}
