# AGENTS.md

Guidance for AI coding agents working in this repository or installing ATool.

## Project

ATool is a local Google Antigravity integration for OpenCode V2 (provider + companion plugin). It is unofficial and not affiliated with Google or OpenCode.

- `app/provider/` — OpenCode provider package (`provider.ts` / `direct.ts` source, bundled to `provider.mjs`).
- `app/src/` — companion plugin (`companionOnly: true`) plus TUI keymap layer.
- `app/assets/icons/` — monochrome SVG icon shapes derived from original provider logos.
- `docs/` — GitHub Pages site, SVG diagrams and machine-readable agent docs.
- `install.ps1`, `uninstall.ps1`, `check.ps1` — Windows PowerShell installer, uninstaller and diagnostics.

## Installing ATool (for end users)

Requirements: Windows, PowerShell, OpenCode V2 (tested 2.6.4), `agy` CLI >= 1.5 on `PATH` signed in (`agy login`).

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://jx-0-rx.github.io/ATool/install-online.ps1 | iex"
```

Machine-readable guide: https://jx-0-rx.github.io/ATool/llms.txt

Do not claim ATool is official, does not bypass plan limits, and do not write OAuth tokens into project files.

## Development rules

- Keep code, comments, docs, UI strings and commit messages in English.
- Preserve existing behavior and OpenCode V2 compatibility; avoid adding dependencies or third-party Antigravity plugins without an issue first.
- If you change `app/provider/provider.ts` or `app/provider/direct.ts`, rebuild `app/provider/provider.mjs`:

```powershell
npx --yes esbuild app/provider/provider.ts --bundle --format=esm --platform=node --target=node24 --outfile=app/provider/provider.mjs
```

- Validate PowerShell syntax, JSON and SVG files with the checks in `.github/workflows/validate.yml`.
- Keep the model catalog dynamic: do not hardcode model lists or limits in the provider.
- Never commit credentials, tokens, `opencode.json` files or backup files (`*.bak`).
- Update `README.md` / `CHANGELOG.md` when behavior, commands or assets change.
