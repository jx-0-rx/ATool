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
- Antigravity CLI `agy` >= 1.5.x on `PATH` and a signed-in session (`agy login --status` exit code 0). ATool detects and displays the installed `agy` version at runtime (validated against a recent release); `1.5.x` is the minimum requirement, not a fixed version. If `agy` is missing, tell the user to install it from https://antigravity.google/download/ and sign in with `agy login`.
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
3. Runs the cross-platform `install.mjs`, which backs up any existing `opencode.json` / `opencode.jsonc`, copies the app (including the Desktop `gui/` part) to `~/.config/opencode/antigravity-local` (or `$OPENCODE_CONFIG_DIR`), links it at `<config>/node_modules/opencode-antigravity-local` so OpenCode Desktop can resolve `./gui-experimental`, merges `providers.antigravity` (`package: "aisdk:antigravity-local"`, `models: {}`, migrating older `file://` provider entries) and the companion plugin entry, and runs `opencode reload`.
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

Or run `/agy-status` in the TUI (it includes the detected `agy` version, also returned as `agyVersion` by the `status` RPC). From a repository clone or manually extracted archive, `node install.mjs check` (or `check.ps1` / `check.sh`) prints local diagnostics.

Expected: `opencode models` lists `antigravity/*` models (availability depends on the Antigravity plan). The prompt footer shows `Direct` or `ACP` only while an Antigravity model is selected (click it or press `Tab` while the prompt is focused to toggle; `Tab` still completes suggestions when autocomplete is open, and `Shift+Tab` keeps OpenCode's agent cycle). Mode switches are saved to `antigravity-transport.json` without rewriting `opencode.json`. The installer registers the package in `cli.json` `plugins` so TUI commands and the indicator load directly. TUI commands available: `/agy-mode`, `/agy-task`, `/agy-import`, `/agy-sync`, `/agy-usage`, `/agy-stats`, `/agy-status`, `/agy-reload`, `/agy-update`, `/agy-ui`, `/agy-sidebar` (`<leader>shift+l`, toggles the sidebar limits block in Shortcut-only visibility). The welcome intro opens automatically once after install/update; it has no slash command, palette entry or shortcut. `/agy-task` assigns `Direct`, `ACP` or a handoff plan (`direct->acp`, `acp->direct`, `direct<->acp`, `acp<->direct`) to the current session or the next new task (`next` prefix); plans persist per session, advance after successful task completion, and `Tab` flips an active task plan. `/agy-update` without arguments opens the interactive, centered update center (update, GitHub release notes picker, status/backups, rollback, uninstall, view/open log, help). Long content first opens a centered non-tab summary dialog with Short/Normal/Long levels (`1`/`2`/`3` or buttons) and a More info button (`M`) that opens the full scrollable Antigravity page/tab: `/agy-update log`, release-note details, `/agy-update help`, `/agy-usage` and `/agy-stats`. `Esc` closes the summary/page and returns to the previous route.

In OpenCode Desktop (Windows/Linux/macOS), the same plugin entry also provides the native Rune GUI (`./gui-experimental` -> `gui/plugin.toml`, contract 1.22, capability `server-rpc` only). On first launch approve **ATool** in the enable prompt; approval is tied to the SHA-256 of the GUI files. Confirm the UI is loaded by checking for the titlebar status pill (`Direct · <pct>%` or `ACP · <pct>%` on hover, icon-only at rest), the inline ATool control inside the composer toolbar next to the model picker (`Direct · <pct>%` by default; **Composer control** can be `Above`, `Inside` or `Hidden`) with its limits/mode popover right above it, the ATool side panel tab, the Home welcome card and Settings -> **ATool**. The Settings page exposes 14 preferences: Desktop integration (Titlebar status, Titlebar content Both/Mode/Quota, Composer control Above/Inside/Hidden, Composer pill content Full/Compact/Quota/Icon, Home welcome card, Layout density Comfortable/Compact), Quota display (Primary quota metric Weekly/5-hour/Lowest, Quota precision 1 decimal/Whole, Disabled buckets), Refresh (Auto-refresh, Refresh interval 15s/30s/60s/2m/5m) and ATool panel (This session, Provider status, Updates). The side panel includes a **Task plan** card (this session or next task; all seven plans), an **Antigravity sessions** card (sync scope `Off/CLI/App/IDE/Both`, **Overwrite OpenCode mirrors** switch, watcher/linked/paused status, **Load sessions** import browser with confirmation and auto-open tab; the server plugin runs the sync watcher even without a TUI), a full **Updates** card (download, install, rollback, release-notes browser, log viewer, uninstall with confirmation), and an **Orchestrator** card (planner/executor model + effort selects that write the Antigravity CLI `settings.json` orchestrator block with an `.atool.bak` backup). `Ctrl+K` lists `ATool: Toggle Direct / ACP`, `Refresh limits and status`, `Open provider panel`, `Reload Antigravity models`, `Open settings`, `Check for updates`, `Download available update`, `Install downloaded update`, `Roll back last update` and `Post quota summary to chat`, plus every preference under Settings. The Welcome to ATool dialog is not a command; it opens automatically once after install/update (per installed version). Only TUI appearance/behavior settings (footer badge, sidebar limits block/context/style, model panel, tab toggle, auto-download/update notifications) remain TUI-only.

**Terms of Service:** Google's Antigravity Additional Terms (https://antigravity.google/terms/, paragraph 6) do not allow using Antigravity OAuth credentials directly in third-party software outside the official runtime or using the harness as a raw model proxy; ATool **Direct mode** falls under that prohibition and cannot be made compliant by header changes. Permitted routes are **ACP** (`agy acp`, the unmodified harness as a third-party UI), headless CLI/tool delegation (`agy --print`, `antigravity_delegate`, `opencode-delegate` skills) and skills/rules/plugins. For a ToS-compliant direct-style agent loop, use an official Google AI Studio Gemini API key or Vertex AI instead of Antigravity OAuth. `node install.mjs check` reports `Desktop GUI plugin linked` when `<config>/node_modules/opencode-antigravity-local` points to the installed copy; if it is missing, rerun `node install.mjs install` and restart Desktop. The GUI reuses existing RPC methods only and does not modify OpenCode's native highlights/update card or `/agy-update`.

### Delegation OpenCode <-> Antigravity without MCP

- **OpenCode -> Antigravity**: the server plugin registers the `antigravity_delegate` tool (`prompt`, optional `model` such as `gemini-helium-low`, `mode` `accept-edits|auto|plan`, `allowCommands`, `timeoutSec`, `workdir`, `depth` 1-4). It runs `agy --print --output-format json` in `workdir` and returns the final text plus conversation id/usage/status metadata. `allowCommands` defaults to false (Antigravity can edit files; terminal commands are denied in headless mode). Set `allowCommands: true` only when the user explicitly authorizes terminal commands, e.g. to let Antigravity invoke OpenCode.
- **Antigravity -> OpenCode**: `install.mjs` copies `app/antigravity-plugin` to `<home>/.gemini/config/plugins/atool-opencode-bridge` and writes the installed wrapper path into the `opencode-delegate` skill. Antigravity loads that skill and runs `node "<config>/antigravity-local/scripts/opencode-delegate.mjs" --title "..." --depth N --prompt-file <file>` in its terminal; the wrapper runs `opencode run --format json --auto` in a fresh session and prints OpenCode's final answer. `agy plugin list` should show `atool-opencode-bridge (enabled)`; `node install.mjs check` reports it and uninstall removes it.
- **5-hop chain**: OpenCode (hop 1) calls `antigravity_delegate` with `depth: 1`, `model: "gemini-helium-low"`, `allowCommands: true` and a prompt asking Antigravity (hop 2) to delegate to OpenCode via the `opencode-delegate` skill; nested OpenCode (hop 3) calls `antigravity_delegate` with `depth: 2`, `model: "gemini-helium-low"`, `allowCommands: false`; Antigravity (hop 4) implements the deliverable directly; nested OpenCode verifies and returns; top OpenCode verifies and answers. Calls with `depth > 4` are refused. Live-tested: the chain produced a playable offline 2D Minecraft-like game (`index.html`, 32.7 KB) in 119 s.

## 4. CLI and automation overrides

From an extracted archive or repository clone:

```bash
node install.mjs install --config-dir /path/to/opencode --transport direct --no-reload
node install.mjs check --config-dir /path/to/opencode
node install.mjs uninstall --config-dir /path/to/opencode --no-reload
```

- Wrappers: `install.ps1` / `uninstall.ps1` / `check.ps1` (Windows) and `install.sh` / `uninstall.sh` / `check.sh` (Linux/macOS) all delegate to `install.mjs`.
- Online overrides: `ATOOL_ARCHIVE_URL`, `ATOOL_CONFIG_DIR`, `ATOOL_TRANSPORT` (`acp` or `direct`), `ATOOL_NO_RELOAD=1`.
- TUI settings: `/agy-ui` (Ctrl+P → group **Antigravity** → `Antigravity: UI settings`) opens the UI-only configuration: toggle `Tab switches mode`, footer mode badge, `Model picker`, update notifications and `Auto-download updates` (default On; downloads and verifies available updates in the background into `antigravity-update-cache/`); configure Sidebar context info (enabled, visibility Always / Antigravity model only / Shortcut only, style Text/Bars/Ring, Ring size presets Small 15×7 / Medium 19×9 / Large 23×11 / Extra large 29×15, custom Ring width 15–35 and Ring height 7–23, primary/secondary colors, `Session quota %`, `Reset countdown`, Percent format Normal/Rounded/Exact) to append remaining quota gauges (high-resolution Braille ring gauges in Ring style), session quota consumption, reset countdown (or `resets: enter first message to start` when a bucket is still at 100% with an unstarted window) and current-session spend under Context, refreshed every second. The sidebar submenu only shows options for the selected style: `Ring size`, `Ring width` and `Ring height` are hidden for `Bars` and `Text lines`, with style-appropriate color descriptions; rings default to 23×11 cells and support presets or custom widths 15–35 and heights 7–23. All action commands stay listed in the `Ctrl+P` palette under **Antigravity** except `Antigravity: toggle mode` (kept reachable via `Tab`/footer badge) and `Antigravity: sidebar limits` (shortcut-only by default). Clicking the Antigravity model name in the prompt's metadata row (inside the text box; no extra footer badge) opens the **Antigravity models** panel above the composer; use `↑`/`↓` between models, `←`/`→` between variants, `Enter` to apply and `Esc` to close. The panel is scoped to the session where it was opened and only shows while an Antigravity model is active. Orchestrator models are selected in Switch Model via variants `balanced`/`quality`/`max`/`claude`, which write the `orchestrator` block to `~/.gemini/antigravity-cli/settings.json` (backup `.atool.bak`).
- In-app updater: `/agy-update [check|install [tag]|download [tag]|notes|status|rollback|uninstall|log|openlog|help]` in the TUI, or RPC `checkUpdate` / `downloadUpdate` (optional `{ tag, allowDowngrade }`) / `installUpdate` (optional `{ tag, allowDowngrade }`) / `rollbackUpdate` / `uninstallAtool` / `updateInfo` / `releaseNotes` / `readUpdateLog` / `openUpdateLog`; environment `ATOOL_DISABLE_UPDATE_CHECK=1` (disable TUI background update checks/downloads), `ATOOL_RELEASE_API_URL` (custom HTTPS release feed), `ATOOL_RELEASES_API_URL` (custom HTTPS release-notes list), `GITHUB_TOKEN` / `GH_TOKEN` (GitHub API rate limits). Available updates are auto-downloaded/verified by default (`autoDownloadUpdates: true`, cache `antigravity-update-cache/`) and installed only on explicit `/agy-update` install, which reuses the downloaded archive; updates keep up to 3 backups in `antigravity-local-backups/`; rollback restores the local backup or falls back to installing an older GitHub release; actions are logged to `antigravity-update.log`.
- TUI visibility: the companion plugin `tui` option accepts `false` (hide all ATool commands, shortcuts, slash commands, footer badges and update toast), or an object with `enabled`, `palette`, `slash`, `shortcuts`, `updateNotifications` and per-command `commands` overrides. All commands except `toggle` and `sidebar` are listed in the palette by default; per-command `palette: true`/`false` toggles individual entries (for example `toggle`). RPC and provider features are unaffected.
- Remote/mobile transport commands (server-side, also usable in the TUI slash menu): `/agy-direct`, `/agy-acp`, `/agy-toggle`, `/agy-task-plan [next|session] <plan>` and `/agy-quota`; they work in client apps that do not load TUI plugins, update the same transport/task sidecars, and post display-only notices (`resume: false`) to the session inbox so changes/quota are visible without waking a model turn. `/agy-quota` posts one compact notice per quota bucket (for example `Weekly: <pct>% left · <reset>` per enabled bucket, and a disabled notice for unavailable buckets) sized for OpenCode Mobile's single-line notice rows; the official mobile apps are native SwiftUI/Kotlin and do not load GUI plugins, so a permanent native Quota row beside Cost requires an upstream `anomalyco/opencode-mobile` change. Clients must use OpenCode V2 `command.list` / `session.command` (OpenCode Mobile ADR 0025); verify server registration with `opencode api get /api/command`. Direct Gemini reasoning uses Google's native named `thinkingConfig.thinkingLevel` enums (`MINIMAL`/`LOW`/`MEDIUM`/`HIGH`/`XHIGH`); catalog numeric metadata (`1/2/3/100`) is normalized to those enums, with no numeric 0–100 values sent. ACP sessions forward enabled OpenCode MCP servers to `agy acp` (falling back without MCP if the agent rejects them) and expose permission-gated `fs/read_text_file`, `fs/write_text_file` and `terminal/*` client methods; Direct tool declarations are sorted for cache stability and schemas normalized for nullable unions/enums/allOf, with Gemini enum values coerced to strings, deterministic `propertyOrdering`, boolean sub-schemas skipped, `functionCallingConfig.mode: "VALIDATED"` by default (overridable via `native.toolConfig`), tool-calling guidance appended to the system instruction, and structured `response.output`/`response.error` function responses.
- Desktop GUI settings live in the GUI plugin's Rune `prefs` store (`store = "prefs"` in `app/gui/plugin.toml`); all 14 preferences (visibility, titlebar/pill content, quota metric/precision/disabled buckets, auto-refresh + interval, layout density, panel sections) persist across restarts. Quota surfaces display enabled buckets (available/consumed math) and list disabled buckets separately when enabled. The installer owns the `<config>/node_modules/opencode-antigravity-local` link; `uninstall` and `/agy-update uninstall` remove it.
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
