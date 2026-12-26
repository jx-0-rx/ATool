# AGENTS.md

Guidance for AI coding agents working in this repository or installing ATool.

## Project

ATool is a local Google Antigravity integration for OpenCode V2 (provider + companion plugin) for Windows, Linux and macOS. It is unofficial and not affiliated with Google or OpenCode.

- `install.mjs` - cross-platform Node.js 18+ installer CLI (`install`, `uninstall`, `check`, plus `gateway` forwarding to `app/scripts/opencode-gateway.mjs`).
- `install.ps1` / `uninstall.ps1` / `check.ps1` and `install.sh` / `uninstall.sh` / `check.sh` — thin OS wrappers around `install.mjs`.
- `app/provider/` - Direct runtime bundle (`provider.ts` entry / `direct.ts` source, bundled to `provider.mjs`; exports `getDirectManager()` for the plugin). ACP lives in `app/src/bridge.ts`.
- `app/src/` - companion plugin plus TUI keymap layer. Registers `aisdk:antigravity-local` SDK/language hooks, zero-localhost in-process `codex/*` (`codex app-server` stdio) and `chatgpt/*` (direct HTTPS) providers (`inprocess-chat-model.ts`, `inprocess-providers.ts`), dynamic catalog, permissions, title hook, login, updater, RPC/TUI and the `antigravity_delegate` / `claude_code_delegate` / `codex_delegate` delegation tools.
- `app/scripts/` - standalone delegation wrappers (`opencode-delegate.mjs`, `antigravity-delegate.mjs`, `claude-code-delegate.mjs`, `codex-delegate.mjs`) used by the Antigravity and Claude Code bridge plugins, and `opencode-gateway.mjs` + `opencode-gateway-adapters.mjs` + `codex-runtime.mjs` + `codex-harness.mjs` + `opencode-harness.mjs` + `antigravity-harness.mjs` (OpenCode Go/Console and all discovered OpenCode providers exposed over OpenAI Chat Completions, Anthropic `/v1/messages` and OpenAI `/v1/responses`; OpenAI-compatible passthrough plus Anthropic Messages and Google Gemini protocol adapters; `--provider all` aggregates configured providers via `/api/model`; `codex/*` runs via `codex app-server` `isolatedDynamicTools` preserving the calling app's prompt and tools; `opencode/*-free` and `claude-agent/*` bridge through ATool's OpenCode server plugin `gatewaySetContext` hook (`app/src/gateway-bridge.ts`) so the calling app keeps its prompt and tools; `--provider antigravity` / `--include-antigravity` exposes Antigravity models via official `agy acp` (ACP) to Claude Code and Codex and never self-lists inside Antigravity). It also provides `--gateway-claude` to point Claude Code settings at the all-provider gateway with a `modelPicker` lineup of every provider (including non-Claude IDs), serves `POST /v1/responses` and `--configure-codex`/`--remove-codex` so Codex CLI uses the all-provider gateway profile `atool-opencode` without an OpenAI account, supports `--configure-opencode-codex`/`--remove-opencode-codex` for OpenCode's `providers.codex`, and Direct Native Mode (`--direct-antigravity`, `--direct-claude`, `--remove-direct-claude`, `--doctor [--json]`) writing native remote-endpoint config only; `install.mjs install --native-only` skips optional bridge plugins/skills.
- `app/scripts/agy-google-dir.mjs` - keeps every `agy` process ATool starts on the Google account while Antigravity uses ATool's OpenCode gateway, through `--gemini_dir` and links to the user's data. Use `googleAgyArgs()` for any new `agy` call. Test offline with `.github/scripts/smoke-antigravity-models.mjs`.
- `app/scripts/claude-launch.mjs` - `--launch-claude`: one Claude Code session on the gateway over a private Unix socket, without a port. The gateway must call itself through `fetchOwnChatRoute()`, never through a hardcoded localhost URL.
- `app/scripts/codex-launch.mjs` - `--launch-codex`: a proxy between `codex --remote unix://PATH` and the real `codex app-server` that adds `antigravity/*` and runs their turns through `runAntigravityTurn()`. Never forward an `antigravity/*` ID to the app-server or into the user's `config.toml`, and never let agy act beyond the session's Codex permissions. Test offline with `.github/scripts/smoke-codex-launch.mjs`.
- `app/scripts/chatgpt-plan.mjs` - ChatGPT plan models (`chatgpt/*`, protocol `chatgpt-responses`) through ATool's own Sign in with ChatGPT client. Supplies only the model; the calling harness owns prompt and tools. Never read Codex/OpenCode OAuth credentials here. Test offline with `.github/scripts/smoke-chatgpt-plan.mjs`.
- `app/antigravity-plugin/` - native Antigravity bridge plugin (`opencode-delegate`, `claude-code-delegate`, `opencode-providers`) installed to `<home>/.gemini/config/plugins/atool-opencode-bridge`.
- `app/claude-code-plugin/` - Claude Code skills-directory plugin (`antigravity-delegate`, `opencode-delegate`, `codex-delegate`) installed to `<home>/.claude/skills/atool-bridge`.
- `app/codex-plugin/` - Codex skills (`opencode-delegate`, `antigravity-delegate`, `claude-code-delegate`) installed to `<CODEX_HOME>/skills`; the gateway also supports `--configure-codex`/`--remove-codex` (profile `atool-opencode`, `POST /v1/responses`), exposes native Codex/ChatGPT models (`codex/*`, `--provider codex`, `POST /v1/chat/completions`, OpenCode provider via `--configure-opencode-codex`) and OpenCode registers `codex_delegate`.
- `app/assets/icons/` - monochrome SVG icon shapes derived from original provider logos.
- `app/scripts/conversations.mjs` + `app/scripts/conversations/` - conversations across the four apps: `readers` (common format), `writers` (copies and new turns), `links` (sync), `messages` (send and its limits), `antigravity-app` (requests answered by the panel), `files` (export/import), `open`. Never write to an app's live database, never change a conversation the user did not import or sync, and never start a model to copy turns. The hooks in `app/*/hooks/` deliver turns to Claude Code and Antigravity while they are open. Test offline with `.github/scripts/smoke-conversations.mjs`.
- `plans/conversations.md` - the phases of that feature, with what was tested and learned in each one.
- `docs/` - GitHub Pages site, SVG diagrams, online installers and machine-readable agent docs.

## Installing ATool (for end users)

Requirements: Node.js 18+, OpenCode V2 (tested 2.6.5), and `agy` CLI >= 1.5 on `PATH` signed in (`agy login`). ATool detects and displays the installed `agy` version dynamically (validated with 1.6.2); never hardcode a CLI version in runtime code or UI text. Claude Code CLI is optional and only needed for the Claude Code bridge/skills (`claude-code-delegate`, `antigravity-delegate`).

Windows PowerShell:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://jx-0-rx.github.io/ATool/install-online.ps1 | iex"
```

Linux / macOS:

```bash
curl -fsSL https://jx-0-rx.github.io/ATool/install-online.sh | bash
```

Or from an extracted archive: `node install.mjs install`.

Machine-readable guide: https://jx-0-rx.github.io/ATool/llms.txt

Do not claim ATool is official, does not bypass plan limits, and do not write OAuth tokens into project files.

## Development rules

- Keep code, comments, docs, UI strings and commit messages in English.
- Preserve existing behavior and OpenCode V2 compatibility; avoid adding dependencies or third-party Antigravity plugins without an issue first.
- Installer logic lives in `install.mjs`; keep PowerShell and Bash wrappers thin.
- If you change `app/provider/provider.ts` or `app/provider/direct.ts`, rebuild `app/provider/provider.mjs`:

```powershell
npx --yes esbuild app/provider/provider.ts --bundle --format=esm --platform=node --target=node24 --outfile=app/provider/provider.mjs
```

- Validate with the checks in `.github/workflows/validate.yml` (PowerShell parser, Node syntax, Bash syntax, JSON/XML/SVG validation, installer smoke tests on Ubuntu/Windows/macOS).
- Keep the model catalog dynamic: do not hardcode model lists or limits in the provider.
- Direct errors must stay typed through the AI SDK route so OpenCode can retry, compact and trim media; keep quota/auth failures as friendly clean-finish text with no auto-retry.
- Never commit credentials, tokens, `opencode.json` files or backup files (`*.bak`).
- Update `README.md` / `CHANGELOG.md` when behavior, commands or assets change.
