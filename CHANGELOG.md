# Changelog

All notable changes to ATool are documented in this file.

## [0.5.0] - 2026-12-20

Major release consolidating Antigravity session import/sync, native titled sessions, the updater and rollback center, per-task Direct/ACP transport, remote/mobile server commands, ACP MCP and client fs/terminal tooling, sidebar and model-picker customization, native reasoning variants, and Gemini tool-calling hardening. Sanitized development logs and harness reports are included under [docs/reports](docs/reports/README.md).

### Added

- `/agy-import` imports complete Antigravity CLI and app/IDE conversations into new OpenCode sessions read-only: user messages, reasoning summaries, tool calls, tool results, timestamps, workspace metadata and title fallback. Available as a TUI command, palette entry and slash command (`antigravity.import`, default shortcut `<leader>shift+i`).
- `/agy-sync` selects which Antigravity stores are watched for real-time sync (`CLI`, `App/IDE` or both; `off`/`status` also supported) and persists the selection plus session links in `antigravity-session-sync.json` next to `opencode.json`. New Antigravity conversations are auto-imported after they settle; linked mirrors refresh when Antigravity changes while OpenCode is idle and not viewing them; conflicting OpenCode-side changes pause automatic mirror updates with a warning.
- Concurrent-session warnings: OpenCode shows a toast when Antigravity is actively using a linked session, and ATool shows a cross-platform desktop notification warning that OpenCode is using the session (Antigravity has no in-app notification hook). TUI options and docs cover the new `sync` command (`antigravity.sync`, default shortcut `<leader>shift+y`).
- Prompt footer **Direct/ACP indicator** (clickable): renders the active transport in the prompt footer via OpenCode's additive `prompt.footer.status` slot (`Direct` in accent color, `ACP` in warning color) only while the selected prompt model belongs to Antigravity; updates reactively after `/agy-mode`, quick toggles and `config.updated` events, and hides when the `toggle` command, all TUI entries, or the Antigravity model selection is disabled/absent.
- Instant Direct/ACP toggle command `antigravity.toggle` (palette entry `Antigravity: toggle mode (Direct / ACP)`, default shortcut `Tab`). `Tab` toggles only while an Antigravity model is active and the prompt is focused; with the autocomplete menu open it still completes the suggestion. OpenCode's native agent cycle (`Shift+Tab`, Build/Plan) is not rebound, and `Ctrl+Tab` is left free for terminal/session tabs.
- Unit coverage for Antigravity conversation listing/import mapping, sync-state persistence, watcher auto-import filtering (selected stores, baseline, ACP-mapped sessions), warning/notification behavior, mirror refresh and divergence pausing, plus the `toggle` TUI option defaults.
- Per-task transport assignment `/agy-task` (`antigravity.task`, default shortcut `<leader>shift+t`, aliases `/antigravity-task` and `/agy-task-mode`): assigns `off`, `direct`, `acp`, `direct->acp`, `acp->direct`, alternating `direct<->acp` / `acp<->direct` to the current session (or a pending plan to the next task when no session is open). Plans are persisted in `antigravity-task-transport.json`, override the global mode for requests in that session, and advance automatically after a task completes successfully via the `experimental.idle` hook (failures and interruptions do not advance). The footer indicator shows task plans (`Direct (task)`, `ACP (task)`, `Direct→ACP`, `Next: Direct→ACP`, etc.) reactively, and clicking a task-plan badge opens the task selector.
- Update management: persistent local backups in `antigravity-local-backups/` before each update (up to 3 kept), `/agy-update rollback` / `rollbackUpdate` RPC to restore the previous installed version, `/agy-update uninstall` / `uninstallAtool` RPC to remove ATool from `opencode.json`, `cli.json`, the installed folder and runtime sidecars, `/agy-update notes [n]` / `releaseNotes` RPC to list recent GitHub releases with notes, `/agy-update status` / `updateInfo` RPC, and `/agy-update log` or `/agy-update openlog` / `readUpdateLog` and `openUpdateLog` RPCs. Update, rollback, uninstall, task-plan and handoff actions are recorded in `antigravity-update.log` next to `opencode.json`.
- `/agy-update` with no arguments now opens an interactive **update center** instead of only checking the latest release: it shows whether an update exists and lists every action (update, browse GitHub release notes, status/backups, rollback when a backup exists, uninstall, view log, open log, help), even when ATool is already up to date or GitHub is unreachable. `/agy-update notes [n|tag]` fetches up to 50 recent GitHub releases (default 20) into a release picker and shows full notes for the selected release; a version tag opens that release directly.
- All Antigravity alerts, confirmations and selectors now request centered presentation from the OpenCode host dialog (`dialog.set({ centered: true, size })` before and after opening).
- Update rollback is always available as a button in the update center: it restores the local backup when one exists, and otherwise lists older GitHub releases (filtered below the installed version) and installs the chosen tag with SHA-256 verification and a backup of the current files. `installUpdate` accepts `{ tag, allowDowngrade }`, `checkForUpdate` resolves `releaseTag` via the GitHub tags endpoint, and `/agy-update install <tag>` installs a specific release.
- `/agy-task` improvements: `next` (or `pending`) and `session` prefixes select whether a plan applies to the next new task or the current session even while a session is open; the quick toggle (`Tab` / `antigravity.toggle`) flips the active task plan when one is set instead of changing the hidden global default; and handoffs now also work through a `session.idle` + `session.execution.succeeded` event fallback (deduplicated with the `experimental.idle` hook and ignoring failed/interrupted executions or sessions waiting on their own background work).
- Long content opens in a dedicated scrollable **Antigravity page/tab** registered through `router.register` and opened with `router.navigate({ type: "plugin", name: "antigravity" })`, using an OpenTUI `scrollbox` (keyboard arrows/PgUp/PgDn, mouse wheel, visible scrollbar): `/agy-update log` (up to the last 3000 lines), release-note details, `/agy-update help`, `/agy-usage` and `/agy-stats` no longer overflow modal alerts. Short menus/confirmations stay in centered host dialogs.
- The Antigravity page now uses neutral theme text colors (`theme.text.base` for title/body, `theme.text.muted` for subtitle/footer) instead of the blue/cyan accent, and `Esc` closes it and returns to the previous route (renderer `onKeyDown` on the page/scrollbox plus a priority-100 `escape` keymap layer enabled only while the page is active).
- Single **Antigravity UI settings** command (`/agy-ui`, `antigravity.ui`, default shortcut `<leader>shift+g`, group **Antigravity**, title `Antigravity: UI settings`) replaces the separate `Antigravity UI` palette section and opens the UI configuration on Enter: `Tab switches mode` On/Off, footer mode badge On/Off, update notifications On/Off, Sidebar context info submenu, reset UI defaults. Orchestrator model selection was moved out of `/agy-ui` into Switch Model.
- Optional **sidebar Context extension** with three styles and configurable colors, appended under the built-in Context section via `sidebar.content` (built-in Context untouched, cumulative spend survives context compaction): **Text lines** (clean short bucket labels `Weekly` / `5-hour`, no ellipsis; `● Weekly  86.2% left`, `Session: $1.55 · 3.3M tok · 29 turns`), **Bars** (12-cell segmented `█`/`░` bars with `% left · % used`), and **Ring** (large high-resolution Braille gauges with the percentage in the center). Primary and secondary colors selectable from `theme`, white, gray, green, cyan, orange, yellow, red, magenta; applied across all three styles. UI preferences persist in `antigravity-ui.json`.
- **Orchestrator variants in Switch Model**: `gemini-pro-orchestrator` (Carbon) and `gemini-pro-orchestrator-neon` now expose variants `balanced` (planner Medium + Hydrogen Medium), `quality` (planner High + Hydrogen Medium), `max` (planner XHigh + Hydrogen High) and `claude` (planner High + Claude Sonnet 5.5 Medium), with `balanced` as default. Selecting a variant in Switch Model writes the standard `"orchestrator": { "planner", "executor" }` block to `~/.gemini/antigravity-cli/settings.json` (backup `.atool.bak`) and logs the change; Orchestrator Direct requests never receive the synthetic variant as a reasoning effort and ACP requests do not send `thought_level` for them.
- **Larger, denser Braille Ring gauges**: the sidebar **Ring** style now draws each gauge on a 23×11 cell grid (2×4 dots per cell = 46×44 dots, ~2,024 sub-cell pixels) with a thick solid band, remaining/used arcs in the primary/secondary colors, one-decimal percentage centered in the hole and `Weekly · 86.2% left` below (caption lines no longer wrap). The word "donut" was removed from the UI labels and descriptions. A 1-second UI ticker keeps the gauge, countdown and session percentage live; `session.usage.updated`, `session.idle` and `session.execution.succeeded` trigger immediate refreshes (quota remains cached 60 s server-side).
- **More accurate sidebar session quota % and reset countdown**: new `Session quota %` option (default **On**) shows quota consumed by the current session with one-decimal precision (`6.2%`; tiny values show `<0.1%` instead of rounding to 0%). The server plugin now records each session's quota baseline in `antigravity-quota-baselines.json` inside the `model.request` hook **before the session's first primary request** (waiting briefly for cached quota data), using the shared `recordQuotaBaseline` helper; the TUI falls back to the same helper and reads the precise `remaining_fraction` from `agy usage --json`. Baselines reset when a bucket refills or its reset window changes. New `Reset countdown` option (default **On**) shows `resets in 1m 30s` (or days/hours/minutes) on its own line and ticks every second. Both are available for Text, Bars and Ring styles and toggle live from `/agy-ui` → `Sidebar context info`.
- **Antigravity model picker from the prompt box**: the temporary footer model badge was removed. Clicking the Antigravity model name already displayed in OpenCode's prompt metadata row inside the text box (`Build · Gemini Neon · Antigravity · medium`) opens the rounded **Antigravity models** panel above the composer (`session.composer.top`) listing every Antigravity model and its variants (efforts, or `Balanced` / `Quality` / `Max` / `Claude` for Orchestrator). Clicking a model or variant calls `session.switchModel`; `Esc` closes the panel. Because OpenCode 2.6.x has no slot for that metadata row, ATool locates its text renderable in the OpenTUI tree, attaches a mouse-up handler while an Antigravity model is active, and restores it on cleanup. Controlled by `Model picker: On/Off` in `/agy-ui` (default On); the new `catalog` RPC exposes models, variants and default variant.
- **Structured quota/usage view**: `/agy-usage` and `/agy-stats` summaries now render a structured report via `formatUsageView` (`ui-format.ts`): `QUOTA` heading, group names, labeled bucket lines with segmented `█`/`░` bars (`Weekly Limit Remaining: 86% left`, `14% used · resets …`), disabled buckets as `not applicable`, then `SESSIONS · Antigravity provider` with indented `Context`, `Tokens`, `Totals`, `Cost`, `Rate`, `Cumulative` and `Recent turns` rows — replacing the flat legacy text block in the summary dialog. These palette actions now open their summaries directly without the nested-dialog conflicts the removed `Actions…` submenu caused.
- **UI-only `/agy-ui` and restored command palette**: `/agy-ui` is again limited to interface settings (`Tab switches mode`, `Footer mode badge`, `Model picker`, `Sidebar context info` with `Session quota %`/`Reset countdown`, `Update notifications`, reset) and no longer contains an `Actions…` submenu. The ten action commands return to the `Ctrl+P` palette under **Antigravity**; only `Antigravity: toggle mode` is hidden from the palette by default because it only switches connections and duplicates `Tab`/the footer badge (`defaultPalette: false`, still overridable per command). Defaults keep `showIndicator: true` and `modelPanel: true` on reset.
- **Remote/mobile Direct/ACP server commands**: `ctx.command.transform` registers `/agy-direct`, `/agy-acp`, `/agy-toggle` and `/agy-task-plan [next|session] <off|direct|acp|direct->acp|acp->direct|direct<->acp|acp<->direct>` so OpenCode Mobile/Web/remote clients (which do not load TUI plugins) can drive the same transport and per-task plan sidecars as the TUI; the commands also appear in the TUI slash menu and log changes to `antigravity-update.log`.
- **ACP MCP forwarding and client fs/terminal surface**: enabled OpenCode MCP servers (local stdio with resolved absolute command, remote HTTP or `/sse`, env/header arrays) are translated to ACP `mcpServers` for `session/new` and `session/resume`; disabled/unresolvable entries are skipped and an agent rejecting MCP with `-32602` triggers one logged retry without MCP. `AcpProcess` now advertises `fs.readTextFile`/`fs.writeTextFile`/`terminal` when handlers exist and routes `fs/read_text_file` (with line/limit and a 16 MiB cap), `fs/write_text_file` (creating parent dirs) and `terminal/create|output|wait_for_exit|kill|release` (merged stdout/stderr, UTF-8-safe byte-limit truncation, process-tree cleanup) through OpenCode `permission.assert` (`read`/`edit`/`bash`); denials return JSON-RPC errors with no side effects. Bridge cleanup disposes terminals/processes.
- **Gemini tool calling hardening**: Direct Gemini requests with tools now default to `toolConfig.functionCallingConfig.mode: "VALIDATED"` so tool names and arguments are constrained to the declared schemas while the model can still answer normally; forced `toolChoice` values still map to `NONE`/`ANY`/`allowedFunctionNames`, and `native.toolConfig` can override the mode. Tool declarations normalize enum values to Gemini proto-compatible strings (preserving declared numeric/boolean types), strip empty/null enums with description hints, skip invalid boolean sub-schemas, and emit deterministic `propertyOrdering`. A tool-calling guidance paragraph is appended to the Gemini system instruction when tools are present, and function responses use structured `output`/`error` keys (preserving JSON outputs and tool errors for self-correction, with media kept in `parts`).
- **Direct cache and tool schema hardening**: tool declarations are deterministically sorted by API name (stable prompt-cache prefix regardless of OpenCode tool ordering), cleaned schemas are memoized in a bounded 512-entry cache, and schema normalization folds nullable `anyOf`/`oneOf` unions, filters null from `enum`/`const` values and recursively merges nested `allOf` for both Gemini proto Schema (`parameters`) and JSON Schema (`parametersJsonSchema`) tools/MCP schemas.
- Summary/page typography polish: body text is rendered line-by-line with bold section headings, muted markdown underlines, indented hierarchy and preserved blank lines instead of one loose text blob; release notes continue to be converted from markdown to readable text. Fixes sidebar word truncation (short `Weekly` / `5-hour` labels, no `…`).
- Summary dialog UX polish: rounded neutral-colored buttons for `Short 1` / `Normal 2` / `Long 3` / `More info` / `Close`, separators, bold titles, and release notes formatted as readable text (markdown headings underlined, `•` bullets, bold/code/link cleanup) via `ui-format.ts`.
- Centered summaries with Short/Normal/Long levels and More info: long Antigravity views (`/agy-update log`, release notes, `/agy-update help`, `/agy-usage`, `/agy-stats`) now open a non-tab centered summary dialog with `View: Short / Normal / Long` (keys `1`/`2`/`3` or clickable buttons) and a scrollbox; a **More info** button (or `M`) opens the full dedicated scrollable Antigravity page/tab. `Esc` closes the summary/page and returns to the previous route; the page uses neutral theme text colors. Palette command titles are shortened to ≤ 34 characters (for example `Antigravity: task transport`, `Antigravity: update center`, `Antigravity: import session`) so the `Ctrl+P` palette no longer truncates them (`tas`, `rel`, etc.); descriptions start with the key actions.
- **Ring sizes and sidebar customization**: `/agy-ui` → `Sidebar context info` now offers `Ring size` presets (`Small` 15×7, `Medium` 19×9, `Large` 23×11, `Extra large` 29×15) plus separate `Ring width` (15–35 cells) and `Ring height` (7–23 cells) controls persisted as `sidebarRingWidth`/`sidebarRingHeight`. Added sidebar `Visibility` modes (`Always`, `Antigravity model only`, `Shortcut only` with `/agy-sidebar`, default `<leader>shift+l`, `tui.commands.sidebar`) and `Percent format` selection (`Normal` up to one decimal, `Rounded` whole percent, `Exact` up to four decimals). The sidebar submenu is style-aware: Ring size/width/height options only appear for `Style: Ring`; `Bars` and `Text lines` hide them and show only applicable rows. Quota buckets still at 100% with an unstarted window now show `resets: enter first message to start` instead of a misleading rollover countdown.
- **Model picker keyboard navigation and session scoping**: when the Antigravity models panel is open, `↑`/`↓` move between models, `←`/`→` move between variants, `Enter` applies the highlighted selection and `Esc` closes it, with cursor/selection markers in the panel. The panel now records the session where it was opened, only renders while that session is current and an Antigravity model is active, and auto-closes when switching sessions or to a non-Antigravity model.
- **Direct native reasoning variants**: Direct Gemini/Cloud Code requests honor Google's named `thinkingConfig.thinkingLevel` enums (`MINIMAL`, `LOW`, `MEDIUM`, `HIGH`, `XHIGH`) and normalize catalog `variantMeta.thinkingLevel` metadata (`1/2/3/100` → `LOW`/`MEDIUM`/`HIGH`/`XHIGH`) instead of forwarding numeric values; `xhigh`/`max` send the native `XHIGH` enum with no 0–100 scale. Added `minimal` support to Direct effort/variant mapping and model suffixes.
- **Remote/mobile command feedback**: server-side `/agy-direct`, `/agy-acp`, `/agy-toggle` and `/agy-task-plan` now register before model-catalog loading so remote command catalogs are available as soon as the plugin activates, and post a display-only synthetic confirmation notice (`resume: false`) to the session inbox so Mobile/Web users see the applied mode/plan without waking a model turn or spending quota; live checks confirmed transport switches, inbox notices and no generated messages. Remote commands also remain listed in `GET /api/command` and work through `POST /api/session/:id/command`.
- **Tests**: added coverage for sidebar visibility/ring-size/percent-format settings, ring presets and clamps, style-aware sidebar menu options, model-panel arrow/session-visibility/keymap behavior, idle reset messaging, Direct `minimal`/native thinking levels including catalog `100`→`XHIGH` normalization, Gemini tool schema enum/ordering/boolean cleanup, default `VALIDATED` tool config with explicit/native overrides, structured function-response `output`/`error` payloads, and remote command confirmation reports. Previous additions cover `test/remote-commands.test.ts` (transport switch/toggle, task plans, validation), `test/acp-client.test.ts` (MCP translation, fs/terminal surface, truncation/kill/cleanup), bridge permission/MCP fallback tests, and Direct schema/order cache tests. Full suite: **171 tests, 158 passed, 13 skipped, 0 failed**; `npx tsc --noEmit` passed; OpenTUI harness #13 passed **6 / 6** checks.

### Changed

- Mode switching (`/agy-mode`, `antigravity.toggle`, indicator click) is now instant and reload-free: the live transport is persisted in `antigravity-transport.json` next to `opencode.json` instead of rewriting `opencode.json`, and the `setMode` RPC no longer reloads providers/models. This removes the OpenCode config-reload/plugin-teardown cascade that caused slow switches, model/provider flicker and instability. `plugins[].options.transport` remains the default/fallback and explicitly changing it overrides the live state; the installer removes the state on explicit `--transport`, `check` reports the live mode, and `uninstall` cleans it up.
- Rapid `Tab` presses are serialized so double-taps toggle deterministically (`Direct → ACP → Direct`); the indicator only renders while an Antigravity model is selected and `Tab` doesn't toggle for other providers.
- `/agy-import` opens faster: conversation availability is checked with one directory scan instead of per-summary filesystem calls, the TUI caches the session index briefly and uses cached project data when available.
- Direct/ACP selection is now resolved per model request: `createAntigravityLanguageModel` accepts the call options and honors the request-scoped `x-antigravity-transport` header set by the session hook before falling back to the global mode. Mode switches and per-task assignments therefore take effect without reloading providers or models.
- `install.mjs uninstall` also removes `antigravity-task-transport.json` and `antigravity-update-state.json` alongside the existing sidecars.
- TUI plugin loading is registered explicitly in `cli.json` (`plugins`): `install.mjs` adds the installed package path, `check` verifies it and `uninstall` removes it. OpenCode's TUI now loads `antigravity-local.tui` directly even when the background server's cached plugin inventory drops the `tui` feature after an in-place reinstall, so `/agy-*` commands, palette entries and the prompt indicator no longer disappear after restarting only the TUI.
- TUI entrypoint moved from `src/tui.ts` to `src/tui.tsx` to render the prompt footer JSX indicator through OpenCode's host Solid/OpenTUI runtime; `app/package.json` now exposes `./tui` as `./src/tui.tsx` and declares OpenTUI/Solid peers (`@opentui/core`, `@opentui/solid`, `solid-js`). `src/tui.ts` remains as a compatibility re-export so already-running TUI processes that cached the old entrypoint can hot-reload the TSX plugin.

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
