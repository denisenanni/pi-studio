#!/usr/bin/env bash
# Fetch the audio engine PiStudio bundles: scsynth (+ its libraries and plugins), Sonic Pi's
# synthdefs and samples, from a pinned Sonic Pi release. Output: src-tauri/resources/engine/
# (git-ignored), which Tauri ships inside the app. Safe to run repeatedly: skips when up to date.

set -euo pipefail

SP_VERSION="4.6.0"
DMG_NAME="Sonic-Pi-for-Mac-arm64-v4-6-0.dmg"
DMG_URL="https://sonic-pi.net/files/releases/v${SP_VERSION}/${DMG_NAME}"
# From the official v4.6.0 release notes (github.com/sonic-pi-net/sonic-pi/releases/tag/v4.6.0).
DMG_SHA256="47025f6c2c0047855fc0bc4b6953064a59fb7de1bfb7b8004b94ee18550b475f"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/src-tauri/resources/engine"
CACHE="$ROOT/.engine-cache"
STAMP="sonic-pi ${SP_VERSION} arm64"

if [[ -f "$OUT/VERSION" && "$(cat "$OUT/VERSION")" == "$STAMP" ]]; then
  echo "[fetch-engine] up to date ($STAMP)"
  exit 0
fi
if [[ "$(uname)" != "Darwin" ]]; then
  echo "[fetch-engine] only macOS is supported for now" >&2
  exit 1
fi

sha_ok() { [[ -f "$1" && "$(shasum -a 256 "$1" | cut -d' ' -f1)" == "$DMG_SHA256" ]]; }

mkdir -p "$CACHE"
DMG="$CACHE/$DMG_NAME"
if ! sha_ok "$DMG"; then
  echo "[fetch-engine] downloading $DMG_URL"
  curl -fL --retry 3 -o "$DMG.part" "$DMG_URL"
  mv "$DMG.part" "$DMG"
  if ! sha_ok "$DMG"; then
    echo "[fetch-engine] SHA-256 mismatch for $DMG_NAME — refusing to use it" >&2
    rm -f "$DMG"
    exit 1
  fi
fi
echo "[fetch-engine] checksum OK"

MNT="$(mktemp -d)"
cleanup() { hdiutil detach -quiet "$MNT" 2>/dev/null || true; rmdir "$MNT" 2>/dev/null || true; }
trap cleanup EXIT
# The DMG carries Sonic Pi's licence agreement (open-source licences, incl. GPL notices); answer
# "Y" non-interactively (PAGER=true skips the text pager), otherwise the attach is cancelled.
echo "[fetch-engine] mounting $DMG_NAME (accepting its bundled open-source licence agreement)"
PAGER=true hdiutil attach -nobrowse -readonly -noautoopen -mountpoint "$MNT" "$DMG" <<< "Y" > /dev/null

APP="$(find "$MNT" -maxdepth 1 -name "*.app" | head -n 1)"
[[ -n "$APP" ]] || { echo "[fetch-engine] no .app inside $DMG_NAME" >&2; exit 1; }
RES="$APP/Contents/Resources"
SC="$RES/app/server/native/supercollider"

TMP="$OUT.tmp"
rm -rf "$TMP"
mkdir -p "$TMP/supercollider/Resources" "$TMP/licenses"
# ditto keeps permissions and code signatures intact.
ditto "$SC/Resources/scsynth" "$TMP/supercollider/Resources/scsynth"
ditto "$SC/Resources/plugins" "$TMP/supercollider/Resources/plugins"
ditto "$SC/Frameworks" "$TMP/supercollider/Frameworks"
ditto "$RES/etc/synthdefs/compiled" "$TMP/synthdefs"
ditto "$RES/etc/samples" "$TMP/samples"
ditto "$RES/etc/doc/LICENSE.md" "$TMP/licenses/SONIC-PI-LICENSE.md"
ditto "$SC/README.md" "$TMP/licenses/SUPERCOLLIDER-README.md"

cat > "$TMP/NOTICE.md" <<EOF
# Third-party components bundled with PiStudio

Taken unmodified from Sonic Pi ${SP_VERSION} (${DMG_NAME}).

- **scsynth** (SuperCollider audio server) and its plugins: GPL-3.0.
  Source: https://github.com/supercollider/supercollider
- **Audio libraries** in supercollider/Frameworks (libsndfile, libFLAC, libogg, libvorbis,
  libvorbisenc, libopus, libmpg123, libmp3lame): LGPL / BSD-style licences; sources at their
  upstream projects.
- **Synthdefs**: part of Sonic Pi, MIT licence (see licenses/SONIC-PI-LICENSE.md).
  Source: https://github.com/sonic-pi-net/sonic-pi
- **Samples**: Creative Commons 0 (public domain); see samples/README.md.
EOF

echo "$STAMP" > "$TMP/VERSION"
rm -rf "$OUT"
mv "$TMP" "$OUT"
echo "[fetch-engine] engine ready in ${OUT#$ROOT/} ($(du -sh "$OUT" | cut -f1))"
