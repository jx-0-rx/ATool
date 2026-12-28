# ATool Bridge for Codex

Codex plugin bundle installed by ATool into `$CODEX_HOME/skills` (default `~/.codex/skills`). It adds five skills:

- `atool-intro` - show the ATool overview (OpenCode, Antigravity, Claude Code and Codex) and a ★ Star ATool link on GitHub.
- `opencode-delegate` - delegate a self-contained task to OpenCode (`opencode run --format json --auto`).
- `antigravity-delegate` - delegate a self-contained task to Google Antigravity CLI (`agy --print`).
- `claude-code-delegate` - delegate a self-contained task to Claude Code CLI (`claude -p`).
- `atool-conversations` - list, read, message, import, export and sync conversations of the other apps.

ATool copies each skill directory and substitutes the installed wrapper paths in its `SKILL.md`, so Codex discovers the skills automatically when a session starts.

ATool also configures `~/.codex/atool-opencode.config.toml` with `node opencode-gateway.mjs --configure-codex` so Codex can run on OpenCode models through the local gateway without an OpenAI account:

```powershell
codex -p atool-opencode
codex -p atool-opencode -m opencode-go/deepseek-v4.1-flash
```

Restore with `node opencode-gateway.mjs --remove-codex`.
