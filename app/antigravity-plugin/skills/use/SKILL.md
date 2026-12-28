---
name: use
description: Let a model from another provider (OpenCode free models, OpenCode Go, Claude, Codex or an API key) answer in this conversation while Antigravity stays on the user's Google account. Only for messages that start with /use.
---

# /use

ATool's hook answers `/use` before any Antigravity model runs:

- `/use` lists the models used last and some of each provider. `/use all` lists every model.
- `/use <number or name>` chooses one for this conversation. A task can follow.
- `/use google` goes back to Antigravity's models.

If you are reading this because the user wrote `/use`, the hook did not run. Tell the user to quit and reopen Antigravity, and to check that **ATool** is enabled in **Plugins**. Do not run the task yourself.
