# AGENTS.md

Guidance for AI coding agents working in this repository or installing ATool.

## Project

ATool is a local Google Antigravity integration for OpenCode V2 (provider + companion plugin) for Windows, Linux and macOS. It is unofficial and not affiliated with Google or OpenCode.

- `install.mjs` - cross-platform Node.js 18+ installer CLI (`install`, `uninstall`, `check`, `link`, plus `gateway` forwarding to `app/scripts/opencode-gateway.mjs`). It copies itself into `<config>/antigravity-local/install.mjs` and creates the `atool` command (`--no-cli-link`/`ATOOL_NO_CLI_LINK=1` skips it). When loaded from the installed copy, `APP_SOURCE` resolves to the install folder itself.
- `atool.mjs` + `app/scripts/atool*.mjs` - unified `atool` CLI (`install`, `update`, `rollback`, `uninstall`, `link`, `status`, `doctor`, `launch`, `models`, `gateway`, `conversations`, `login`). `atool-archive.mjs` is a pure-Node ZIP/TAR.GZ extractor with traversal/symlink rejection (also used by `app/src/update.ts`), `atool-update.mjs` downloads/verifies/installs releases with backups and rollback (no PowerShell/tar/unzip), `atool-apps.mjs` discovers PATH and desktop-bundled CLIs (OpenCode Desktop `opencode-cli`, Claude Desktop `claude.exe`, Codex App/Store `codex.exe`, Antigravity 2.0/IDE paths), and `atool-bootstrap.mjs` (bundled to `docs/atool-bootstrap.mjs`) installs a release with Node.js only. Never weaken checksum/HTTPS/traversal checks, never add a dependency for archive extraction, and test with `.github/scripts/smoke-cli.mjs`.
- `install.ps1` / `uninstall.ps1` / `check.ps1` and `install.sh` / `uninstall.sh` / `check.sh` — thin OS wrappers around `install.mjs`.
- `app/provider/` - Direct runtime bundle (`provider.ts` entry / `direct.ts` source, bundled to `provider.mjs`; exports `getDirectManager()` for the plugin). ACP lives in `app/src/bridge.ts`.
- `app/src/` - companion plugin plus TUI keymap layer. Registers `aisdk:antigravity-local` SDK/language hooks, zero-localhost in-process `codex/*` (`codex app-server` stdio) and `chatgpt/*` (direct HTTPS) providers (`inprocess-chat-model.ts`, `inprocess-providers.ts`), dynamic catalog, permissions, title hook, login, updater, RPC/TUI and the `antigravity_delegate` / `claude_code_delegate` / `codex_delegate` delegation tools. The updater uses `extractUpdateArchive` -> `app/scripts/atool-archive.mjs` (no PowerShell/tar/unzip).
- `app/scripts/` - standalone delegation wrappers (`opencode-delegate.mjs`, `antigravity-delegate.mjs`, `claude-code-delegate.mjs`, `codex-delegate.mjs`) used by the Antigravity and Claude Code bridge plugins, and `opencode-gateway.mjs` + `opencode-gateway-adapters.mjs` + `codex-runtime.mjs` + `codex-harness.mjs` + `opencode-harness.mjs` + `antigravity-harness.mjs` (OpenCode Go/Console and all discovered OpenCode providers exposed over OpenAI Chat Completions, Anthropic `/v1/messages` and OpenAI `/v1/responses`; OpenAI-compatible passthrough plus Anthropic Messages and Google Gemini protocol adapters; `--provider all` aggregates configured providers via `/api/model`; `codex/*` runs via `codex app-server` `isolatedDynamicTools` preserving the calling app's prompt and tools; `claude-agent/*` bridges through ATool's OpenCode server plugin `gatewaySetContext` hook (`app/src/gateway-bridge.ts`) so the calling app keeps its prompt and tools; `--provider antigravity` / `--include-antigravity` exposes Antigravity models via official `agy acp` (ACP) to Claude Code and Codex, and inside Antigravity only with `--connect-antigravity`). It also provides `--gateway-claude` to point Claude Code settings at the all-provider gateway with a `modelPicker` lineup of every provider (including non-Claude IDs), serves `POST /v1/responses` and `--configure-codex`/`--remove-codex` so Codex CLI uses the all-provider gateway profile `atool-opencode` without an OpenAI account, supports `--configure-opencode-codex`/`--remove-opencode-codex` for OpenCode's `providers.codex`, and Direct Native Mode (`--direct-antigravity`, `--direct-claude`, `--remove-direct-claude`, `--doctor [--json]`) writing native remote-endpoint config only; `install.mjs install --native-only` skips optional bridge plugins/skills.
- `app/scripts/content-parts.mjs` - reads text, images, PDFs, audio, video and files from any app's format. Every backend must use it, and what a backend cannot take must become visible text, never disappear. Test with `.github/scripts/smoke-formats.mjs`; `.github/scripts/smoke-stress.mjs` tries to break the gateway and checks leaks. Both use the isolated `.github/scripts/harness-lab.mjs` (no accounts, windows or outside network).
- `app/scripts/agy-google-dir.mjs` - keeps every `agy` process ATool starts on the Google account while Antigravity uses ATool's OpenCode gateway, through `--gemini_dir` and links to the user's data. Use `googleAgyArgs()` for any new `agy` call. Test offline with `.github/scripts/smoke-antigravity-models.mjs`.
- `app/scripts/antigravity-keeper.mjs` + `app/antigravity-plugin/mcp_config.json` - "All providers" in Antigravity: an MCP server without tools (`--serve-antigravity`) that Antigravity starts and stops, and that keeps the loopback gateway open only while `--connect-antigravity` is active. Never open a port in Google, Go or Console mode. Antigravity rejects more than 32 models. `antigravity/*` models are listed there too and run through `agy acp` on the Google account; never intercept Antigravity's own traffic to Google to mix them.
- `app/scripts/antigravity-use.mjs` - `/use` in Antigravity: the `PreInvocation` hook answers with a model that OpenCode runs and ends the turn, so the app stays on Google without a port. OpenCode always runs the whole task with its own prompt and the user's permissions (never `--auto`): its server refuses its free models otherwise, and ATool must not disguise requests to get around that. Stopping in Antigravity must stop OpenCode. Test offline with `.github/scripts/smoke-antigravity-use.mjs`.
- `app/scripts/opencode-integrations.mjs` - lists and connects OpenCode's providers from the panel. Keys go to OpenCode only; never store or print them. Test both offline with `.github/scripts/smoke-antigravity-providers.mjs`.
- `app/scripts/claude-launch.mjs` - `--launch-claude`: one Claude Code session on the gateway over a private Unix socket, without a port. The gateway must call itself through `fetchOwnChatRoute()`, never through a hardcoded localhost URL.
- `app/scripts/codex-launch.mjs` - `--launch-codex`: a proxy between `codex --remote unix://PATH` and the real `codex app-server` that adds `antigravity/*` and runs their turns through `runAntigravityTurn()`. OpenCode's providers come from `codexSessionGateway()`: Codex only accepts HTTP addresses, so it uses a random port and key for that session. Never forward an `antigravity/*` ID to the app-server or into the user's `config.toml`, and never let agy act beyond the session's Codex permissions. Test offline with `.github/scripts/smoke-codex-launch.mjs`.
- `app/scripts/codex-app.mjs` + `codex-app-launcher.cs` - Antigravity's and OpenCode's models in the Codex app (`atool connect codex-app`, Windows). The app starts the launcher through `CODEX_CLI_PATH`; it must always fall back to the app's own Codex, and every lookup of a Codex binary must skip it with `isAtoolCodexLauncher()`. Only touch the user's variable when it names this home's launcher. Test offline with `.github/scripts/smoke-codex-app.mjs`.
- `app/scripts/atool-intro.mjs` + `app/*-plugin/skills/atool-intro` - shared ATool overview and ★ Star ATool link used by the one-time intro and by `/atool-intro` (OpenCode, Antigravity, Claude Code/Claude app) and the `atool-intro` skill (Codex). `antigravity-intro.json` records `shown: true` and is kept across installs, updates and uninstalls; never clear it. TUI includes a ★ Star ATool shortcut via RPC `openRepository`; Desktop opens the link via `System.OpenExternal`, shows the intro once ever via RPC `intro`/`markIntroShown`, and reopens it from the `ATool: Welcome intro` palette command. Keep `README.md`, docs, prompts and the SVGs in sync with the current version.
- `app/scripts/claude-use.mjs` + `app/claude-code-plugin/hooks/models.js` - `/use`, `/atool-intro` and the model menu in Claude Code, the Claude app and Remote Control. The mod's `turn.step` hook answers without calling `next`, so no request of that turn reaches Anthropic; its `.catch` must keep it that way when something fails. Subagents stay with Claude. A mod has no Node.js, cannot pass `$` to closures it defines, and its own waiting is limited to 40 seconds, so wait only on `$` calls. Validate with `claude plugin validate app/claude-code-plugin` and test offline with `.github/scripts/smoke-claude-use.mjs`.
- `app/scripts/opencode-acp.mjs` - OpenCode turns through `opencode acp` for the Codex app and Claude Code. Without full access, OpenCode's rules are replaced by asking ones (`askingRules()`); if they cannot be set, the turn must fail. Do not get other companies' models past the Claude app's model filter with disguised names.
- `app/scripts/chatgpt-plan.mjs` - ChatGPT plan models (`chatgpt/*`, protocol `chatgpt-responses`) through ATool's own Sign in with ChatGPT client. Supplies only the model; the calling harness owns prompt and tools. Never read Codex/OpenCode OAuth credentials here. Test offline with `.github/scripts/smoke-chatgpt-plan.mjs`.
- `app/antigravity-plugin/` - native Antigravity bridge plugin (`opencode-delegate`, `claude-code-delegate`, `opencode-providers`) installed to `<home>/.gemini/config/plugins/atool-opencode-bridge`.
- `app/claude-code-plugin/` - Claude Code skills-directory plugin (`antigravity-delegate`, `opencode-delegate`, `codex-delegate`) installed to `<home>/.claude/skills/atool-bridge`.
- `app/codex-plugin/` - Codex skills (`opencode-delegate`, `antigravity-delegate`, `claude-code-delegate`) installed to `<CODEX_HOME>/skills`; the gateway also supports `--configure-codex`/`--remove-codex` (profile `atool-opencode`, `POST /v1/responses`), exposes native Codex/ChatGPT models (`codex/*`, `--provider codex`, `POST /v1/chat/completions`, OpenCode provider via `--configure-opencode-codex`) and OpenCode registers `codex_delegate`.
- `app/assets/icons/` - monochrome SVG icon shapes derived from original provider logos.
- `app/scripts/conversations.mjs` + `app/scripts/conversations/` - conversations across the four apps: `readers` (common format), `writers` (copies and new turns), `links` (sync), `messages` (send and its limits), `antigravity-app` (requests answered by the panel), `files` (export/import), `open`. Never write to an app's live database, never change a conversation the user did not import or sync, and never start a model to copy turns. The hooks in `app/*/hooks/` deliver turns to Claude Code and Antigravity while they are open. Test offline with `.github/scripts/smoke-conversations.mjs`.
- `plans/conversations.md` - the phases of that feature, with what was tested and learned in each one.
- `docs/` - GitHub Pages site, SVG diagrams, online installers and machine-readable agent docs.

## Installing ATool (for end users)

Requirements: Node.js 18+ is the only hard requirement; `agy` CLI >= 1.5 signed in (`agy login`) is optional and needed **only for Antigravity models in OpenCode/Claude Code/Codex and Antigravity-to-OpenCode/Claude delegation via agy**. Installing ATool, updating it and using OpenCode, the Claude app, the Codex app and Antigravity 2.0/IDE (including `/use` with OpenCode models, conversations and bridges) must work without `agy`. Antigravity 2.0/IDE do not bundle `agy` and have no CLI/ACP equivalent. Report that split honestly in `atool status`, installer messages and docs; never claim Antigravity model access in other apps works without `agy`, and never fail or require `agy` during install. ATool detects and displays the installed `agy` version dynamically (validated with 1.6.2); never hardcode a CLI version in runtime code or UI text. Claude Code CLI/Claude Desktop and Codex CLI/Codex App are optional; their bundled binaries are discovered automatically (`claude-code-delegate`, `codex-delegate`, `codex-runtime.mjs`, `atool-apps.mjs`).

Windows PowerShell:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://jx-0-rx.github.io/ATool/install-online.ps1 | iex"
```

Linux / macOS:

```bash
curl -fsSL https://jx-0-rx.github.io/ATool/install-online.sh | bash
```

Or from an extracted archive: `node install.mjs install`.

Every GitHub release also attaches the installers directly (`ATool-Setup.exe`, `install.cmd`, `install-online.ps1`, `install-online.sh`, `atool-bootstrap.mjs`) together with `ATool.zip`, `ATool.tar.gz` and `ATool-<tag>.sha256`; keep those assets, the release notes and the website configurator in sync when releasing. `ATool-Setup.exe` is compiled from `app/scripts/atool-setup.cs` with the .NET Framework `csc.exe`; `install.cmd` runs the Node.js bootstrap directly. On Windows, double-clicking a `.ps1` or `.mjs` opens an editor, so direct downloads must point Windows users to the executable or `.cmd`.

Machine-readable guide: https://jx-0-rx.github.io/ATool/llms.txt

Do not claim ATool is official, does not bypass plan limits, and do not write OAuth tokens into project files.

## Development rules

- Keep code, comments, docs, UI strings and commit messages in English.
- TUI and remote command names are `/atool-*` (palette group `ATool`); keep the old `/agy-*` names as aliases so existing shortcuts keep working.
- Preserve existing behavior and OpenCode V2 compatibility; avoid adding dependencies or third-party Antigravity plugins without an issue first.
- Installer logic lives in `install.mjs`; keep PowerShell and Bash wrappers thin.
- If you change `app/provider/provider.ts` or `app/provider/direct.ts`, rebuild `app/provider/provider.mjs`:

```powershell
npx --yes esbuild app/provider/provider.ts --bundle --format=esm --platform=node --target=node24 --outfile=app/provider/provider.mjs
```

- If you change `app/scripts/atool-bootstrap.mjs`, `atool-update.mjs` or `atool-archive.mjs`, rebuild the published single-file bootstrap (do not add a shebang banner; esbuild keeps the source one):

```powershell
npx --yes esbuild app/scripts/atool-bootstrap.mjs --bundle --format=esm --platform=node --target=node18 --outfile=docs/atool-bootstrap.mjs
```

- Validate with the checks in `.github/workflows/validate.yml` (PowerShell parser, Node syntax, Bash syntax, JSON/XML/SVG validation, installer and `atool` CLI smoke tests on Ubuntu/Windows/macOS). Run `node .github/scripts/smoke-cli.mjs` after touching the CLI, installer or app discovery.
- Keep the model catalog dynamic: do not hardcode model lists or limits in the provider.
- Direct errors must stay typed through the AI SDK route so OpenCode can retry, compact and trim media; keep quota/auth failures as friendly clean-finish text with no auto-retry.
- Never commit credentials, tokens, `opencode.json` files or backup files (`*.bak`).
- Update `README.md` / `CHANGELOG.md` when behavior, commands or assets change.
