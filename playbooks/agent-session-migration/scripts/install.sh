#!/usr/bin/env bash
# Apply one or more session bundles to a MiniMax Code v2 data directory.
#
# Usage: install.sh <v2-dir> <bundle-dir> [bundle-dir ...]
#
# Quit MiniMax Code first: the running app owns that store. The script refuses to run
# while the app is up. Re-running is safe: already-imported conversations are skipped.
set -euo pipefail

TARGET="${1:-}"
shift || true
BUNDLES=("$@")
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ -z "$TARGET" || ${#BUNDLES[@]} -eq 0 ]]; then
  echo "usage: install.sh <v2-dir> <bundle-dir> [bundle-dir ...]"
  exit 2
fi

if [[ "${1:-}" != "--force" ]]; then
  if pgrep -x minimax-code >/dev/null 2>&1 || pgrep -f '@minimax-ai/code' >/dev/null 2>&1; then
    echo "MiniMax Code appears to be running. Quit it and re-run this script (or pass --force)."
    exit 1
  fi
fi

echo "== Giving already-imported conversations their source identity =="
node "$HERE/backfill-import-keys.mjs" "$TARGET" "${BUNDLES[@]}"

for b in "${BUNDLES[@]}"; do
  echo
  echo "== Installing $(basename "$b") =="
  node "$HERE/install.mjs" "$TARGET" "$b"
done

echo
echo "== Verification =="
node "$HERE/verify.mjs" "$TARGET"
