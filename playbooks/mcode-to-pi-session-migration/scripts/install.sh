#!/usr/bin/env bash
# Apply a migrated-session bundle to a pi agent directory.
#
# Usage:
#   install.sh --agent-dir <pi-agent-dir> <bundle-dir> [--dry-run]
#
# Copies every converted session into <agent-dir>/sessions/ and writes a
# receipt next to the agent dir so the import can be rolled back later.
# Running it twice replaces the same files: the file names are derived from
# the source session id, so an import is idempotent by construction.

set -euo pipefail

AGENT_DIR=""
BUNDLE=""
DRY_RUN=""

while [ $# -gt 0 ]; do
	case "$1" in
		--agent-dir) AGENT_DIR="$2"; shift 2 ;;
		--bundle) BUNDLE="$2"; shift 2 ;;
		--dry-run) DRY_RUN="1"; shift ;;
		-h|--help)
			echo "usage: install.sh --agent-dir <pi-agent-dir> <bundle-dir> [--dry-run]"
			exit 0 ;;
		*)
			if [ -z "$BUNDLE" ]; then BUNDLE="$1"; shift
			else echo "error: unexpected argument \"$1\"" >&2; exit 2; fi ;;
	esac
done

if [ -z "$AGENT_DIR" ] || [ -z "$BUNDLE" ]; then
	echo "usage: install.sh --agent-dir <pi-agent-dir> <bundle-dir> [--dry-run]" >&2
	exit 2
fi

if [ ! -f "$BUNDLE/manifest.json" ]; then
	echo "error: $BUNDLE/manifest.json is missing — that is not a bundle" >&2
	exit 1
fi

# Apply with pi closed: pi caches the session list when it starts.
#
# pi ships either as a compiled binary (process name "pi") or as a node script
# under an "installs/pi/" path. Both are matched, and only those: the command
# line of a shell that merely mentions pi must not trigger the guard.
pi_is_running() {
	if pgrep -x pi >/dev/null 2>&1; then
		return 0
	fi
	local pid cmd
	for pid in $(pgrep -f 'installs/pi/' 2>/dev/null || true); do
		[ "$pid" = "$$" ] && continue
		[ "$pid" = "$PPID" ] && continue
		cmd=$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null || true)
		case "$cmd" in
			node\ *installs/pi/*|*installs/pi/*/pi\ *) return 0 ;;
		esac
	done
	return 1
}

if pi_is_running; then
	echo "error: pi is running. Quit pi (and every session) before applying the import." >&2
	exit 1
fi

SESSIONS_DIR="$AGENT_DIR/sessions"
RECEIPT_DIR="$AGENT_DIR/pdev-migration-receipts"
BUNDLE_ID=$(basename "$(cd "$BUNDLE" && pwd)")
RECEIPT="$RECEIPT_DIR/$BUNDLE_ID.json"

count=0
while IFS= read -r -d '' file; do
	rel="${file#"$BUNDLE/"}"
	target="$SESSIONS_DIR/${rel#"sessions/"}"
	if [ -n "$DRY_RUN" ]; then
		echo "would write $target"
	else
		mkdir -p "$(dirname "$target")"
		cp "$file" "$target"
	fi
	count=$((count + 1))
done < <(find "$BUNDLE/sessions" -name '*.jsonl' -print0 2>/dev/null)

if [ -z "$DRY_RUN" ]; then
	mkdir -p "$RECEIPT_DIR"
	node -e '
const fs=require("fs");
const [manifestPath, receiptPath, agentDir, bundleDir]=process.argv.slice(1);
const manifest=JSON.parse(fs.readFileSync(manifestPath,"utf8"));
fs.writeFileSync(receiptPath, JSON.stringify({
  schemaVersion:1,
  kind:"mcode-to-pi-session-receipt",
  installedAt:new Date().toISOString(),
  agentDir,
  bundleDir,
  source:manifest.source,
  sessions:manifest.sessions.map(s=>({sessionId:s.sessionId,file:s.file,title:s.title,cwd:s.cwd,messages:s.messages})),
},null,2)+String.fromCharCode(10));
' "$BUNDLE/manifest.json" "$RECEIPT" "$AGENT_DIR" "$(cd "$BUNDLE" && pwd)"
fi

echo "installed $count session file(s) into $SESSIONS_DIR"
[ -n "$DRY_RUN" ] || echo "receipt: $RECEIPT"
