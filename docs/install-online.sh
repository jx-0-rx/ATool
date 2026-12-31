#!/usr/bin/env bash
set -euo pipefail

ARCHIVE_URL="${ATOOL_ARCHIVE_URL:-https://github.com/jx-0-rx/ATool/releases/latest/download/ATool.tar.gz}"

# Derive the release checksum asset from the archive URL. GitHub redirects
# `releases/latest/download/*` through github.com (which names the tag) to a
# signed CDN URL; follow only the redirect chain (without -L) so the tag is not
# lost, with the GitHub API as a fallback.
derive_checksum_url() {
  local url="$1" probe="$1" tag="" loc="" owner="" repo="" api="" asset=""
  local hop
  for hop in 1 2 3 4 5 6; do
    [ -z "$probe" ] && break
    case "$probe" in http://*|https://*) ;; *) break ;; esac
    if [[ "$probe" =~ /releases/download/([^/]+)/ ]]; then
      tag="${BASH_REMATCH[1]}"
      break
    fi
    loc=""
    if command -v curl >/dev/null 2>&1; then
      loc="$(curl -fsSI -o /dev/null -w '%{redirect_url}' "$probe" 2>/dev/null || true)"
    elif command -v wget >/dev/null 2>&1; then
      loc="$(wget --server-response --spider --max-redirect=0 "$probe" 2>&1 | awk 'tolower($1)=="location:"{print $2}' | tr -d '\r' | tail -n 1 || true)"
    fi
    [ -z "$loc" ] && break
    case "$loc" in
      /*) loc="$(printf '%s' "$probe" | sed -E 's#^(https?://[^/]+).*#\1#')$loc" ;;
    esac
    probe="$loc"
  done
  if [ -z "$tag" ] && [[ "$url" =~ ^https://github\.com/([^/]+)/([^/]+)/releases/ ]]; then
    owner="${BASH_REMATCH[1]}"
    repo="${BASH_REMATCH[2]}"
    if command -v curl >/dev/null 2>&1; then
      api="$(curl -fsSL -H 'User-Agent: ATool-online-installer' -H 'Accept: application/vnd.github+json' "https://api.github.com/repos/$owner/$repo/releases/latest" 2>/dev/null || true)"
    fi
    tag="$(printf '%s' "$api" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
    if [ -n "$tag" ]; then
      asset="$(basename "${url%%\?*}")"
      probe="https://github.com/$owner/$repo/releases/download/$tag/$asset"
    fi
  fi
  [ -z "$tag" ] && return 1
  printf '%s\n' "$(printf '%s' "$probe" | sed 's#/[^/]*$##')/ATool-$tag.sha256"
}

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
IS_REMOTE=0
case "$ARCHIVE_URL" in
  http://*)
    if [ "${ATOOL_ALLOW_HTTP:-0}" != "1" ]; then
      echo "Refusing insecure HTTP archive URL. Use HTTPS, or set ATOOL_ALLOW_HTTP=1 to allow HTTP explicitly." >&2
      exit 1
    fi
    IS_REMOTE=1
    ;;
  https://*)
    IS_REMOTE=1
    ;;
esac
if [ "$IS_REMOTE" = "1" ]; then
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL -o "$ARCHIVE" "$ARCHIVE_URL"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$ARCHIVE" "$ARCHIVE_URL"
  else
    echo "curl or wget is required to download ATool." >&2
    exit 1
  fi
else
  if [ -f "$ARCHIVE_URL" ]; then
    cp "$ARCHIVE_URL" "$ARCHIVE"
    echo "Warning: installing from a local file without checksum verification." >&2
  else
    echo "Unsupported or missing archive URL: $ARCHIVE_URL" >&2
    exit 1
  fi
fi

if [ "$IS_REMOTE" = "1" ]; then
  CHECKSUM_URL="${ATOOL_CHECKSUM_URL:-}"
  if [ -z "$CHECKSUM_URL" ]; then
    CHECKSUM_URL="$(derive_checksum_url "$ARCHIVE_URL" || true)"
  fi
  ARCHIVE_NAME="$(basename "$ARCHIVE")"
  if [ -n "$CHECKSUM_URL" ]; then
    if curl -fsSL "$CHECKSUM_URL" -o "$WORK_DIR/checksums.txt" 2>/dev/null; then
      EXPECTED="$(awk -v n="$ARCHIVE_NAME" '{ name=$2; sub(/^\*/, "", name); if (name == n) { print tolower($1); exit } }' "$WORK_DIR/checksums.txt")"
      if [ -z "$EXPECTED" ]; then
        echo "Checksum file has no entry for $ARCHIVE_NAME: $CHECKSUM_URL" >&2
        exit 1
      fi
      if command -v sha256sum >/dev/null 2>&1; then
        ACTUAL="$(sha256sum "$ARCHIVE" | awk '{print tolower($1)}')"
      elif command -v shasum >/dev/null 2>&1; then
        ACTUAL="$(shasum -a 256 "$ARCHIVE" | awk '{print tolower($1)}')"
      else
        echo "sha256sum or shasum is required to verify the download. Set ATOOL_SKIP_CHECKSUM=1 to install unverified." >&2
        exit 1
      fi
      if [ "$ACTUAL" != "$EXPECTED" ]; then
        echo "SHA-256 mismatch for $ARCHIVE_NAME (expected $EXPECTED, got $ACTUAL). Refusing to install." >&2
        exit 1
      fi
      echo "Verified SHA-256 checksum for $ARCHIVE_NAME."
    elif [ "${ATOOL_SKIP_CHECKSUM:-0}" != "1" ]; then
      echo "Could not download the checksum file ($CHECKSUM_URL). Set ATOOL_SKIP_CHECKSUM=1 to install unverified." >&2
      exit 1
    else
      echo "Warning: checksum verification skipped (ATOOL_SKIP_CHECKSUM=1)." >&2
    fi
  elif [ "${ATOOL_SKIP_CHECKSUM:-0}" = "1" ]; then
    echo "Warning: checksum verification skipped (ATOOL_SKIP_CHECKSUM=1)." >&2
  else
    echo "Could not determine the checksum URL for $ARCHIVE_URL. Set ATOOL_CHECKSUM_URL to the ATool-<tag>.sha256 asset, or ATOOL_SKIP_CHECKSUM=1 to install unverified." >&2
    exit 1
  fi
fi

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
