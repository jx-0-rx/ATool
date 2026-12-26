---
name: opencode-delegate
description: Delegate a self-contained task from Antigravity to OpenCode and return OpenCode's final answer. Use when the user explicitly asks to delegate to OpenCode or when a task is a hop in an OpenCode <-> Antigravity <-> Claude Code chain.
---

# Delegate a task to OpenCode

Use the terminal tool to run the bundled wrapper script. It starts a fresh OpenCode session (with `--auto`) and prints only OpenCode's final answer on stdout.

## Command

Single-line task:

```text
node "{{OPENCODE_DELEGATE_WRAPPER}}" --title "ATool bridge" --depth {{DEPTH}} -- "You are OpenCode in an ATool delegation chain. <complete task>"
```

Longer or multi-line task (write the task to a UTF-8 file first with your file tool, then run):

```text
node "{{OPENCODE_DELEGATE_WRAPPER}}" --title "ATool bridge" --depth {{DEPTH}} --prompt-file "<absolute path to task.txt>"
```

Useful flags: `--model <provider/model>` (e.g. `opencode-go/deepseek-v4.1-flash`, `claude-agent/opus`, `lmstudio/google/gemma-4-e4b`), `--agent <name>`, `--directory <absolute path>`, `--timeout <seconds>` (default 600). Claude Agent and free OpenCode Console-tier models are bridged by the gateway too; use this skill for providers that cannot be exposed through the gateway, or when you want to delegate to the OpenCode harness directly.

## Rules

- Run the wrapper from the workspace directory so OpenCode edits the same project.
- Pass a complete, self-contained task: the nested OpenCode session has no memory of this conversation.
- If the task is hop N of a chain, tell the nested OpenCode session its hop role, the next hop, the model to use, and the workspace path. Include this line in the nested prompt: `When you call antigravity_delegate or claude_code_delegate, pass depth N and the same workdir.`
- Return OpenCode's final answer to the caller. Do not edit the same files while the wrapper is running.
- Do not use this skill for the final Antigravity hop of a chain; implement that deliverable directly.
- To delegate onward to Claude Code instead of OpenCode, use the `claude-code-delegate` skill.
