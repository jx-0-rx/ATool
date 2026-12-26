# ATool Bridge for Claude Code

Claude Code plugin bundle installed by ATool. It adds four skills:

- `antigravity-delegate` - delegate a self-contained task to Google Antigravity CLI (`--transport headless` via `agy --print`, or `--transport acp` via `agy acp --stdio --process-per-session`).
- `opencode-delegate` - delegate a self-contained task to OpenCode (`opencode run --format json --auto`).
- `codex-delegate` - delegate a self-contained task to OpenAI Codex CLI (`codex exec --json`).
- `atool-conversations` - list, read, message, import, export and sync conversations of the other apps.

Its hooks (`hooks/hooks.json`) deliver messages and synced turns to a conversation that is open.

ATool copies this folder to `~/.claude/skills/atool-bridge` and substitutes the installed wrapper paths in the `SKILL.md` files, so the skills auto-load as `atool-bridge@skills-dir` without a marketplace.

For a manual test run `claude --plugin-dir app/claude-code-plugin` or validate with `claude plugin validate app/claude-code-plugin --strict`.
