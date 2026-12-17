#!/usr/bin/env bash
# Copy a signed-in browser profile into a scratch directory and launch a PRIVATE HEADLESS
# browser with a CDP endpoint.
#
# The live profile is only READ (rsync source side). No window is created, so the user's
# focus, mouse, keyboard and screen are never touched.
#
# Usage:
#   start-browser.sh --source <user-data-dir> --profile-directory <profile-dir> \
#                    --work-dir <scratch> [--port 9222] [--edge-binary <path>]
#
# Idempotent: if a private instance for this work dir is already running, it is reused.
set -euo pipefail

SRC=""; PROFILE=""; WORK=""; PORT="${ADO_CDP_PORT:-9222}"; EDGE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --source) SRC="$2"; shift 2 ;;
    --profile-directory) PROFILE="$2"; shift 2 ;;
    --work-dir) WORK="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --edge-binary) EDGE="$2"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
[ -n "$SRC" ] && [ -n "$PROFILE" ] && [ -n "$WORK" ] || {
  echo "usage: start-browser.sh --source <user-data-dir> --profile-directory <dir> --work-dir <scratch> [--port N] [--edge-binary <path>]" >&2
  exit 2
}

# The raw binary, not the desktop launcher: the launcher injects the user's own flags
# (for example --ozone-platform=wayland), which would put the private window on their session.
EDGE="${EDGE:-/opt/microsoft/msedge/msedge}"
[ -x "$EDGE" ] || EDGE="$(command -v microsoft-edge-stable || true)"
[ -x "$EDGE" ] || { echo "edge binary not found - pass --edge-binary" >&2; exit 1; }

DST="$WORK/profile"
mkdir -p "$WORK" "$DST/$PROFILE"

if curl -fsS --max-time 2 "http://127.0.0.1:$PORT/json/version" >/dev/null 2>&1; then
  echo "cdp-ready (reusing the instance already on port $PORT)"
  exit 0
fi

echo "copying profile: $SRC/$PROFILE -> $DST/$PROFILE"
rsync -a --delete \
  --exclude 'Cache/' --exclude 'Code Cache/' --exclude 'GPUCache/' --exclude 'ShaderCache/' \
  --exclude 'GrShaderCache/' --exclude 'DawnCache/' --exclude 'Media Cache/' \
  --exclude 'Service Worker/CacheStorage/' --exclude 'Service Worker/ScriptCache/' \
  --exclude 'CrashpadMetrics*' --exclude '*.tmp' --exclude 'Singleton*' \
  "$SRC/$PROFILE/" "$DST/$PROFILE/"
cp -f "$SRC/Local State" "$DST/Local State" 2>/dev/null || true
rm -f "$DST"/Singleton* "$DST/$PROFILE/Singleton"* 2>/dev/null || true

nohup "$EDGE" \
  --headless=new \
  --remote-debugging-port="$PORT" --remote-allow-origins='*' \
  --user-data-dir="$DST" --profile-directory="$PROFILE" \
  --password-store=gnome-libsecret \
  --disable-extensions \
  --no-first-run --no-default-browser-check --no-default-apps \
  --window-size=1280,900 \
  about:blank >"$WORK/edge.log" 2>&1 &
echo $! > "$WORK/edge.pid"

for i in $(seq 1 60); do
  if curl -fsS --max-time 2 "http://127.0.0.1:$PORT/json/version" >/dev/null 2>&1; then
    echo "cdp-ready port=$PORT work-dir=$WORK pid=$(cat "$WORK/edge.pid")"
    exit 0
  fi
  sleep 0.5
done
echo "cdp-failed - see $WORK/edge.log" >&2
tail -20 "$WORK/edge.log" >&2 || true
exit 1
