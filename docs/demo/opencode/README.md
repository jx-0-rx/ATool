# OpenCode Visual Lab demo (official web UI + mock backend)

This folder contains the assets behind the ATool website's **Visual Lab · Beta**:

- **Official OpenCode UI**: the unmodified **OpenCode V2 web/Desktop UI** (Rune / WebAssembly). Version `2.6.6`, web build `482a0fcaea30`, MIT licensed (see `LICENSE-OpenCode.txt` and `THIRD_PARTY_NOTICES.md`). Assets (`index.html`, `boot.js`, `warm.js`, `app.js`, `app_bg.wasm`, lazy Wasm chunks, `i18n/`, `fonts/`, `icons/`, `snippets/`, `plugins/`) are the unmodified files served by `opencode serve` for that build.
- **Real ATool GUI plugin**: `fixtures/plugin-gui.json` is generated from `app/gui/` (`plugin.toml`, `format.js`, `render.js`, `init.js`, `icons/atool.svg`). It is served through the mock `/api/plugin/gui` endpoint and executed by the real OpenCode Rune runtime inside the UI.
- **Two layouts, one official UI**: **OpenCode App** renders the bundle at the desktop width and **OpenCode Web · Phone** renders the same responsive bundle at phone width inside a device frame. The latter is not the native Android app.
- **No native CLI or Android recreation**: the official OpenCode CLI TUI (native Bun/OpenTUI) and the official Android app (native Kotlin/Jetpack Compose) are separate native clients that cannot run in a static browser page. They are linked from the page and are not recreated or emulated here.
- **Mock backend**: `sw.js` + `mock-api.js` + `mock-fixtures.js` implement a browser-only, in-memory Service Worker that answers the OpenCode HTTP API (`/api/*`), plugin RPCs (`/api/rpc/antigravity-local/*`) and the SSE event stream (`/api/event`) with synthetic fixtures. `sw.js` also adds a cache-first layer for the UI bundle's static assets.

## What is real and what is simulated

| Piece | Status |
| --- | --- |
| OpenCode UI code, layout, tabs, composer, session views (desktop and phone widths) | **Real** (bundled MIT web UI, runs locally via WebAssembly) |
| ATool Rune GUI plugin (titlebar pill, Home card, panel, settings, popover, update center, orchestrator, session sync) | **Real** (`app/gui/` files executed by the real Rune runtime) |
| Projects, models, sessions, messages, usage and updates | **Simulated** by `mock-api.js` / `mock-fixtures.js` |
| Prompt replies / model calls | **Simulated** locally; no model, Zen, Antigravity, or network request is made |
| ATool state (mode, task plan, sync, updates, orchestrator, imported sessions) | **Simulated** in Service Worker memory for the current page session |

The public fixtures intentionally start **empty**:

- `sessions: []` and `messages: {}` — no preloaded chats, transcripts, Antigravity conversations or real session titles.
- `usage` returns `{ groups: [], sessions: [] }` — no quota percentages, plan groups, reset times or account usage data.
- Two generic models (`Demo Model` and `Demo Antigravity Model`), two neutral demo projects (`/demo/workspace`, `/demo/sandbox`) and synthetic demo settings only; no account-specific catalog, credentials, machine names or user paths.
- Replies are generated locally by `simulatedReply()` and explicitly say they are simulated.

Anything a visitor types or creates exists only in the Service Worker's in-memory state for that browser tab and is cleared by **Reset demo** or a reload. The mock backend does not proxy or call any external API, and no credentials are used or requested.

## Enabling and storage

The page registers `sw.js` with scope `./demo/opencode/` before loading `index.html` in an iframe (when the Visual Lab enters the viewport). On first run OpenCode shows its normal plugin trust prompt (`¿Habilitar el plugin "ATool"?`) and the ATool welcome dialog. Choices are stored in the browser's `localStorage` / IndexedDB for this site, just like the real UI. **Reset demo** sends `MOCK_RESET` to the Service Worker, clears local UI tabs and reboots the UI when it has been opened; plugin trust and the cached UI bundle are kept, and the ATool welcome dialog may appear once more after a reset.

## Updating the bundle

To refresh the OpenCode UI bundle, serve a local OpenCode of the desired version (`opencode serve`), fetch the unchanged static files from that server, and update `sw.js` (`BUILD`). Do not copy third-party credentials, real user sessions, quota values, account IDs or machine paths into fixtures. The original OpenCode project is Copyright (c) 2026 Anomaly and MIT licensed. This is an unofficial community demo, not affiliated with or endorsed by Anomaly/OpenCode.
