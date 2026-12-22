# OpenCode Visual Lab demo (static App bundle + recreations + mock backend)

This folder contains the assets behind the ATool website's **Visual Lab · Beta**:

- **OpenCode App (real UI)**: the unmodified **OpenCode V2 web/Desktop UI** (Rune / WebAssembly) and the repository's **real ATool Rune GUI plugin files**.
  - OpenCode UI: version `2.6.6`, web build `482a0fcaea30`, MIT licensed (see `LICENSE-OpenCode.txt` and `THIRD_PARTY_NOTICES.md`). Assets (`index.html`, `boot.js`, `warm.js`, `app.js`, `app_bg.wasm`, lazy Wasm chunks, `i18n/`, `fonts/`, `icons/`, `snippets/`, `plugins/`) are the unmodified files served by `opencode serve` for that build.
  - ATool GUI plugin: `fixtures/plugin-gui.json` is generated from `app/gui/` (`plugin.toml`, `format.js`, `render.js`, `init.js`, `icons/atool.svg`). It is served through the mock `/api/plugin/gui` endpoint and executed by the real OpenCode Rune runtime.
- **OpenCode CLI and OpenCode Remote views (official-look recreations)**: both are interactive browser recreations of the official native UIs, built from their open-source designs. They are **not** the native binaries.
  - CLI: OpenCode's official TUI block logo, dark theme palette, prompt box, metadata line, hints/footer and OpenMono typography from `anomalyco/opencode` (`packages/tui`, MIT). Commands talk to the same mock RPCs (`/api/rpc/antigravity-local/*`) and mock sessions as the App.
  - Remote Android: the official Android app's Material 3 layout, dark/light palette, Inter/OpenMono fonts, Catch Up, recents, session transcript, composer, settings and call-screen visuals from `anomalyco/opencode-mobile` (MIT). It is a Kotlin/Jetpack Compose app, so the native APK is not bundled; this view recreates it against the mock backend.
  - The native CLI binary (Bun/OpenTUI) and Android APK are native apps and cannot run in a static GitHub Pages page.
- **Mock backend**: `sw.js` + `mock-api.js` + `mock-fixtures.js` implement a browser-only, in-memory service worker that answers the OpenCode HTTP API (`/api/*`), plugin RPCs (`/api/rpc/antigravity-local/*`) and the SSE event stream (`/api/event`) with synthetic fixtures. `sw.js` also adds a cache-first layer for the App bundle's static assets. `bridge.html` is a tiny same-scope page that lets the CLI and Remote recreations call the mock backend without loading the real UI bundle.

## What is real and what is simulated

| Piece | Status |
| --- | --- |
| OpenCode App view: OpenCode V2 web/Desktop UI code, layout, tabs, composer, session views | **Real** (bundled, runs locally via WebAssembly) |
| ATool Rune GUI plugin (titlebar pill, Home card, panel, settings, popover, update center, orchestrator, session import/sync) | **Real** (`app/gui/` files executed by the real Rune runtime) |
| OpenCode CLI view (TUI look, logo, commands, prompt session, ATool slash commands) | **Recreation** of the official TUI using its open-source theme/logo/layout; interactive browser terminal, not the native binary |
| OpenCode Remote view (Android Material 3 UI, sessions, Catch Up, search, transcript, composer, settings, call screen) | **Recreation** of the official Android app UI using its open-source palette/typography/layout; not the native APK |
| Projects, sessions, messages, models, quota usage, update server | **Simulated** by `mock-api.js` fixtures |
| Prompt replies / model calls | **Simulated** locally; no model, Zen, Antigravity, or network request is made |
| ATool state (mode, sync, updates, orchestrator, imported sessions) | **Simulated** in service-worker memory for the current page session, shared by App, CLI and Remote |

The mock backend intercepts API requests inside the browser. It does not proxy or call any external API, and no credentials are used or requested.

## Enabling and storage

The page registers `sw.js` with scope `./demo/opencode/` before loading `index.html` in an iframe (only when the App view is opened). On first run OpenCode shows the normal plugin trust prompt (`¿Habilitar el plugin "ATool"?`) and the ATool welcome dialog. Choices are stored in the browser's `localStorage` / IndexedDB for this site, just like the real UI. The **Reset demo** control sends `MOCK_RESET` to the service worker, clears UI layout tabs and resets the CLI/Remote recreations, then reloads the App iframe when it has been opened; plugin trust is kept, and the ATool Welcome dialog may appear once more after a reset.

## Updating the bundle

To refresh the OpenCode App bundle, serve a local OpenCode of the desired version (`opencode serve`), fetch the unchanged static files from that server, and update `sw.js` (`BUILD`) and the fixture data. Do not copy third-party credentials, real user sessions, or account IDs into fixtures. Logo/theme constants in `docs/site.js` and the Android palette in `docs/site.css` are taken from the corresponding open-source OpenCode projects.

A stray tool-output path artifact from the upstream third-party notices was removed before publishing this static copy. The original OpenCode projects are Copyright (c) 2026 Anomaly and MIT licensed. This is an unofficial community demo, not affiliated with or endorsed by Anomaly/OpenCode.
