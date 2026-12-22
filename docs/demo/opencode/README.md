# OpenCode real UI demo (static bundle + mock backend)

This folder contains the **real OpenCode V2 web/Desktop UI** (Rune / WebAssembly) and the **real ATool Rune GUI plugin files**, bundled for the ATool website's **Beta • Demo**.

- **OpenCode UI**: version `2.6.6`, web build `482a0fcaea30`, MIT licensed (see `LICENSE-OpenCode.txt` and `THIRD_PARTY_NOTICES.md`). Assets (`index.html`, `boot.js`, `warm.js`, `app.js`, `app_bg.wasm`, lazy Wasm chunks, `i18n/`, `fonts/`, `icons/`, `snippets/`, `plugins/`) are the unmodified files served by `opencode serve` for that build. `sw.js` is the demo's own mock service worker.
- **ATool GUI plugin**: the files in `fixtures/plugin-gui.json` are generated from the repository's `app/gui/` (`plugin.toml`, `format.js`, `render.js`, `init.js`, `icons/atool.svg`). They are served through the mock `/api/plugin/gui` endpoint and executed by the real OpenCode Rune runtime, exactly as the bundled plugin is in OpenCode.
- **Mock backend**: `sw.js` + `mock-api.js` + `mock-fixtures.js` implement a browser-only, in-memory service worker that answers the OpenCode HTTP API (`/api/*`), plugin RPCs (`/api/rpc/antigravity-local/*`), and the SSE event stream (`/api/event`) with synthetic fixtures. `fixtures/plugin-gui.json` contains the ATool plugin sources.

## What is real and what is simulated

| Piece | Status |
| --- | --- |
| OpenCode V2 web/Desktop UI code, layout, tabs, composer, session views | **Real** (bundled, runs locally via WebAssembly) |
| ATool Rune GUI plugin (titlebar pill, Home card, panel, settings, popover, update center, orchestrator, session import/sync) | **Real** (`app/gui/` files executed by the real Rune runtime) |
| Projects, sessions, messages, models, quota usage, update server | **Simulated** by `mock-api.js` fixtures |
| Prompt replies / model calls | **Simulated** locally; no model, Zen, Antigravity, or network request is made |
| ATool state (mode, sync, updates, orchestrator, imported sessions) | **Simulated** in service-worker memory for the current page session |

The mock backend intercepts API requests inside the browser. It does not proxy or call any external API, and no credentials are used or requested.

## Enabling and storage

The web page owner registers `sw.js` with scope `./` before loading `index.html` in an iframe. On first run OpenCode shows the normal plugin trust prompt (`¿Habilitar el plugin "ATool"?`) and the ATool welcome dialog. Choices are stored in the browser's `localStorage` / IndexedDB for this site, just like the real UI. The **Reset demo** control sends `MOCK_RESET` to the service worker, clears the UI layout tabs, and reloads the iframe; plugin trust is kept, and the ATool Welcome dialog may appear once more after a reset.

## Updating the bundle

To refresh the OpenCode UI bundle, serve a local OpenCode of the desired version (`opencode serve`), fetch the unchanged static files from that server, and update `sw.js` (`BUILD`) and the fixture data. Do not copy third-party credentials, real user sessions, or account IDs into fixtures.

The original OpenCode project is Copyright (c) 2026 Anomaly and MIT licensed. This is an unofficial community demo, not affiliated with or endorsed by Anomaly/OpenCode.
