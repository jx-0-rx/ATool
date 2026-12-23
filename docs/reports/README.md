# ATool reports

## Field reports

- [direct-vs-acp-field-report.md](direct-vs-acp-field-report.md) - single-run field comparison of Direct vs ACP quota efficiency on a large web-research task with Gemini 4 Neon (XHigh), expanded community ban-report census (all-time forum sample, era split and cross-platform findings), operational reality vs expectations, December 2026 ToS/telemetry summary, and a code-risk audit of ATool Direct and ACP modes.

## v0.5.0 reports

Sanitized development reports included with the v0.5.0 release (local user paths replaced with `%USERPROFILE%`, machine PIDs redacted):

- [v0.5.0-log.md](v0.5.0-log.md) - complete release and development log (import/sync, UI, sidebar, remote commands, reasoning variants, Gemini tool calling).
- [tui-runtime-test-report.md](tui-runtime-test-report.md) - OpenTUI host-runtime harness passes, including model panel, sidebar ring/visibility/format and remote command checks.
- [isolated-test-report.md](isolated-test-report.md) - isolated OpenCode 2.6.6 import/sync end-to-end checks.

Final verification for v0.5.0: `tsc --noEmit` passed, full unit suite 171 tests / 158 passed / 13 skipped / 0 failed, installer smoke `SMOKE OK win32`, and all 28 plugin source files + 3 provider files match across the dev workspace, `ATool/app` and the installed copy.
