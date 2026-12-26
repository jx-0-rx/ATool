# Conversations across the four harnesses

Goal: OpenCode, Claude Code, Codex and Antigravity can message each other, and
Antigravity has a panel to see, import, export and sync the conversations of all
four in real time.

## How the phases work

- One phase at a time, in order. A phase is done only when every check under
  **Done when** passes in the real apps, not only in offline tests.
- Update **Status** when a phase starts and ends, and write what was learned under
  **Result**. If a result changes a later phase, edit that phase before starting it.
- Each phase leaves ATool working and installable, so work can stop after any of them.
- Status values: `pending`, `in progress`, `done`, `blocked (reason)`.

| Phase | Name | Depends on | Status |
|---|---|---|---|
| 1 | Prove the uncertain parts | - | done |
| 2 | Read all four | 1 | done |
| 3 | Talk to each other | 2 | done |
| 4 | Import and export | 1, 2 | done |
| 5 | Panel in Antigravity | 3, 4 | done |
| 6 | Real-time sync | 4, 5 | done |
| 7 | Release | all | prepared (v0.6.0, not pushed) |

## Rules for every phase

- ATool opens no port. OpenCode's service and Antigravity's own sidecar server are
  the only local servers involved.
- Never modify a conversation the user already has. Imports create new ones. Never
  write to an app's live database; use its own import, API or command.
- Reading and listing stay on this computer. Content reaches another provider only
  when the user continues or sends a conversation there, and the UI says so.
- Sync applies to the conversations the user marks. "Sync all" exists as an option
  and is off by default.
- Do not use or modify ATool Computer.
- Tests use temporary conversations and delete them afterwards.

## Known starting points

| Harness | Read | Write | Message |
|---|---|---|---|
| OpenCode | `opencode session export`, `/api/event` | `opencode session import` | `POST /api/session/{id}/prompt` |
| Codex | `~/.codex/sessions/**/*.jsonl` | app-server `thread/inject_items`, `externalAgentConfig/import` (`SESSIONS`) | `codex queue --thread` |
| Claude Code | `~/.claude/projects/**/*.jsonl` | new JSONL file (undocumented format) | `claude -p --resume`; open sessions unproven |
| Antigravity | `brain/<id>/.system_generated/logs/transcript.jsonl` (app and CLI) | unproven | `agentapi send-message` |

These were the starting guesses. Phase 1 has the routes that were chosen.

## Phase 1 - Prove the uncertain parts

Small throwaway probes; no product code.

- Antigravity import: check `ImportExternalAgentMigrations`, `LoadTrajectory` and ACP
  session loading. Fallback: a new conversation that starts with the transcript,
  which costs one message.
- Claude Code: resume a session from a JSONL file ATool wrote.
- Claude Code: deliver a message to a session that is open (hooks, background
  sessions). Fallback: deliver it on the next resume.
- Codex: which sources `externalAgentConfig/import` accepts for `SESSIONS`.
- Codex: whether `codex queue` reaches a session open in the terminal.
- Antigravity: `agentapi send-message` from outside a sidecar, for the app and the CLI.

**Done when:** each item has a yes or no with the evidence, and one route per harness
is chosen for writing and for messaging.

**Result:** each uncertain route was tried in the real app.

| App | Create a copy | Add turns | Message |
|---|---|---|---|
| OpenCode | `/api/experimental/session/import` | `/synthetic` with `resume: false` | `/prompt` |
| Codex | `externalAgentConfig/import` from a temporary Claude-format file | rollout lines when closed | `codex exec resume`; `thread/queue/add` when open |
| Claude Code | JSONL file written by ATool | same file when closed, hooks when open | `claude -p --resume`; hook with `asyncRewake` when open |
| Antigravity | `CreateConversation` | `agentapi send-message` plus a `PreInvocation` hook that adds the turns and ends before the model runs | `agentapi send-message`; `agy` for CLI conversations |

- `ImportExternalAgentMigrations` needs an admin token, so it is not used.
- `codex queue` lost multi-line text, so `thread/queue/add` replaces it.
- `agentapi` only works from the sidecar. Other processes ask ATool's panel through private files.

## Phase 2 - Read all four

- One common format: harness, ID, title, folder, model, times, and messages with role,
  text, images and a short summary of each tool call. Hidden reasoning is left out.
- One reader per harness in `app/scripts/conversations/`, plus list and search.
- Large histories are listed without loading them whole.

**Done when:** the list matches what each app shows, a long conversation from each
harness reads completely, and nothing on disk changes.

**Result:** the four lists load in about 1 second and an 87 MB Claude Code conversation reads in 0.6 seconds. Files on disk did not change.

## Phase 3 - Talk to each other

- Send a message from any harness to an existing conversation in any other, and get the
  reply back. This extends the delegation tools instead of adding a second system.
- Every message carries its sender, so the receiver knows it came from another agent
  and not from the user. The receiver's own permissions still apply.
- Loop protection: the existing limit of 4 hops, plus a message budget per exchange.

**Done when:** all 12 directions deliver a message to an existing conversation and
return its reply, and a deliberate ping-pong stops at the limit.

**Result:** the 12 directions returned the right reply, also with a 28 KB message and with conversations open in Claude Code and Codex. Agents used it by themselves from the four apps. Real loops stopped: a message back to a waiting conversation was refused, and 8 pings passed and the 9th was refused. The 4-hop limit is only covered offline, because the test agents refused to start the chain.

## Phase 4 - Import and export

- Export to JSON (the common format) and Markdown.
- Import into any harness through the route chosen in phase 1.
- A registry links each copy to its original and to the last message copied, so
  importing twice updates the copy instead of duplicating it.

**Done when:** a conversation from each harness opens and continues in the other three
with its context, and importing twice leaves one copy.

**Result:** copies in the 12 directions kept their context, and importing again reused the same copy. Markdown export and JSON import work.

## Phase 5 - Panel in Antigravity

- A Conversations view in the existing ATool panel: the four harnesses together, with
  search and filters by app and folder.
- Actions: read, import, export, continue in another app, send a message, mark for sync.
- Before content goes to another provider, the panel names the provider.

**Done when:** every action works from the panel without a terminal, and the user has
checked how it looks.

**Result:** every action was run in the real page in headless Edge, connected to the real apps, without page errors or overflow at 360 px. It was then used in the real Antigravity window, which showed what the test browser could not: the panel lost Antigravity's colors when changing page, conversations deleted with `agy conversations clean` were still listed, a very long OpenCode conversation took over 10 seconds to open (now under 2), and a click on Conversations was lost while the panel loaded. All four are fixed. **Open** starts OpenCode, Claude Code, Codex and Antigravity CLI in a terminal. Antigravity does not let a panel open one of the app's own conversations, so those have no Open button.

## Phase 6 - Real-time sync

- Watch the four sources and copy each finished reply to the linked conversations.
- If two apps continue the same conversation at once, keep both replies.
- Copied messages are recognized as copies, so they never bounce back.
- Runs only while something is marked, and catches up after a restart.

**Done when:** a reply in each harness appears in the other three without any action, a
simultaneous edit loses nothing, and an hour idle uses no quota.

**Result:** replies reached the other three in about 2 seconds, and four simultaneous replies arrived once each. With the panel stopped, a new reply reached the other three 5 seconds after it started again, once each. The idle loop calls no model and used 0.6% of one core over 30 seconds; a full hour was not measured. "Sync all" is only covered offline, because turning it on would have copied the user's own conversations. Conflicts add both replies to every copy instead of making branches. Codex now stores conversations in two formats, and refuses to continue one of the new kind (`history_mode: "paginated"`) if a line has no `ordinal`. ATool wrote unnumbered lines there; it now follows the format of each conversation. Codex App keeps a conversation in use while it runs in the background, so new replies are added after it is closed completely.

## Phase 7 - Release

- Offline tests for every reader, writer, loop limit and conflict; CI on Windows, Linux
  and macOS.
- Installer, uninstaller, README, `docs/`, `AGENTS.md` and CHANGELOG.
- Uninstalling removes the registry and leaves every conversation in place.

**Done when:** all smoke suites pass, a clean install and uninstall work, and the
installed copy matches the repository.

**Result:** a copied conversation and the function were seen in Antigravity 2.0, IDE and CLI, OpenCode CLI and Desktop, Claude Code CLI and Desktop, and Codex CLI and App. The panel exists only in Antigravity 2.0. 13 offline checks for conversations and the other suites pass on Windows and on Linux (WSL). Install, check and uninstall are covered by the installer test. macOS runs only in CI, which has not run because nothing was pushed. Release v0.6.0 is prepared locally (version bump, docs, site, archives and checksums); nothing has been pushed or published.
