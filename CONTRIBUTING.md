# Contributing to ATool

Thanks for considering a contribution. ATool is an unofficial local integration for Google Antigravity in OpenCode V2.

## Reporting issues

- Use the issue templates and include your OS/shell, Node.js version, OpenCode version, `agy` version, transport mode (Direct or ACP), model/variant, and redacted diagnostics (`node install.mjs check`, `/agy-status`).
- Never paste credentials, OAuth tokens, session keys, or full config files containing secrets.
- For security-sensitive reports, follow [SECURITY.md](SECURITY.md) instead of opening a public issue.

## Making changes

1. Keep the project in English (code, comments, docs, UI strings and commit messages).
2. Preserve the existing architecture: `app/provider/` holds the Direct/ACP runtime bundle (source in `provider.ts` / `direct.ts`, bundled to `provider.mjs`); `app/src/` is the companion plugin. The provider package id is `aisdk:antigravity-local`, resolved by the plugin's AI SDK hooks (`src/direct-language-model.ts` adapts Direct to LanguageModelV3 and dispatches ACP per request).
3. Keep user-facing behavior honest and document limitations (plan-dependent model access, internal endpoints, equivalent not billed cost).
4. Do not add dependencies or third-party Antigravity plugins unless discussed in an issue first.

### Rebuilding the provider bundle

If you change `app/provider/provider.ts` or `app/provider/direct.ts`, rebuild the bundle with:

```powershell
npx --yes esbuild app/provider/provider.ts --bundle --format=esm --platform=node --target=node24 --outfile=app/provider/provider.mjs
```

### Validation

The `Validate` GitHub Actions workflow checks Node and shell syntax, PowerShell syntax, JSON/SVG files, required files, and runs installer smoke tests on Ubuntu, Windows and macOS. From an extracted archive or repository clone you can run:

```bash
node install.mjs check
```

## Pull requests

- Keep changes focused and describe what you tested (OpenCode version, `agy` version, transport, model).
- Update `README.md` / `CHANGELOG.md` when behavior or commands change.
- By contributing, you agree that your contributions are licensed under the MIT License.
