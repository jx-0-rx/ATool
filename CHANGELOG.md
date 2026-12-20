# Changelog

All notable changes to ATool are documented in this file.

## [0.4.1] - 2026-12-19

### Added

- Optional companion plugin `tui` configuration: `"tui": false` hides every ATool TUI command, shortcut, palette entry, slash command and startup update toast; object form supports `enabled`, `palette`, `slash`, `shortcuts` (default/custom/disabled, including `"*": false` and per-command values), `updateNotifications` and per-command `commands` overrides. Provider, hooks, login and RPC stay active when TUI entries are hidden.
- Unit coverage for TUI option resolution and installer smoke coverage confirming custom `tui` options survive install and update.

### Changed

- `install.mjs` now preserves existing companion plugin options (such as custom `tui`, `models`, `command` or `idleTimeoutMs`) while updating `transport` and required fields; previously only `transport` was carried across updates.

## [0.4.0] - 2026-12-19

### Added

- Built-in updater available from the TUI (`/agy-update [check|install]`, shortcut `<leader>shift+u`) and RPC (`checkUpdate` / `installUpdate`). It checks the latest GitHub release, shows release notes, requires and verifies the `ATool-<tag>.sha256` checksum asset, downloads the platform archive, validates the extracted version, runs the bundled installer with `--no-reload`, backs up the previous installed files and restores them if installation fails.
- Cached daily update check in the TUI that shows a toast once per newer release without auto-installing. Opt out with `ATOOL_DISABLE_UPDATE_CHECK=1`; override the feed with `ATOOL_RELEASE_API_URL`; optional `GITHUB_TOKEN`/`GH_TOKEN` raises GitHub API rate limits.
- Unit tests for version comparison, asset selection, checksum parsing, rate-limit/non-HTTPS errors, update cache/notification state, checksum-mismatch refusal, and an end-to-end download/extract/installer/rollback test against a local release server.

### Changed

- Shared Node/PowerShell binary resolution moved to `src/runtime.ts` for both login and updater.
- `install.mjs uninstall` also removes `antigravity-update-check.json`.

## [0.3.2] - 2026-12-19

### Added

- Model entries now expose the catalog's preferred effort as OpenCode `experimental.defaultVariant` and propagate optional `supportsTemperature` metadata into `capabilities.temperature`, while preserving per-model capability overrides from `opencode.json`.
- Direct language model downloads remote media URLs referenced by prompt media or tool-result files and inlines them before calling Cloud Code, with a 15 MiB limit, 15-second timeout, bounded redirects re-validated per hop, and loopback/private/link-local address blocking.
- Unit coverage for remote media materialization and SSRF/size guards, audio/video payload lowering, metadata helpers, plus a real OpenCode 2.6.5 integration test for PDF attachments through Direct.

### Changed

- Documented that OpenCode 2.6.5 core rejects audio/video attachments on AI SDK routes (`AUDIO_APIS`/`VIDEO_APIS` do not include `ai-sdk`) even though the Direct codec supports them; images and PDFs work end-to-end.

## [0.3.1] - 2026-12-19

### Fixed

- Session titles for the `antigravity` provider now derive from the user's actual topic instead of OpenCode's title meta-prompt text (`Here is the first message of the conversation...`). The local title hook unwraps initial `<message>` prompts and regeneration `<conversation>` prompts, skips injected `Used tool:` and subagent preamble lines, and still avoids spending a model turn.

### Added

- Integration coverage against real OpenCode 2.6.5 confirming Direct-mode reasoning parts are published and stored (`--thinking`), and that the local title hook produces the user topic with a single model request and no extra title turn.
- README and machine-readable docs on reasoning visibility (`session.thinking`, `session.toggle.thinking`, `--thinking`), local titles, and update compatibility for runtime plugins.

### Changed

- Documented that OpenCode 2.6.5 hides reasoning blocks by default in the TUI and how to show them.

## [0.3.0] - 2026-12-19

### Added

- OpenCode 2.6.5 AI SDK runtime route: the `antigravity` provider now uses `package: "aisdk:antigravity-local"` with plugin `aisdk.hook("sdk"/"language")` registrations. The same runtime selects **Direct** or **ACP** per request, so `/agy-mode` still switches without restarting OpenCode.
- Direct-mode failures are mapped into OpenCode-native typed errors (`ContextOverflow`, `PayloadTooLarge`, `MediaLimit`, retryable `Provider`, `Network`, `RateLimit`, etc.), enabling OpenCode's automatic retry policy, overflow compaction, media trimming, reasoning-signature recovery and 2.6.5 empty-response continuation.
- Cache affinity: Cloud Code's `sessionId` now uses OpenCode's session affinity (shared by child/forked sessions) for prompt-cache routing, while recorded stats and provider session mapping keep the real session ID.
- Integration tests against real OpenCode 2.6.5 and fake Cloud Code/fake `agy` cover 5xx retry, friendly quota behavior without retries, context-overflow compaction, media/payload trimming, empty-response continuation and ACP fallback.

### Changed

- Provider registration switched from the legacy `file:///.../provider/provider.mjs` package to `aisdk:antigravity-local`. `install.mjs` migrates existing provider entries automatically and keeps the existing `.atool.bak` backups for rollback; `check` reports legacy `file://` entries.
- `provider.mjs` is now also imported by the companion plugin for the shared Direct runtime and exports `getDirectManager`; the legacy `model()` export remains for old configurations.
- Provider contract cleanup: `provider.model()` emits the 2.6.5 capabilities shape (`tools`, `reasoning`, `cache`, `temperature`) and no longer returns the legacy per-model `cost` array; catalog `model.cost` remains OpenCode's cost source with long-context tiers.
- Typed provider metadata keys follow OpenCode's canonical provider mapping (`google`, `anthropic`, `openai`) so thought signatures replay correctly across tool steps.
- Transport config resolution now honors `OPENCODE_CONFIG_DIR`, `ATOOL_CONFIG_DIR` and `opencode.jsonc` when reading or persisting `/agy-mode`.
- Updated dependencies to `@opencode/ai` / `@opencode/plugin` 2.6.5 and documented OpenCode 2.6.5 as the tested version.

### Fixed

- Direct-mode context overflow, oversized payloads, media-limit errors, transient server failures and network errors are no longer opaque thrown errors that bypass OpenCode recovery; quota/rate-limit/authentication failures keep their clean friendly text finish without automatic retries.
- `409`/`408` Direct HTTP errors are treated as retryable server failures instead of invalid requests.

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
