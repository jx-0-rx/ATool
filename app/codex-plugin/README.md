# ATool Bridge for Codex

Codex plugin bundle installed by ATool into `$CODEX_HOME/skills` (default `~/.codex/skills`). It adds five skills:

- `atool-intro` - show the ATool overview (OpenCode, Antigravity, Claude Code and Codex) and a ★ Star ATool link on GitHub.
- `opencode-delegate` - delegate a self-contained task to OpenCode (`opencode run --format json --auto`).
- `antigravity-delegate` - delegate a self-contained task to Google Antigravity CLI (`agy --print`).
- `claude-code-delegate` - delegate a self-contained task to Claude Code CLI (`claude -p`).
- `atool-conversations` - list, read, message, import, export and sync conversations of the other apps.

ATool copies each skill directory (including `agents/openai.yaml` metadata so Codex lists every ATool skill in `/skills` with its display name and description) and substitutes the installed wrapper paths in its `SKILL.md`, so Codex discovers the skills automatically when a session starts. In Codex CLI, open `/skills` and pick **ATool: Intro**, **ATool: Conversations**, **ATool: Delegate to OpenCode/Antigravity/Claude Code**, or type `$` in the prompt to mention them (`$atool-intro`, `$opencode-delegate`, `$antigravity-delegate`, `$claude-code-delegate`, `$atool-conversations`). Codex CLI does not support custom `/atool-*` slash commands or `~/.codex/prompts` files in current versions; its supported extension command surface is `/skills` and `$` skill mentions.

ATool configures `~/.codex/atool-opencode.config.toml` and the plain `~/.codex/config.toml` provider keys with `node opencode-gateway.mjs --configure-codex --include-antigravity` so plain `codex` lists every usable ATool model in `/model` through the local all-provider gateway (OpenCode Go/Console, Claude Agent, native Codex/ChatGPT `codex/*`, Antigravity, LM Studio) without an OpenAI account:

```powershell
codex
codex -p atool-opencode
codex -p atool-opencode -m claude-agent/opus
```

Keep the background gateway running (`atool gateway start`); restore with `node opencode-gateway.mjs --remove-codex`. `--direct-codex` is still available as a no-localhost profile for OpenCode Go/Console only.
