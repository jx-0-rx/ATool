---
name: antigravity-delegate
description: Delegate a self-contained task from Codex to Google Antigravity CLI (`agy --print`) and return Antigravity's final answer. Use when the user explicitly asks to delegate to Antigravity or when a task is a hop in a chain that includes Antigravity.
---

# Delegate a task to Antigravity

Use the shell tool (`exec_command`) to run the bundled ATool wrapper script. It starts a fresh non-interactive Antigravity session and prints only Antigravity's final answer on stdout.

## Command

Single-line task:

```text
node "{{ANTIGRAVITY_DELEGATE_WRAPPER}}" --depth {{DEPTH}} --workdir "<absolute workspace>" -- "You are Antigravity in an ATool delegation chain. <complete task>"
```

Longer or multi-line task (write the task to a UTF-8 file first, then run):

```text
node "{{ANTIGRAVITY_DELEGATE_WRAPPER}}" --depth {{DEPTH}} --workdir "<absolute workspace>" --prompt-file "<absolute path to task.txt>"
```

Useful flags: `--transport headless|acp`, `--model <id>` (for example `gemini-helium-low` or `claude-sonnet-5-5-low`), `--mode accept-edits|auto|plan`, `--allow-commands` (required when Antigravity must invoke the OpenCode/Claude Code/Codex wrappers), `--add-dir <dir>`, `--timeout <seconds>` (default 600).

## Rules

- Run the wrapper from the workspace directory (or pass `--workdir`) so Antigravity edits the same project.
- Pass a complete, self-contained task: the nested Antigravity session has no memory of this conversation.
- If the task is hop N of a chain, tell the nested Antigravity session its hop role, the next hop, the workspace path, and to increment `--depth` to N+1 when delegating onward.
- Use `--allow-commands` only when the user explicitly authorizes terminal commands needed for the chain (for example to call a delegation wrapper).
- Return Antigravity's final answer to the caller. Do not edit the same files while the wrapper is running.
- To delegate onward to OpenCode or Claude Code, use the `opencode-delegate` or `claude-code-delegate` skills.
