// Minimal intrinsic element declarations for TypeScript checking of the TUI
// entrypoint. OpenCode transpiles TUI TSX with the host OpenTUI Solid runtime.
declare namespace JSX {
  interface Element {}
  interface IntrinsicElements {
    [element: string]: any
  }
}
