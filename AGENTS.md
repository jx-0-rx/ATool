# AGENTS.md

Guidance for AI coding agents working in this repository or installing ATool.

## Project

ATool is a local Google Antigravity integration for OpenCode V2 (provider + companion plugin) for Windows, Linux and macOS. It is unofficial and not affiliated with Google or OpenCode.

- `install.mjs` — cross-platform Node.js 18+ installer CLI (`install`, `uninstall`, `check`).
- `install.ps1` / `uninstall.ps1` / `check.ps1` and `install.sh` / `uninstall.sh` / `check.sh` — thin OS wrappers around `install.mjs`.
- `app/provider/` - Direct runtime bundle (`provider.ts` entry / `direct.ts` source, bundled to `provider.mjs`; exports `getDirectManager()` for the plugin). ACP lives in `app/src/bridge.ts`.
- `app/src/` - companion plugin plus TUI keymap layer. Registers `aisdk:antigravity-local` SDK/language hooks, dynamic catalog, permissions, title hook, login, updater and RPC/TUI.
- `app/assets/icons/` — monochrome SVG icon shapes derived from original provider logos.
- `docs/` — GitHub Pages site, SVG diagrams, online installers and machine-readable agent docs.

## Installing ATool (for end users)

Requirements: Node.js 18+, OpenCode V2 (tested 2.6.5), and `agy` CLI >= 1.5 on `PATH` signed in (`agy login`). ATool detects and displays the installed `agy` version dynamically (validated with 1.6.2); never hardcode a CLI version in runtime code or UI text.

Windows PowerShell:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://jx-0-rx.github.io/ATool/install-online.ps1 | iex"
```

Linux / macOS:

```bash
curl -fsSL https://jx-0-rx.github.io/ATool/install-online.sh | bash
```

Or from an extracted archive: `node install.mjs install`.

Machine-readable guide: https://jx-0-rx.github.io/ATool/llms.txt

Do not claim ATool is official, does not bypass plan limits, and do not write OAuth tokens into project files.

## Development rules

- Keep code, comments, docs, UI strings and commit messages in English.
- Preserve existing behavior and OpenCode V2 compatibility; avoid adding dependencies or third-party Antigravity plugins without an issue first.
- Installer logic lives in `install.mjs`; keep PowerShell and Bash wrappers thin.
- If you change `app/provider/provider.ts` or `app/provider/direct.ts`, rebuild `app/provider/provider.mjs`:

```powershell
npx --yes esbuild app/provider/provider.ts --bundle --format=esm --platform=node --target=node24 --outfile=app/provider/provider.mjs
```

- Validate with the checks in `.github/workflows/validate.yml` (PowerShell parser, Node syntax, Bash syntax, JSON/XML/SVG validation, installer smoke tests on Ubuntu/Windows/macOS).
- Keep the model catalog dynamic: do not hardcode model lists or limits in the provider.
- Direct errors must stay typed through the AI SDK route so OpenCode can retry, compact and trim media; keep quota/auth failures as friendly clean-finish text with no auto-retry.
- Never commit credentials, tokens, `opencode.json` files or backup files (`*.bak`).
- Update `README.md` / `CHANGELOG.md` when behavior, commands or assets change.
