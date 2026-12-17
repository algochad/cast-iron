#!/usr/bin/env bash
# One-shot driver: convert every available source, validate against a scratch store,
# and print the command the USER runs to apply it.
#
# Usage: migrate.sh --out <work-dir> [--scratch <dir>] [--no-scratch]
#
# This script never touches a MiniMax Code data directory. It only builds a bundle and
# proves it on a throwaway copy.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT=""; SCRATCH=""; DO_SCRATCH=1

while [[ $# -gt 0 ]]; do
  case "$1" in
    --out) OUT="${2:-}"; shift 2;;
    --scratch) SCRATCH="${2:-}"; shift 2;;
    --no-scratch) DO_SCRATCH=0; shift;;
    -h|--help) sed -n '2,10p' "$0"; exit 0;;
    *) echo "unknown argument: $1"; exit 2;;
  esac
done

[[ -n "$OUT" ]] || { echo "usage: migrate.sh --out <work-dir> [--scratch <dir>] [--no-scratch]"; exit 2; }
mkdir -p "$OUT"

CODEX_HOME="${CODEX_HOME:-$HOME/.codex}"
OMP_HOME="${OMP_HOME:-$HOME/.omp}"
BUNDLES=()

if [[ -d "$CODEX_HOME" ]]; then
  echo "== Converting Codex conversations from $CODEX_HOME =="
  node "$HERE/convert-codex-to-mcode.mjs" --out "$OUT/bundle" --codex-home "$CODEX_HOME"
  BUNDLES+=("$OUT/bundle")
else
  echo "no Codex home at $CODEX_HOME - skipping"
fi

if [[ -d "$OMP_HOME" ]]; then
  echo
  echo "== Converting oh-my-pi conversations from $OMP_HOME =="
  node "$HERE/convert-omp-to-mcode.mjs" --out "$OUT/bundle-omp" --omp-home "$OMP_HOME"
  BUNDLES+=("$OUT/bundle-omp")
else
  echo "no oh-my-pi home at $OMP_HOME - skipping"
fi

if [[ ${#BUNDLES[@]} -eq 0 ]]; then echo "no sources found"; exit 1; fi

if [[ $DO_SCRATCH -eq 1 ]]; then
  SCRATCH="${SCRATCH:-$OUT/scratch}"
  echo
  echo "== Validating against a scratch store =="
  node "$HERE/make-scratch-store.mjs" "$SCRATCH"
  for b in "${BUNDLES[@]}"; do node "$HERE/install.mjs" "$SCRATCH/v2" "$b" | tail -2; done
  node "$HERE/verify.mjs" "$SCRATCH/v2" | tail -4
fi

echo
echo "=============================================================================="
echo " Bundles are ready. To apply them to your real MiniMax Code profile:"
echo
echo "   1. quit MiniMax Code completely"
echo "   2. run (replace <v2-dir> with the 'v2' directory inside your MiniMax Code"
echo "      data directory, e.g. ~/.minimax/v2):"
echo
echo "        bash $HERE/install.sh <v2-dir> ${BUNDLES[@]/#/}"
echo
echo "=============================================================================="
