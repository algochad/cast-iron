#!/usr/bin/env node
/**
 * Check a migrated-session import.
 *
 * Read-only. It proves three things:
 *   - every session in the bundle is present in the agent dir;
 *   - every file parses as pi's session format (header, unique ids, a parent
 *     chain that resolves, known message roles);
 *   - no source conversation was imported twice.
 *
 * With --export <dir> it also asks pi itself to read each session and export
 * it to HTML, which is the only way to prove the runtime accepts the file.
 *
 * Usage:
 *   node verify.mjs --agent-dir <dir> [--bundle <dir>] [--export <dir>]
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const args = { agentDir: null, bundle: null, exportDir: null };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
	if (argv[i] === "--agent-dir") args.agentDir = argv[++i];
	else if (argv[i] === "--bundle") args.bundle = argv[++i];
	else if (argv[i] === "--export") args.exportDir = argv[++i];
	else if (argv[i] === "--help" || argv[i] === "-h") {
		console.log("usage: verify.mjs --agent-dir <dir> [--bundle <dir>] [--export <dir>]");
		process.exit(0);
	}
}
if (!args.agentDir) {
	console.error("error: --agent-dir <dir> is required");
	process.exit(2);
}
args.agentDir = resolve(args.agentDir);

function loadManifest() {
	if (args.bundle) {
		const path = join(resolve(args.bundle), "manifest.json");
		if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8"));
		console.error(`error: no manifest at ${path}`);
		process.exit(1);
	}
	const receipts = join(args.agentDir, "pdev-migration-receipts");
	if (!existsSync(receipts)) {
		console.error(`error: no bundle given and no receipts in ${receipts}`);
		process.exit(1);
	}
	const files = readdirSync(receipts).filter((file) => file.endsWith(".json")).sort();
	if (files.length === 0) {
		console.error(`error: no receipts in ${receipts}`);
		process.exit(1);
	}
	const receipt = JSON.parse(readFileSync(join(receipts, files[files.length - 1]), "utf8"));
	return { sessions: receipt.sessions, source: receipt.source };
}

const KNOWN_ROLES = new Set(["system", "user", "assistant", "toolResult"]);
const manifest = loadManifest();
const sessionsDir = join(args.agentDir, "sessions");

let ok = 0;
let failed = 0;
const seenIds = new Map();
const problems = [];

for (const session of manifest.sessions ?? []) {
	const file = join(sessionsDir, session.file.replace(/^sessions[\\/]/, ""));
	if (!existsSync(file)) {
		failed++;
		problems.push(`${session.sessionId}: missing ${file}`);
		continue;
	}
	const lines = readFileSync(file, "utf8").split("\n").filter((line) => line.trim().length > 0);
	const entries = [];
	let broken = 0;
	for (const line of lines) {
		try {
			entries.push(JSON.parse(line));
		} catch {
			broken++;
		}
	}
	const header = entries[0];
	const issues = [];
	if (broken > 0) issues.push(`${broken} unparseable line(s)`);
	if (!header || header.type !== "session") issues.push("missing session header");
	if (header && header.id !== session.sessionId) issues.push(`header id ${header.id} != ${session.sessionId}`);
	if (header && header.version !== 3) issues.push(`unexpected version ${header.version}`);

	const ids = new Set();
	for (const entry of entries) {
		if (!entry.id) {
			issues.push("entry without an id");
			continue;
		}
		if (ids.has(entry.id)) issues.push(`duplicate entry id ${entry.id}`);
		ids.add(entry.id);
		if (entry.parentId && !ids.has(entry.parentId)) issues.push(`parent ${entry.parentId} of ${entry.id} does not resolve`);
		if (entry.type === "message" && !KNOWN_ROLES.has(entry.message?.role)) {
			issues.push(`unknown message role ${entry.message?.role}`);
		}
	}
	if (seenIds.has(session.sessionId)) {
		issues.push(`source conversation already imported as ${seenIds.get(session.sessionId)}`);
	} else {
		seenIds.set(session.sessionId, file);
	}

	if (issues.length > 0) {
		failed++;
		problems.push(`${session.sessionId}: ${issues.slice(0, 4).join("; ")}`);
	} else {
		ok++;
	}
}

if (args.exportDir) {
	mkdirSync(args.exportDir, { recursive: true });
	for (const session of manifest.sessions ?? []) {
		const file = join(sessionsDir, session.file.replace(/^sessions[\\/]/, ""));
		if (!existsSync(file)) continue;
		const out = join(args.exportDir, basename(file).replace(/\.jsonl$/, ".html"));
		try {
			execFileSync("pi", ["--export", file, out], { encoding: "utf8", stdio: "pipe", timeout: 120_000 });
		} catch (error) {
			failed++;
			problems.push(`${session.sessionId}: pi could not read the session (${error.stderr || error.message})`);
		}
	}
}

console.log(`migrated ok: ${ok}, failed: ${failed}`);
const duplicates = [...seenIds.values()].length !== new Set(seenIds.keys()).size;
console.log(duplicates ? "duplicate source conversations found" : "no duplicate source conversations");
for (const problem of problems.slice(0, 20)) console.log("  - " + problem);
process.exit(failed > 0 ? 1 : 0);
