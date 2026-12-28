---
name: opencode-providers
description: Choose whether Antigravity's model picker shows Google models or the models of every OpenCode provider (Codex, Claude, OpenCode Go, API keys and others), check the current mode, or use OpenCode models from a phone. Use for /opencode-providers or when the user asks to view, connect, switch or select OpenCode providers or models.
---

# OpenCode models in Antigravity

## 1. Check the current mode

```text
node "{{OPENCODE_GATEWAY_WRAPPER}}" --doctor --json
```

`antigravity.configured: false` means Antigravity uses Google sign-in, so its picker shows only Google models. `mode: local-gateway` means **All providers** (every OpenCode provider, including OpenCode Go and Console); `direct-remote` is a legacy direct setup the panel now treats as another gateway and offers Google or All providers to replace it.

## 2. Reply with the panel link

```markdown
[ATool Providers](sidecar://atool-opencode-bridge/atool_providers/)
```

The link opens the panel in the Antigravity desktop app. Remote (web) and the Android app hide `sidecar://` links, so always add the widget from step 3 too.

## 3. Add the phone widget

1. Print the widget (about 4 KB of HTML):

```text
node "{{ATOOL_SIDECAR_SCRIPT}}" --render-mobile
```

2. Save that exact output as `atool-providers.html` in the conversation's artifact directory with your native file-creation tool, using `UserFacing: true` and `RequestFeedback: false`. Do not save it from the terminal: artifacts written by the shell skip the metadata that shows them on other devices.
3. Embed it in the reply:

```html
<agent-embed src="file:///<artifact_dir>/atool-providers.html"></agent-embed>
```

The widget writes a `/use` message for the model the user picks. The model runs in OpenCode on the PC and Antigravity stays on Google, so Remote Control keeps working.

## Commands

```text
node "{{OPENCODE_GATEWAY_WRAPPER}}" --visible-models
node "{{OPENCODE_GATEWAY_WRAPPER}}" --connect-antigravity --models "codex/model-a,claude-agent/model-b"
node "{{OPENCODE_GATEWAY_WRAPPER}}" --remove-antigravity-config
```

- `--visible-models` lists every model of the providers connected in OpenCode, including OpenCode Go and Console.
- `--connect-antigravity` puts models from any of them in the app's picker, up to 32 (**All providers**). Antigravity only accepts one HTTP address, so ATool's plugin opens a server on this computer while Antigravity is open and closes it with it. OpenCode Go and Console are already part of **All providers**; there are no separate Go/Console options.
- `--remove-antigravity-config` returns to Google sign-in.

## Rules

- Ask before switching away from Google. It replaces the Google models and sign-in, and the PC goes offline in Remote and Android until the user switches back on the PC. OpenCode Console and API keys are billed to the user.
- To keep Google models next to the others, add `antigravity/*` IDs to `--connect-antigravity`. They run in Antigravity CLI with the user's Google account, edit files without asking and do not run commands. After any switch, tell the user to quit and reopen Antigravity.
- If a provider is missing, it is not connected in OpenCode. Send the user to **Connect another provider** in the panel, and never ask for an API key in the chat.
- To use another provider's model in a conversation, tell the user to write `/use`. It leaves Antigravity on Google with Remote Control connected, and is the only way to use OpenCode's free models here.
- Do not edit `~/.gemini/config/config.json` by hand.
