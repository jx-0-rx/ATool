---
name: opencode-delegate
description: Delegate a self-contained task from Claude Code to OpenCode (`opencode run`) and return OpenCode's final answer. Use when the user explicitly asks to delegate to OpenCode or when the task is a hop in an OpenCode <-> Antigravity <-> Claude Code chain.
allowed-tools: [Bash]
---

# Delegate a task to OpenCode

Use the Bash tool to run the bundled wrapper script. It starts a fresh OpenCode session (with `--auto`) and prints only OpenCode's final answer on stdout.

## Command

Single-line task:

```text
node "{{OPENCODE_DELEGATE_WRAPPER}}" --title "ATool bridge" --depth {{DEPTH}} --directory "<absolute workspace>" -- "You are OpenCode in an ATool delegation chain. <complete task>"
```

Longer or multi-line task (write the task to a UTF-8 file first with your file tool, then run):

```text
node "{{OPENCODE_DELEGATE_WRAPPER}}" --title "ATool bridge" --depth {{DEPTH}} --directory "<absolute workspace>" --prompt-file "<absolute path to task.txt>"
```

Useful flags: `--model <provider/model>` (for example `opencode-go/deepseek-v4.1-flash`), `--agent <name>`, `--directory <absolute path>`, `--timeout <seconds>` (default 600).

## Rules

- Run the wrapper from the workspace directory (or pass `--directory`) so OpenCode edits the same project.
- Pass a complete, self-contained task: the nested OpenCode session has no memory of this conversation.
- If the task is hop N of a chain, tell the nested OpenCode session its hop role, the next hop, the model to use, and the workspace path. Include this line in the nested prompt: `When you call antigravity_delegate or claude_code_delegate, pass depth N and the same workdir.`
- Return OpenCode's final answer to the caller. Do not edit the same files while the wrapper is running.
- Do not use this skill for the final Claude Code hop of a chain; implement that deliverable directly.
- To delegate onward to Antigravity instead of OpenCode, use the `antigravity-delegate` skill.
