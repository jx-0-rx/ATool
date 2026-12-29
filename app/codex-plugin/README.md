# ATool Bridge for Codex

Codex plugin bundle installed by ATool into `$CODEX_HOME/skills` (default `~/.codex/skills`). It adds five skills:

- `atool-intro` - show the ATool overview (OpenCode, Antigravity, Claude Code and Codex) and a ★ Star ATool link on GitHub.
- `opencode-delegate` - delegate a self-contained task to OpenCode (`opencode run --format json --auto`).
- `antigravity-delegate` - delegate a self-contained task to Google Antigravity CLI (`agy --print`).
- `claude-code-delegate` - delegate a self-contained task to Claude Code CLI (`claude -p`).
- `atool-conversations` - list, read, message, import, export and sync conversations of the other apps.

ATool copies each skill directory (including `agents/openai.yaml` metadata so Codex lists every ATool skill in `/skills` with its display name and description) and substitutes the installed wrapper paths in its `SKILL.md`, so Codex discovers the skills automatically when a session starts. In Codex CLI, open `/skills` and pick **ATool: Intro**, **ATool: Conversations**, **ATool: Delegate to OpenCode/Antigravity/Claude Code**, or type `$` in the prompt to mention them (`$atool-intro`, `$opencode-delegate`, `$antigravity-delegate`, `$claude-code-delegate`, `$atool-conversations`). Codex CLI does not support custom `/atool-*` slash commands or `~/.codex/prompts` files in current versions; its supported extension command surface is `/skills` and `$` skill mentions.

ATool writes an **opt-in** profile `~/.codex/atool-opencode.config.toml` (default install uses `--direct-codex`, no localhost; `--configure-codex` points it at the local all-provider gateway). Plain `codex` keeps its own native `~/.codex/config.toml`, provider and models (for example GPT-6 Luna and GPT-5.6 Luna) untouched, so Codex and ATool work side by side.

To see Codex's official models **and** every OpenCode (including Claude Agent and free models) and Antigravity model in the same `/model` picker without changing any Codex config or catalog, use `atool codex` (the `Codex + ATool` Start menu shortcut does the same). Codex's own models stay first and run directly in official Codex; ATool models run in `opencode acp`/`agy acp`:

```powershell
codex
atool codex
atool codex -m opencode-go/deepseek-v4.1-flash
codex -p atool-opencode
codex -p atool-opencode -m opencode-go/deepseek-v4.1-flash
```

The v0.6.5 temporary base-config patch is restored automatically by install, `atool gateway --restore-codex-base` or `--remove-codex`.
