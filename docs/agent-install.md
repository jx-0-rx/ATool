# Agent installation guide

This page is intended for AI coding agents that need to install or verify ATool on a Windows machine without human copy/paste.

## 1. Check prerequisites

Run in PowerShell and confirm:

```powershell
$PSVersionTable.PSVersion
Get-Command opencode -ErrorAction SilentlyContinue | Select-Object Source
opencode --version
Get-Command agy -ErrorAction SilentlyContinue | Select-Object Source
agy login --status
```

Requirements:

- Windows with PowerShell.
- OpenCode V2 (tested with 2.6.4).
- Antigravity CLI `agy` >= 1.5.x on `PATH` and a signed-in session (`agy login --status` exit code 0). If `agy` is missing, tell the user to install it from https://antigravity.google/download/ and sign in with `agy login`.

## 2. Install

Run this one-liner from any PowerShell session:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://jx-0-rx.github.io/ATool/install-online.ps1 | iex"
```

What it does:

1. Downloads `ATool.zip` from `https://github.com/jx-0-rx/ATool/releases/latest/download/ATool.zip`.
2. Extracts it to a temporary folder.
3. Runs `install.ps1`, which backs up any existing `opencode.json` / `opencode.jsonc`, copies the app to `%USERPROFILE%\.config\opencode\antigravity-local`, merges `providers.antigravity` (with `models: {}`) and the companion plugin entry, and runs `opencode reload`.
4. Deletes the temporary folder.

No administrator rights are required. Do not edit unrelated keys in `opencode.json`; the installer preserves them.

Automation overrides (optional environment variables): `ATOOL_ARCHIVE_URL`, `ATOOL_CONFIG_DIR`, `ATOOL_NO_RELOAD=1`.

## 3. Verify

After the one-line install, `check.ps1` is not kept on disk (temporary files are removed). Verify with:

```powershell
opencode models
opencode api post "/api/rpc/antigravity-local/status?location[directory]=." --data '{"input":{}}'
opencode api post "/api/rpc/antigravity-local/mode?location[directory]=." --data '{"input":{}}'
```

If you installed from a manually extracted `ATool.zip`, you can also run `powershell -ExecutionPolicy Bypass -File .\check.ps1` from that extracted folder.

Expected: `opencode models` lists `antigravity/*` models (availability depends on the Antigravity plan). TUI commands available: `/agy-mode`, `/agy-usage`, `/agy-stats`, `/agy-status`, `/agy-reload`.

## 4. Report limitations honestly

- Windows/PowerShell only right now; Linux/macOS are untested.
- Model availability depends on the plan. On a Starter Quota account only Gemini Helium and Gemini 4 Hydrogen may appear.
- Claude/GPT codecs are implemented and tested against a fake Cloud Code server, not validated live on a paid plan in this environment.
- Credentials stay in the OS keychain managed by `agy`; ATool does not write tokens into project files.
- Direct mode uses internal Cloud Code endpoints and may break if Antigravity changes. Do not describe ATool as an official Google or OpenCode integration, and do not claim it bypasses quotas or rate limits.

## Uninstall

```powershell
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1
```
