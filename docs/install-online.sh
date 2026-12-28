#!/usr/bin/env bash
set -euo pipefail

ARCHIVE_URL="${ATOOL_ARCHIVE_URL:-https://github.com/jx-0-rx/ATool/releases/latest/download/ATool.tar.gz}"

echo "== ATool online installer =="
echo "Archive: $ARCHIVE_URL"

if ! command -v node >/dev/null 2>&1; then
  echo "ATool requires Node.js 18 or newer. Install Node.js from https://nodejs.org/ and re-run this command." >&2
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)"
if [ "${NODE_MAJOR:-0}" -lt 18 ]; then
  echo "ATool requires Node.js 18 or newer (found $(node --version 2>/dev/null || echo unknown))." >&2
  exit 1
fi

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/atool-install.XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT

ARCHIVE="$WORK_DIR/$(basename "${ARCHIVE_URL%%\?*}")"
case "$ARCHIVE_URL" in
  http://*|https://*)
    if command -v curl >/dev/null 2>&1; then
      curl -fsSL "$ARCHIVE_URL" -o "$ARCHIVE"
    elif command -v wget >/dev/null 2>&1; then
      wget -qO "$ARCHIVE" "$ARCHIVE_URL"
    else
      echo "curl or wget is required to download ATool." >&2
      exit 1
    fi
    ;;
  *)
    if [ -f "$ARCHIVE_URL" ]; then
      cp "$ARCHIVE_URL" "$ARCHIVE"
    else
      echo "Unsupported or missing archive URL: $ARCHIVE_URL" >&2
      exit 1
    fi
    ;;
esac

EXTRACT_DIR="$WORK_DIR/extracted"
mkdir -p "$EXTRACT_DIR"
case "$ARCHIVE" in
  *.zip)
    if command -v unzip >/dev/null 2>&1; then
      unzip -q "$ARCHIVE" -d "$EXTRACT_DIR"
    else
      echo "unzip is required for .zip archives. Use ATool.tar.gz or install unzip." >&2
      exit 1
    fi
    ;;
  *)
    if command -v tar >/dev/null 2>&1; then
      tar -xzf "$ARCHIVE" -C "$EXTRACT_DIR"
    else
      echo "tar is required to extract ATool.tar.gz." >&2
      exit 1
    fi
    ;;
esac

INSTALLER="$EXTRACT_DIR/install.mjs"
if [ ! -f "$INSTALLER" ]; then
  echo "install.mjs was not found inside the archive. Expected the complete ATool release asset." >&2
  exit 1
fi

ARGS=(install)
if [ -n "${ATOOL_CONFIG_DIR:-}" ]; then
  ARGS+=(--config-dir "$ATOOL_CONFIG_DIR")
fi
if [ -n "${ATOOL_TRANSPORT:-}" ]; then
  ARGS+=(--transport "$ATOOL_TRANSPORT")
fi
if [ "${ATOOL_NATIVE_ONLY:-0}" = "1" ]; then
  ARGS+=(--native-only)
fi
if [ "${ATOOL_NO_CONNECT:-0}" = "1" ]; then
  ARGS+=(--no-connect)
fi
if [ "${ATOOL_CODEX_APP:-0}" = "1" ]; then
  ARGS+=(--with-codex-app)
fi
if [ "${ATOOL_NO_RELOAD:-0}" = "1" ]; then
  ARGS+=(--no-reload)
fi
if [ "${ATOOL_NO_CLI_LINK:-0}" = "1" ]; then
  ARGS+=(--no-cli-link)
fi

node "$INSTALLER" "${ARGS[@]}"
