#!/usr/bin/env bash
# Stop the PRIVATE headless browser for a work dir and delete its scratch copy.
# Never touches a browser it did not start: the match is on --user-data-dir.
#
# Usage: stop-browser.sh --work-dir <scratch> [--port 9222]
set -euo pipefail

WORK=""; PORT="${ADO_CDP_PORT:-9222}"
while [ $# -gt 0 ]; do
  case "$1" in
    --work-dir) WORK="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
[ -n "$WORK" ] || { echo "usage: stop-browser.sh --work-dir <scratch> [--port N]" >&2; exit 2; }

MARK="--user-data-dir=$WORK/profile"
if [ -f "$WORK/edge.pid" ]; then
  pid="$(cat "$WORK/edge.pid")"
  if [ -d "/proc/$pid" ] && tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null | grep -q -- "$MARK"; then
    echo "stopping private browser pid=$pid"
    kill -TERM "$pid" 2>/dev/null || true
    for i in $(seq 1 20); do [ -d "/proc/$pid" ] || break; sleep 0.25; done
    [ -d "/proc/$pid" ] && kill -KILL "$pid" 2>/dev/null || true
  else
    echo "pid $pid is not our private browser - skipping"
  fi
  rm -f "$WORK/edge.pid"
fi

pkill -f -- "$MARK" 2>/dev/null || true
rm -rf "$WORK"
echo "cleaned $WORK"
