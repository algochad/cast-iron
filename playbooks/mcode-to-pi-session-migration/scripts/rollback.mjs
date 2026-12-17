#!/usr/bin/env node
/**
 * Remove an imported set of migrated sessions.
 *
 * It only deletes files whose session header carries the id the bundle
 * recorded, so it can never remove a session it did not create.
 *
 * Usage:
 *   node rollback.mjs --agent-dir <dir> [--bundle <dir>] [--yes]
 */

import { existsSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";

const args = { agentDir: null, bundle: null, yes: false };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
	if (argv[i] === "--agent-dir") args.agentDir = argv[++i];
	else if (argv[i] === "--bundle") args.bundle = argv[++i];
	else if (argv[i] === "--yes") args.yes = true;
	else if (argv[i] === "--help" || argv[i] === "-h") {
		console.log("usage: rollback.mjs --agent-dir <dir> [--bundle <dir>] [--yes]");
		process.exit(0);
	}
}
if (!args.agentDir) {
	console.error("error: --agent-dir <dir> is required");
	process.exit(2);
}
args.agentDir = resolve(args.agentDir);

function loadSessions() {
	if (args.bundle) {
		const path = join(resolve(args.bundle), "manifest.json");
		if (existsSync(path)) {
			return { sessions: JSON.parse(readFileSync(path, "utf8")).sessions ?? [], receiptPath: null };
		}
	}
	const receipts = join(args.agentDir, "pdev-migration-receipts");
	if (!existsSync(receipts)) return { sessions: [], receiptPath: null };
	const files = readdirSync(receipts).filter((file) => file.endsWith(".json")).sort();
	if (files.length === 0) return { sessions: [], receiptPath: null };
	const receiptPath = join(receipts, files[files.length - 1]);
	const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
	return { sessions: receipt.sessions ?? [], receiptPath };
}

const loaded = loadSessions();
const sessions = loaded.sessions;
if (sessions.length === 0) {
	console.error("error: nothing to roll back (no bundle and no receipt)");
	process.exit(1);
}

const targets = [];
for (const session of sessions) {
	const file = join(args.agentDir, "sessions", session.file.replace(/^sessions[\\/]/, ""));
	if (!existsSync(file)) continue;
	let header = null;
	try {
		header = JSON.parse(readFileSync(file, "utf8").split("\n")[0] ?? "null");
	} catch {
		header = null;
	}
	if (!header || header.id !== session.sessionId) {
		console.log(`skip ${file}: header id does not match the imported session`);
		continue;
	}
	targets.push({ file, id: session.sessionId });
}

if (!args.yes) {
	console.log(`would remove ${targets.length} session file(s):`);
	for (const target of targets) console.log(`  ${target.file}`);
	console.log("re-run with --yes to remove them");
	process.exit(0);
}

let removed = 0;
for (const target of targets) {
	unlinkSync(target.file);
	removed++;
}
console.log(`removed ${removed} session file(s)`);

// The receipt describes an import that no longer exists: drop it too, so a
// later verification does not report the rolled back sessions as missing.
if (loaded.receiptPath && removed === sessions.length && existsSync(loaded.receiptPath)) {
	unlinkSync(loaded.receiptPath);
	console.log(`removed receipt ${loaded.receiptPath}`);
}
