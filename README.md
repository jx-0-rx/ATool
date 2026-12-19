# ATool - Antigravity for OpenCode (provider + companion plugin)

ATool installs the **Google Antigravity** integration into **OpenCode V2** (2.6.x). It consists of two pieces:

1. **Native `antigravity` provider** (`app\provider\provider.mjs`): exposes discovered models with reasoning variants and can run each turn in:
   - **direct mode** (default): OpenCode runs its full harness (context, system prompt, tools, plans, compaction, and usage/cache) and Antigravity only supplies the model via Cloud Code;
   - **ACP mode** (fallback/comparison): `agy acp` runs its own agent, tools, and session.
2. **Companion plugin** (`app\src\`, loaded with `companionOnly: true`): dynamic model catalog from `agy acp`, permission bridge for ACP, local title hook, Google login using the `agy` session, TUI commands `/agy-mode`, `/agy-usage`, `/agy-stats`, and RPC `antigravity-local/{mode,setMode,status,usage,reloadModels}`.

The OAuth credential is reused from the `agy` system keychain (`gemini:antigravity-unified`; Windows Credential Manager, Keychain, or secret-tool); no tokens are saved in project files. The direct provider integrates OpenCode's typed errors, automatic overflow compaction, dynamic tools/MCP, effort, native options, response continuation, `$ref`, inline media, native codecs per family (**Gemini, Claude, and GPT/OpenAI**, with `parametersJsonSchema` and thought signatures), and **equivalent API cost with official rates** (uncached input, cache read/write, output including reasoning, long context, and dated price changes). Unknown families are rejected in Direct mode with `UnsupportedOperation`.

## Contents

```
ATool\
  README.md        This file
  install.ps1      Installer / updater
  uninstall.ps1    Uninstaller
  check.ps1        Diagnostics
  app\
    package.json
    models.json
    provider\      provider.mjs (compiled), provider.ts and direct.ts (source)
    src\           Companion plugin (TypeScript)
    scripts\       Google login via agy
    assets\icons\  SVG symbols (monochrome shapes derived from original icons)
```

## Requirements

- Windows with PowerShell.
- **OpenCode V2** (tested with 2.6.4).
- **Antigravity CLI** `agy` >= 1.5.x on PATH with a signed-in session (`agy login --status`).
- No administrator required.

## Installation

In PowerShell inside the `ATool` folder:

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

The installer:

- Backs up `opencode.json`/`opencode.jsonc` (`.atool.bak` and a timestamped copy).
- Copies `app\` to `%USERPROFILE%\.config\opencode\antigravity-local`.
- Configures `providers.antigravity` with `models: {}` (models are discovered dynamically) and the companion plugin; keeps the previously chosen mode (`transport`) if it already existed, or uses `direct` by default.
- Removes previous Antigravity plugins to avoid duplicates.
- Reloads OpenCode.

## Usage

```powershell
opencode models
opencode run -m "antigravity/gemini-helium" "your prompt"
opencode run -m "antigravity/gemini-helium#medium" "your prompt"
opencode run -m "antigravity/gemini-4-hydrogen#xhigh" "your prompt"
```

- In the TUI: `/models` to choose a model/variant, `/agy-mode` to toggle **Direct / ACP** (or `/agy-mode direct` / `/agy-mode acp` directly), `/agy-usage` to view quota, usage/cache, and **equivalent API cost** (per-turn breakdown, applied official rate, and running total), `/agy-stats` to see session-only details of the latest turns (tokens, cache, reasoning, and cost), `/agy-status` to view provider status, and `/agy-reload` to re-discover models and refresh limits/modalities. All commands are also in the `Ctrl+P` palette under the **Antigravity** group. OpenCode also receives the official `model.cost`, so `step_finish.cost` shows the native cost with long-context tiers. The cost is an equivalent based on official pricing (Gemini, Claude, GPT-OSS/GPT), not what the subscription charges; models without an official rate are shown as `no rate`.
- Login (if `agy` has no session): `/connect` → **Antigravity** → **Sign in with Google (Antigravity)**, or directly `agy login`.
- Diagnostics:
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\check.ps1
  ```
- Debug RPC:
  ```powershell
  opencode api post "/api/rpc/antigravity-local/status?location[directory]=." --data '{"input":{}}'
  opencode api post "/api/rpc/antigravity-local/mode?location[directory]=." --data '{"input":{}}'
  opencode api post "/api/rpc/antigravity-local/usage?location[directory]=." --data '{"input":{}}'
  ```

## Uninstall

```powershell
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1
```

Removes the provider and plugin from `opencode.json` (with backup), deletes `%USERPROFILE%\.config\opencode\antigravity-local` and the session/bridge files. It does not touch your `agy` session or the Antigravity app.

## Note

ATool includes no personal data or credentials: the Google session is managed by `agy` in the system keychain.

## License

[MIT](LICENSE)
