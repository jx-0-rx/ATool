# ATool v0.5.0 — Isolated Temporary Test Report

- **Date:** 2026-12-20
- **Version under test:** v0.5.0 (package version `0.5.0`)
- **Result:** **13 / 13 checks passed; 0 failed**
- **Cleanup:** temporary environment and test harness removed

## Environment

- Real **OpenCode 2.6.6** server (`opencode serve`) launched on a random localhost port with a temporary `HOME`, `USERPROFILE`, XDG data/config/cache/state directories, and isolated SQLite DB.
- Real `@opencode/client` used for `experimental.session.import`, `experimental.session.export` and `session.remove` against that isolated server.
- Synthetic Antigravity stores created only inside the temporary home:
  - `~/.gemini/antigravity-cli` (CLI store fixtures)
  - `~/.gemini/antigravity` (App/IDE shared store fixtures)
- No desktop popup was physically shown: the desktop notification callback was captured through a stub, and `ATOOL_DISABLE_DESKTOP_NOTIFY=1` was set for the harness.
- No real Antigravity app/CLI sessions or user OpenCode data were used.
- Isolation was asserted by comparing the real user OpenCode DB and real ATool sync-state file before and after: both unchanged.
- Temporary test script and temporary directories were removed afterwards.

## Checks executed

| # | Check | Result |
|---:|---|---|
| 1 | Start isolated OpenCode 2.6.6 server and isolated SQLite DB | PASS |
| 2 | List/search Antigravity stores, merge CLI + App/IDE, skip stale summary row without DB | PASS |
| 3 | Decode protobuf steps → OpenCode payload: user, reasoning, text, duplicate text suppression, 2 tool calls, 2 tool results, attachment fallback, skip hook step | PASS |
| 4 | Real OpenCode client import → export roundtrip preserves tools; duplicate import conflicts; delete removes session | PASS |
| 5 | Watcher auto-imports settled new CLI conversation via real client; skips baseline, ACP-mapped, child and unselected App/IDE conversations | PASS |
| 6 | Selector scope: App/IDE-only watcher imports App/IDE fixtures and no CLI sessions | PASS |
| 7 | Concurrency warnings: OpenCode toast when Antigravity is active; desktop callback when OpenCode is active; repeated ticks deduped; new busy transition notifies again | PASS |
| 8 | Linked mirror refresh: real import of new snapshot, delete of superseded session, link updated, new transcript contains added message | PASS |
| 9 | Mirror refresh deferral while OpenCode session is open; refresh applies after closing | PASS |
| 10 | Divergence pause: local OpenCode changes pause automatic sync with reason; original OpenCode session untouched | PASS |
| 11 | TUI `/agy-import` command flow with real isolated client: picker, confirmation counts, real import, tool/result + final text preserved, link registered, navigation triggered | PASS |
| 12 | TUI `/agy-sync` selector: off/cli/app/all/status, dialog selection, invalid option warning, state file writes, watcher start/stop | PASS |
| 13 | Real user OpenCode DB and real ATool sync-state file unchanged | PASS |

## Observed outputs

- `SUMMARY total=13 pass=13 fail=0 cleanup=true`
- Auto-imported fixture session: `ses_01a2952e1a3cAh7v2lJv9xC6Ym` (4 messages, 2 tools/results).
- Mirror refresh replaced `ses_01a2950f91d45edDdkXDa7A56Z` with `ses_01a2950f91d4iDDmVrJO1Md41i` (5 messages; old session deleted).
- TUI `/agy-import` imported `ses_01a29515b03csI7W3BHjyvjQq5` with 1 tool call/result and final text preserved.
- Isolated OpenCode server used a password-protected localhost API (`Basic opencode:<generated-password>`); temporary server, data and logs were removed.

## Not covered by this isolated run

- Physical Antigravity CLI / 2.0 / IDE applications were not driven; Antigravity data was represented by synthetic fixture DBs in the temporary home.
- An actual desktop notification bubble was not displayed; the notification dispatch boundary was tested through the injected callback.
- OpenCode → Antigravity native writes remain unimplemented and were not tested.
