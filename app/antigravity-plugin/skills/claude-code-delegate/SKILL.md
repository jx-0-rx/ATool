---
name: claude-code-delegate
description: Delegate a self-contained task from Antigravity to Claude Code (`claude -p`) and return Claude Code's final answer. Use when the user explicitly asks to delegate to Claude Code or when a task is a hop in an OpenCode <-> Antigravity <-> Claude Code chain.
---

# Delegate a task to Claude Code

Use the terminal tool to run the bundled wrapper script. It starts a fresh non-interactive Claude Code session and prints only Claude Code's final answer on stdout.

## Command

Single-line task:

```text
node "{{CLAUDE_CODE_DELEGATE_WRAPPER}}" --depth {{DEPTH}} --workdir "<absolute workspace>" -- "You are Claude Code in an ATool delegation chain. <complete task>"
```

Longer or multi-line task (write the task to a UTF-8 file first with your file tool, then run):

```text
node "{{CLAUDE_CODE_DELEGATE_WRAPPER}}" --depth {{DEPTH}} --workdir "<absolute workspace>" --prompt-file "<absolute path to task.txt>"
```

Useful flags: `--model <alias-or-id>` (for example `sonnet`, `opus`, `claude-sonnet-5-5`), `--permission-mode acceptEdits|auto|plan|manual|dontAsk` (default `acceptEdits`: Claude Code may edit files, terminal commands are denied unless allowed), `--allow-commands` (passes `--dangerously-skip-permissions`; required when Claude Code must invoke the `opencode-delegate` or `antigravity-delegate` wrappers), `--add-dir <dir>`, `--max-turns <n>`, `--timeout <seconds>` (default 600).

## Rules

- Run the wrapper from the workspace directory (or pass `--workdir`) so Claude Code edits the same project.
- Pass a complete, self-contained task: the nested Claude Code session has no memory of this conversation.
- If the task is hop N of a chain, tell the nested Claude Code session its hop role, the next hop, the model to use, and the workspace path. Include this line in the nested prompt: `When you delegate onward, increment --depth to N+1 and keep the same workdir.`
- Run Claude Code with `--allow-commands` only when the user explicitly authorizes terminal commands needed for the chain (for example to call a delegation wrapper).
- Return Claude Code's final answer to the caller. Do not edit the same files while the wrapper is running.
- Do not use this skill for the final Antigravity hop of a chain; implement that deliverable directly.
