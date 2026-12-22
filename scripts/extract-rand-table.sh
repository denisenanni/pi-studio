#!/usr/bin/env bash
# Copy Sonic Pi's random table (etc/buffers/rand-stream.wav) from the cached Sonic Pi DMG to
# .engine-cache/rand-stream.wav, for dev playback of code regions. Git-ignored, and never bundled:
# its licence is not settled (TODO.md, Code regions). Run scripts/fetch-engine.sh first.
# Safe to run repeatedly: skips when the copy is up to date.

set -euo pipefail

DMG_NAME="Sonic-Pi-for-Mac-arm64-v4-6-0.dmg"
DMG_SHA256="47025f6c2c0047855fc0bc4b6953064a59fb7de1bfb7b8004b94ee18550b475f"   # same pin as fetch-engine.sh
TABLE_IN_DMG="Contents/Resources/etc/buffers/rand-stream.wav"
TABLE_SHA256="e74bff97bc3a613ed6593b16aca1082ee77fc4e3cd20bf6b2d148e776e46b864"  # 882044 bytes, 16-bit mono

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CACHE="$ROOT/.engine-cache"
DMG="$CACHE/$DMG_NAME"
OUT="$CACHE/rand-stream.wav"

sha_is() { [[ -f "$1" && "$(shasum -a 256 "$1" | cut -d' ' -f1)" == "$2" ]]; }

if sha_is "$OUT" "$TABLE_SHA256"; then
  echo "[extract-rand-table] up to date (${OUT#$ROOT/})"
  exit 0
fi
if ! sha_is "$DMG" "$DMG_SHA256"; then
  echo "[extract-rand-table] $DMG_NAME is missing or not the pinned file: run npm run fetch-engine first" >&2
  exit 1
fi

MNT="$(mktemp -d)"
cleanup() { hdiutil detach -quiet "$MNT" 2>/dev/null || true; rmdir "$MNT" 2>/dev/null || true; }
trap cleanup EXIT
PAGER=true hdiutil attach -nobrowse -readonly -noautoopen -mountpoint "$MNT" "$DMG" <<< "Y" > /dev/null

APP="$(find "$MNT" -maxdepth 1 -name "*.app" -print -quit)"
[[ -n "$APP" && -f "$APP/$TABLE_IN_DMG" ]] || { echo "[extract-rand-table] $TABLE_IN_DMG not found in the DMG" >&2; exit 1; }

TMP="$OUT.tmp"
cp "$APP/$TABLE_IN_DMG" "$TMP"
if ! sha_is "$TMP" "$TABLE_SHA256"; then
  rm -f "$TMP"
  echo "[extract-rand-table] checksum mismatch for the table: refusing to use it" >&2
  exit 1
fi
mv "$TMP" "$OUT"
echo "[extract-rand-table] wrote ${OUT#$ROOT/} (git-ignored; dev use only)"
