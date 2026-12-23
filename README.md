<p align="center">
  <img src="docs/intro.svg" alt="Welcome to ATool - Google Antigravity inside OpenCode V2" width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-22c55e.svg" alt="License: MIT"></a>
  <a href="https://opencode.ai/"><img src="https://img.shields.io/badge/OpenCode-V2%202.6.x-111827.svg" alt="OpenCode V2 2.6.x"></a>
  <a href="https://www.microsoft.com/windows/"><img src="https://img.shields.io/badge/platform-Windows-0078D6.svg" alt="Platform: Windows"></a>
  <a href="https://www.kernel.org/"><img src="https://img.shields.io/badge/platform-Linux-1f2937.svg" alt="Platform: Linux"></a>
  <a href="https://www.apple.com/macos/"><img src="https://img.shields.io/badge/platform-macOS-111827.svg" alt="Platform: macOS"></a>
  <a href="https://antigravity.google/download/"><img src="https://img.shields.io/badge/agy-%3E%3D1.5-4285F4.svg" alt="Antigravity CLI >= 1.5"></a>
  <a href="https://jx-0-rx.github.io/ATool/"><img src="https://img.shields.io/badge/docs-website-0ea5e9.svg" alt="Website"></a>
  <a href="https://github.com/jx-0-rx/ATool/releases/latest"><img src="https://img.shields.io/badge/release-v0.5.6-2563eb.svg" alt="Latest release: v0.5.6"></a>
  <img src="https://img.shields.io/badge/status-experimental-f59e0b.svg" alt="Status: experimental">
</p>

ATool is a local **Google Antigravity** integration for **OpenCode V2**. It adds an `antigravity` provider backed by OpenCode's AI SDK plugin runtime and a companion plugin that reuse your existing `agy` session, expose discovered models and reasoning variants in OpenCode, and can run each turn in **Direct** mode (OpenCode owns the harness) or **ACP** mode (`agy acp` as fallback).

It is an unofficial community project, not affiliated with Google or OpenCode. Website, interactive **Beta • Demo** and visual overview: **[jx-0-rx.github.io/ATool](https://jx-0-rx.github.io/ATool/)**.

## Interactive website (Beta • Demo)

The GitHub Pages site is now fully interactive and has two demo modes.

- **Visual Lab · Beta (default)** runs the **official OpenCode V2.6.6 web UI** with the **real ATool Desktop plugin** (`app/gui/`) on one in-browser mock backend. The unmodified MIT-licensed Rune/WASM bundle (~45 MB unpacked, ~15 MB compressed) runs on the visitor's hardware inside a VM-style shell; **OpenCode App** is the desktop layout and **OpenCode Web · Phone** is the same official responsive UI rendered at phone width (not the native Android APK). A page-scoped Service Worker (`docs/demo/opencode/sw.js` + `mock-api.js` + `mock-fixtures.js`) answers every `/api/*` request, plugin RPC and SSE stream with synthetic fixtures that start empty: no preloaded chats, no imported conversations, no quota or plan data, no account-specific model catalog and no machine paths. Visitors can enable the real ATool plugin, accept the Welcome dialog, open a new session, send a prompt and get a clearly labeled simulated streamed reply. The UI bundle loads lazily when the Visual Lab enters the viewport, `sw.js` caches it after first load, and **Reset demo** clears mock state and UI tabs. The native OpenCode CLI TUI (Bun/OpenTUI) and Android app (Kotlin/Compose) cannot run in a static page and are linked, not recreated; unsupported browsers fall back to the lightweight simulation.
- **Lightweight simulation** is an instant, hand-built browser playground: titlebar pill, composer popover, task plans (with handoff advancement), sync overwrite simulation, Orchestrator, downloads/rollback, 14 preferences, `Ctrl+K` palette, `+ New task` and a 7-step guided tour. It starts with no preloaded chat and no quota values. The shared-state TUI simulator, 5-hop delegation chain with live-test artifacts and playable offline game, and install configurator work alongside it.

Both demo modes make no model calls and request no credentials; the mock backend makes no network requests. Only browser-local state (`localStorage` / IndexedDB for the real UI tabs and plugin approval, `localStorage` for simulation preferences, checklist items and tour progress) is stored. OpenCode is MIT licensed (license and bundle notes live in `docs/demo/opencode/`); ATool remains an unofficial community project.

## Highlights

- **OpenCode-native provider runtime**: the provider is declared as `aisdk:antigravity-local` and served by the plugin's AI SDK hooks, so models, limits, modalities, the catalog's default reasoning variant, variants, canonical icons and `model.cost` appear as regular OpenCode models under `antigravity/*`.
- **Media handling**: images and PDF attachments are sent inline to Cloud Code; remote media URLs referenced by prompts or tool results are downloaded with SSRF, size, timeout and redirect guards before inlining.
- **Typed failures and recovery**: Direct-mode Cloud Code errors are classified into OpenCode's native error kinds, so automatic retries, context compaction, media trimming and reasoning-signature recovery work through OpenCode's own session runner. Quota and authentication failures still finish with a clean friendly message and are not retried automatically.
- **Cache affinity**: Direct requests use OpenCode's session affinity (shared with child and forked sessions) for provider-side prompt cache routing while stats stay scoped to the real session.
- **Field-reported quota efficiency**: in a single-run comparison with Gemini 4 Neon (XHigh), Direct mode finished a ~15x larger research task in 32 minutes using 15% of the 5-hour quota and 3% of the weekly quota, while ACP took 46 minutes using 73% of the 5-hour quota and ~19% of the weekly quota for the smaller task (one observation, not a controlled benchmark; see [Direct vs ACP](#direct-vs-acp) and the [field report](docs/reports/direct-vs-acp-field-report.md)).
- **Dynamic model catalog**: discovered from `agy acp` and enriched with `v1internal:fetchAvailableModels` (context/output limits, input modalities, thinking levels, provider family and exact variant API IDs).
- **Two transports**:
  - **Direct** (default): OpenCode keeps its system prompt, tools/MCP, plan mode, compaction, context and usage accounting. Antigravity only supplies the model through Cloud Code.
  - **ACP** (fallback): `agy acp` runs its own agent loop, tools and session; ATool bridges permissions, forwards OpenCode's MCP servers, exposes permission-gated ACP client fs/terminal methods and streams updates.
- **Quota and cost visibility**: `/agy-usage` and `/agy-stats` show weekly quota, context/cache usage, tokens, reasoning, per-turn breakdown and cumulative **equivalent API cost** based on official list prices.
- **Local titles and reasoning passthrough**: session titles are derived locally from the user's request without spending a model turn, and Direct-mode thought summaries are forwarded as OpenCode reasoning parts with signatures preserved.
- **Antigravity session import**: `/agy-import` reads complete conversations from the Antigravity CLI and app/IDE stores and imports their user messages, reasoning summaries, tool calls and tool results into a new OpenCode session. The source conversation is never modified.
- **Real-time session sync watcher**: `/agy-sync` selects the CLI store, the shared App/IDE store or both. New Antigravity conversations are imported into OpenCode after they settle, and linked mirrors refresh when Antigravity changes while OpenCode is idle and not viewing them. By default, if OpenCode and Antigravity both change a linked session, automatic mirror updates pause with a warning instead of overwriting OpenCode changes; `/agy-sync overwrite on` switches to **overwrite mode**, where Antigravity changes replace the linked OpenCode mirror even when OpenCode edited it (previously paused links are retried and replaced once the mirror session is closed). OpenCode changes are still not written back into Antigravity: Antigravity's private SQLite/protobuf stores are read-only and never modified.
- **Direct/ACP prompt indicator and quick toggle**: the prompt footer shows the active transport (`Direct` in accent color, `ACP` in warning color) only while the selected model belongs to Antigravity. With an Antigravity model active, toggle it instantly with `Tab` while the prompt is focused or by clicking the indicator. When the autocomplete menu is open, `Tab` still completes the suggestion; native agent cycling (`Shift+Tab`) is untouched and `Ctrl+Tab` stays free for terminal/session tabs. Mode changes are stored in `antigravity-transport.json` and applied per request without rewriting `opencode.json` or reloading providers/models, so switching is immediate and does not flicker.
- **Antigravity model picker from the prompt box**: no extra model badge is added below the prompt; click the Antigravity model name already shown in the prompt's metadata row (`Build · Gemini Neon · … · medium`, inside the text box) to open a rounded **Antigravity models** panel above the prompt (`session.composer.top`) listing every Antigravity model with its variants (efforts, or `Balanced` / `Quality` / `Max` / `Claude` for Orchestrator). Use `↑`/`↓` to move between models, `←`/`→` to move between variants, `Enter` to apply the highlighted selection through OpenCode's `session.switchModel`, or `Esc` to close; clicking a model or variant still works. The panel is scoped to the session where it was opened and only appears while an Antigravity model is active, so it closes automatically when switching to another session or a non-Antigravity model. Can be turned off with `Model picker` in `/agy-ui`. Because OpenCode 2.6.x does not publish a plugin slot for that metadata row, ATool locates the active Antigravity model text in the OpenTUI renderable tree each second, wraps its mouse-up handler while an Antigravity model is active, and restores it on cleanup; the logic fails silently if the host tree shape changes.
- **Antigravity UI settings (`/agy-ui`)**: a single `Antigravity: UI settings` entry inside the `Antigravity` group of `Ctrl+P` opens the UI configuration on Enter: `Tab switches mode` (enable/disable Tab toggling), footer Direct/ACP badge, `Model picker`, update notifications, `Auto-download updates`, optional **Sidebar context info** submenu, and reset. Only UI-related preferences live here; the action commands stay in the command palette.
- **Palette**: all action commands remain listed in `Ctrl+P` under **Antigravity** except `Antigravity: toggle mode` (`antigravity.toggle`), which was removed from the palette because it only switches connections and duplicates `Tab`/the footer badge. `/agy-ui` keeps only interface settings. Each command can still override `palette` in the plugin's `tui` options.
- **Optional sidebar limit + spend (3 styles, real-time)**: when enabled, appends a block under the built-in Context section showing remaining Antigravity quota, current-session quota consumption, reset countdown and session spend from cached quota and cumulative provider stats. Styles: **Text lines** (`● Weekly  86.2% left · Session 6.2% used · resets in 1m 30s`, `Session: $1.55 · 3.3M tok · 29 turns`), **Bars** (12-cell segmented `█`/`░` bars plus `% left · % used`), and **Ring** (large high-resolution **Braille** gauge — each terminal cell packs a 2×4 dot grid, so the 23×11-cell ring resolves 46×44 dots, ~2,024 sub-cell pixels — with a thick band, remaining/used arc in primary/secondary colors, percentage in the center, and `Weekly · 86.2% left` below). `Session quota %` (on by default) shows the quota percentage consumed by the current session with one-decimal precision (`6.2%`, or `<0.1%` for tiny usage); the server plugin records each session's quota baseline before its first primary request (shared `antigravity-quota-baselines.json`, keyed per bucket, reset on refill or reset window change) so the percentage counts the session from the start rather than from the first sidebar redraw. `Reset countdown` (on by default) shows `resets in 1m 30s` (or days/hours/minutes) on its own line and ticks every second; a bucket at 100% whose window has not started yet shows `resets: enter first message to start` instead of a countdown. A 1-second UI ticker refreshes the countdown and re-queries usage (quota itself is cached 60 s and revalidated in the background), and `session.usage.updated` / idle / execution events refresh the block immediately. Bucket labels are shortened cleanly (`Weekly` / `5-hour`, never ellipsized); Text/Bars/Ring all honor the configurable primary/secondary colors (`theme`, white, gray, green, cyan, orange, yellow, red, magenta). **Ring sizes and customization**: presets **Small** (15×7), **Medium** (19×9), **Large** (23×11, default) and **Extra large** (29×15), plus separate custom **Ring width** (15–35 cells) and **Ring height** (7–23 cells) selectors in `/agy-ui` → `Sidebar context info`; custom sizes persist in `antigravity-ui.json` (`sidebarRingWidth` / `sidebarRingHeight`). The submenu is style-aware: `Ring size`, `Ring width` and `Ring height` appear only when `Style: Ring`; `Bars` and `Text lines` hide those rows and show only the options that apply to them (with style-appropriate color descriptions). **Visibility modes**: `Always`, `Antigravity model only` (hidden for non-Antigravity models), or `Shortcut only` (hidden until toggled with `/agy-sidebar`, default `<leader>shift+l`, configurable as `sidebar` in `tui` options). **Percent format**: `Normal` (up to one decimal, default), `Rounded` (whole percentages) or `Exact` (up to four decimals from the precise quota fraction). The built-in Context block is not replaced, and cumulative spend is not reset by context compaction.
- **Orchestrator models in Switch Model**: `Orchestrator (Carbon)` and `Orchestrator (Neon)` now expose Switch Model variants `balanced` (planner Medium + Hydrogen Medium), `quality` (planner High + Hydrogen Medium), `max` (planner XHigh + Hydrogen High) and `claude` (planner High + Claude Sonnet 5.5 Medium). Selecting a variant applies the pair by writing the standard `"orchestrator": { "planner", "executor" }` block of `~/.gemini/antigravity-cli/settings.json` with a `.atool.bak` backup (ATool logs it). No Orchestrator model pickers live inside `/agy-ui` anymore.
- **Per-task transport and automatic handoff**: `/agy-task` assigns `Direct`, `ACP` or a handoff plan (`Direct→ACP`, `ACP→Direct`, or alternating `Direct↔ACP` / `ACP↔Direct`) to the current session or the next new task (prefix `next`). Requests in that session use the assigned transport, and when the task completes successfully the plan advances automatically for the next turn; failed or interrupted tasks do not advance. If a task plan is active, `Tab` flips the task plan instead of the hidden global default.
- **Remote/mobile Direct/ACP commands and quota**: the server plugin registers `/agy-direct`, `/agy-acp`, `/agy-toggle`, `/agy-task-plan [next|session] <off|direct|acp|direct->acp|acp->direct|direct<->acp|acp<->direct>` and `/agy-quota` through `ctx.command.transform` (registered before model-catalog loading finishes), so OpenCode Mobile/Web/remote clients (which do not run TUI plugins) can switch the global transport, assign per-task/handoff plans or read remaining Antigravity limits; the commands are also available from TUI slash completion. They update the same `antigravity-transport.json` / `antigravity-task-transport.json` sidecars as the TUI controls, log to `antigravity-update.log`, and apply to all requests server-side. Each valid command also posts display-only Antigravity notices to the session inbox with `resume: false` (metadata `{ source: "antigravity", command, ... }`), so Mobile/Web users see the resulting mode/plan or one compact quota line per bucket without waking a model turn or spending quota.
- **ACP MCP servers and client tools**: OpenCode's configured MCP servers (enabled local stdio and remote HTTP/SSE entries, with headers/env) are translated and passed to `agy acp` `session/new`/`session/resume` (`mcpServers`); disabled/unresolvable entries are skipped, and if an agent rejects MCP configuration with `-32602` ATool retries once without MCP servers and logs the fallback. The ACP client surface advertises `fs.readTextFile`, `fs.writeTextFile` and `terminal` capabilities and handles `fs/read_text_file` (optional line/limit slice), `fs/write_text_file` (creates parent directories), and `terminal/create|output|wait_for_exit|kill|release` (merged stdout/stderr, UTF-8-safe `outputByteLimit` truncation, process-tree cleanup). Every file/terminal operation is gated by OpenCode's `permission.assert` (`read` / `edit` / `bash`) and rejected operations return JSON-RPC errors without touching disk or spawning processes.
- **Direct reasoning variants**: Gemini/Cloud Code requests use Google's native uppercase named thinking levels (`MINIMAL`, `LOW`, `MEDIUM`, `HIGH`, `XHIGH`) through `thinkingConfig.thinkingLevel`; `xhigh`/`max` are sent as the native `XHIGH` enum instead of numeric 0–100 values. Catalog `variantMeta.thinkingLevel` metadata is normalized (`1`→`LOW`, `2`→`MEDIUM`, `3`→`HIGH`, `100`→`XHIGH`) rather than forwarded numerically, and `minimal` is recognized alongside `low`/`medium`/`high`/`xhigh`/`max`.
- **Direct cache and tool hardening**: tool declarations are sorted deterministically by API name so OpenCode's tool list ordering changes do not bust the prompt cache prefix and cleaned tool schemas are memoized (bounded 512-entry cache). Gemini proto Schema cleaning normalizes nullable `anyOf`/`oneOf` unions, null enum/`const` values, nested `allOf`, numeric/boolean `enum` values to proto-compatible strings, empty/null enum entries, boolean sub-schemas and deterministic `propertyOrdering`; JSON Schema cleaning does the same for `parametersJsonSchema` tools/MCP servers.
- **Gemini tool-calling reliability**: tool-enabled Direct Gemini requests default to `toolConfig.functionCallingConfig.mode: "VALIDATED"` (schema-constrained arguments while still allowing text or tool calls; `toolChoice` `none`/`required`/`tool` still map to `NONE`/`ANY`/allowed names, and `native.toolConfig` can override the mode). A concise tool-calling guidance paragraph is appended to the Gemini system instruction while tools are active. Function responses use Google's structured `response.output` (preserving JSON tool output structure) and `response.error` keys for failed tools so the model can self-correct, with media results still attached as inline `parts`.
- **Automatic install/update welcome intro**: after installing or updating ATool, the next TUI launch opens the centered, scrollable welcome dialog once with a banner-style hero at the top (badge, large ATool wordmark, tagline, pills and the Antigravity/Gemini/Claude/OpenAI provider tiles) followed by **What is ATool?**, **How it fits together** (`OpenCode V2 -> ATool -> Antigravity` with Direct/ACP notes), six feature cards (Direct + ACP, dynamic model catalog, quota and cost, session import/sync, built-in updates, local-first and cross-platform), command chips, requirements and an unofficial-project disclaimer. Scroll with arrows or `j`/`k` (PgUp/PgDn, Home/End also work); close with `Enter`, `Esc` or by clicking `esc`/`start`. **There is no manual access**: `/agy-intro` (and its aliases/palette entry/shortcut) was removed; the shown version is recorded in `antigravity-intro.json` and reset by `install.mjs` so it appears once per install/update. Desktop shows its Welcome to ATool dialog once per installed version the same way (no palette command).
- **OpenCode Desktop app (Rune GUI plugin)**: the same package exports a native OpenCode Desktop GUI part (`app/gui/`, `./gui-experimental` -> `gui/plugin.toml`, contract `1.22`, least-privilege `server-rpc` only) that reuses ATool's server RPC: a **titlebar pill** (`Direct · <pct>%`, or `ACP task · <pct>%` with an active task plan; click toggles Direct/ACP or flips the task plan), a **composer control** with three placements (**Above** = classic pill above the text box, **Inside** = inline inside the composer toolbar next to the model picker, default, **Hidden**; label `Direct · <pct>%` by default) that opens a popover right above the control showing available/consumed quota bars per Antigravity quota group, reset countdowns, provider errors, Direct/ACP buttons, task override controls (flip plan / clear override), refresh, open panel and settings; an **ATool side panel** (execution mode; a **Task plan** editor for this session or the next task with all seven plans `Off/Direct/ACP/Direct→ACP/ACP→Direct/Direct↔ACP/ACP↔Direct`; an **Antigravity sessions** card with session-sync scope `Off/CLI/App/IDE/Both`, overwrite mirror toggle, watcher status and an import browser for recent Antigravity conversations; limits and quota; the open session's context/tokens/cache/API cost/recent turns; provider status with model catalog and `agy` path; an **Orchestrator** card with planner/executor model and effort selects that write the Antigravity CLI `orchestrator` block; and a full **Update center** with download, install, rollback, release-notes browser, update-log viewer, open log file and uninstall); a **Home welcome card** with quota mini-cards, Direct/ACP buttons, reload models, settings and docs; an **ATool settings page**; and ten `Ctrl+K` palette commands (`ATool: Toggle Direct / ACP`, `Refresh limits and status`, `Open provider panel`, `Reload Antigravity models`, `Open settings`, `Check for updates`, `Download available update`, `Install downloaded update`, `Roll back last update`, `Post quota summary to chat`). The Welcome to ATool dialog is not in the palette; it appears automatically once per installed version. The server plugin now also runs the real-time Antigravity session sync watcher itself (so sync works in Desktop without a TUI attached), using the local OpenCode service descriptor for the experimental session import/export endpoints. **Import and sync complete the ATool command surface in Desktop**: the only TUI-only items left are TUI appearance/behavior settings and the TUI sidebar/visual customization. Customization in Settings -> **ATool** (14 preferences persisted in the GUI `prefs` store): Titlebar status and content (**Both / Mode / Quota**), Composer control (**Above / Inside / Hidden**) and content (**Full / Compact / Quota / Icon**), Home welcome card, Layout density (**Comfortable / Compact**), Primary quota metric (**Weekly / 5-hour / Lowest**), Quota precision (**1 decimal / Whole**), Disabled buckets switch, Auto-refresh plus interval (**15s / 30s / 60s / 2m / 5m**), and panel section switches (**This session**, **Provider status**, **Updates**). Quota shows enabled buckets only (`available = remaining × 100`, `consumed = (1 - remaining) × 100`; weekly preferred by default) and lists disabled buckets separately. The UI is English, follows the active desktop theme, works on Windows/Linux/macOS and asks to enable ATool once in Desktop (approval is bound to the SHA-256 of the GUI files). It does not touch OpenCode's native update/highlights card or ATool's `/agy-update` flows.
- **Delegation OpenCode <-> Antigravity without MCP**: the server plugin registers the `antigravity_delegate` tool, which runs a non-interactive Antigravity turn (`agy --print --output-format json --mode ...`) in a workspace and returns its final text plus conversation id, usage and status; optional `model` (for example `gemini-helium-low`), `allowCommands` (adds `--dangerously-skip-permissions` only when explicitly requested), `timeoutSec`, `workdir` and `depth` (capped at 4 to prevent delegation loops). For the reverse direction, the installer adds a native Antigravity plugin (`atool-opencode-bridge` under `<home>/.gemini/config/plugins/`) with the `opencode-delegate` skill and rule; it runs the bundled `scripts/opencode-delegate.mjs` wrapper, which starts a fresh `opencode run --format json --auto` session and prints only its final answer. This enables the full chain `OpenCode -> Antigravity -> OpenCode -> Antigravity -> OpenCode` without any MCP server. Permissions remain explicit: `allowCommands: false` (default) lets Antigravity edit files but auto-denies terminal commands.
- **TUI integration**: ten palette entries under **Antigravity** (all commands except `Antigravity: toggle mode`, which stays available through `Tab` and the footer badge, and `Antigravity: sidebar limits`, which is shortcut-only by default) with matching slash commands where applicable; `/agy-ui` contains only UI preferences.
- **Built-in updater**: `/agy-update` checks the latest GitHub release, shows notes, verifies the SHA-256 checksum, runs the bundled installer with config backups and prompts for a restart. It also keeps local rollback backups (`/agy-update rollback`), can uninstall ATool from OpenCode (`/agy-update uninstall`), shows recent GitHub release notes (`/agy-update notes`) and lets you view or open the ATool log (`/agy-update log`, `/agy-update openlog`). A fresh startup check refreshes the release feed and shows a toast when a newer release is available (the cache still keeps the once-per-version toast deduplicated; no silent installs).
- **Installed Antigravity CLI detection**: ATool runs `agy --version` and reads the client build (`cl`) embedded in the installed `agy` binary, showing the detected version in `/agy-status`, the welcome intro and Desktop surfaces. Direct mode and `fetchAvailableModels` send `antigravity/cli/<installed version>` with the matching `cl` instead of a fixed CLI version (fallback to the last known values only if detection fails). Validated with `agy` 1.6.2; no Google changelog is needed for the version handshake.
- **Local-first credentials**: reuses the existing `agy` credential from the OS keychain; ATool does not write tokens to project files.

## How it works

<p align="center">
  <img src="docs/architecture.svg" alt="ATool architecture: OpenCode, provider, companion plugin, agy CLI and Cloud Code" width="100%">
</p>

| Component | Role |
| --- | --- |
| `app/provider/provider.mjs` | Direct runtime bundle. Handles Direct SSE/tool/usage translation, typed errors and cache affinity; ACP lives in `app/src/bridge.ts`. |
| `app/src/` | Companion plugin. Registers the `aisdk:antigravity-local` SDK/language hooks, syncs the catalog dynamically, sets up the Google login method, handles the ACP permission bridge and title hook, and exposes RPC + TUI commands. |
| `app/gui/` | OpenCode Desktop GUI plugin (Rune, `./gui-experimental` -> `gui/plugin.toml`): titlebar pill, inline composer-toolbar control + popover, ATool panel, Home card, settings page and palette commands. Window half only; talks to the companion plugin through the existing `antigravity-local/*` RPC methods. |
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

In ACP mode ATool forwards OpenCode's configured MCP servers to the agent and exposes the optional ACP client filesystem/terminal surface (`fs/read_text_file`, `fs/write_text_file`, `terminal/*`) through OpenCode permissions; Antigravity's own native tools still run inside `agy acp`. Direct mode keeps OpenCode's agent loop/tools and adds deterministic tool declaration ordering, schema normalization and memoized schema cleaning so cached prompt prefixes remain stable.

#### Direct vs ACP field report

In a single-run field comparison with **Gemini 4 Neon (XHigh)** (same account; not a controlled benchmark), Direct mode completed a ~15x larger web-research task in **32 minutes** using **15%** of the 5-hour quota and **3%** of the weekly quota, while ACP completed the smaller task in **46 minutes** using **73%** of the 5-hour quota and **~19%** of the weekly quota. The lower quota use in Direct mode is consistent with OpenCode's stable prefix caching; ACP runs `agy acp`'s own agent loop and tool policy. See the [Direct vs ACP field report](docs/reports/direct-vs-acp-field-report.md) for workloads, quota snapshots, the `Hi` comparison against Antigravity 2.0, the caching explanation and caveats. ACP remains the ToS-supported route (see [Terms of Service and Direct mode](#terms-of-service-and-direct-mode)).

## Requirements

- **Windows, Linux, or macOS**.
- **Node.js 18 or newer** (used by the cross-platform installer and the Google login helper).
- **OpenCode V2** (tested with `2.6.5`; the Desktop GUI part was live-validated with OpenCode `2.6.6` and OpenCode Desktop `1.1.1`).
- **OpenCode Desktop** (optional): the native titlebar pill, inline composer-toolbar control, ATool panel, Home card and settings page load through the package's `./gui-experimental` export (Rune plugin contract `1.22`), validated with OpenCode `2.6.6` (bundled with Desktop `1.1.1`); older servers may not list `./gui-experimental` yet.
- **Antigravity CLI** `agy` **>= 1.5.x** on `PATH`, signed in (`agy login --status`). ATool detects and displays the installed `agy` version at runtime (validated with `agy` 1.6.2); `1.5.x` is the minimum requirement, not a fixed version.
  - On Linux, `agy` credential access uses `secret-tool` from `libsecret-tools` (for example `sudo apt install libsecret-tools` on Debian/Ubuntu). Alternatively set `ANTIGRAVITY_CREDENTIAL_JSON`.
- No administrator rights required.

### Updates and compatibility

ATool is loaded by OpenCode as a runtime plugin and AI SDK provider, so a normal OpenCode update does not require a new ATool build as long as OpenCode's plugin and AI SDK hook contracts remain compatible (validated with OpenCode `2.6.5`). OpenCode V2 plugin APIs are still evolving; a future breaking hook change may require an updated ATool release.

ATool includes a built-in updater:

- **Update center from the TUI**: `/agy-update` (no arguments) opens an interactive, screen-centered update center showing whether a newer release exists and offering every action: update from GitHub, browse release notes, update status/backups, roll back update (always visible: restores the local backup when available, otherwise lets you pick an older GitHub release to downgrade to), uninstall, view log, open log and help. All Antigravity alerts, confirmations and selectors request centered presentation from the host dialog. `/agy-update check` only reports the latest release; `/agy-update install [tag]` installs the latest release (or a specific GitHub tag such as `0.4.0`) after confirmation for a specific tag.
- **Release notes and ATool log**: `/agy-update notes [n|tag]` fetches up to 50 recent GitHub releases (default 20) into a release picker; selecting one shows its full notes, date, flags and URL, and passing a version tag (for example `/agy-update notes 0.4.0`) opens that release directly. Updates, rollbacks, task-plan changes and task handoffs are recorded in `antigravity-update.log` next to `opencode.json`; `/agy-update log` shows recent lines and `/agy-update openlog` opens the file with the system default app. `/agy-update status` shows the installed version, rollback backup and log path.
- **Integrity and rollback**: the updater downloads the platform archive (`ATool.zip` on Windows, `ATool.tar.gz` on Unix), requires and verifies the release's `ATool-<tag>.sha256` checksum asset, validates the extracted version, runs the bundled `install.mjs install --config-dir <dir> --no-reload` (which backs up `opencode.json`), and restores the previous installed files if installation fails. Before replacing files it also saves a persistent copy of the installed app in `antigravity-local-backups/` (up to 3 kept). `/agy-update rollback` (RPC `rollbackUpdate`) restores that backup when present; without a local backup it lists older releases from GitHub and installs the chosen tag via `installUpdate({ tag, allowDowngrade: true })` (same SHA-256 verification and a fresh backup of the current files). `/agy-update install <tag>` installs any specific release tag the same way. It is a separate confirmation and needs a reload/restart afterwards.
- **Uninstall and reinstall**: `/agy-update uninstall` (RPC `uninstallAtool`) removes the ATool plugin and provider entries from `opencode.json`, the TUI registration from `cli.json`, the installed `antigravity-local` folder and runtime sidecar files (keeping local backups and the ATool log). Your `agy` session and the Antigravity app are not touched.
- **Restart required**: updated or rolled-back files load after restarting OpenCode or running `opencode reload`; the updater does not restart the service itself.
- **Automatic background download**: the TUI refreshes the release feed at startup, every 5 minutes while it stays open, and when opening `/agy-update` (`checkForUpdateCached({ force: true })`), so releases published while OpenCode is running are detected without a restart and a stale cached "up to date" result cannot hide them; the cache is still used to report each version's toast once. When a newer release exists and `Auto-download updates` is On (default, stored as `autoDownloadUpdates` in `antigravity-ui.json`), the TUI downloads and SHA-256-verifies the platform archive in the background into `antigravity-update-cache/` (metadata in `antigravity-update-stage.json`), retrying the `downloadUpdate` RPC briefly while the server plugin finishes loading. A toast reports the verified download once; `/agy-update` then shows `Install downloaded ATool vX` and reuses the cached archive immediately instead of downloading again. `/agy-update download [tag]` downloads without installing, and `/agy-update status` shows whether an update is downloaded. Set `Auto-download updates` Off in `/agy-ui` to return to check-only notifications. Installation still requires `/agy-update`; updates are never installed silently. Set `ATOOL_DISABLE_UPDATE_CHECK=1` to opt out of checks and downloads.
- **Environment**: `ATOOL_RELEASE_API_URL` overrides the release feed and `ATOOL_RELEASES_API_URL` overrides the release-notes list (HTTPS required, loopback HTTP allowed for local testing); `GITHUB_TOKEN` or `GH_TOKEN` can raise GitHub API rate limits. The updater needs Node.js 18+ on `PATH` (falls back to standard install locations) to execute the bundled installer.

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

The online scripts take no command-line flags, but optionally forward `ATOOL_TRANSPORT` (`acp` or `direct`) and `ATOOL_CONFIG_DIR` to `install.mjs`:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command '$env:ATOOL_TRANSPORT=''acp''; irm https://jx-0-rx.github.io/ATool/install-online.ps1 | iex'
```

```bash
curl -fsSL https://jx-0-rx.github.io/ATool/install-online.sh | ATOOL_TRANSPORT=acp bash
```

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
- copies `app/` (including the Desktop `gui/` part) to `~/.config/opencode/antigravity-local` (or `$OPENCODE_CONFIG_DIR` / `--config-dir`);
- links the installed package at `<config>/node_modules/opencode-antigravity-local` (a directory junction on Windows, a symlink on Linux/macOS) so OpenCode resolves the `./gui-experimental` manifest by package name and OpenCode Desktop can discover ATool from the active `opencode.json` plugin entry; the TUI and server parts also work without the link;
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
| `/agy-mode [direct\|acp]` | `<leader>d` | Antigravity: switch mode | Opens the mode selector. `/agy-mode direct` or `/agy-mode acp` switches directly. |
| Prompt footer `Direct` / `ACP` indicator (clickable) | `Tab` | — | Shown only when an Antigravity model is selected; shows the active transport and switches instantly between Direct and ACP without a dialog. `Antigravity: toggle mode` is intentionally not listed in `Ctrl+P`. |
| Prompt box model name (clickable, for Antigravity models) | `↑`/`↓`/`←`/`→`/`Enter`/`Esc` | — | Click the model name in the prompt's metadata row (the `Build · Gemini Neon · … · medium` line inside the text box) to open the **Antigravity models** panel above the composer. Use arrows to move between models/variants and `Enter` to apply (clicking also works); `Esc` closes it. The panel only appears in the session where it was opened and while an Antigravity model is active. Toggle with `Model picker` in `/agy-ui`. |
| `/agy-task [next\|session] [plan]` | `<leader>shift+t` | Antigravity: task transport | Assigns a transport to the current session (or the next new task with the `next` prefix, even while a session is open): `off`, `direct`, `acp`, `direct->acp`, `acp->direct`, `direct<->acp` (alternate starting Direct) or `acp<->direct` (alternate starting ACP). Without a plan opens a selector with the current plan. Handoff plans advance after the task completes successfully. |
| `/agy-import [search]` | `<leader>shift+i` | Antigravity: import session | Lists Antigravity CLI and app/IDE conversations, previews the mapped transcript and imports it as a new OpenCode session. Accepts a title, workspace or conversation ID to filter. |
| `/agy-sync [off\|cli\|app\|all\|status\|overwrite on\|off]` | `<leader>shift+y` | Antigravity: session sync | Chooses which Antigravity stores to watch for real-time session sync: CLI only, App/IDE only or all Antigravity. `status` shows the watcher, overwrite mode and linked-session state. `overwrite on` lets Antigravity replace linked OpenCode mirrors even when OpenCode edited them (previously paused links are refreshed once the mirror session is closed); `overwrite off` restores pause-on-conflict. Antigravity's own stores stay read-only. |
| `/agy-usage` | `<leader>v` | Antigravity: quota and usage | Structured quota and usage view (QUOTA groups with bars, reset times, SESSIONS rows with context/tokens/cost/cumulative/recent turns), in a centered Short/Normal/Long summary with a More info page. |
| `/agy-stats` | `<leader>shift+v` | Antigravity: session stats | Session-only structured view: context, tokens, cost, cumulative totals and recent turns per session, in a centered Short/Normal/Long summary with a More info page. |
| `/agy-status` | `<leader>shift+s` | Antigravity: provider status | Active transport, model count, installed `agy` version, `agy` binary path and last provider error. |
| `/agy-reload` (alias `/agy-models`) | `<leader>shift+r` | Antigravity: reload models | Re-discovers models from `agy acp` and refreshes limits, modalities and variant IDs. |
| `/agy-update [install [tag]\|download [tag]\|check\|notes\|status\|rollback\|uninstall\|log\|openlog\|help]` | `<leader>shift+u` | Antigravity: update center | Opens the interactive, centered update center when called without arguments: update from GitHub (or install an already auto-downloaded update), download without installing, browse GitHub release notes, view status/backups/downloaded update, roll back update (local backup or older GitHub release), uninstall ATool from OpenCode, view or open the ATool log, and help. `install <tag>` installs a specific release; subcommands run each action directly. |
| `/agy-ui` (aliases `/antigravity-ui`, `/agy-settings`) | `<leader>shift+g` | Antigravity: UI settings (group **Antigravity**) | UI-only configuration screen: `Tab switches mode`, `Footer mode badge`, `Model picker`, `Sidebar context info` submenu (Enabled, Visibility Always/Antigravity model only/Shortcut only, Style Text/Bars/Ring, Ring size presets Small 15×7/Medium 19×9/Large 23×11/Extra large 29×15, Ring width 15–35, Ring height 7–23, Primary/Secondary colors, `Session quota %`, `Reset countdown`, Percent format Normal/Rounded/Exact), `Update notifications`, `Auto-download updates` (default On), reset UI defaults. |
| `/agy-sidebar` (alias `/antigravity-sidebar`) | `<leader>shift+l` | - (shortcut-only by default) | Toggles the Antigravity sidebar limits block when visibility is `Shortcut only`; still available in `tui.commands.sidebar` overrides. |
| _(automatic)_ Welcome intro | - | - | The rich scrollable ATool welcome intro opens automatically once after each install/update (first TUI launch; tracked in `antigravity-intro.json`, cleared by the installer). There is **no** slash command, alias, palette entry or shortcut for it; scroll with arrows or `j`/`k` (PgUp/PgDn, Home/End) and close with `Enter`, `Esc`, clicking `esc` or clicking `start`. |

The command palette lists every ATool action under **Antigravity** except `Antigravity: toggle mode` (removed because it only switches connections and duplicates `Tab`/the footer badge); `/agy-ui` contains only UI-related settings. Individual commands can still opt into or out of the palette with `"commands": { "<name>": { "palette": true|false } }`.

Server commands for remote/mobile clients (also usable from the TUI prompt slash menu):

| Command | Palette (`Ctrl+P`) | Description |
| --- | --- | --- |
| `/agy-direct` | — (server command) | Set the global Antigravity transport to Direct. |
| `/agy-acp` | — (server command) | Set the global Antigravity transport to ACP. |
| `/agy-toggle` | — (server command) | Toggle the global Antigravity transport between Direct and ACP. |
| `/agy-task-plan [next\|session] <off\|direct\|acp\|direct->acp\|acp->direct\|direct<->acp\|acp<->direct>` | — (server command) | Assign a per-session task transport/handoff plan (default) or the pending plan for the next new task (`next`). |
| `/agy-quota` | — (server command) | Read remaining Antigravity limits and post one compact display-only notice per quota bucket (for example `Weekly: <pct>% left · <reset>` per enabled bucket, plus disabled notices). |

These server commands drive the same sidecars and reply with a display-only synthetic notice in the session inbox (`resume: false`, so no model turn or quota is consumed). OpenCode Mobile/Web clients must use the V2 command API (`command.list` / `session.command`, adopted upstream in OpenCode Mobile ADR 0025); if `/agy-*` does not appear or execute there, update/relaunch the client or run `opencode api get /api/command` to confirm the server exposes them.

**Quota limits in OpenCode Remote / Mobile**: the official mobile apps are native SwiftUI/Kotlin clients and do not load third-party GUI plugins; their session sheet shows Model, Context and Cost rows only. ATool surfaces the same Antigravity limits in the chat through the server command `/agy-quota`: run it in any session from OpenCode Remote/Mobile (it is listed in the slash-command picker from `GET /api/command`) and it posts one short display-only notice per bucket, sized for the single-line notices in the mobile transcript. The full sentence travels in `text`, and metadata carries `source: "antigravity"`, `command: "agy-quota"`, group, bucket, remaining fraction and reset time. Notices use `resume: false`, so they never start a model turn or spend quota. A permanent native Quota row next to Cost in the mobile session sheet requires an upstream change in `anomalyco/opencode-mobile`; ATool's server plugin cannot add native rows to that app.

The default leader key is `ctrl+x`. The prompt footer `Direct`/`ACP` indicator appears only while the selected prompt model belongs to the Antigravity provider. With an Antigravity model active, `Tab` toggles the mode while the prompt is focused (or click the indicator); when the autocomplete menu is open, `Tab` still completes the suggestion. Clicking the Antigravity model name shown in the prompt's metadata row (inside the text box; no extra badge is added) opens the Antigravity models panel above the composer; use arrows and `Enter` to choose or `Esc` to close. The picker is on by default and controlled by `Model picker` in `/agy-ui`. OpenCode's native agent cycle (`Shift+Tab`, Build/Plan) is untouched, and `Ctrl+Tab` is not bound by ATool so it keeps working for terminal and session tabs. Mode switches are applied live and persisted in `antigravity-transport.json` next to `opencode.json`; `opencode.json` is not rewritten and providers/models are not reloaded, so switching is instant and does not flicker. `plugins[].options.transport` remains the initial/default mode, and explicitly changing it in `opencode.json` takes precedence over the live state file. `install.mjs` registers the plugin path in `cli.json` (`plugins`) so the TUI loads the plugin directly, independent of the background server's cached plugin inventory; for manual setups, add `"plugins": ["<path to antigravity-local>"]` to `~/.config/opencode/cli.json`. The indicator updates immediately after `/agy-mode` or the toggle and also follows external changes. `/agy-import` reads the local Antigravity SQLite stores (`~/.gemini/antigravity-cli` and `~/.gemini/antigravity`) without modifying them and asks for confirmation before calling OpenCode's session import API. `/agy-sync` stores its selected stores and session links in `antigravity-session-sync.json` next to `opencode.json`; enabling it baselines conversations that already exist, then watches for new conversations and updates to linked mirrors (the initial baseline can be imported manually with `/agy-import`). If Antigravity writes to a linked session while OpenCode is running it, OpenCode shows a toast warning that Antigravity is using the session; when OpenCode is using a linked session, ATool shows a desktop notification warning that OpenCode is using it (Antigravity does not expose an in-app UI hook, so this warning is a system notification). If OpenCode also has local changes to a mirror, automatic mirror updates pause with a warning. `/agy-sync status` shows the selected stores, watcher state and linked/paused session counts. `/agy-stats` only reads local session statistics and `/agy-usage` caches the weekly quota for 60 seconds (prefetched after the plugin loads; older entries are returned immediately and refreshed in the background), so both open quickly; `/agy-reload` re-runs `agy acp` discovery and takes a few seconds while showing a progress toast. `/agy-update` with no arguments opens the centered update center (update from GitHub, browse release notes, status/backups, rollback, uninstall, view/open log, help); rollback restores the local backup when available or offers older GitHub releases to downgrade to, and `/agy-update install <tag>` installs a specific release tag. Installing runs the bundled installer with `--no-reload` after verifying the release checksum. Restart OpenCode or run `opencode reload` afterwards to load the new version. `/agy-update notes [n|tag]` lets you browse recent GitHub releases and read full release notes in a picker. All Antigravity dialogs request `dialog.set({ centered: true, size })` so they appear centered on screen. Long content no longer opens a tab by default or overflows a dialog. `/agy-update log`, release-note details, `/agy-update help`, `/agy-usage` and `/agy-stats` open a centered **summary dialog without creating a tab**, with a `View: Short / Normal / Long` selector (keys `1`/`2`/`3` or clickable buttons) and an internal scrollbox. A **More info** button (or key `M`) closes the summary and opens the full content in the dedicated scrollable Antigravity page/tab (`/agy-update log` keeps up to the last 3000 lines there). The page uses neutral theme text colors (no blue/cyan tint), and `Esc` closes a summary or the page and returns to the previous session/home (handled by the focused view and high-priority `escape` keymap layers active only while that view is open). Neither `/agy-ui` settings nor the command palette entries require editing `opencode.json`; UI settings are persisted in `antigravity-ui.json` next to `opencode.json` (override with `ATOOL_UI_SETTINGS_FILE`). Orchestrator variants live in Switch Model; selecting one mirrors the Planner/Executor pair into Antigravity CLI `settings.json` (`orchestrator.planner` / `orchestrator.executor`, backup `.atool.bak`); Antigravity CLI/ACP applies that pair when supported by the installed `agy` version. The summary dialog uses rounded, neutral-colored buttons (`Short 1`, `Normal 2`, `Long 3`, `More info`, `Close`), separators, line-by-line hierarchy (bold section headings, underlined markdown headings, indented details) and formatted release notes (markdown headings, bullets, bold, code and links converted to readable text). Command palette titles are kept short (≤ 34 characters) so the `Ctrl+P` list does not truncate them (`Antigravity: task transport`, `Antigravity: update center`, etc.). `/agy-task` keeps the global mode untouched: it stores per-session plans (or a pending plan for the next new task when no session is open, or with the `next` prefix inside a session) in `antigravity-task-transport.json` next to `opencode.json`, overrides the transport for requests in that session, and advances handoff plans only after a successful task completion (`experimental.idle` with a `session.idle` + `session.execution.succeeded` event fallback; failures and interruptions do not advance). The footer indicator reflects the active task plan (for example `Direct→ACP`, `ACP (task)` or `Next: Direct→ACP`), clicking a task-plan badge reopens the task selector, and `Tab` flips the active task plan when one is set (otherwise it toggles the global mode). `/agy-update rollback` restores the last saved version backup, `/agy-update uninstall` removes ATool from OpenCode, and all update, rollback, task-plan and handoff actions are recorded in `antigravity-update.log`.

### OpenCode Desktop app

OpenCode Desktop (Rune) loads the GUI half from the same package export (`./gui-experimental` -> `app/gui/plugin.toml`, contract `1.22`) on Windows, Linux and macOS; it was live-validated with OpenCode `2.6.6` (the server bundled with OpenCode Desktop `1.1.1`; older servers may not list `./gui-experimental` yet). When the installer registers the local plugin in `opencode.json`, it also links the installed copy into `<config>/node_modules/opencode-antigravity-local`. The server then lists the plugin with `features.gui = true` and Desktop serves the `gui/` folder to the window. On first launch Desktop asks **Enable plugin "ATool"?** with its source and the single requested capability (`server-rpc`, "Call server plugin RPC methods"); approve once. Approval is tied to the SHA-256 of the GUI files, so updating or editing `app/gui/` asks again. No separate GUI install step or network access is needed.

| Surface | What it shows and does |
| --- | --- |
| Titlebar pill | `Direct · <pct>%` / `ACP · <pct>%` next to the ATool icon; adds `task` when the open session has a task plan (`ACP task · <pct>%`). Clicking toggles the global mode, or flips the active task plan when one is set. It shows as an icon at rest and expands with its label on hover (the pill stays live: mode, quota and task state update when they change); the tooltip includes the selected quota, used percentage and reset time. **Titlebar content** can be `Both`, `Mode` or `Quota`. |
| Composer control + popover | **Composer control** chooses `Above` (the classic `ATool · Direct · <pct>%` pill above the composer, using the host-framed menu), `Inside` (default: rendered **inside the composer toolbar** via the `composer.toolbar` slot, in the text box next to the model picker) or `Hidden`. **Composer pill content** can be `Full` (`Direct · <pct>%`), `Compact` (`Direct`), `Quota` (`<pct>%`) or `Icon` (ATool mark only); the chosen content is respected at every width, and `Icon` keeps the model picker uncluttered. Click to toggle a popover **right above the control** with Direct/ACP buttons, the task override badge and **Flip task plan** / **Clear override**, quota bars per group with available/consumed percentages and reset countdowns, provider errors, **Refresh**, **Open panel** and **Settings**. In Desktop 1.1.1 the host cannot anchor a popover to a key inside a slot root and press events carry no pointer coordinates, so the inline popover computes the composer box (draft width 880 pt, session width 720 pt, shrinking when the side panel is open) and the inline button position inside the toolbar: it is horizontally centered on the button and its bottom edge sits just above the button, overlapping the lower composer toolbar area at any window size. It draws its own card. |
| ATool side panel | **Execution mode**, **Task plan** (target `This session` or `Next task`; choose `Off`, `Direct`, `ACP` or a handoff plan `Direct→ACP`, `ACP→Direct`, `Direct↔ACP`, `ACP↔Direct`; shows active session override, effective mode and pending next-task plan), **Antigravity sessions** (sync stores `Off`/`CLI`/`App/IDE`/`Both`; **Overwrite OpenCode mirrors** switch; watcher/stores/linked/paused/overwrite status; **Load sessions / Refresh list** browser of recent Antigravity conversations with **Import** and confirmation; imported sessions open in a new tab), **Limits & quota** (enabled buckets per group with available/consumed values and reset countdowns; disabled buckets listed separately when enabled), **This session** (model and transport, context window, tokens, cache hit, equivalent API cost, cumulative cost/turns and recent turns), **Provider status** (model count and names, installed `agy` version, `agy` binary path, last error, **Reload models**, **Refresh**), **Orchestrator** (current planner/executor labels; **Planner model**, **Planner effort**, **Executor model**, **Executor effort** selects; **Save orchestrator** and **Reset**; writes `orchestrator.planner`/`executor` to Antigravity CLI `settings.json` with a `.atool.bak` backup and stores it for ATool) and **Updates** (installed/current version, staged download, rollback backup; **Download vX**, **Install vX**, **Check for updates**, **Release notes** browser with selectable releases and in-panel notes preview, **View log** tail with **Open log file**, **ATool releases**, **Roll back to vPrev**, **Open release on GitHub**, and **Uninstall ATool**; install/rollback/uninstall ask for confirmation via the host dialog). The last three cards can be hidden from Settings. |
| Home welcome card | ATool version, detected `agy` version, global mode, status and **Refresh**; quota mini-cards per group; Direct/ACP buttons; **Reload models**, **Settings** and **Docs**. Compact density hides the intro paragraph and tightens spacing. |
| ATool settings page | Settings -> **ATool** (also listed under Settings in the `Ctrl+K` palette) with four groups: **Desktop integration** (Titlebar status, Titlebar content `Both/Mode/Quota`, Composer control `Above/Inside/Hidden`, Composer pill content `Full/Compact/Quota/Icon`, Home welcome card, Layout density `Comfortable/Compact`), **Quota display** (Primary quota metric `Weekly/5-hour/Lowest`, Quota precision `1 decimal/Whole`, Disabled buckets switch), **Refresh** (Auto-refresh switch, Refresh interval `15s/30s/60s/2m/5m`) and **ATool panel** (This session, Provider status, Updates switches), plus quota, provider, updates and documentation links. All 14 preferences persist in the GUI plugin's `prefs` store. |
| Command palette (`Ctrl+K`) | `ATool: Toggle Direct / ACP` (flips an active task plan), `ATool: Refresh limits and status`, `ATool: Open provider panel` (requires an open session), `ATool: Reload Antigravity models`, `ATool: Open settings`, `ATool: Check for updates`, `ATool: Download available update`, `ATool: Install downloaded update` (enabled when a staged update exists), `ATool: Roll back last update` (enabled when a rollback backup exists) and `ATool: Post quota summary to chat` (requires an open session; posts the same compact display-only notices as `/agy-quota` via `resume: false`). Settings search also indexes every ATool preference. |
| Delegation tools | OpenCode -> Antigravity: tool `antigravity_delegate` (`prompt`, optional `model`, `mode`, `allowCommands`, `timeoutSec`, `workdir`, `depth`). Antigravity -> OpenCode: Antigravity skill `opencode-delegate` wrapper (`node <install>/scripts/opencode-delegate.mjs --title ... --depth N --prompt-file <file>`), installed by `install.mjs` into `<home>/.gemini/config/plugins/atool-opencode-bridge`. Verified live with the 5-hop chain OpenCode -> Antigravity (`gemini-helium-low`) -> OpenCode -> Antigravity (`gemini-helium-low`) -> OpenCode building an offline Minecraft-like 2D block-sandbox game (`index.html`, 32.7 KB). |

Quota display rules: disabled buckets (`disabled: true` from `agy usage --json`) are never shown as active bars; when **Disabled buckets** is on they are summarized below the bars. Enabled buckets show `available = remaining × 100` and `consumed = (1 - remaining) × 100` with one decimal by default (or rounded with **Quota precision: Whole**). The primary summary badge/label uses **Primary quota metric**: `Weekly` (default, first enabled weekly bucket), `5-hour` (first enabled 5-hour bucket, falling back to weekly) or `Lowest` (enabled bucket with the least remaining quota, preferring weekly on ties). Popover and panel always show every enabled bucket. Model switching updates the UI immediately, and a forced refresh waits for any in-flight refresh before re-reading so stale responses cannot overwrite a mode or task-plan change.

The GUI half is least-privilege: `plugin.toml` declares only `capabilities = ["server-rpc"]`, and it calls ATool's server RPC methods (`mode`, `setMode`, `taskMode`, `setTaskMode`, `usage`, `status`, `catalog`, `reloadModels`, `updateInfo`, `checkUpdate`, `downloadUpdate`, `installUpdate`, `rollbackUpdate`, `releaseNotes`, `readUpdateLog`, `openUpdateLog`, `uninstallAtool`, `sessions`, `importSession`, `sessionSync`, `setSessionSync`, `quotaReport`, `orchestrator`, `setOrchestrator`) without adding new server endpoints outside ATool's own RPC namespace. It reads no credential files and contains no OS-specific code. It does not modify OpenCode's native update/highlights card or ATool's `/agy-update` and TUI flows.

If Desktop does not show ATool: run `node install.mjs install` to restore the link, restart OpenCode Desktop, and approve **ATool** when prompted. `node install.mjs check` reports whether the GUI plugin is linked (and `opencode api plugin.gui --param id=antigravity-local` should return the manifest descriptor when the server is running).

### Desktop vs CLI/TUI parity

| Capability | Desktop GUI | CLI/TUI |
| --- | --- | --- |
| Direct/ACP mode, quota, usage, session stats, provider status | Yes (titlebar pill, popover, panel, Home card, Settings) | Yes (footer, sidebar, `/agy-usage`, `/agy-stats`, `/agy-status`) |
| Task plans (all seven plans, session and next-task targets, flip/clear) | Yes (panel **Task plan** card + popover flip/clear) | Yes (`/agy-task`) |
| Updates: check, download, install, rollback, release notes, log, uninstall | Yes (panel **Updates** card, confirmation dialogs, 4 palette commands) | Yes (`/agy-update` interactive center) |
| Models reload, login/auth | Reload yes; Google sign-in uses OpenCode's provider auth flow | Reload yes; `/agy-update`/login auth method via OpenCode |
| Desktop customization (titlebar, composer placement/content, density, quota display, refresh, panel cards) | Yes (14 persisted prefs + palette + Settings search) | TUI has its own `/agy-ui` options (footer, sidebar, model picker, orchestrator, auto-download) |
| Antigravity session import browser and real-time sync watcher (`/agy-import`, `/agy-sync`) | Yes (panel **Antigravity sessions** card: import browser with confirm + auto-open tab; sync stores, overwrite toggle, watcher status; server-side watcher runs without a TUI) | Yes (`/agy-import`, `/agy-sync`) |
| Orchestrator configuration (planner/executor model + effort; writes Antigravity CLI settings) | Yes (panel **Orchestrator** card with selects, Save and Reset; OpenCode Switch Model presets still apply) | Yes (`/agy-ui` orchestrator) |
| Rich welcome intro | Home welcome card + automatic one-time Welcome to ATool dialog after install/update (no manual command) | Automatic one-time scrollable intro after install/update (no manual command) |
| Remote/Mobile quota notices (`/agy-quota`) | Server `/agy-quota` works in every client; palette `ATool: Post quota summary to chat` posts the same notices into the open session | `/agy-quota` |
| TUI appearance/behavior settings (footer mode badge, sidebar context/style/colors/ring, model panel, tab toggle, auto-download/update notifications) | Not applicable (Desktop uses its own GUI preferences) | Yes (`/agy-ui`, `/agy-sidebar`) |

Desktop now covers the functional ATool command surface: mode, task plans, quota/usage/stats, status, reload, full update center, session import, session sync with overwrite, orchestrator configuration, quota notices, welcome/about and delegation. The only TUI-only items left are TUI-specific appearance/behavior settings (footer badge, sidebar limits block/context/style, model panel, tab toggle, auto-download/update notifications), which do not apply to the Desktop shell.

### Terms of Service and Direct mode

Google's [Antigravity Additional Terms of Service](https://antigravity.google/terms/) (paragraph 6) prohibit, among other things, using Antigravity entitlements or credentials (such as OAuth tokens) directly inside third-party software outside the official Antigravity runtime, and repurposing the Antigravity harness as a raw model proxy for an external agent loop. They expressly permit running the unmodified harness through supported interfaces, such as a third-party UI over ACP, calling it as a tool or subagent from another harness (`agy --print`), and configuring it through skills/rules/plugins.

- **ATool Direct mode cannot be made ToS-compliant while it uses Antigravity OAuth credentials to call the Antigravity endpoint from OpenCode's own agent loop**; that is the pattern paragraph 6(a)/(b) describes. Changing headers or hiding the client does not change this.
- **ATool ACP mode (`agy acp`) is the supported route** for using Antigravity models inside OpenCode with your Antigravity sign-in: it wraps the unmodified Antigravity harness through ACP.
- **Delegation (`antigravity_delegate` via `agy --print` and the `opencode-delegate` skill) is permitted** by the same terms (headless CLI/tool or subagent use).
- **For a Direct-style loop with model access outside ACP**, use an official Google API key instead of Antigravity OAuth: Google AI Studio Gemini API or Vertex AI / Gemini Enterprise Agent Platform. In that setup the model provider is a separate official provider in OpenCode, not the Antigravity entitlement.

#### Community observation: ban reports and ToS compliance

The December 2026 Antigravity Additional Terms (Section 6) prohibit using Antigravity OAuth credentials outside the official runtime and using the harness as a raw model proxy for an external agent loop. Based on the code path, Direct mode falls under those prohibitions; that is a reading of the terms and code, not an official Google enforcement determination for any account, and it is separate from how often bans are reported in practice.

Public ban reports are noisy and do not show that ToS-compliant users are safer per account. In a community sample of Antigravity ban reports with known client usage (not official Google data), official clients and integrations described as ToS-compliant accounted for **52.8%** of recent reports (Dec 17-22) versus **47.2%** for unofficial third-party clients; before December unofficial clients were **61.8%-64.1%** versus **38.2%-35.9%**. Those are raw, self-reported counts without exposure denominators, so they cannot establish that following the ToS increases or decreases an individual account's ban probability, and there is no controlled evidence that ToS-compliant use is riskier per account than Direct. They do show that enforcement is noisy and that official/compliant users are also affected.

ATool's terms position is unchanged: Direct mode is not ToS-compliant while it uses Antigravity OAuth from OpenCode's own loop; ACP via `agy acp` is the supported route. See the [field report](docs/reports/direct-vs-acp-field-report.md#ban-reports-by-client-type) for the expanded census, methodology, December 2026 terms summary, operational-reality-vs-expectations analysis, code-risk audit and hardening options.

This summary is informational, not legal advice; consult the current official terms for your account and plan.

### Hiding ATool TUI entries and custom shortcuts

ATool TUI commands, shortcuts, the prompt footer mode indicator and update toasts are optional. Configure them through the companion plugin's `tui` option in `opencode.json`; the installer and updater preserve this option across updates:

- `"tui": false` (or `"tui": { "enabled": false }`) hides every ATool TUI command, keybind, palette entry, slash command, prompt footer mode indicator and startup update toast. The provider, hooks, login and RPC remain active.
- `"palette": false` removes ATool commands from the `Ctrl+P` command palette.
- `"slash": false` removes `/agy-*` commands from prompt slash completion.
- `"shortcuts": true` (default) keeps the default shortcuts (leader shortcuts and `Tab` for the mode toggle), `"shortcuts": false` disables all automatic bindings, or an object maps command names (or IDs such as `antigravity.mode` or `antigravity.toggle`) and `"*"` (for all unspecified commands) to a keybind string or `false`/`null`.
- `"commands"` maps a command name to `false` (disable it) or to `{ "enabled", "palette", "slash", "bind" }` for per-command overrides. For example `{ "toggle": { "palette": true } }` re-adds `Antigravity: toggle mode` to `Ctrl+P`, or `{ "usage": { "palette": false } }` hides a single entry.
- `"updateNotifications": false` keeps commands available while skipping the startup update toast.

Command names are `mode`, `task`, `toggle`, `import`, `sync`, `usage`, `stats`, `status`, `reload`, `update`, `sidebar` and `ui` (IDs `antigravity.mode`, `antigravity.task`, `antigravity.toggle`, `antigravity.import`, `antigravity.sync`, `antigravity.usage`, `antigravity.stats`, `antigravity.status`, `antigravity.reload`, `antigravity.update`, `antigravity.sidebar`, `antigravity.ui`). By default all commands are listed in `Ctrl+P` except `toggle` (kept reachable through `Tab` and the footer badge) and `sidebar` (shortcut-only toggle `<leader>shift+l`); set `"palette": true` on either to list it. Disabling `toggle` (or `"tui": false`) also removes the prompt footer indicator; disabling `sidebar` removes `/agy-sidebar` and its shortcut; disabling `ui` removes the palette entry and `/agy-ui`. The welcome intro has no command/options entry; it only appears automatically once after install/update. RPC methods remain available even when TUI entries are hidden.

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

Model entries expose the catalog's preferred effort as OpenCode's `experimental.defaultVariant` (typically `medium`) and publish `capabilities.temperature` from the catalog's `supportsTemperature` metadata when present. Per-model overrides in `opencode.json` are preserved (for example `providers.antigravity.models["gemini-helium"].capabilities.temperature: false`). In Direct mode, named reasoning efforts map to Google's native `thinkingConfig.thinkingLevel` enums (`minimal` → `MINIMAL`, `low` → `LOW`, `medium` → `MEDIUM`, `high` → `HIGH`, `xhigh`/`max` → `XHIGH`); catalog `variantMeta.thinkingLevel` metadata is normalized to those enum names when available, and no numeric 0–100 effort values are forwarded.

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
- **Internal endpoints**: Direct mode uses the undocumented Cloud Code endpoints `v1internal:streamGenerateContent` and `v1internal:fetchAvailableModels`. They can change or break without notice. Direct mode is not ToS-compliant with Antigravity OAuth under the current Additional Terms; ACP (`agy acp`) is the supported route. Use Direct at your own discretion.
- **Audio/video attachments on OpenCode 2.6.5**: OpenCode core only allows audio/video input media on the `generate-content`, `interactions` and `responses` APIs, and the AI SDK plugin route is named `ai-sdk`; OpenCode therefore rejects audio/video attachments before calling ATool even though the Direct codec lowers them correctly and unit tests cover them. Images and PDFs work in real OpenCode sessions. Remote media downloads are limited to 15 MiB / 15 seconds and block loopback and private network targets.
- **Estimated cost**: costs are official-rate API equivalents, not an Antigravity invoice. Cache writes are counted only when the backend reports explicit cache-write fields; otherwise they remain `0` (which can slightly underestimate Claude costs).
- **Updater**: installs only releases published on GitHub that include the matching `ATool-<tag>.sha256` checksum asset and require extraction via built-in Windows `tar`/PowerShell or Unix `tar`/`unzip` plus Node.js 18+ for the installer; updates are downloaded/verified automatically in the background but are never installed silently and require an explicit `/agy-update` install plus an OpenCode reload/restart. Custom release feeds via `ATOOL_RELEASE_API_URL` are trusted as configured (checksum verification binds the archive to that feed's checksum asset).
- **Companion plugin required for full UI**: without the companion plugin there is no dynamic catalog, AI SDK runtime hook, or `/agy-*` TUI commands. The v0.5.5 cleanup removed the legacy native `provider.mjs` entrypoint; the installer migrates old `file://` provider entries to `aisdk:antigravity-local` automatically.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `node` missing or too old | Install Node.js 18+ from https://nodejs.org/ and verify `node --version`. |
| `agy` not found | Install Antigravity CLI `>= 1.5.x` and ensure `agy` is on `PATH`. |
| Linux credential read error | Install `secret-tool` (`libsecret-tools` on Debian/Ubuntu) or set `ANTIGRAVITY_CREDENTIAL_JSON`. |
| No models listed | Run `agy login --status`, then `opencode reload`, then `/agy-reload`. |
| Model disabled or missing | Model availability depends on your Antigravity plan and appears in `fetchAvailableModels`. |
| TUI commands missing | Ensure the companion plugin is enabled (`companionOnly: true`) and run `opencode reload`. |
| Desktop shows no ATool pill/panel | Run `node install.mjs install` (restores `<config>/node_modules/opencode-antigravity-local`), restart OpenCode Desktop and approve **ATool** when asked; `node install.mjs check` should print `Desktop GUI plugin linked`. |
| Desktop asks to enable ATool again | Approval is bound to the SHA-256 of the `app/gui/` files; after updating or editing them, approve again. |
| Reasoning/thinking blocks not visible | OpenCode 2.6.5 hides them by default in the TUI; set `"session": { "thinking": "show" }` in `~/.config/opencode/cli.json`, bind the `session.toggle.thinking` action in `cli.json`, or run the CLI with `--thinking`. |
| Session title shows `Here is the first message...` | Fixed in `0.3.1` for newly generated titles; existing stored titles can be renamed in the TUI. |
| Provider errors | Run `node install.mjs check` (or `check.ps1`/`check.sh`) and `/agy-status`; switch to ACP with `/agy-mode acp` to compare. |
| Sidebar limits hidden or wrong size | Open `/agy-ui` → `Sidebar context info`: set `Enabled` On, choose `Visibility` (`Always`, `Antigravity model only`, or `Shortcut only` and press `<leader>shift+l` / `/agy-sidebar`), and adjust `Ring size` / `Ring width` / `Ring height` or `Percent format`. |
| Mobile slash commands missing | Run `opencode api get /api/command` and confirm `/agy-direct`, `/agy-acp`, `/agy-toggle` and `/agy-task-plan` are listed; update the OpenCode Mobile app to a V2 build that uses `session.command` (ADR 0025), relaunch it, and type the command directly even if autocomplete has not refreshed. Valid changes now post an Antigravity confirmation notice in the chat. |

## Uninstall

```bash
node install.mjs uninstall
```

Or use the OS wrapper: `powershell -ExecutionPolicy Bypass -File .\uninstall.ps1` on Windows, `bash uninstall.sh` on Linux/macOS. Removes the provider and plugin from `opencode.json` (with backup), the TUI plugin from `cli.json`, the Desktop GUI package link at `<config>/node_modules/opencode-antigravity-local`, deletes `~/.config/opencode/antigravity-local` and the session/bridge/update sidecar files. It does not touch your `agy` session or the Antigravity app. The same uninstall is available from the TUI with `/agy-update uninstall` (local update backups and the ATool log are kept).

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines, [SECURITY.md](SECURITY.md) for private vulnerability reporting, and [CHANGELOG.md](CHANGELOG.md) for release history.

## License

[MIT](LICENSE). Antigravity, Gemini, Claude, OpenAI and other names/logos are trademarks of their respective owners. This project is unofficial and not affiliated with or endorsed by Google or OpenCode.
