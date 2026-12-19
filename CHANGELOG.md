# Changelog

All notable changes to ATool are documented in this file.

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
