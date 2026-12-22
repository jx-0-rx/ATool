# ATool OpenCode bridge

ATool can delegate tasks between OpenCode and Antigravity without MCP.

When the task asks you to delegate to OpenCode, load the `opencode-delegate` skill and use its wrapper command from the terminal instead of trying to solve that part yourself. The wrapper runs a fresh OpenCode session and prints OpenCode's final answer.

Do not delegate back to OpenCode unless the task explicitly asks for it. If a task is the final Antigravity hop, write the deliverable directly and return a concise summary.
