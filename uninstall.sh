#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if ! command -v node >/dev/null 2>&1; then
  echo "ATool requires Node.js 18 or newer. Install Node.js from https://nodejs.org/ and try again." >&2
  exit 1
fi
exec node "$SCRIPT_DIR/install.mjs" uninstall "$@"
