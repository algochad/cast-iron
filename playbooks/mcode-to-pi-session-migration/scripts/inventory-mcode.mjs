#!/usr/bin/env node
/**
 * Inventory the MiniMax Code conversations that can be migrated to pi.
 *
 * Read-only. It answers three questions before anything is written:
 *   - which conversations exist, with their title and workspace?
 *   - which of them have a transcript on disk?
 *   - which would be skipped, and why?
 *
 * Usage: node inventory-mcode.mjs [--mcode-dir <dir>] [--limit <n>]
 */

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const args = { mcodeDir: join(homedir(), ".minimax"), limit: null };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
	if (argv[i] === "--mcode-dir") args.mcodeDir = argv[++i];
	else if (argv[i] === "--limit") args.limit = Number.parseInt(argv[++i], 10);
}
args.mcodeDir = resolve(args.mcodeDir);

const db = join(args.mcodeDir, "v2", "sqlite", "runtime-state.sqlite");
if (!existsSync(db)) {
	console.error(`error: no MiniMax Code runtime store at ${db}`);
	process.exit(1);
}

const query =
	"select session_id, title, workspace_dir, created_at_ms, updated_at_ms, session_kind"
	+ " from local_runtime_sessions order by updated_at_ms desc;";
const conversations = JSON.parse(
	execFileSync("sqlite3", ["-json", db, query], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim() || "[]",
);

function findSessionDirs(root) {
	const dirs = new Map();
	if (!existsSync(root)) return dirs;
	const stack = [root];
	while (stack.length > 0) {
		const current = stack.pop();
		let entries = [];
		try {
			entries = readdirSync(current, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const entry of entries) {
			if (!entry.isDirectory()) continue;
			const full = join(current, entry.name);
			const manifestPath = join(full, "manifest.json");
			if (existsSync(manifestPath)) {
				try {
					const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
					if (typeof manifest.sessionId === "string") dirs.set(manifest.sessionId, full);
				} catch {
					// ignore a broken manifest; it is reported as "unreadable"
				}
				continue;
			}
			stack.push(full);
		}
	}
	return dirs;
}

const dirs = findSessionDirs(join(args.mcodeDir, "v2", "sessions"));

let ready = 0;
let skipped = 0;
const rows = [];
for (const conversation of conversations) {
	if (args.limit !== null && rows.length >= args.limit) break;
	const id = conversation.session_id;
	const dir = dirs.get(id);
	let messages = 0;
	if (dir) {
		const file = join(dir, "messages.jsonl");
		if (existsSync(file)) {
			try {
				messages = readFileSync(file, "utf8").split("\n").filter((line) => line.trim().length > 0).length;
			} catch {
				messages = -1;
			}
		}
	}
	let reason = "";
	if (!dir) reason = "no transcript directory";
	else if (messages === 0) reason = "no messages";
	else if (!conversation.workspace_dir) reason = "no workspace directory";
	if (reason) skipped++;
	else ready++;
	rows.push({
		id,
		title: conversation.title ?? "",
		workspace: conversation.workspace_dir ?? "",
		messages,
		kind: conversation.session_kind ?? "",
		updated: new Date(conversation.updated_at_ms ?? 0).toISOString(),
		reason,
	});
}

console.log(`source: ${args.mcodeDir}`);
console.log(`conversations: ${conversations.length}  migratable: ${ready}  skipped: ${skipped}\n`);
for (const row of rows) {
	console.log(
		`${row.reason ? "skip" : "ok  "} ${row.id}  ${String(row.messages).padStart(4)} msgs  ${row.workspace.padEnd(34)} ${row.title}`
			+ (row.reason ? `  (${row.reason})` : ""),
	);
}
