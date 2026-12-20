<p align="center">
  <img src="docs/banner.svg" alt="ATool - Google Antigravity inside OpenCode V2" width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-22c55e.svg" alt="License: MIT"></a>
  <a href="https://opencode.ai/"><img src="https://img.shields.io/badge/OpenCode-V2%202.6.x-111827.svg" alt="OpenCode V2 2.6.x"></a>
  <a href="https://www.microsoft.com/windows/"><img src="https://img.shields.io/badge/platform-Windows-0078D6.svg" alt="Platform: Windows"></a>
  <a href="https://www.kernel.org/"><img src="https://img.shields.io/badge/platform-Linux-1f2937.svg" alt="Platform: Linux"></a>
  <a href="https://www.apple.com/macos/"><img src="https://img.shields.io/badge/platform-macOS-111827.svg" alt="Platform: macOS"></a>
  <a href="https://antigravity.google/download/"><img src="https://img.shields.io/badge/agy-%3E%3D1.5-4285F4.svg" alt="Antigravity CLI >= 1.5"></a>
  <a href="https://jx-0-rx.github.io/ATool/"><img src="https://img.shields.io/badge/docs-website-0ea5e9.svg" alt="Website"></a>
  <a href="https://github.com/jx-0-rx/ATool/releases/latest"><img src="https://img.shields.io/badge/release-v0.4.1-2563eb.svg" alt="Latest release: v0.4.1"></a>
  <img src="https://img.shields.io/badge/status-experimental-f59e0b.svg" alt="Status: experimental">
</p>

ATool is a local **Google Antigravity** integration for **OpenCode V2**. It adds an `antigravity` provider backed by OpenCode's AI SDK plugin runtime and a companion plugin that reuse your existing `agy` session, expose discovered models and reasoning variants in OpenCode, and can run each turn in **Direct** mode (OpenCode owns the harness) or **ACP** mode (`agy acp` as fallback).

It is an unofficial community project, not affiliated with Google or OpenCode. Website and visual overview: **[jx-0-rx.github.io/ATool](https://jx-0-rx.github.io/ATool/)**.

## Highlights

- **OpenCode-native provider runtime**: the provider is declared as `aisdk:antigravity-local` and served by the plugin's AI SDK hooks, so models, limits, modalities, the catalog's default reasoning variant, variants, canonical icons and `model.cost` appear as regular OpenCode models under `antigravity/*`.
- **Media handling**: images and PDF attachments are sent inline to Cloud Code; remote media URLs referenced by prompts or tool results are downloaded with SSRF, size, timeout and redirect guards before inlining.
- **Typed failures and recovery**: Direct-mode Cloud Code errors are classified into OpenCode's native error kinds, so automatic retries, context compaction, media trimming and reasoning-signature recovery work through OpenCode's own session runner. Quota and authentication failures still finish with a clean friendly message and are not retried automatically.
- **Cache affinity**: Direct requests use OpenCode's session affinity (shared with child and forked sessions) for provider-side prompt cache routing while stats stay scoped to the real session.
- **Dynamic model catalog**: discovered from `agy acp` and enriched with `v1internal:fetchAvailableModels` (context/output limits, input modalities, thinking levels, provider family and exact variant API IDs).
- **Two transports**:
  - **Direct** (default): OpenCode keeps its system prompt, tools/MCP, plan mode, compaction, context and usage accounting. Antigravity only supplies the model through Cloud Code.
  - **ACP** (fallback): `agy acp` runs its own agent loop, tools and session; ATool bridges permissions and streams updates.
- **Quota and cost visibility**: `/agy-usage` and `/agy-stats` show weekly quota, context/cache usage, tokens, reasoning, per-turn breakdown and cumulative **equivalent API cost** based on official list prices.
- **Local titles and reasoning passthrough**: session titles are derived locally from the user's request without spending a model turn, and Direct-mode thought summaries are forwarded as OpenCode reasoning parts with signatures preserved.
- **TUI integration**: six commands in the `Ctrl+P` palette under **Antigravity**, with default leader shortcuts and matching slash commands.
- **Built-in updater**: `/agy-update` checks the latest GitHub release, shows notes, verifies the SHA-256 checksum, runs the bundled installer with config backups and prompts for a restart. A cached daily startup check shows a toast when a newer release is available (no silent installs).
- **Local-first credentials**: reuses the existing `agy` credential from the OS keychain; ATool does not write tokens to project files.

## How it works

<p align="center">
  <img src="docs/architecture.svg" alt="ATool architecture: OpenCode, provider, companion plugin, agy CLI and Cloud Code" width="100%">
</p>

| Component | Role |
| --- | --- |
| `app/provider/provider.mjs` | Direct/ACP runtime bundle. Handles Direct SSE/tool/usage translation, typed errors, cache affinity and the ACP fallback transport. |
| `app/src/` | Companion plugin. Registers the `aisdk:antigravity-local` SDK/language hooks, syncs the catalog dynamically, sets up the Google login method, handles the ACP permission bridge and title hook, and exposes RPC + TUI commands. |
| `app/scripts/` | Google sign-in helper using `agy`. |
| `app/assets/icons/` | Monochrome SVG shapes derived from the original provider icons. |

### Direct vs ACP

| | Direct (default) | ACP (fallback) |
| --- | --- | --- |
| Agent loop | OpenCode | `agy acp` (Antigravity) |
| System prompt / tools / MCP | OpenCode | Antigravity native tools |
| Plans / compaction / context | OpenCode | Antigravity |
| Model catalog | Dynamic (`agy acp` + `fetchAvailableModels`) | Dynamic (`agy acp`) |
| Usage and equivalent cost | OpenCode + ATool stats | ATool stats from ACP updates |

## Requirements

- **Windows, Linux, or macOS**.
- **Node.js 18 or newer** (used by the cross-platform installer and the Google login helper).
- **OpenCode V2** (tested with `2.6.5`).
- **Antigravity CLI** `agy` **>= 1.5.x** on `PATH`, signed in (`agy login --status`).
  - On Linux, `agy` credential access uses `secret-tool` from `libsecret-tools` (for example `sudo apt install libsecret-tools` on Debian/Ubuntu). Alternatively set `ANTIGRAVITY_CREDENTIAL_JSON`.
- No administrator rights required.

### Updates and compatibility

ATool is loaded by OpenCode as a runtime plugin and AI SDK provider, so a normal OpenCode update does not require a new ATool build as long as OpenCode's plugin and AI SDK hook contracts remain compatible (validated with OpenCode `2.6.5`). OpenCode V2 plugin APIs are still evolving; a future breaking hook change may require an updated ATool release.

ATool includes a built-in updater:

- **Check and install from the TUI**: `/agy-update` checks GitHub, shows release notes and installs after confirmation. `/agy-update check` only reports; `/agy-update install` skips the confirmation dialog.
- **Integrity and rollback**: the updater downloads the platform archive (`ATool.zip` on Windows, `ATool.tar.gz` on Unix), requires and verifies the release's `ATool-<tag>.sha256` checksum asset, validates the extracted version, runs the bundled `install.mjs install --config-dir <dir> --no-reload` (which backs up `opencode.json`), and restores the previous installed files if installation fails.
- **Restart required**: updated files load after restarting OpenCode or running `opencode reload`; the updater does not restart the service itself.
- **Startup notification**: the TUI runs a cached daily update check and shows a toast once when a newer release exists. It never installs automatically. Set `ATOOL_DISABLE_UPDATE_CHECK=1` to opt out.
- **Environment**: `ATOOL_RELEASE_API_URL` overrides the release feed (HTTPS required, loopback HTTP allowed for local testing); `GITHUB_TOKEN` or `GH_TOKEN` can raise GitHub API rate limits. The updater needs Node.js 18+ on `PATH` (falls back to standard install locations) to execute the bundled installer.

## Installation

### One-line install (humans and AI agents)

**Windows (PowerShell):**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://jx-0-rx.github.io/ATool/install-online.ps1 | iex"
```

**Linux / macOS (bash):**

```bash
curl -fsSL https://jx-0-rx.github.io/ATool/install-online.sh | bash
```

The bootstrap downloads the latest release (`ATool.zip` on Windows, `ATool.tar.gz` on Linux/macOS), extracts it to a temporary folder, runs the cross-platform `install.mjs` installer, and removes the temporary files. AI agents can follow the machine-readable guide at [llms.txt](https://jx-0-rx.github.io/ATool/llms.txt), the step-by-step [agent-install.md](https://jx-0-rx.github.io/ATool/agent-install.md), or the repository-level [AGENTS.md](AGENTS.md).

### Manual install

Clone or download this repository, or extract the release archive, then run from its root:

```bash
node install.mjs install
```

OS wrappers are also available and delegate to the same `install.mjs`:

```powershell
# Windows PowerShell
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

```bash
# Linux / macOS
bash install.sh
```

The installer:

- backs up `opencode.json` / `opencode.jsonc` (`.atool.bak` and a timestamped copy);
- copies `app/` to `~/.config/opencode/antigravity-local` (or `$OPENCODE_CONFIG_DIR` / `--config-dir`);
- configures `providers.antigravity` with `package: "aisdk:antigravity-local"` and `models: {}` (models are discovered dynamically) and adds the companion plugin using a platform-correct path; existing `file://.../provider.mjs` provider entries are migrated automatically;
- keeps the previously chosen transport if present, otherwise uses `direct` (override with `--transport direct|acp`);
- removes previous Antigravity plugins to avoid duplicates;
- reloads OpenCode (`--no-reload` to skip).

Verify the installation:

```bash
opencode models
```

`opencode models` should list models under `antigravity/` (which models appear depends on your Antigravity plan). From a repository clone or extracted archive, `node install.mjs check` (or `check.ps1` on Windows / `check.sh` on Linux and macOS) prints diagnostics. After a one-line install, use `/agy-status` in the TUI or query the RPC directly (see below).

## Usage

```powershell
opencode run -m "antigravity/gemini-helium" "your prompt"
opencode run -m "antigravity/gemini-helium#medium" "your prompt"
opencode run -m "antigravity/gemini-4-hydrogen#xhigh" "your prompt"
```

In the TUI:

| Command | Shortcut | Palette (`Ctrl+P`) | Description |
| --- | --- | --- | --- |
| `/agy-mode` | `<leader>d` | Antigravity: switch mode (Direct / ACP) | Opens the mode selector. `/agy-mode direct` or `/agy-mode acp` switches directly. |
| `/agy-usage` | `<leader>v` | Antigravity: view quota, context and cache | Weekly quota plus per-session context, cache, tokens and equivalent API cost. |
| `/agy-stats` | `<leader>shift+v` | Antigravity: session usage and cache | Session-only view: cumulative totals and recent turns per session. |
| `/agy-status` | `<leader>shift+s` | Antigravity: provider status | Active transport, model count, `agy` binary path and last provider error. |
| `/agy-reload` (alias `/agy-models`) | `<leader>shift+r` | Antigravity: reload model catalog | Re-discovers models from `agy acp` and refreshes limits, modalities and variant IDs. |
| `/agy-update [check\|install]` | `<leader>shift+u` | Antigravity: check for ATool updates | Checks GitHub for a newer ATool release, verifies its SHA-256 checksum and installs it after confirmation. |

The default leader key is `ctrl+x`. `/agy-stats` only reads local session statistics and `/agy-usage` caches the weekly quota for 60 seconds (prefetched after the plugin loads; older entries are returned immediately and refreshed in the background), so both open quickly; `/agy-reload` re-runs `agy acp` discovery and takes a few seconds while showing a progress toast. `/agy-update` runs the bundled installer with `--no-reload` after verifying the release checksum; restart OpenCode or run `opencode reload` afterwards to load the new version.

### Hiding ATool TUI entries and custom shortcuts

ATool TUI commands, shortcuts and update toasts are optional. Configure them through the companion plugin's `tui` option in `opencode.json`; the installer and updater preserve this option across updates:

- `"tui": false` (or `"tui": { "enabled": false }`) hides every ATool TUI command, keybind, palette entry, slash command and startup update toast. The provider, hooks, login and RPC remain active.
- `"palette": false` removes ATool entries from the `Ctrl+P` command palette.
- `"slash": false` removes `/agy-*` commands from prompt slash completion.
- `"shortcuts": true` (default) keeps the leader shortcuts, `"shortcuts": false` disables all automatic bindings, or an object maps command names (or IDs such as `antigravity.mode`) and `"*"` (for all unspecified commands) to a keybind string or `false`/`null`.
- `"commands"` maps a command name to `false` (disable it) or to `{ "enabled", "palette", "slash", "bind" }` for per-command overrides.
- `"updateNotifications": false` keeps commands available while skipping the startup update toast.

Command names are `mode`, `usage`, `stats`, `status`, `reload` and `update` (IDs `antigravity.mode`, `antigravity.usage`, `antigravity.stats`, `antigravity.status`, `antigravity.reload`, `antigravity.update`). RPC methods remain available even when TUI entries are hidden.

For example, remove ATool from the menus and keep only custom direct shortcuts:

```json
{
  "plugins": [
    {
      "package": "C:/Users/<you>/.config/opencode/antigravity-local",
      "options": {
        "companionOnly": true,
        "models": "all",
        "idleTimeoutMs": 900000,
        "transport": "direct",
        "tui": {
          "palette": false,
          "slash": false,
          "shortcuts": {
            "*": false,
            "mode": "<leader>m",
            "usage": "<leader>g",
            "status": "<leader>s"
          }
        }
      }
    }
  ]
}
```

To hide everything, use `"tui": false`. To disable only one command, use `"tui": { "commands": { "usage": false } }`. OpenCode also exposes the plugin commands as stable keybind IDs (`antigravity.mode`, etc.) in `cli.json`.

In the CLI model picker, models used recently appear under **Recent** and are intentionally removed from their provider group so they are not listed twice. The full model names stay visible in the CLI/API; OpenCode Remote/mobile deliberately uses compact names in list rows (for example `Gemini Neon` → `Neon`, `Claude Opus 5.5` → `Opus 5.5`).

<p align="center">
  <img src="docs/tui.svg" alt="ATool command palette and slash commands preview" width="100%">
</p>

Login: if `agy` has no session, use `/connect` → **Antigravity** → **Sign in with Google (Antigravity)**, or run `agy login` directly.

### Reasoning, thoughts and titles

In Direct mode the Antigravity model still produces its own thinking tokens; ATool forwards the thought summaries returned by Cloud Code (`thought: true` parts) as OpenCode reasoning parts with their signatures preserved, so OpenCode can display them and replay them across tool steps. OpenCode owns the agent loop, system prompt, tools and context; `agy acp` only runs Antigravity's agent loop when ACP mode is selected, while the `agy` CLI is still used for catalog discovery, login and quota checks.

OpenCode `2.6.5` hides reasoning blocks by default in the TUI. To show them by default, add this to `~/.config/opencode/cli.json`:

```json
{
  "session": { "thinking": "show" }
}
```

You can also toggle thinking blocks at runtime with the `session.toggle.thinking` TUI action (no default binding; assign a key under `keybinds` in `~/.config/opencode/cli.json`, for example `"session.toggle.thinking": "<leader>t"`). In the CLI, pass `--thinking` to `opencode run`; with `--format json` it then emits `reasoning` part events.

Session titles for `antigravity` models are derived locally by the companion plugin from the user's first request (unwrapping OpenCode's title meta-prompt, including regeneration prompts), without spending a model turn.

### Model metadata and attachments

Model entries expose the catalog's preferred effort as OpenCode's `experimental.defaultVariant` (typically `medium`) and publish `capabilities.temperature` from the catalog's `supportsTemperature` metadata when present. Per-model overrides in `opencode.json` are preserved (for example `providers.antigravity.models["gemini-helium"].capabilities.temperature: false`).

Images and PDFs are sent to Cloud Code as inline data. Remote media URLs referenced by prompt media or tool-result files are downloaded and inlined with a 15-second timeout, a 15 MiB limit, redirect re-validation and loopback/private-network blocking. Audio and video are lowered to inline data by the Direct codec, but OpenCode `2.6.5` core only permits audio/video attachments on the `generate-content`, `interactions` and `responses` APIs, not the AI SDK plugin route (`ai-sdk`); it therefore rejects audio/video attachments before ATool receives them.

### Equivalent API cost

OpenCode receives the official `model.cost`, so `step_finish.cost` shows the native cost with long-context tiers. `/agy-usage` and `/agy-stats` add a per-turn breakdown (uncached input, cache read/write, output including reasoning), the applied rate and the cumulative total.

The cost is an **API equivalent** using public list prices (Gemini, Claude, GPT-OSS/GPT), not what an Antigravity subscription charges. Models without an official rate are shown as `no rate`.

## Icons

<p align="center">
  <img src="docs/icons.svg" alt="Monochrome SVG icon shapes for Antigravity, Gemini, Claude and OpenAI" width="100%">
</p>

The repository includes a `24×24` monochrome `currentColor` SVG sprite and individual files for the Antigravity provider and model families under [`app/assets/icons/`](app/assets/icons/README.md). Open [`app/assets/icons/preview.html`](app/assets/icons/preview.html) in a browser, or use the [hosted interactive preview](https://jx-0-rx.github.io/ATool/icons-preview.html), to preview them on light and dark backgrounds.

Model entries also publish OpenCode's `canonical` provider ID (`google`, `anthropic` or `openai`) derived from each model's family. Clients such as OpenCode Remote/mobile use it to draw the maker's bundled SVG logo for custom providers instead of a generic letter placeholder.

The shapes are derived from the original provider logos; brand logos remain trademarks of their respective owners and are not covered by the MIT license.

## Configuration and RPC

The provider is configured by `install.mjs` in `%USERPROFILE%\.config\opencode\opencode.json`:

```json
{
  "providers": {
    "antigravity": {
      "name": "Antigravity",
      "package": "aisdk:antigravity-local",
      "settings": { "autoApprovePermissions": true, "idleTimeoutMs": 900000 },
      "models": {}
    }
  },
  "plugins": [
    {
      "package": "C:/Users/<you>/.config/opencode/antigravity-local",
      "options": { "companionOnly": true, "models": "all", "idleTimeoutMs": 900000, "transport": "direct" }
    }
  ]
}
```

Older installations declared `"package": "file:///.../antigravity-local/provider/provider.mjs"`. Re-run `node install.mjs install` to migrate them; the installer preserves a backup for rollback.

RPC methods exposed by the companion plugin (`antigravity-local/{mode,setMode,status,usage,reloadModels}`):

```powershell
opencode api post "/api/rpc/antigravity-local/status?location[directory]=." --data '{"input":{}}'
opencode api post "/api/rpc/antigravity-local/mode?location[directory]=." --data '{"input":{}}'
opencode api post "/api/rpc/antigravity-local/usage?location[directory]=." --data '{"input":{}}'
# Session statistics only; skips the `agy usage --json` call:
opencode api post "/api/rpc/antigravity-local/usage?location[directory]=." --data '{"input":{"includeQuota":false}}'
# ATool updater (check first, then install if an update is available):
opencode api post "/api/rpc/antigravity-local/checkUpdate?location[directory]=." --data '{"input":{}}'
opencode api post "/api/rpc/antigravity-local/installUpdate?location[directory]=." --data '{"input":{}}'
```

## Security and privacy

- ATool reuses the existing Antigravity OAuth credential from the `agy` system keychain (`gemini:antigravity-unified`: Windows Credential Manager, macOS Keychain, or `secret-tool` on Linux). It does not save tokens in project files.
- No personal data, credentials or telemetry are included in this repository. The Google session is managed by `agy`.
- See [`SECURITY.md`](SECURITY.md) for reporting security issues.

## Known limitations

- **Cross-platform installer, platform-dependent credentials:** the installer and core provider/plugin work on Windows, Linux and macOS (CI smoke-tests installation on all three). Linux credential access depends on `secret-tool`/`libsecret-tools` and `agy`'s Linux keyring format is less battle-tested than Windows; macOS uses Keychain (`security`). `ANTIGRAVITY_CREDENTIAL_JSON` remains available as an override everywhere.
- **Plan-dependent model availability**: the model list comes from your Antigravity account. On an Antigravity Starter Quota account only Gemini Helium and Gemini 4 Hydrogen are exposed; Claude/GPT codecs are implemented and tested against a fake Cloud Code server, but not live-validated on a paid plan in this repository's test environment.
- **Internal endpoints**: Direct mode uses the undocumented Cloud Code endpoints `v1internal:streamGenerateContent` and `v1internal:fetchAvailableModels`. They can change or break without notice. Antigravity ToS compliance has not been audited; use at your own discretion.
- **Audio/video attachments on OpenCode 2.6.5**: OpenCode core only allows audio/video input media on the `generate-content`, `interactions` and `responses` APIs, and the AI SDK plugin route is named `ai-sdk`; OpenCode therefore rejects audio/video attachments before calling ATool even though the Direct codec lowers them correctly and unit tests cover them. Images and PDFs work in real OpenCode sessions. Remote media downloads are limited to 15 MiB / 15 seconds and block loopback and private network targets.
- **Estimated cost**: costs are official-rate API equivalents, not an Antigravity invoice. Cache writes are counted only when the backend reports explicit cache-write fields; otherwise they remain `0` (which can slightly underestimate Claude costs).
- **Updater**: installs only releases published on GitHub that include the matching `ATool-<tag>.sha256` checksum asset and require extraction via built-in Windows `tar`/PowerShell or Unix `tar`/`unzip` plus Node.js 18+ for the installer; it never installs silently and requires an OpenCode reload/restart after updating. Custom release feeds via `ATOOL_RELEASE_API_URL` are trusted as configured (checksum verification binds the archive to that feed's checksum asset).
- **Companion plugin required for full UI**: without the companion plugin there is no dynamic catalog, AI SDK runtime hook, or `/agy-*` TUI commands; the legacy `provider.mjs` native entrypoint remains available for old `file://` configurations until the installer migrates them.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `node` missing or too old | Install Node.js 18+ from https://nodejs.org/ and verify `node --version`. |
| `agy` not found | Install Antigravity CLI `>= 1.5.x` and ensure `agy` is on `PATH`. |
| Linux credential read error | Install `secret-tool` (`libsecret-tools` on Debian/Ubuntu) or set `ANTIGRAVITY_CREDENTIAL_JSON`. |
| No models listed | Run `agy login --status`, then `opencode reload`, then `/agy-reload`. |
| Model disabled or missing | Model availability depends on your Antigravity plan and appears in `fetchAvailableModels`. |
| TUI commands missing | Ensure the companion plugin is enabled (`companionOnly: true`) and run `opencode reload`. |
| Reasoning/thinking blocks not visible | OpenCode 2.6.5 hides them by default in the TUI; set `"session": { "thinking": "show" }` in `~/.config/opencode/cli.json`, bind the `session.toggle.thinking` action in `cli.json`, or run the CLI with `--thinking`. |
| Session title shows `Here is the first message...` | Fixed in `0.3.1` for newly generated titles; existing stored titles can be renamed in the TUI. |
| Provider errors | Run `node install.mjs check` (or `check.ps1`/`check.sh`) and `/agy-status`; switch to ACP with `/agy-mode acp` to compare. |

## Uninstall

```bash
node install.mjs uninstall
```

Or use the OS wrapper: `powershell -ExecutionPolicy Bypass -File .\uninstall.ps1` on Windows, `bash uninstall.sh` on Linux/macOS. Removes the provider and plugin from `opencode.json` (with backup), deletes `~/.config/opencode/antigravity-local` and the session/bridge files. It does not touch your `agy` session or the Antigravity app.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines, [SECURITY.md](SECURITY.md) for private vulnerability reporting, and [CHANGELOG.md](CHANGELOG.md) for release history.

## License

[MIT](LICENSE). Antigravity, Gemini, Claude, OpenAI and other names/logos are trademarks of their respective owners. This project is unofficial and not affiliated with or endorsed by Google or OpenCode.
