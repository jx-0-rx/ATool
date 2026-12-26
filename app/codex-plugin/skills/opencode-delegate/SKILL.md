---
name: opencode-delegate
description: Delegate a self-contained task from Codex to OpenCode (`opencode run`) and return OpenCode's final answer. Use when the user explicitly asks to delegate to OpenCode or when a task is a hop in a chain that includes OpenCode.
---

# Delegate a task to OpenCode

Use the shell tool (`exec_command`) to run the bundled ATool wrapper script. It starts a fresh OpenCode session (`opencode run --format json --auto`) and prints only OpenCode's final answer on stdout.

## Command

Single-line task:

```text
node "{{OPENCODE_DELEGATE_WRAPPER}}" --title "ATool bridge" --depth {{DEPTH}} --directory "<absolute workspace>" -- "You are OpenCode in an ATool delegation chain. <complete task>"
```

Longer or multi-line task (write the task to a UTF-8 file first, then run):

```text
node "{{OPENCODE_DELEGATE_WRAPPER}}" --title "ATool bridge" --depth {{DEPTH}} --directory "<absolute workspace>" --prompt-file "<absolute path to task.txt>"
```

Useful flags: `--model <provider/model>` (for example `opencode-go/deepseek-v4.1-flash` or `antigravity/claude-sonnet-5-5`), `--agent <name>`, `--directory <absolute path>`, `--timeout <seconds>` (default 600).

## Rules

- Run the wrapper from the workspace directory (or pass `--directory`) so OpenCode edits the same project.
- Pass a complete, self-contained task: the nested OpenCode session has no memory of this conversation.
- If the task is hop N of a chain, tell the nested OpenCode session its hop role, the next hop, the workspace path, and to increment `--depth` to N+1 when delegating onward.
- Return OpenCode's final answer to the caller. Do not edit the same files while the wrapper is running.
- The wrapper launches the local OpenCode CLI and needs access to `~/.config/opencode` and `~/.local`; if the Codex sandbox is `workspace-write` or `read-only` and blocks those paths, ask the user or run Codex with `--sandbox danger-full-access` (or the user's normal full-access Codex config).
- To delegate onward to Claude Code or Antigravity, use the `claude-code-delegate` or `antigravity-delegate` skills.
