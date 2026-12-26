---
name: codex-delegate
description: Delegate a self-contained task from Antigravity to OpenAI Codex CLI (`codex exec`) and return Codex's final answer. Use when the user explicitly asks to delegate to Codex or when a task is a hop in a chain involving Codex.
---

# Delegate a task to Codex

Use the terminal tool to run the bundled wrapper script. It starts a fresh non-interactive Codex session (`codex exec --json`) and prints only Codex's final answer on stdout.

## Command

Single-line task:

```text
node "{{CODEX_DELEGATE_WRAPPER}}" --depth {{DEPTH}} --workdir "<absolute workspace>" -- "You are Codex in an ATool delegation chain. <complete task>"
```

Longer or multi-line task (write the task to a UTF-8 file first with your file tool, then run):

```text
node "{{CODEX_DELEGATE_WRAPPER}}" --depth {{DEPTH}} --workdir "<absolute workspace>" --prompt-file "<absolute path to task.txt>"
```

Useful flags: `--model <model>` (for example `claude-agent/sonnet` or `opencode-go/deepseek-v4.1-flash`), `--profile <name>` (for example `atool-opencode` to run Codex on the local OpenCode gateway without an OpenAI/Codex account), `--sandbox read-only|workspace-write|danger-full-access` (default `workspace-write`: Codex may edit files), `--allow-commands` (passes `--dangerously-bypass-approvals-and-sandbox`; required when Codex must invoke the `opencode-delegate`, `antigravity-delegate` or `claude-code-delegate` wrappers), `--add-dir <dir>`, `--timeout <seconds>` (default 600).

## Rules

- Run the wrapper from the workspace directory (or pass `--workdir`) so Codex edits the same project.
- Pass a complete, self-contained task: the nested Codex session has no memory of this conversation.
- If the task is hop N of a chain, tell the nested Codex session its hop role, the next hop, the workspace path, and to increment `--depth` to N+1 when delegating onward.
- Use `--allow-commands` only when the user explicitly authorizes terminal commands needed for the chain (for example to call a delegation wrapper).
- Return Codex's final answer to the caller. Do not edit the same files while the wrapper is running.
- Do not use this skill for the final Antigravity hop of a chain; implement that deliverable directly.
