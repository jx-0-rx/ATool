# Changelog

All notable changes to ATool are documented in this file.

## [0.2.1] - 2026-12-19

### Fixed

- OpenCode Remote/mobile now shows the model maker's bundled SVG logo (Google, Anthropic or OpenAI) instead of a generic letter placeholder: the companion plugin publishes the `canonical` provider ID on every model entry.
- `/agy-stats` no longer waits for `agy usage --json`; the RPC accepts `includeQuota: false` and returns local session statistics immediately.
- `/agy-usage` caches quota results for 60 seconds (prefetched after load; stale entries are returned immediately and refreshed in the background up to 30 minutes), shortens the timeout from 20s to 12s, and falls back to the last successful snapshot on errors.
- Model catalog refreshes deduplicate concurrent requests, and `/agy-reload` shows an immediate progress toast while `agy acp` discovery runs.

### Added

- Default leader shortcuts for all five TUI commands: `<leader>d` (mode), `<leader>v` (usage), `<leader>shift+v` (stats), `<leader>shift+s` (status) and `<leader>shift+r` (reload).
- Documentation explaining OpenCode Remote's compact model labels and the CLI Recent section deduplication.

## [0.2.0] - 2026-12-19

Cross-platform installer and Linux/macOS support.

### Added

- Cross-platform Node.js installer CLI (`install.mjs`) with `install`, `uninstall` and `check` commands for Windows, Linux and macOS.
- Thin OS wrappers: `install.sh`, `uninstall.sh`, `check.sh` (Linux/macOS) and rewritten `install.ps1`, `uninstall.ps1`, `check.ps1` (Windows).
- Linux/macOS online installer `docs/install-online.sh` and `ATool.tar.gz` release asset; Windows `docs/install-online.ps1` now delegates to `install.mjs`.
- `install.mjs` options: `--config-dir`, `--transport direct|acp`, `--no-reload`; JSONC config support with timestamped backups; platform-correct `file://` URLs.
- GitHub Actions installer smoke tests on `ubuntu-latest`, `windows-latest` and `macos-latest`.
- Unified skill/machine docs update (`llms.txt`, `agent-install.md`, `AGENTS.md`) for Node.js 18+ and all three platforms.
- Linux credential hint for `secret-tool`/`libsecret-tools` in the provider auth error.

### Changed

- Installer requirement: Node.js 18 or newer (also used by the Google login helper).
- Platform badge and docs now list Windows, Linux and macOS.
- Website install/agent sections show both PowerShell and Bash one-liners.
- Release documentation and checksums updated for `ATool.zip` and `ATool.tar.gz`.

## [0.1.0] - 2026-12-19

Initial public release: Google Antigravity inside OpenCode V2.

### Added

- Native OpenCode V2 provider (`app/provider/provider.mjs`, compiled from `provider.ts` and `direct.ts`) exposing Antigravity models, limits, modalities, reasoning variants and `model.cost` under `antigravity/*`.
- **Direct mode** (default): OpenCode owns the harness (system prompt, tools/MCP, plans, compaction, context and usage); Antigravity supplies the model through Cloud Code.
- **ACP mode** (fallback): `agy acp` runs its own agent loop, tools and session, with a permission bridge and stream mapping.
- Dynamic model catalog discovered from `agy acp` and enriched with `v1internal:fetchAvailableModels` (context/output limits, input modalities, thinking levels, provider family and exact variant API IDs).
- Native codecs for Gemini, Claude and GPT/OpenAI families (JSON schema tools, thought signatures, continuation tokens, typed errors, inline media, `$ref` cleanup).
- TUI integration: `/agy-mode` (with direct `direct|acp` arguments), `/agy-usage`, `/agy-stats`, `/agy-status` and `/agy-reload`, all also available from the `Ctrl+P` palette under **Antigravity**.
- Quota and usage reporting (`/agy-usage`, `/agy-stats`), equivalent API cost with official list prices, per-turn breakdown and cumulative totals.
- Windows PowerShell installer, uninstaller and diagnostics (`install.ps1`, `uninstall.ps1`, `check.ps1`).
- One-line online installer (`docs/install-online.ps1`) for humans and AI agents, plus machine-readable docs (`docs/llms.txt`, `docs/agent-install.md`, `AGENTS.md`).
- SVG icon shapes derived from the original provider logos (`app/assets/icons/`), including a sprite, individual files and a preview page.
- Documentation site and visual assets (`docs/`), GitHub Actions validation workflow, issue templates and security policy.

### Security

- Reuses the existing `agy` OAuth credential from the OS keychain (`gemini:antigravity-unified`); no tokens are written to project files.
- Added `SECURITY.md` with private vulnerability reporting guidance.

### Known limitations

- Windows/PowerShell scripts only; Linux and macOS are untested.
- Model availability depends on the Antigravity plan. On the Starter Quota test account only Gemini Helium and Gemini 4 Hydrogen are enabled; Claude/GPT codecs were validated against a fake Cloud Code server, not live on a paid plan.
- Direct mode uses internal, undocumented Cloud Code endpoints that can change without notice.
- Equivalent API cost is an estimate based on public list prices, not Antigravity subscription billing.
