# ATool v0.5.0 - TUI Runtime Harness Report

- **Date:** 2026-12-20
- **Version under test:** v0.5.0 (package version `0.5.0`)
- **Result:** harness #1 **12 / 12 checks passed; 0 failed**; harness #2 **22 / 22**; harness #3 **12 / 12**; harness #4 **8 / 8**; harness #5 **7 / 7**; harness #6 **5 / 5**; harness #7 **7 / 7**; harness #8 **8 / 8**; harness #9 **8 / 8** (all in separate temporary isolated directories, each removed after its run)
- **Cleanup:** temporary harness, installed test packages and isolated config directory removed
- **Isolation:** no Antigravity calls or quota use; `ATOOL_DISABLE_UPDATE_CHECK=1`, `ATOOL_DISABLE_DESKTOP_NOTIFY=1`, synthetic `OPENCODE_CONFIG_DIR` with an isolated `opencode.json` + `antigravity-transport.json`; real user OpenCode config/DB and ATool state were not touched.

## Environment

- **Bun 1.4.0** with `--conditions=browser` so `solid-js` and `solid-js/store` resolve to their reactive browser builds (matching OpenCode's TUI runtime).
- **`@opentui/core` 0.9.18**, **`@opentui/solid` 0.9.18**, **`solid-js` 1.9.16** installed in a temporary directory outside both repos.
- Real `ensureRuntimePluginSupport` from `@opentui/solid/runtime-plugin-support/configure` plus OpenTUI's Solid TSX transform, with `@opencode/plugin/tui` and `@opencode/plugin/rpc` mapped to minimal host stubs.
- The real `%USERPROFILE%\dev\opencode-antigravity-local\src\tui.tsx` (copied identically to `ATool/app/src/tui.tsx`) was imported dynamically and its default plugin `setup(context)` executed. `ATool/app/src/tui.ts` (compatibility re-export) was also loaded through the same harness and passed.
- Mock TUI context: reactive `storage.memory` via Solid `createStore`/`produce`, reactive `ui.model.current` backed by a Solid signal, `ui.slot`, `keymap.layer`, `keymap.mode.current`, `data.on`, `ui.toast.show`, a mock `renderer.currentFocusedEditor`, and `client.rpc(...).mode/setMode`. The `setMode` stub writes the isolated `antigravity-transport.json` sidecar and returns `{ transport }`, mirroring the real server RPC persistence behavior; it does not modify `opencode.json`.
- Rendering via `@opentui/solid` `testRender` with the real host Solid JSX runtime and OpenTUI renderer.

## Checks executed

| # | Check | Result |
|---:|---|---|
| 1 | TSX plugin transforms/loads through host runtime; default export id is `antigravity-local.tui`; registers one `prompt.footer.status` slot (`append`) and one keymap layer with `antigravity.toggle` bound to `tab` | PASS |
| 2 | With an Antigravity model selected, initial rendered prompt footer indicator shows `Direct` | PASS |
| 3 | Switching `ui.model.current()` to a non-Antigravity provider (OpenCode Go / DeepSeek) reactively hides the indicator; a plain `tab` event returns `false` with no RPC and no mode change | PASS |
| 4 | Selecting Antigravity again reactively restores the `Direct` indicator | PASS |
| 5 | `tab` in focused `base` mode (Antigravity model active) triggers RPC `setMode({ transport: "acp" })`, writes the sidecar, leaves `opencode.json` byte-for-byte unchanged, shows the success toast and reactively renders `ACP` | PASS |
| 6 | `tab` in `autocomplete`, `modal` and `menu` modes returns `false` without RPC (autocomplete completion and dialog/menu handling preserved); the same happens in `base` mode when `renderer.currentFocusedEditor` is null | PASS |
| 7 | Rapid double `tab` is serialized: two RPC calls occur in order (`direct`, then `acp`, starting from `acp`) and final frame shows `ACP` | PASS |
| 8 | Programmatic dispatch (palette, no key event) ignores the Tab model/mode/focus guard and toggles `acp` → `direct` even in `modal` mode with no focused editor | PASS |
| 9 | With Antigravity selected, indicator shows `Direct` again and mouse click toggles to `ACP` with reactive frame update | PASS |
| 10 | External sidecar change to `direct` followed by `config.updated` event updates indicator to `Direct` | PASS |
| 11 | `app/src/tui.ts` compatibility re-export loads the same plugin and passes the full harness | PASS |
| 12 | Plugin cleanup runs (unsubscribes `config.updated`, clears fallback timer, stops watcher); isolated temp harness/config removed | PASS |

## Additional measurements / notes

- **Mode switch config reload root cause:** OpenCode logs showed repeated `loading plugin`, `config.updated`, `provider.updated` and `model.updated` cascades for every switch while `writeTransport` rewrote `opencode.json` and `setMode` called `provider.reload()`/`model.reload()`. The new sidecar + no-reload RPC path removes that cascade; no real mode switch was run against the user's live server during the harness.
- **Import listing timing (read-only real data):** `listAntigravitySessions()` over 609 sessions improved from ~176–385 ms per call to ~105 ms cold (includes `node:sqlite` import) and ~20–28 ms warm after replacing per-row `fs.existsSync` checks with a single `conversations/` directory scan; `loadAntigravitySessionImport` for a 50-step conversation remained ~32 ms.
- The slot `render` function is a Solid component whose body runs once untracked; `isAntigravityModel()` and `modeIndicator.transport` are read inside reactive JSX expressions, so both model changes and mode changes re-render correctly (checks 2–5, 9–10).
- Keymap fallback was verified against `@opentui/keymap` 0.9.18 semantics: a command `run` returning `false` marks the binding rejected and dispatch continues to the next matching layer/binding.
- Real OpenCode 2.6.6 checks from earlier in this session: fresh TUI process resolves `package.json` `./tui` to `src/tui.tsx` and loads `antigravity-local.tui` successfully (plugins=15, setup 9 ms); a running TUI with cached old `src/tui.ts` hot-reloaded successfully once the compatibility re-export was installed; adding the plugin path to `cli.json` `plugins` made a TUI connected to the stale service inventory load `antigravity-local.tui` immediately (`plugins=15`). The earlier isolated report (`isolated-test-report.md`) covers real OpenCode server/client import and sync flows.

---

## Harness #2 - task transport and update management (2026-12-20)

- **Result:** **22 / 22 checks passed; 0 failed**
- **Target:** updated `%USERPROFILE%\dev\opencode-antigravity-local\src\tui.tsx` (identical to `ATool/app/src/tui.tsx` and the installed copy after sync).
- **Setup:** a new temporary directory with Bun 1.4.0 (`--conditions=browser`), `@opentui/core` 0.9.18, `@opentui/solid` 0.9.18, `solid-js` 1.9.16 installed offline from the local Bun cache, the real OpenTUI Solid TSX transform and `ensureRuntimePluginSupport`, host stubs for `@opencode/plugin/tui` and `@opencode/plugin/rpc`, and an isolated mock context. The mock RPC layer validated method names against the real `AntigravityRpc` schema, backed `taskMode`/`setTaskMode` with the real `TaskTransportStore` writing to the isolated `antigravity-task-transport.json`, backed `mode`/`setMode` with the real sidecar helper, and returned scripted update results without any network or Antigravity call.
- **Cleanup:** temporary harness, test packages and isolated config directory removed; `opencode.json` in the harness was verified byte-for-byte unchanged by mode/task switches.

### Checks executed

| # | Check | Result |
|---:|---|---|
| 1 | TSX plugin loads; footer slot registered (`prompt.footer.status` append); keymap layer contains all ten commands including new `antigravity.task` (`/agy-task`, bind `<leader>shift+t`); RPC schema includes new task/update methods | PASS |
| 2 | Footer shows `Direct` while an Antigravity model is selected | PASS |
| 3 | Switching `ui.model.current()` to a non-Antigravity provider reactively hides the footer; switching back restores `Direct` | PASS |
| 4 | `/agy-task direct->acp` in a session calls `setTaskMode({ sessionID, plan })`, writes the task sidecar, keeps the global mode unchanged and reactively shows `Direct→ACP` | PASS |
| 5 | Advancing the store (simulated task completion) and emitting `session.idle` updates the footer to `ACP (task)` | PASS |
| 6 | `/agy-task` selector shows current plan `acp` with 7 options; choosing `acp->direct` shows `ACP→Direct`; advancing + `session.execution.succeeded` shows `Direct (task)` | PASS |
| 7 | `direct<->acp` alternates `Direct↔ACP` → `ACP↔Direct` → `Direct↔ACP` across two completions | PASS |
| 8 | `/agy-task off` clears the session override and returns to the global `Direct` badge | PASS |
| 9 | On the home route `/agy-task acp->direct` sets a pending plan, shows `Next: ACP→Direct`; selector shows `current = acp->direct`; choosing `off` clears it | PASS |
| 10 | Clicking a task-plan footer badge opens the task selector (no global mode toggle); selector current matches the active plan | PASS |
| 11 | Clicking the footer without a task plan still toggles global `Direct` ↔ `ACP`; `antigravity.toggle` toggles back; `opencode.json` unchanged | PASS |
| 12 | `/agy-update help` shows the action list (including rollback) | PASS |
| 13 | `/agy-update check` shows release version, notes and URL without calling `installUpdate` | PASS |
| 14 | `/agy-update notes 3` calls `releaseNotes({ limit: 3 })` and renders headers, dates, installed/pre-release flags, notes and release URLs | PASS |
| 15 | `/agy-update log` shows the log path and entries; `/agy-update openlog` calls `openUpdateLog` and shows the success toast | PASS |
| 16 | `/agy-update status` shows installed version, rollback state and log path | PASS |
| 17 | `/agy-update rollback` warns without a backup; with a backup + confirmation (tested via alias `revert`) calls `rollbackUpdate` and reports the restored version | PASS |
| 18 | `/agy-update install` skips confirmation, calls `installUpdate` and reports `previous v0.4.1 kept for rollback` | PASS |
| 19 | Default `/agy-update` respects the confirmation cancel path, and reports up-to-date with a rollback hint when a backup exists | PASS |
| 20 | `/agy-update uninstall` respects confirm cancel; confirmed (`remove` alias) calls `uninstallAtool` and reports removed paths | PASS |
| 21 | Unknown update action and invalid task plan show warnings without RPC calls | PASS |
| 22 | Cleanup unsubscribes `config.updated`, `session.idle` and `session.execution.succeeded` listeners | PASS |

### Notable finding

- The first run of harness #2 failed 8 reactive footer checks (the frame stayed `Direct`). Cause: the footer slot render body runs once untracked, and the initial task-aware implementation read `taskIndicator`/`modeIndicator` eagerly into local constants. Fixed by keeping all reactive reads in helpers invoked from JSX expressions/attributes (`isAntigravityModel()`, `effectiveTransport()`, `indicatorLabel()`, and click-time `openIndicatorAction()`); the second run passed 22/22. This also confirmed the existing model-gating and global toggle behavior remains reactive when a task plan is added.

---

## Harness #3 - update center, release picker and task scope/toggle (2026-12-20, second pass)

- **Result:** **12 / 12 checks passed; 0 failed**
- **Why:** user feedback that `/agy-update` only looked for the latest version and did not surface the new actions/notes in the running TUI, and that task transport needed improvements.
- **Setup:** new temporary isolated directory; Bun 1.4.0 (`--conditions=browser`), `@opentui/core` 0.9.18, `@opentui/solid` 0.9.18 and `solid-js` 1.9.16 installed offline from the Bun cache; real host Solid TSX transform via `ensureRuntimePluginSupport`; host stubs for `@opencode/plugin/tui` and `@opencode/plugin/rpc`; mock client RPC checked against the real `AntigravityRpc` schema; real `TaskTransportStore` and transport sidecar helpers on isolated state files; no network, no Antigravity calls. Temporary harness/config removed after the run.
- **Checks:** (1) setup registers footer slot and `antigravity.update` / `antigravity.task` / `antigravity.toggle`; (2) no-arg `/agy-update` opens the "ATool update center" menu with update, browse release notes, status/backups, uninstall, view log, open log, help, and no rollback when no backup; (3) with a backup, the menu shows `Roll back to v0.4.0` and executes the selected rollback (confirm + RPC); up-to-date state labels the first option `Check GitHub again (v0.5.0 is the latest release)`; (4) GitHub check failure still opens the menu with a retry option carrying the error; (5) update center → `Browse GitHub release notes` opens the release picker and selecting `v0.4.0` shows full notes, URL and title; (6) `/agy-update notes 3` passes `limit: 3` and shows 3 options; `/agy-update notes 0.4.0` opens that release directly; unknown tag warns; `/agy-update notes` lists all fetched releases; (7) help mentions the update center and release browser; (8) `check` and `install` direct actions still behave (no confirm on explicit install); (9) `/agy-task next direct->acp` inside a session sets only the pending plan (session plan unchanged, `setTaskMode` has no sessionID); (10) `/agy-task next` opens the selector for the pending plan with its current value; `/agy-task session acp` sets the session plan; `session` with no open session warns; (11) `antigravity.toggle` flips an active session task plan via `setTaskMode` without touching the global mode, and toggles global mode normally when no task plan is active; (12) cleanup removes all `data.on` listeners.

---

## Harness #4 - centered dialogs, rollback button and tag installs (2026-12-20, third pass)

- **Result:** **8 / 8 checks passed; 0 failed**
- **Setup:** same isolated host-runtime setup as harness #3 (Bun 1.4.0, OpenTUI/Solid 0.9.18/1.9.16, real `tui.tsx` transform, schema-checked mock RPC, isolated config, no network/Antigravity calls). Temporary harness/config removed after the run.
- **Checks:** (1) `ui.dialog.set` is called with `centered: true` before and after opening alerts and selectors (`large` for alert, `xlarge` for select); (2) the update center always includes an actionable rollback option, labeled `Roll back update` without a backup and `Roll back to vPrev` with one; (3) rollback without a backup calls `releaseNotes({ limit: 50 })`, excludes only the current/newer releases, shows the older-release picker, confirms, calls `installUpdate({ tag: "v0.4.0", allowDowngrade: true })` and reports `rolled back to v0.4.0 (was v0.5.0)`; (4) with no older release available it warns without opening a picker; (5) with a local backup rollback uses `rollbackUpdate` and never `installUpdate`; (6) `/agy-update install 0.4.0` confirms and sends `tag: "v0.4.0", allowDowngrade: true`, while `/agy-update install` (latest) skips confirmation and sends no tag; (7) release detail dialogs include the `/agy-update install <version>` hint only when the version differs from the installed one; (8) cleanup removes all listeners.

---

## Harness #5 - scrollable Antigravity page and palette labels (2026-12-20, fourth pass)

- **Result:** **7 / 7 checks passed; 0 failed**
- **Setup:** same isolated host-runtime setup as harness #4, plus real OpenTUI `testRender` at 90x18 with a reactive mock router that stores registered pages, routes `navigate({ type: "plugin", name: "antigravity" })` to the registered page and renders it. Mock log content: 150 lines; mock release notes: 60 lines. Temporary harness/config removed after the run.
- **Checks:** (1) all ten palette command titles are ≤ 34 characters (`Antigravity: task transport`, `Antigravity: update center`, etc.); (2) the `antigravity` page is registered at setup; (3) `/agy-update log` calls `router.navigate` with `{ type: "plugin", name: "antigravity" }`, opens no alert, and the rendered 90x18 frame shows the title, log path, first log line, visible scrollbar glyph and footer scroll hint; (4) mouse wheel scrolling changes the frame to later lines (`line-002`…), and six ArrowDown presses move it further (`line-014`…), confirming keyboard scrolling works; (5) `/agy-update notes 0.4.0` opens the release-notes page with title, first note line and `/agy-update install 0.4.0` hint; (6) `/agy-update help` opens the help page with usage text and no alert; (7) cleanup disposes the page registration (and earlier listeners).
- **Rendered frame sample (initial log page, 90x18):** title `ATool update log`, subtitle `C:/config/antigravity-update.log`, lines `line-000`…`line-010`, scrollbar track/thumb on the right, footer `Esc to go back · ↑/↓ PgUp/PgDn mouse wheel to scroll · /agy-update openlog opens the file` wrapped to two lines.
- **Note:** next steps after this harness were limited to syncing the updated `tui.tsx` to `ATool/app/src` and the installed copy; live OpenCode already hot-reloads the plugin (`plugins=15`), and the user should confirm the page tab and scrolling inside the running TUI.

---

## Harness #6 - Escape back navigation and neutral page colors (2026-12-20, fifth pass)

- **Result:** **5 / 5 checks passed; 0 failed**
- **Setup:** isolated host-runtime setup with OpenTUI `testRender` at 90x16, mock router starting on session `ses_back`, mock theme with neutral `text.base = #e0e0e0` / `text.muted = #909090` and cyan `hue.interactive[200] = #00ffff` to detect accidental accent color usage, 120 log lines. Temporary harness/config removed after the run.
- **Checks:** (1) the page is registered and an `escape` keymap layer exists with priority 100 and `enabled()` false outside the page; (2) after `/agy-update log`, captured spans show the title and body text colored `#e0e0e0` (neutral) rather than cyan/blue; (3) `mockInput.pressEscape()` on the rendered page returns to session `ses_back` and disables the escape layer; (4) invoking the keymap layer's escape command also returns to `ses_back`; (5) mouse-wheel and ArrowDown scrolling still change the rendered frame, and cleanup disposes the page registration.
- **Also confirmed:** `tsc --noEmit` passed, full test suite remained **147 tests / 134 passed / 13 skipped / 0 failed**, and the synced `tui.tsx` is identical in dev, `ATool/app/src` and the installed copy.

---

## Harness #7 - non-tab summary dialog with Short/Normal/Long + More info (2026-12-20, sixth pass)

- **Result:** **7 / 7 checks passed; 0 failed**
- **Setup:** isolated host-runtime + real OpenTUI `testRender` (90x16), mock router starting on session `ses_back`, mock `dialog.show(render, onClose)`/`clear()` that captures the custom dialog render and invokes its close callback, neutral theme, 120 log lines and 50 release-note lines. Temporary harness/config removed after the run.
- **Checks:** (1) summary shortcut layer exists (priority 120) with binds `1/2/3/m/escape` and `enabled()` false when closed; (2) `/agy-update log` opens the custom centered dialog with `View: Normal`, active `[Normal 2]`, `[More info]`, `[Close]`, the `last 30 of 120 lines` tail marker and lines `line-090`… (no `line-000`), with **no** `router.navigate` call and route still the session; (3) key `1` switches to `View: Short` with `last 8 of 120 lines` and lines `line-112`…, key `3` to `View: Long`, clicking the `Normal 2` button switches back, key `1` returns to Short; (4) key `M` closes the dialog, opens the full page (oldest line `line-000` visible), disables the summary layer, and Escape on the page returns to `ses_back`; (5) `/agy-update notes 0.4.0` opens a Normal summary with release notes and clicking `[More info]` opens the full page; (6) `/agy-update help` opens a summary dialog and Escape closes only the dialog without navigating; (7) cleanup disposes the page registration.
- **Rendered summary frame sample:** title `ATool update log`, right-aligned `View: Normal`, subtitle path, scrollable log tail with scrollbar, button row ` Short 1  [Normal 2]  Long 3    [More info] [Close]`, footer `1 Short · 2 Normal · 3 Long · M More info · Esc Close`.

---

## Harness #8 - UI settings, sidebar limit/spend, Orchestrator settings and visual polish (2026-12-20, seventh pass)

- **Result:** **8 / 8 checks passed; 0 failed**
- **Setup:** isolated host-runtime + real OpenTUI `testRender` (90x20), mock RPC with catalog/usage/log/release-notes data, synthetic `antigravity-ui.json` and `agy-settings.json` (containing `model` + `permissions`) via env overrides, 120 log lines and markdown release notes. Temporary harness/config removed after the run.
- **Checks:** (1) `antigravity.ui` registered in palette group `Antigravity UI`, title `Antigravity: UI settings`, slash `/agy-ui`, with footer and sidebar slots registered; (2) sidebar slot renders nothing by default; (3) `/agy-ui` → `Sidebar context info` persists `sidebarContext: true` and the sidebar slot renders `Antigravity`, `Limit: Weekly 73% left · 5-hour 50% left` (disabled bucket hidden), `Session: $0.0123 · 12.5k tok · 3 turns`; (4) toggling the footer indicator hides the `Direct` badge reactively and toggling again restores it without changing other settings; (5) Orchestrator flow calls `catalog`, opens Planner model/effort and Executor model/effort pickers (excluding placeholder Orchestrator models), confirms `Gemini 4 Neon (High)` / `Gemini 4 Hydrogen (Medium)`, merges into `agy-settings.json` preserving `model`/`permissions`, creates `.atool.bak`, stores the pair in `antigravity-ui.json` and shows the saved pair in the settings menu; (6) menu description reflects the saved Orchestrator pair and `Sidebar context info: On`; (7) polished release summary renders rounded Normal badge, separator, underlined formatted heading `Changes`, `• New release flow`, rounded buttons `Short 1` / `Normal 2` / `Long 3` / `More info` / `Close`, and no raw `##`/`**`; (8) cleanup clears listeners/page.
- **Rendered sidebar sample (90 cols):** `Antigravity` / `Limit: Weekly 73% left · 5-hour 50% left` / `Session: $0.0123 · 12.5k tok · 3 turns`.
- **Rendered release summary sample (90x20):** bold title `ATool v0.4.0 release notes`, subtitle date, `╭ Normal ╮` badge, horizontal separator, scrollable formatted notes with scrollbar, rounded button boxes and shortcut footer.
- **Also confirmed:** `tsc --noEmit` passed, full test suite **152 tests / 139 passed / 13 skipped / 0 failed**, `test/ui-settings.test.ts` adds 5 tests, installer smoke `SMOKE OK win32`, and all nine changed/added source files are byte-identical across dev, `ATool/app/src` and the installed copy.

---

## Harness #9 - consolidated UI settings, sidebar styles/colors, Tab toggle and styled summary (2026-12-20, eighth pass)

- **Result:** **8 / 8 checks passed; 0 failed**
- **Setup:** isolated host-runtime + real OpenTUI `testRender` (44x26 for sidebar views, 90x24 for summary dialog), mock RPC (`usage`, `readUpdateLog`, `mode`, `setMode`, etc.), synthetic `antigravity-ui.json` + `agy-settings.json`. Temporary harness/config removed after the run.
- **Checks:** (1) `antigravity.ui` is in group `Antigravity` (no separate Antigravity UI group), UI menu has `Tab switches mode: On`, `sidebar`, no `orchestrator` option; (2) Sidebar submenu contains `toggle/style/primary/secondary/back`; enabling renders Text style with `● Weekly  86% left`, `● 5-hour  100% left`, `Session: $1.55 · 3.3M tok · 29 turns` and no `…`; (3) Bars style renders segmented `█`/`░` bars, `86% left · 14% used`, `100% left · 0% used`; (4) Ring style renders two donut gauges with centered `86%`/`100%` and labels, with span colors `#7bd88f`/`#ffa94d` after choosing green/orange; (5) Text style colors apply primary `#ff79c6`/secondary `#7bd88f`; (6) `Tab switches mode` Off makes a Tab event return `false` with no mode/task RPC, On restores toggle; (7) summary body renders line-by-line styled lines (`Antigravity quota:` heading bold, indented quota/session lines) with working buttons; (8) cleanup disposes the page/listeners.
- **Rendered sidebar samples:** Text: `Antigravity` / `● Weekly  86% left` / `● 5-hour  100% left` / `Session: $1.55 · 3.3M tok · 29 turns`; Bars: `Weekly` + `██████████░░ 86%` + `86% left · 14% used`; Ring: 11x5 donut with `86%` in the center and `Weekly · 86% left` below.
- **Live check:** after sync, OpenCode hot-reloaded the plugin (`plugins=15`, 23:54:48); `/api/model` shows `gemini-pro-orchestrator` and `gemini-pro-orchestrator-neon` with variants `balanced`, `quality`, `max`, `claude` and `experimental.defaultVariant: "balanced"`.

---

## Harness #10 - high-resolution Braille gauges, live session %/countdown, model panel, palette consolidation and structured usage (2026-12-20, ninth pass)

- **Result:** **6 / 6 checks passed; 0 failed**
- **Setup:** isolated host-runtime + real OpenTUI `testRender` (`46x34` ring sidebar, `80x3` footer badge, `76x18` model panel, `96x30`/`96x56` usage summary), mock RPC (`usage` returning two Gemini buckets + one disabled, `catalog` with 3 Gemini models + `Orchestrator (Neon)` preset variants, update/mode/task RPCs), mock `client.session.switchModel` recorder, synthetic `antigravity-ui.json` (ring style, green/orange, `sidebarSessionPercent: true`, `sidebarResetTime: true`, `modelPanel: true`) and `agy-settings.json`. `session.usage.updated`, `session.idle` and `session.execution.succeeded` listeners were exercised via the harness event emitter. Temporary harness/config removed after the run.
- **Checks:** (1) palette defaults only expose `ui` (`Antigravity: UI settings`); `/agy-ui` main menu has `tab`, `indicator`, `sidebar`, `modelPanel` (`Model panel: On`), `notifications`, `actions`, `reset`, `close`, and the sidebar submenu has `toggle/style/primary/secondary/sessionPercent/resetTime/back` with `Session quota %: On` and `Reset countdown: On`; (2) Ring style renders two Braille donuts (152 Braille glyphs across the frame, >100 asserted), centered `80%`/`100%`, labels `Weekly · 80% left` / `5-hour · 100% left`, `Session 0% used`, `resets in 1m 30s`, `resets in 1h 0m 0s`, token/cost session line, and span colors `#7bd88f` (green primary) / `#ffa94d` (orange secondary); (3) mutating a bucket to 74% and emitting `session.usage.updated` triggers the `usage` RPC, baseline diff renders `Session 6% used`, center `74%`/`Weekly · 74% left`, and after 2.2 s the 1 s ticker advances the countdown (`1m 29s` → lower); (4) footer slot shows `Direct` + `Gemini Neon · Medium`; clicking the model badge opens the `session.composer.top` panel titled `Antigravity models` with `● Gemini Neon`, `○ Gemini Carbon`, `○ Gemini Hydrogen`, `○ Orchestrator (Neon)` and variants (`Low [Medium] High XHigh`, `Balanced Quality Max Claude`); clicking `High` calls `session.switchModel({ sessionID: "ses_spend", model: { providerID: "antigravity", id: "gemini-4-neon", variant: "high" } })`; (5) `/agy-ui` → `Actions…` → `Quota and usage` shows the structured summary (`QUOTA`, `Gemini Models`, `█`/`░` bars, `Weekly Limit Remaining: 74% left`, `SESSIONS · Antigravity provider`, `Context`, buttons) and clicking `Long 3` reveals `Cumulative  29 turns · 3,300,000 tokens · $1.550000` and `Recent turns (last 1 of 1)`; (6) cleanup clears the page/listeners.
- **Rendered ring sample (46x34, two gauges):**
  ```
  ⣠⣴⣶⣾⣿⣷⣶⣦⣄
  ⣠⣾⣿⣿⣿⣿⣿⣿⣿⣿⣿⣷⣄
  ⢰⣿⣿⣿⡟⠉   ⠉⢻⣿⣿⣿⡆
  ⢾⣿⣿⣿  80%  ⣿⣿⣿⡷
  ⠸⣿⣿⣿⣧⣀   ⣀⣼⣿⣿⣿⠇
  ⠙⢿⣿⣿⣿⣿⣿⣿⣿⣿⣿⡿⠋
  ⠙⠻⠿⢿⣿⡿⠿⠟⠋
  Weekly · 80% left
  Session 0% used · resets in 1m 30s
  ```
- **Rendered model panel sample (76x18):**
  ```
  ╭──────────────────────────────────────────────────────────────────────────╮
  │ Antigravity models                     Click model / variant · Esc close │
  │ ● Gemini Neon Low [Medium] High XHigh                                    │
  │ ○ Gemini Carbon Low Medium High                                          │
  │ ○ Gemini Hydrogen Low Medium High XHigh                                  │
  │ ○ Orchestrator (Neon) Balanced Quality Max Claude                        │
  ╰──────────────────────────────────────────────────────────────────────────╯
  ```
- **Also confirmed:** `npx tsc --noEmit` passed; full test suite **154 tests / 141 passed / 13 skipped / 0 failed**; `test/ui-settings.test.ts` adds `formatUsageView`, quota-baseline and preset-label assertions; `test/tui-options.test.ts` asserts the palette default (`ui` only) and per-command `palette: true` override.
- **Harness note:** in the standalone `testRender` root, reactive store updates did not flush into `captureCharFrame()` on the same mounted root (verified with a minimal `createStore` probe), so each updated-state assertion re-mounted the slot/dialog component; the store values themselves were verified updated (`sidebarState.data` contained `remaining: 0.74`, `sessionUsed: 0.06`). In the real OpenCode TUI the same Solid store pattern drives live updates (as in the footer badge tests of earlier harnesses).
- **Live check:** after sync, OpenCode reloaded the plugin at `00:14:18`–`00:14:19` UTC on 2026-12-21 (`plugins=15`, no error entries); all nine plugin source files are SHA-256-identical across dev, `ATool/app/src` and `~/.config/opencode/antigravity-local/src`; the background service (PID <redacted>) was not restarted and real user `antigravity-ui.json`/`agy` settings were not modified by tests.

---

## Harness #11 - UI corrections: 23x11 Ring, precise session %, prompt-box model picker, palette restore and direct usage (2026-12-20, tenth pass)

- **Result:** **6 / 6 checks passed; 0 failed**
- **Setup:** isolated host-runtime + real OpenTUI `testRender` (`44x40` ring sidebar, `80x3` footer, `76x18` model panel, `96x30` usage/stats summaries), mock RPC (`usage` with precise `remaining_fraction` 0.8002182 / 1, `catalog`, mode/task/status RPCs), mock `client.session.switchModel` recorder, synthetic `antigravity-ui.json` (`sidebarStyle: "ring"`, green/gray, `sidebarSessionPercent: true`, `sidebarResetTime: true`, `modelPanel: true`), prefilled `antigravity-quota-baselines.json` (weekly baseline 0.8622182011604309), and a mock OpenTUI renderer tree (`root.getChildren()`, `plainText`, `screenY`, `onMouseUp` setters with `_mouseListeners`) containing a decoy transcript "Gemini Neon" near the top and a metadata row at the bottom. Temporary harness/config removed after the run.
- **Checks:** (1) `resolveTuiOptions(true)` and registered keymap commands mark every command except `toggle` as palette; `/agy-ui` has no `actions` option, includes `Model picker: On`, excludes all "donut" wording, and its sidebar submenu/style picker report `Ring`; (2) Ring renders **336** lit Braille glyphs across two 23×11 gauges, center `80%`/`100%`, `Weekly · 80% left`, `Session 6.2% used` (precise 0.062 baseline diff), `resets in 1m 30s` on its own line, `resets in 4h 0m 19s`, primary `#7bd88f` plus a second arc color, and the countdown decreases after 2.2 s; (3) mutating weekly quota to 0.7422182 and emitting `session.usage.updated` triggers `usage`, renders `Session 12% used`, center `74.2%` and `Weekly · 74.2% left`; (4) `prompt.footer.status` shows only `Direct` with no `Gemini Neon`; the transcript decoy is not patched while the bottom metadata model text and row receive `onMouseUp`; invoking the handler stops propagation and opens the `session.composer.top` **Antigravity models** panel (`Gemini Neon Low [Medium] High XHigh`, Carbon, Hydrogen, Orchestrator Neon); clicking `High` calls `session.switchModel({ sessionID: "ses_spend", model: { providerID: "antigravity", id: "gemini-4-neon", variant: "high" } })`; (5) palette `/agy-usage` and `/agy-stats` open structured summaries (`QUOTA`, `SESSIONS · Antigravity provider`, `Weekly Limit Remaining: 74% left`, bars, `Short 1`/`More info`) with zero error toasts, and `/agy-mode` opens its selector; (6) cleanup clears the page and restores both patched metadata `onMouseUp` handlers to empty.
- **Rendered Ring sample (44x40, two 23x11 gauges):**
  ```
                  ⢀⣠⣤⣶⣶⣿⣿⣿⣶⣶⣤⣄⡀               
                ⣠⣶⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣶⣄             
              ⢀⣾⣿⣿⣿⣿⣿⠿⠛⠛⠛⠛⠛⠿⣿⣿⣿⣿⣿⣷⡀            
             ⢀⣾⣿⣿⣿⣿⠟⠁       ⠈⠻⣿⣿⣿⣿⣷⡀           
             ⣸⣿⣿⣿⣿⠇           ⠸⣿⣿⣿⣿⣇           
             ⣿⣿⣿⣿⣿     80%     ⣿⣿⣿⣿⣿           
             ⢹⣿⣿⣿⣿⡆           ⢰⣿⣿⣿⣿⡏           
             ⠈⢿⣿⣿⣿⣿⣦⡀       ⢀⣴⣿⣿⣿⣿⡿⠁           
              ⠈⢿⣿⣿⣿⣿⣿⣶⣤⣤⣤⣤⣤⣶⣿⣿⣿⣿⣿⡿⠁            
                ⠙⠿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⠿⠋              
                  ⠈⠙⠛⠿⠿⣿⣿⣿⠿⠿⠛⠋⠁                
                Weekly · 80% left              
                Session 6.2% used              
                resets in 1m 30s               
  ```
- **Also confirmed:** `npx tsc --noEmit` passed; full test suite **156 tests / 143 passed / 13 skipped / 0 failed**; `test/ui-settings.test.ts` adds 2 tests (`recordQuotaBaseline` and `formatPercentFraction`), `test/tui-options.test.ts` updates palette expectations. Palette/UI `/agy-ui` changes fix the nested dialog error when opening quota/stats through the removed `Actions…` submenu.
- **Limitations:** the prompt metadata row patch depends on OpenTUI's renderer tree (`plainText`/`screenY`/`onMouseUp`) and is intentionally guarded to fail silently if OpenCode changes it; the metadata row is not an official slot. The server baseline capture adds at most 1.5 s wait on the first primary request of a brand-new session only when quota data is not already cached (normal warmup makes it immediate).

---

## Post-harness server/ACP/Direct verification (2026-12-21)

- **Not a TUI render harness:** no TUI rendering changed in the eleventh pass; verified with unit/integration tests and live server registration.
- `test/acp-client.test.ts` (2 tests): ACP v1 MCP translation (untagged stdio with required `args`/`env`, absolute command resolution, sorted env/headers, http/sse mapping, disabled/invalid/unresolvable skipped) and client surface (relative read/write paths, line/limit slice, UTF-8-boundary-safe 5-byte output limit, wait-for-exit, kill/release, unknown session rejection).
- `test/remote-commands.test.ts` (2 tests): `/agy-direct` / `/agy-acp` / `/agy-toggle` state changes + logging; `/agy-task-plan` session/pending/off plans, persisted JSON, usage errors.
- `test/bridge.test.ts` (+3): initialize advertises `fs.readTextFile/writeTextFile` + `terminal`; MCP servers reach `session/new`; fs/write, fs/read, terminal create/wait/output/release succeed with `permission.assert` calls `edit`/`read`/`bash`; denied permissions return JSON-RPC errors and leave no file/terminal side effects; agent `-32602` MCP rejection retries session/new with `mcpServers: []`.
- `test/direct.test.ts` (+2): nullable `anyOf`/`oneOf`, null `enum`/`const`, nested `allOf` cleaning for Gemini and JSON schemas; alphabetical tool declaration stability across reordered `request.tools` inputs with identical `sessionId`.
- **Full suite:** **165 tests, 152 passed, 13 skipped, 0 failed**; `npx tsc --noEmit` OK; `node --check install.mjs` OK; `node .github/scripts/smoke-installer.mjs` → **SMOKE OK win32**.
- **Live server:** installed plugin reloaded at `01:03:19`-`01:03:40` and `01:05:46`-`01:05:47` UTC (no error entries); `opencode api get /api/command --param "location[directory]=%USERPROFILE%"` returned `agy-direct`, `agy-acp`, `agy-toggle`, `agy-task-plan` alongside built-ins. No model/ACP session was run against real Antigravity quota; provider.mjs rebuilt with esbuild 0.28.2 (`NODE_PATH` to dev `node_modules`) and byte-identical across dev, `ATool/app/provider` and installed provider.

---

## Harness #12 - ring sizes/customization, sidebar visibility/percent formats, idle reset, model panel arrows and remote notices (2026-12-21, twelfth pass)

- **Result:** **6 / 6 checks passed; 0 failed**
- **Setup:** isolated host-runtime + real OpenTUI `testRender` (`46x54` exact 29x15 ring, `46x30` rounded 15x7 ring, `46x20` hidden-visibility renders, `80x18` model panel), mock RPC (`usage` with weekly `0.8622182011604309` and idle 5-hour bucket `remaining: 1`, reset times, session statistics; `catalog` with Gemini Neon/Carbon and Orchestrator Neon), mock `client.session.switchModel` recorder, synthetic `antigravity-ui.json` and `antigravity-quota-baselines.json`, mock OpenTUI renderer tree with metadata model label. Temporary harness/config removed after the run.
- **Checks:** (1) `resolveTuiOptions` keeps `ui` in the palette and `sidebar` shortcut-only (`<leader>shift+l`, `/agy-sidebar`, palette false); `/agy-ui` → Sidebar submenu exposes `toggle`, `visibility`, `style`, `ringSize` (`Large (23×11)`), `ringWidth`, `ringHeight`, `primary`, `secondary`, `sessionPercent`, `resetTime`, `percentFormat` (`Normal (one decimal)`), `back`; choosing 29×15, Exact percent format and Antigravity-only visibility persists `sidebarRingWidth: 29`, `sidebarRingHeight: 15`, `sidebarPercentFormat: "exact"`, `sidebarVisibility: "antigravity"`; width/height pickers list 11/9 choices. (2) 29×15 Ring renders >450 Braille glyphs, centered and label `86.2218%`, `Weekly · 86.2218% left`, `Session 3.7782% used`, weekly countdown, and the 100% 5-hour bucket shows `resets: enter first message to start` with no 5h countdown. (3) Switching to `rounded` and Small 15×7 renders 60–250 Braille glyphs, `Weekly · 86% left`, `Session 4% used`, still shows the idle reset message; Shortcut-only visibility starts hidden, `/agy-sidebar` (`antigravity.sidebar`) reveals the block and toggles it hidden again. (4) Antigravity-only visibility hides `Weekly` when the active model is `opencode/deepseek-v4` and shows it when switching back to `antigravity/gemini-4-neon`. (5) Metadata-row click opens the Antigravity models panel with `▸● Gemini Neon`, `[Medium]` and `↑↓ model · ←→ variant · Enter · Esc`; `Down` moves the cursor to `▸○ Gemini Carbon` with `‹Medium›`, `Right` changes the variant cursor to `‹High›`, `Up` wraps back to `▸● Gemini Neon`, then `Down`/`Right`/`Enter` calls `switchModel` with `gemini-4-carbon` + `high`; reopening the panel and switching to `ses_other` hides it even with the same Antigravity model selected and disables the priority-130 key layer (`down.run()` returns false); returning to `ses_spend` with `opencode/deepseek-v4` also hides it; waiting for the 1 s sync tick auto-closes the panel so it stays hidden when Antigravity is selected again. (6) Cleanup restores the metadata mouse handlers and disposes the page registration.
- **Live server/mobile verification:** live `opencode api post /api/session/<id>/command` with `{"name":"agy-acp","text":""}` and `{"name":"agy-direct","text":""}` switched `antigravity-transport.json` (`direct` → `acp` → `direct`), returned 204, and queued two `type: "synthetic"` inbox notices with `resume: false` semantics (`Antigravity transport: ACP (global)...`, metadata `source: "antigravity"`, `command`, `transport`) while `/message` stayed empty (no model turn/quota consumption). `opencode api get /api/command` lists all four remote commands (`agy-direct`, `agy-acp`, `agy-toggle`, `agy-task-plan`). A fresh directory probe showed built-ins immediately then the four commands after plugin activation (~1.25 s) without any model/ACP call; the command transform now registers before catalog loading. A temporary probe session was deleted afterwards; transport was restored to `direct` and the temporary directories removed.
- **Also confirmed:** `npx tsc --noEmit` passed; full test suite **167 tests / 154 passed / 13 skipped / 0 failed**; `test/ui-settings.test.ts` covers new fields/defaults/clamps/format modes/ring presets; `test/tui-options.test.ts` covers the `sidebar` command; `test/ui-settings.test.ts` covers idle/format edge cases; `test/remote-commands.test.ts` covers confirmation reports and report-failure isolation; all 28 `src` files and 3 provider files are SHA-256-identical across dev, `ATool/app` and the installed copy.

---

## Harness #13 - style-aware sidebar menu and native Google XHIGH enum (2026-12-21, thirteenth pass)

- **Result:** **6 / 6 checks passed; 0 failed**
- **Setup:** same isolated host-runtime + real OpenTUI `testRender` harness as #12, using the updated `src/tui.tsx` and rebuilt `provider.mjs`; temporary harness/config removed after the run.
- **UI checks:** (1) with `Style: Ring`, the sidebar submenu includes `ringSize`, `ringWidth`, `ringHeight` and ring-specific primary/secondary descriptions; (3) after choosing `Style: Bars` the reopened menu includes only `toggle`, `visibility`, `style`, `primary`, `secondary`, `sessionPercent`, `resetTime`, `percentFormat`, `back` — `ringSize`/`ringWidth`/`ringHeight` are absent and neither color description mentions "ring"; choosing `Style: Text lines` likewise hides all ring rows and shows `Style: Text lines`; choosing `Style: Ring` again restores all three ring rows and ring color descriptions. The rest of the #12 checks (ring sizes, idle reset text, shortcut visibility, model-panel arrows/session scoping, cleanup) still pass.
- **Reasoning checks:** `test/direct.test.ts` now asserts `thinkingLevelForVariant("xhigh"|"max") === "XHIGH"`, `thinkingLevelFromAgentMetadata(1/2/3/100|"100"|"xhigh"|"min")` normalization (`100` → `XHIGH`, unknown numeric → `undefined`), and a Gemini Neon payload test proving `LOW`/`MEDIUM`/`HIGH`/`XHIGH` string enums are sent even when catalog metadata has `thinkingLevel: 100`; Claude synthetic max tests also expect `XHIGH`. No numeric 0–100 thinking level is placed in a request.
- **Also confirmed:** `npx tsc --noEmit` passed; full test suite **168 tests / 155 passed / 13 skipped / 0 failed**; provider bundle rebuilt with esbuild and byte-identical across dev, `ATool/app/provider` and installed provider; all 28 `src` files identical across copies; plugin hot-reloaded at `01:57` UTC without errors. No real Antigravity model request was made.

---

## Direct tool-calling verification (2026-12-21, fourteenth pass, no TUI render changes)

- **Scope:** `app/provider/direct.ts` only (plus rebuilt `provider.mjs`); TUI harness #13 still passes **6 / 6** unchanged.
- **Tests added in `test/direct.test.ts` (3 new, 43 total in that file):**
  - `cleanGeminiSchema normalizes enum values, property ordering and boolean sub-schemas`: numeric/boolean enums become string arrays while declared types stay `INTEGER`/`BOOLEAN`; null/empty entries are stripped; description gains `(empty string allowed)` when applicable; `true`/`false` property and item sub-schemas are skipped; `required` is filtered; top-level and nested `propertyOrdering` are deterministic and valid.
  - `Gemini tool config defaults to VALIDATED and preserves explicit modes`: missing/auto tool choice → `VALIDATED`; `none` → `NONE`; `required` → `ANY`; named tool → `ANY` + `allowedFunctionNames`; `native.toolConfig` override wins; requests without tools omit `tools`/`toolConfig` and do not receive tool guidance.
  - `tool results use structured output and error keys in function responses`: JSON tool output stays structured under `response.output`, errors use `response.error`, text uses `response.output`.
  - Existing envelope/content assertions updated for `GEMINI_TOOL_CALLING_GUIDANCE` and `VALIDATED`.
- **Full suite:** **171 tests, 158 passed, 13 skipped, 0 failed**; `npx tsc --noEmit` passed; `provider.mjs` rebuilt with esbuild 0.28.2 and SHA-256-identical across dev, `ATool/app/provider` and the installed provider. No live Antigravity request was made.
