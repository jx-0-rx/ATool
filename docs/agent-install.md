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

Expected: `opencode models` lists `antigravity/*` models (availability depends on the Antigravity plan). TUI commands available: `/agy-mode`, `/agy-usage`, `/agy-stats`, `/agy-status`, `/agy-reload`, `/agy-update`.

## 4. CLI and automation overrides

From an extracted archive or repository clone:

```bash
node install.mjs install --config-dir /path/to/opencode --transport direct --no-reload
node install.mjs check --config-dir /path/to/opencode
node install.mjs uninstall --config-dir /path/to/opencode --no-reload
```

- Wrappers: `install.ps1` / `uninstall.ps1` / `check.ps1` (Windows) and `install.sh` / `uninstall.sh` / `check.sh` (Linux/macOS) all delegate to `install.mjs`.
- Online overrides: `ATOOL_ARCHIVE_URL`, `ATOOL_CONFIG_DIR`, `ATOOL_NO_RELOAD=1`.
- In-app updater: `/agy-update [check|install]` in the TUI, or RPC `checkUpdate` / `installUpdate`; environment `ATOOL_DISABLE_UPDATE_CHECK=1` (disable TUI startup check), `ATOOL_RELEASE_API_URL` (custom HTTPS release feed), `GITHUB_TOKEN` / `GH_TOKEN` (GitHub API rate limits).
- TUI visibility: the companion plugin `tui` option accepts `false` (hide all ATool commands, shortcuts, slash commands and update toast), or an object with `enabled`, `palette`, `slash`, `shortcuts`, `updateNotifications` and per-command `commands` overrides. RPC and provider features are unaffected.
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

Or use `uninstall.ps1` (Windows) / `uninstall.sh` (Linux/macOS).
