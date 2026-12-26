---
name: antigravity-delegate
description: Delegate a self-contained task from Claude Code to Google Antigravity CLI (`agy --print`) and return Antigravity's final answer. Use when the user explicitly asks to delegate to Antigravity or when the task is a hop in an OpenCode <-> Antigravity <-> Claude Code chain.
allowed-tools: [Bash]
---

# Delegate a task to Antigravity

Use the Bash tool to run the bundled wrapper script. It starts a fresh non-interactive Antigravity turn and prints only Antigravity's final answer on stdout. Two transports are available:

- `--transport headless` (default): `agy --print --output-format json`.
- `--transport acp`: `agy acp --stdio --process-per-session --disable-telemetry` (the unmodified Antigravity ACP agent loop, compatible with the Antigravity terms).

## Command

Single-line task:

```text
node "{{ANTIGRAVITY_DELEGATE_WRAPPER}}" --depth {{DEPTH}} --workdir "<absolute workspace>" -- "You are Antigravity in an ATool delegation chain. <complete task>"
```

Longer or multi-line task (write the task to a UTF-8 file first with your file tool, then run):

```text
node "{{ANTIGRAVITY_DELEGATE_WRAPPER}}" --depth {{DEPTH}} --workdir "<absolute workspace>" --prompt-file "<absolute path to task.txt>"
```

Use the ACP agent loop when requested:

```text
node "{{ANTIGRAVITY_DELEGATE_WRAPPER}}" --transport acp --depth {{DEPTH}} --workdir "<absolute workspace>" -- "You are Antigravity in an ATool delegation chain. <complete task>"
```

Useful flags: `--transport headless|acp`, `--model <id>` (for example `gemini-helium-low` or `claude-sonnet-5-5-low`), `--mode accept-edits|auto|plan` (default `accept-edits`: Antigravity may edit files, terminal commands are denied unless allowed), `--allow-commands` (passes `--dangerously-skip-permissions`; required when Antigravity must invoke the `opencode-delegate` or `claude-code-delegate` skill), `--add-dir <dir>`, `--timeout <seconds>` (default 600).

## Rules

- Run the wrapper from the workspace directory (or pass `--workdir`) so Antigravity edits the same project.
- Prefer `--transport acp` when the user asks for ACP mode or a full unmodified Antigravity agent loop; default headless works when ACP is not required.
- Pass a complete, self-contained task: the nested Antigravity turn has no memory of this conversation.
- If the task is hop N of a chain, tell the nested Antigravity turn its hop role, the next hop, the model to use, and the workspace path. Include this line in the nested prompt: `When you delegate onward, increment --depth to N+1 and keep the same workdir.`
- Run Antigravity with `--allow-commands` only when the user explicitly authorizes terminal commands needed for the chain (for example to invoke a delegation skill).
- Return Antigravity's final answer to the caller. Do not edit the same files while the wrapper is running.
- Do not use this skill for the final Claude Code hop of a chain; implement that deliverable directly.
