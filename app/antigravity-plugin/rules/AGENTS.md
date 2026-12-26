# ATool delegation bridge

ATool can delegate tasks between OpenCode, Antigravity, Claude Code and OpenAI Codex without MCP.

When the task asks you to delegate to OpenCode, load the `opencode-delegate` skill and use its wrapper command from the terminal instead of trying to solve that part yourself. When it asks you to delegate to Claude Code, load the `claude-code-delegate` skill and use its wrapper command. When it asks you to delegate to Codex, load the `codex-delegate` skill and use its wrapper command. Each wrapper runs a fresh agent session and prints only that agent's final answer. When the task asks to list, enable or disable OpenCode providers exposed to Antigravity, load the `opencode-providers` skill and use its gateway wrapper commands.

Do not delegate unless the task explicitly asks for it. If a task is the final Antigravity hop, write the deliverable directly and return a concise summary.
