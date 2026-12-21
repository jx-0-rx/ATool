# Agent installation guide

This page is intended for AI coding agents that need to install or verify ATool on Windows, Linux or macOS without human copy/paste.

## 1. Check prerequisites

Run the commands for the current platform and confirm:

```bash
node --version                                  # must be v18 or newer
opencode --version                              # OpenCode V2 (tested 2.6.5)
command -v agy                                  # PowerShell: Get-Command agy
agy login --status                              # signed-in Antigravity session
```

```powershell
# Windows PowerShell
node --version
opencode --version
Get-Command agy -ErrorAction SilentlyContinue | Select-Object Source
agy login --status
```

Requirements:

- Windows, Linux or macOS.
- Node.js 18 or newer (used by the installer and the Google login helper).
- OpenCode V2 (tested with 2.6.5).
- Antigravity CLI `agy` >= 1.5.x on `PATH` and a signed-in session (`agy login --status` exit code 0). If `agy` is missing, tell the user to install it from https://antigravity.google/download/ and sign in with `agy login`.
- On Linux, `secret-tool` from `libsecret-tools` (Debian/Ubuntu: `sudo apt install libsecret-tools`) is required to read the `agy` credential, or set `ANTIGRAVITY_CREDENTIAL_JSON`.

## 2. Install

**Windows PowerShell:**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://jx-0-rx.github.io/ATool/install-online.ps1 | iex"
```

**Linux / macOS:**

```bash
curl -fsSL https://jx-0-rx.github.io/ATool/install-online.sh | bash
```

What it does:

1. Downloads the latest release archive (`ATool.zip` on Windows, `ATool.tar.gz` on Unix).
2. Extracts it to a temporary folder.
3. Runs the cross-platform `install.mjs`, which backs up any existing `opencode.json` / `opencode.jsonc`, copies the app to `~/.config/opencode/antigravity-local` (or `$OPENCODE_CONFIG_DIR`), merges `providers.antigravity` (`package: "aisdk:antigravity-local"`, `models: {}`, migrating older `file://` provider entries) and the companion plugin entry, and runs `opencode reload`.
4. Deletes the temporary folder.

No administrator rights are required. Do not edit unrelated keys in `opencode.json`; the installer preserves them.

If Node.js is missing, stop and ask the user to install Node.js 18+ from https://nodejs.org/ first.

## 3. Verify

After the one-line install, temporary files are removed (the installer CLI is not left on disk). Verify with:

```bash
opencode models
opencode api post "/api/rpc/antigravity-local/status?location[directory]=." --data '{"input":{}}'
opencode api post "/api/rpc/antigravity-local/mode?location[directory]=." --data '{"input":{}}'
```

Or run `/agy-status` in the TUI. From a repository clone or manually extracted archive, `node install.mjs check` (or `check.ps1` / `check.sh`) prints local diagnostics.

Expected: `opencode models` lists `antigravity/*` models (availability depends on the Antigravity plan). The prompt footer shows `Direct` or `ACP` only while an Antigravity model is selected (click it or press `Tab` while the prompt is focused to toggle; `Tab` still completes suggestions when autocomplete is open, and `Shift+Tab` keeps OpenCode's agent cycle). Mode switches are saved to `antigravity-transport.json` without rewriting `opencode.json`. The installer registers the package in `cli.json` `plugins` so TUI commands and the indicator load directly. TUI commands available: `/agy-mode`, `/agy-task`, `/agy-import`, `/agy-sync`, `/agy-usage`, `/agy-stats`, `/agy-status`, `/agy-reload`, `/agy-update`, `/agy-ui` and `/agy-sidebar` (`<leader>shift+l`, toggles the sidebar limits block in Shortcut-only visibility). `/agy-task` assigns `Direct`, `ACP` or a handoff plan (`direct->acp`, `acp->direct`, `direct<->acp`, `acp<->direct`) to the current session or the next new task (`next` prefix); plans persist per session, advance after successful task completion, and `Tab` flips an active task plan. `/agy-update` without arguments opens the interactive, centered update center (update, GitHub release notes picker, status/backups, rollback, uninstall, view/open log, help). Long content first opens a centered non-tab summary dialog with Short/Normal/Long levels (`1`/`2`/`3` or buttons) and a More info button (`M`) that opens the full scrollable Antigravity page/tab: `/agy-update log`, release-note details, `/agy-update help`, `/agy-usage` and `/agy-stats`. `Esc` closes the summary/page and returns to the previous route.

## 4. CLI and automation overrides

From an extracted archive or repository clone:

```bash
node install.mjs install --config-dir /path/to/opencode --transport direct --no-reload
node install.mjs check --config-dir /path/to/opencode
node install.mjs uninstall --config-dir /path/to/opencode --no-reload
```

- Wrappers: `install.ps1` / `uninstall.ps1` / `check.ps1` (Windows) and `install.sh` / `uninstall.sh` / `check.sh` (Linux/macOS) all delegate to `install.mjs`.
- Online overrides: `ATOOL_ARCHIVE_URL`, `ATOOL_CONFIG_DIR`, `ATOOL_NO_RELOAD=1`.
- TUI settings: `/agy-ui` (Ctrl+P → group **Antigravity** → `Antigravity: UI settings`) opens the UI-only configuration: toggle `Tab switches mode`, footer mode badge, `Model picker` and update notifications; configure Sidebar context info (enabled, visibility Always / Antigravity model only / Shortcut only, style Text/Bars/Ring, Ring size presets Small 15×7 / Medium 19×9 / Large 23×11 / Extra large 29×15, custom Ring width 15–35 and Ring height 7–23, primary/secondary colors, `Session quota %`, `Reset countdown`, Percent format Normal/Rounded/Exact) to append remaining quota gauges (high-resolution Braille ring gauges in Ring style), session quota consumption, reset countdown (or `resets: enter first message to start` when a bucket is still at 100% with an unstarted window) and current-session spend under Context, refreshed every second. The sidebar submenu only shows options for the selected style: `Ring size`, `Ring width` and `Ring height` are hidden for `Bars` and `Text lines`, with style-appropriate color descriptions; rings default to 23×11 cells and support presets or custom widths 15–35 and heights 7–23. All action commands stay listed in the `Ctrl+P` palette under **Antigravity** except `Antigravity: toggle mode` (kept reachable via `Tab`/footer badge) and `Antigravity: sidebar limits` (shortcut-only by default). Clicking the Antigravity model name in the prompt's metadata row (inside the text box; no extra footer badge) opens the **Antigravity models** panel above the composer; use `↑`/`↓` between models, `←`/`→` between variants, `Enter` to apply and `Esc` to close. The panel is scoped to the session where it was opened and only shows while an Antigravity model is active. Orchestrator models are selected in Switch Model via variants `balanced`/`quality`/`max`/`claude`, which write the `orchestrator` block to `~/.gemini/antigravity-cli/settings.json` (backup `.atool.bak`).
- In-app updater: `/agy-update [check|install [tag]|notes|status|rollback|uninstall|log|openlog|help]` in the TUI, or RPC `checkUpdate` / `installUpdate` (optional `{ tag, allowDowngrade }`) / `rollbackUpdate` / `uninstallAtool` / `updateInfo` / `releaseNotes` / `readUpdateLog` / `openUpdateLog`; environment `ATOOL_DISABLE_UPDATE_CHECK=1` (disable TUI startup check), `ATOOL_RELEASE_API_URL` (custom HTTPS release feed), `ATOOL_RELEASES_API_URL` (custom HTTPS release-notes list), `GITHUB_TOKEN` / `GH_TOKEN` (GitHub API rate limits). Updates keep up to 3 backups in `antigravity-local-backups/`; rollback restores the local backup or falls back to installing an older GitHub release; actions are logged to `antigravity-update.log`.
- TUI visibility: the companion plugin `tui` option accepts `false` (hide all ATool commands, shortcuts, slash commands, footer badges and update toast), or an object with `enabled`, `palette`, `slash`, `shortcuts`, `updateNotifications` and per-command `commands` overrides. All commands except `toggle` and `sidebar` are listed in the palette by default; per-command `palette: true`/`false` toggles individual entries (for example `toggle`). RPC and provider features are unaffected.
- Remote/mobile transport commands (server-side, also usable in the TUI slash menu): `/agy-direct`, `/agy-acp`, `/agy-toggle` and `/agy-task-plan [next|session] <plan>`; they work in client apps that do not load TUI plugins, update the same transport/task sidecars, and post a display-only confirmation notice (`resume: false`) to the session inbox so changes are visible without waking a model turn. Clients must use OpenCode V2 `command.list` / `session.command` (OpenCode Mobile ADR 0025); verify server registration with `opencode api get /api/command`. Direct Gemini reasoning uses Google's native named `thinkingConfig.thinkingLevel` enums (`MINIMAL`/`LOW`/`MEDIUM`/`HIGH`/`XHIGH`); catalog numeric metadata (`1/2/3/100`) is normalized to those enums, with no numeric 0–100 values sent. ACP sessions forward enabled OpenCode MCP servers to `agy acp` (falling back without MCP if the agent rejects them) and expose permission-gated `fs/read_text_file`, `fs/write_text_file` and `terminal/*` client methods; Direct tool declarations are sorted for cache stability and schemas normalized for nullable unions/enums/allOf, with Gemini enum values coerced to strings, deterministic `propertyOrdering`, boolean sub-schemas skipped, `functionCallingConfig.mode: "VALIDATED"` by default (overridable via `native.toolConfig`), tool-calling guidance appended to the system instruction, and structured `response.output`/`response.error` function responses.
- Config directory precedence: `--config-dir`, `OPENCODE_CONFIG_DIR`, `ATOOL_CONFIG_DIR`, `~/.config/opencode`.

## 5. Report limitations honestly

- Linux credential access uses `secret-tool`; this is less battle-tested than Windows Credential Manager and may need `libsecret-tools` installed.
- Model availability depends on the plan. On a Starter Quota account only Gemini Helium and Gemini 4 Hydrogen may appear.
- Claude/GPT codecs are implemented and tested against a fake Cloud Code server, not validated live on a paid plan in this environment.
- Credentials stay in the OS keychain managed by `agy`; ATool does not write tokens into project files.
- Direct mode uses internal Cloud Code endpoints and may break if Antigravity changes. Do not describe ATool as an official Google or OpenCode integration, and do not claim it bypasses quotas or rate limits.

## Uninstall

```bash
node install.mjs uninstall
```

Or use `uninstall.ps1` (Windows) / `uninstall.sh` (Linux/macOS). The same uninstall is available in the TUI with `/agy-update uninstall` (local update backups and the ATool log are kept).
