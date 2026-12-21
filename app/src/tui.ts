// Compatibility re-export for TUI processes that resolved `./tui` before the
// entry moved to `tui.tsx`. Keeping this file lets an already-running OpenCode
// hot-reload the TSX plugin without restarting; fresh processes resolve
// package.json `./tui` -> `./src/tui.tsx` directly.
export { default } from "./tui.tsx"
