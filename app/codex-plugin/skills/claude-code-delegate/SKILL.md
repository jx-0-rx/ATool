---
name: claude-code-delegate
description: Delegate a self-contained task from Codex to Claude Code CLI (`claude -p`) and return Claude Code's final answer. Use when the user explicitly asks to delegate to Claude Code or when a task is a hop in a chain that includes Claude Code.
---

# Delegate a task to Claude Code

Use the shell tool (`exec_command`) to run the bundled ATool wrapper script. It starts a fresh non-interactive Claude Code session and prints only Claude Code's final answer on stdout.

## Command

Single-line task:

```text
node "{{CLAUDE_CODE_DELEGATE_WRAPPER}}" --depth {{DEPTH}} --workdir "<absolute workspace>" -- "You are Claude Code in an ATool delegation chain. <complete task>"
```

Longer or multi-line task (write the task to a UTF-8 file first, then run):

```text
node "{{CLAUDE_CODE_DELEGATE_WRAPPER}}" --depth {{DEPTH}} --workdir "<absolute workspace>" --prompt-file "<absolute path to task.txt>"
```

Useful flags: `--model <alias-or-id>` (for example `sonnet` or `claude-sonnet-5-5`), `--permission-mode acceptEdits|auto|plan|manual|dontAsk`, `--allow-commands` (required when Claude Code must invoke the OpenCode/Antigravity/Codex wrappers), `--add-dir <dir>`, `--max-turns <n>`, `--timeout <seconds>` (default 600).

## Rules

- Run the wrapper from the workspace directory (or pass `--workdir`) so Claude Code edits the same project.
- Pass a complete, self-contained task: the nested Claude Code session has no memory of this conversation.
- If the task is hop N of a chain, tell the nested Claude Code session its hop role, the next hop, the workspace path, and to increment `--depth` to N+1 when delegating onward.
- Use `--allow-commands` only when the user explicitly authorizes terminal commands needed for the chain (for example to call a delegation wrapper).
- Return Claude Code's final answer to the caller. Do not edit the same files while the wrapper is running.
- To delegate onward to OpenCode or Antigravity, use the `opencode-delegate` or `antigravity-delegate` skills.
