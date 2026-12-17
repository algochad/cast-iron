#!/usr/bin/env node
/**
 * Convert MiniMax Code conversations into pi session files.
 *
 * Source: <mcode-dir>/v2/sessions/YYYY/MM/DD/<session>/{manifest.json,messages.jsonl}
 *         <mcode-dir>/v2/sqlite/runtime-state.sqlite  (titles + workspaces)
 * Target: <out>/sessions/<cwd-slug>/<timestamp>_<session-id>.jsonl  (pi's own layout)
 *
 * The conversion is deterministic: the same source always yields the same file
 * names and entry ids, so re-running it replaces a session instead of
 * duplicating it.
 *
 * Usage:
 *   node convert-mcode-to-pi.mjs --out <bundle-dir> [--mcode-dir <dir>] [--only <id>]
 *                                 [--limit <n>] [--model <provider/model>]
 *                                 [--dry-run] [--quiet]
 */

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const SESSION_VERSION = 3;

/** pi's API ids (pi-ai KnownApi). An unknown api would not replay. */
const KNOWN_APIS = new Set([
	"openai-completions",
	"openai-responses",
	"openai-codex-responses",
	"anthropic-messages",
	"google-generative-ai",
	"google-vertex",
	"mistral",
]);

/** pi's stop reasons (pi-ai StopReason). MiniMax Code's "endTurn" is not one of them. */
const STOP_REASONS = new Set(["pending", "stop", "length", "toolUse", "error", "aborted", "deferred"]);
const STOP_REASON_ALIASES = { endTurn: "stop", tool_use: "toolUse", maxTokens: "length" };

/** pi's session-directory slug for a working directory. */
function cwdSlug(cwd) {
	return `--${String(cwd).replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
}

/** pi's session-file timestamp: the ISO string with ":" and "." replaced by "-". */
function fileTimestamp(iso) {
	return iso.replace(/[:.]/g, "-");
}

function toIso(value, fallback) {
	if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
	if (typeof value === "string" && value.length > 0) {
		const parsed = Date.parse(value);
		if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
	}
	return fallback;
}

function toMillis(value, fallback) {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string") {
		const parsed = Date.parse(value);
		if (!Number.isNaN(parsed)) return parsed;
	}
	return fallback;
}

function num(value) {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function parseArgs(argv) {
	const args = {
		out: null,
		mcodeDir: join(homedir(), ".minimax"),
		only: [],
		limit: null,
		model: null,
		dryRun: false,
		quiet: false,
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--out") args.out = argv[++i];
		else if (arg === "--mcode-dir") args.mcodeDir = argv[++i];
		else if (arg === "--only") args.only.push(argv[++i]);
		else if (arg === "--limit") args.limit = Number.parseInt(argv[++i], 10);
		else if (arg === "--model") args.model = argv[++i];
		else if (arg === "--dry-run") args.dryRun = true;
		else if (arg === "--quiet") args.quiet = true;
		else if (arg === "--help" || arg === "-h") {
			console.log(
				"usage: convert-mcode-to-pi.mjs --out <bundle-dir> [--mcode-dir <dir>] [--only <id>]\n"
				+ "                                          [--limit <n>] [--model <provider/model>] [--dry-run]",
			);
			process.exit(0);
		}
	}
	if (!args.out) {
		console.error("error: --out <bundle-dir> is required");
		process.exit(2);
	}
	args.out = resolve(args.out);
	args.mcodeDir = resolve(args.mcodeDir);
	if (args.model) {
		const slash = args.model.indexOf("/");
		if (slash <= 0 || slash === args.model.length - 1) {
			console.error("error: --model must look like <provider>/<model-id>");
			process.exit(2);
		}
		args.model = { provider: args.model.slice(0, slash), modelId: args.model.slice(slash + 1) };
	}
	return args;
}

/** Read the conversation list from MiniMax Code's runtime store (read-only). */
function readConversations(mcodeDir) {
	const db = join(mcodeDir, "v2", "sqlite", "runtime-state.sqlite");
	if (!existsSync(db)) {
		console.error(`error: no runtime store at ${db}`);
		process.exit(1);
	}
	const query =
		"select session_id, title, workspace_dir, created_at_ms, updated_at_ms, session_kind"
		+ " from local_runtime_sessions order by updated_at_ms desc;";
	let raw = "";
	try {
		raw = execFileSync("sqlite3", ["-json", db, query], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
	} catch (error) {
		console.error("error: could not read the MiniMax Code runtime store:", error.stderr || error.message);
		process.exit(1);
	}
	const trimmed = raw.trim();
	if (!trimmed) return [];
	return JSON.parse(trimmed);
}

/** Find every session directory with a manifest, keyed by the session id inside it. */
function readSessionDirs(mcodeDir) {
	const root = join(mcodeDir, "v2", "sessions");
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
					const id = manifest.sessionId;
					if (typeof id === "string" && id.length > 0) {
						dirs.set(id, { dir: full, manifest });
						continue;
					}
				} catch {
					// a broken manifest is reported by the inventory, not fatal here
				}
			}
			stack.push(full);
		}
	}
	return dirs;
}

/** Read a conversation's messages, tolerating a half-written last line. */
function readMessages(sessionDir) {
	const file = join(sessionDir, "messages.jsonl");
	if (!existsSync(file)) return { messages: [], truncated: false };
	const lines = readFileSync(file, "utf8").split("\n");
	const messages = [];
	let truncated = false;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i].trim();
		if (!line) continue;
		try {
			const parsed = JSON.parse(line);
			if (parsed && parsed.message) messages.push(parsed);
		} catch {
			// A live session's last line can be half-written: ignore it, keep the rest.
			if (i === lines.length - 1 || lines.slice(i + 1).every((rest) => rest.trim() === "")) truncated = true;
		}
	}
	return { messages, truncated };
}

/**
 * pi's Usage shape.
 *
 * pi reads usage.input/output/cacheRead/cacheWrite and usage.cost.total
 * without a null guard, so an assistant message without usage crashes the
 * session footer. MiniMax Code messages from its older openai-responses era
 * carry no usage at all, so a zero usage is written instead.
 */
function normalizeUsage(usage) {
	const source = usage && typeof usage === "object" ? usage : {};
	const cost = source.cost && typeof source.cost === "object" ? source.cost : {};
	const input = num(source.input);
	const output = num(source.output);
	const cacheRead = num(source.cacheRead);
	const cacheWrite = num(source.cacheWrite);
	const totalTokens = num(source.totalTokens) || input + output + cacheRead + cacheWrite;
	return {
		input,
		output,
		cacheRead,
		cacheWrite,
		totalTokens,
		...(typeof source.reasoning === "number" ? { reasoning: source.reasoning } : {}),
		cost: {
			input: num(cost.input),
			output: num(cost.output),
			cacheRead: num(cost.cacheRead),
			cacheWrite: num(cost.cacheWrite),
			total: num(cost.total),
		},
	};
}

/** pi's stop reasons; MiniMax Code's "endTurn" means the model finished its turn. */
function normalizeStopReason(value) {
	if (typeof value !== "string" || value.length === 0) return "stop";
	const mapped = STOP_REASON_ALIASES[value] ?? value;
	return STOP_REASONS.has(mapped) ? mapped : "stop";
}

/**
 * Map one MiniMax Code message onto pi's on-disk entries.
 *
 * pi's session file is a tree: every entry carries the id of the entry it
 * follows. The conversation is imported as a straight line, because that is
 * what the source is.
 */
function buildEntries(messages, { sessionId, cwd, createdAt, title, model }) {
	const entries = [];
	const usedIds = new Set();
	const idFor = (key) => {
		let id = createHash("sha256").update(key).digest("hex").slice(0, 8);
		let salt = 0;
		while (usedIds.has(id)) {
			id = createHash("sha256").update(key + ":" + salt++).digest("hex").slice(0, 8);
		}
		usedIds.add(id);
		return id;
	};

	const header = {
		type: "session",
		version: SESSION_VERSION,
		id: sessionId,
		timestamp: createdAt,
		cwd,
	};
	entries.push(header);

	let parentId = null;
	const push = (entry) => {
		entry.parentId = parentId;
		entries.push(entry);
		parentId = entry.id;
		return entry;
	};

	const stats = { messages: 0, custom: 0, compaction: 0, noUsage: 0, noModel: 0, skipped: [] };

	// The MiniMax Code title becomes pi's session name. Without this entry pi
	// falls back to the first user message as the session label.
	if (title) {
		push({
			type: "session_info",
			id: idFor(`${sessionId}:session_info`),
			timestamp: createdAt,
			name: title,
		});
	}

	for (const raw of messages) {
		const message = raw.message ?? {};
		const role = message.role;
		const timestamp = toIso(message.timestamp, createdAt);
		const millis = toMillis(message.timestamp, Date.parse(createdAt));
		const id = idFor(`${sessionId}:${raw.message_id ?? entries.length}`);

		if (role === "user") {
			push({
				type: "message",
				id,
				timestamp,
				message: { role: "user", content: message.content ?? "", timestamp: millis },
			});
			stats.messages++;
			continue;
		}
		if (role === "assistant") {
			const api = KNOWN_APIS.has(message.api) ? message.api : "openai-completions";
			const provider = typeof message.provider === "string" && message.provider.length > 0
				? message.provider
				: "unknown";
			const model = typeof message.model === "string" && message.model.length > 0 ? message.model : "unknown";
			if (!message.usage) stats.noUsage++;
			if (model === "unknown") stats.noModel++;
			push({
				type: "message",
				id,
				timestamp,
				message: {
					role: "assistant",
					content: message.content ?? [],
					api,
					provider,
					model,
					...(message.responseId ? { responseId: message.responseId } : {}),
					usage: normalizeUsage(message.usage),
					stopReason: normalizeStopReason(message.stopReason),
					timestamp: millis,
				},
			});
			stats.messages++;
			continue;
		}
		if (role === "toolResult") {
			push({
				type: "message",
				id,
				timestamp,
				message: {
					role: "toolResult",
					toolCallId: message.toolCallId,
					toolName: message.toolName,
					content: message.content ?? [],
					details: message.details,
					isError: Boolean(message.isError),
					timestamp: millis,
				},
			});
			stats.messages++;
			continue;
		}
		if (role === "custom") {
			// MiniMax Code's own reminders and notices (task settlement, todo
			// nudges, identity reminders). They were hidden in MiniMax Code and
			// they must stay out of the model's context here, so they become
			// plain custom entries - pi's "does not participate in LLM context"
			// entry type - rather than custom_message entries.
			push({
				type: "custom",
				id,
				timestamp,
				customType: message.customType ?? "custom",
				data: {
					content: message.content ?? "",
					display: message.display === true,
					...(message.details ? { details: message.details } : {}),
				},
			});
			stats.custom++;
			continue;
		}
		if (role === "compactionSummary") {
			push({
				type: "compaction",
				id,
				timestamp,
				summary: message.summary ?? "",
				firstKeptEntryId: id,
				tokensBefore: num(message.tokensBefore),
				...(message.details ? { details: message.details } : {}),
				...(message.usage ? { usage: normalizeUsage(message.usage) } : {}),
				fromHook: false,
			});
			stats.compaction++;
			continue;
		}
		stats.skipped.push(role ?? "(no role)");
	}

	// A compaction keeps the entries that follow it: point it at the next one.
	for (const entry of entries) {
		if (entry.type !== "compaction") continue;
		const index = entries.indexOf(entry);
		const next = entries[index + 1];
		entry.firstKeptEntryId = next ? next.id : entry.id;
	}

	// An explicit model wins over the model recorded in the transcript: pi
	// restores the session model from the last model_change entry, and the
	// source models (MiniMax Code's provider ids) are usually not in pi's
	// catalog, which makes pi print a fallback notice on every open.
	if (model) {
		const last = entries[entries.length - 1];
		push({
			type: "model_change",
			id: idFor(`${sessionId}:model_change`),
			timestamp: last.timestamp ?? createdAt,
			provider: model.provider,
			modelId: model.modelId,
		});
	}

	return { entries, stats };
}

function main() {
	const args = parseArgs(process.argv.slice(2));
	const conversations = readConversations(args.mcodeDir);
	const dirs = readSessionDirs(args.mcodeDir);

	const report = [];
	const skipped = [];
	let converted = 0;

	for (const conversation of conversations) {
		const id = conversation.session_id;
		if (args.only.length > 0 && !args.only.includes(id)) continue;
		if (args.limit !== null && report.length >= args.limit) break;

		const found = dirs.get(id);
		if (!found) {
			skipped.push({ id, reason: "no transcript directory" });
			continue;
		}
		const cwd = conversation.workspace_dir;
		if (!cwd) {
			skipped.push({ id, reason: "no workspace directory in the runtime store" });
			continue;
		}
		const { messages, truncated } = readMessages(found.dir);
		if (messages.length === 0) {
			skipped.push({ id, reason: "no messages" });
			continue;
		}

		const createdAt = toIso(conversation.created_at_ms, toIso(found.manifest.createdAtMs, new Date().toISOString()));
		const title = typeof conversation.title === "string" ? conversation.title.trim() : "";
		const { entries, stats } = buildEntries(messages, {
			sessionId: id,
			cwd,
			createdAt,
			title,
			model: args.model,
		});

		const fileName = `${fileTimestamp(createdAt)}_${id}.jsonl`;
		const relative = join("sessions", cwdSlug(cwd), fileName);

		if (!args.dryRun) {
			const target = join(args.out, relative);
			mkdirSync(join(target, ".."), { recursive: true });
			writeFileSync(target, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n", "utf8");
		}
		converted++;
		report.push({
			sessionId: id,
			title,
			cwd,
			createdAt,
			file: relative,
			sourceDir: found.dir,
			messages: stats.messages,
			custom: stats.custom,
			compactions: stats.compaction,
			assistantWithoutUsage: stats.noUsage,
			assistantWithoutModel: stats.noModel,
			skippedRoles: stats.skipped,
			truncated,
		});
		if (!args.quiet) {
			console.log(
				`${id}  ${String(stats.messages).padStart(4)} msgs  ${title || "(no title)"}  -> ${relative}`,
			);
		}
	}

	const manifest = {
		schemaVersion: 1,
		kind: "mcode-to-pi-session-bundle",
		createdAt: new Date().toISOString(),
		source: { mcodeDir: args.mcodeDir },
		model: args.model ? `${args.model.provider}/${args.model.modelId}` : null,
		sessions: report,
		skipped,
	};
	if (!args.dryRun) {
		mkdirSync(args.out, { recursive: true });
		writeFileSync(join(args.out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
	}

	console.log(
		`converted: ${converted}, skipped: ${skipped.length}`
		+ (skipped.length > 0 ? ` (${skipped.map((entry) => `${entry.id}: ${entry.reason}`).join("; ")})` : ""),
	);
	if (args.dryRun) console.log("dry run: nothing written");
	else console.log(`bundle: ${args.out}`);
}

main();
