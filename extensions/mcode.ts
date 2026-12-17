/**
 * mcode runtime features, native to pi 1.8.
 *
 * Ported from MiniMax Code (mcode):
 *   - session-local `session_store` / `session_load` tools (PTC store/load),
 *     persisted as custom session entries so they survive reload/resume,
 *   - runaway guard: detects repeated actions, repeated error families and
 *     ABAB action cycles inside a run and steers the model with a reminder,
 *   - `/goal <tokens> <objective>`: bounded autonomous objective with a token
 *     budget, progress steering and automatic stop when the budget is spent,
 *   - `/btw <question>`: side question answered against the current context
 *     without adding a message to the main conversation,
 *   - `/review`: review local git changes,
 *   - `/mcode`: runtime status (guard signals, goal, store size, MiniMax key
 *     pool and last retry-after).
 */

import { spawnSync } from "node:child_process";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { loadConfig } from "./lib/config";
import { RunawayGuard, type RunawaySignal } from "./lib/runaway-guard";
import { minimaxRuntimeStatus } from "./minimax";

interface GoalState {
	objective: string;
	budget: number;
	used: number;
	warned: boolean;
	startedAt: number;
}

const STORE_ENTRY = "mcode-store";
const goalKey = "mcode-goal";
const guardKey = "mcode-runaway-guard";

const store = new Map<string, unknown>();
let goal: GoalState | undefined;

function guardThreshold(): number {
	const value = loadConfig().mcode?.guardAfterOccurrences;
	if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, Math.floor(value));
	return 3;
}

let guard = new RunawayGuard(guardThreshold());

function injectReminder(pi: ExtensionAPI, ctx: ExtensionContext, signal: RunawaySignal): void {
	try {
		pi.sendMessage(
			{
				customType: guardKey,
				content: signal.content,
				display: true,
				details: { kind: signal.kind, ...signal.details },
			},
			{ deliverAs: "steer" },
		);
	} catch {
		/* Steering can fail when no run is active; the observation is still recorded. */
	}
}

function observeAction(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	toolCallId: string,
	toolName: string,
	args: unknown,
): void {
	for (const signal of guard.observeAction(toolCallId, toolName, args)) {
		injectReminder(pi, ctx, signal);
	}
}

function observeResult(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	toolCallId: string,
	toolName: string,
	result: unknown,
	isError: boolean,
): void {
	for (const signal of guard.observeResult(toolCallId, toolName, result, isError)) {
		injectReminder(pi, ctx, signal);
	}
}

function parseTokenBudget(raw: string): number | undefined {
	const match = /^(\d+(?:\.\d+)?)([km])?$/i.exec(raw.trim());
	if (!match) return undefined;
	const base = Number(match[1]);
	if (!Number.isFinite(base) || base <= 0) return undefined;
	const suffix = (match[2] ?? "").toLowerCase();
	const multiplier = suffix === "m" ? 1_000_000 : suffix === "k" ? 1_000 : 1;
	return Math.floor(base * multiplier);
}

function formatTokens(n: number): string {
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
	if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
	return String(n);
}

function goalSummary(): string {
	if (!goal) return "no active goal";
	return `${goal.objective} — ${formatTokens(goal.used)}/${formatTokens(goal.budget)} tokens used`;
}

function transcriptExcerpt(ctx: ExtensionContext): string {
	const entries = ctx.sessionManager.getBranch();
	const lines: string[] = [];
	for (const entry of entries) {
		if (entry.type !== "message") continue;
		const message = entry.message as { role?: string; content?: unknown };
		if (!message || (message.role !== "user" && message.role !== "assistant")) continue;
		let text = "";
		if (typeof message.content === "string") text = message.content;
		else if (Array.isArray(message.content)) {
			text = message.content
				.map((part) =>
					part && typeof part === "object" && (part as { type?: string }).type === "text"
						? String((part as { text?: unknown }).text ?? "")
						: "",
				)
				.join(" ");
		}
		text = text.replace(/\s+/g, " ").trim();
		if (!text) continue;
		lines.push(`${message.role}: ${text.slice(0, 1500)}`);
	}
	const joined = lines.join("\n");
	return joined.length > 16_000 ? joined.slice(-16_000) : joined;
}

function assistantText(message: unknown): string {
	if (!message || typeof message !== "object") return "";
	const content = (message as { content?: unknown }).content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((part) =>
			part && typeof part === "object" && (part as { type?: string }).type === "text"
				? String((part as { text?: unknown }).text ?? "")
				: "",
		)
		.join("");
}

function restoreStore(ctx: ExtensionContext): void {
	store.clear();
	for (const entry of ctx.sessionManager.getEntries()) {
		if (entry.type !== "custom" || entry.customType !== STORE_ENTRY) continue;
		const data = entry.data as { key?: unknown; deleted?: unknown; value?: unknown } | undefined;
		if (!data || typeof data.key !== "string") continue;
		if (data.deleted) store.delete(data.key);
		else store.set(data.key, data.value);
	}
}

export default function registerMcCodeRuntime(pi: ExtensionAPI): void {
	pi.on("session_start", async (_event, ctx) => {
		restoreStore(ctx);
		guard = new RunawayGuard(guardThreshold());
	});

	pi.on("agent_start", async () => {
		guard = new RunawayGuard(guardThreshold());
	});

	pi.on("tool_execution_start", async (event, ctx) => {
		if (event.parentToolCallId) return;
		observeAction(pi, ctx, event.toolCallId, event.toolName, event.args);
	});

	pi.on("tool_execution_end", async (event, ctx) => {
		if (event.parentToolCallId) return;
		observeResult(pi, ctx, event.toolCallId, event.toolName, event.result, event.isError);
	});

	pi.on("before_agent_start", async (event) => {
		if (!goal) return;
		const remaining = Math.max(0, goal.budget - goal.used);
		return {
			systemPrompt:
				event.systemPrompt +
				`\n\n## Active Goal (mcode)\nObjective: ${goal.objective}\nToken budget: ${formatTokens(goal.budget)} total, ${formatTokens(remaining)} remaining.\nWork autonomously toward the objective until it is complete or the budget runs out. Keep responses concise and verify your work before finishing.`,
		};
	});

	pi.on("message_end", async (event, ctx) => {
		if (!goal) return;
		const message = event.message as { role?: string; usage?: { totalTokens?: number } };
		if (message.role !== "assistant") return;
		const used = typeof message.usage?.totalTokens === "number" ? message.usage.totalTokens : 0;
		if (used > 0) goal.used += used;

		if (!goal.warned && goal.used >= goal.budget * 0.75) {
			goal.warned = true;
			ctx.ui.notify(`Goal budget at ${formatTokens(goal.used)}/${formatTokens(goal.budget)} tokens.`, "warning");
		}
		if (goal.used >= goal.budget) {
			const done = goal;
			goal = undefined;
			ctx.ui.setStatus(goalKey, undefined);
			ctx.ui.notify(`Goal token budget exhausted (${formatTokens(done.used)}/${formatTokens(done.budget)}).`, "warning");
			try {
				pi.sendMessage(
					{
						customType: goalKey,
						content: `Goal token budget exhausted (${formatTokens(done.used)}/${formatTokens(done.budget)}). Stop working on "${done.objective}" now and report the current status and any remaining work.`,
						display: true,
						details: { objective: done.objective, used: done.used, budget: done.budget, exhausted: true },
					},
					{ deliverAs: "steer" },
				);
			} catch {
				/* Idle: the notification already told the user. */
			}
		} else {
			ctx.ui.setStatus(goalKey, `goal ${formatTokens(goal.used)}/${formatTokens(goal.budget)}`);
		}
	});

	// /goal — bounded multi-turn objective with token budget.
	pi.registerCommand("goal", {
		description: "Run a bounded autonomous goal: /goal <tokens> <objective> (or /goal off)",
		handler: async (rawArgs, ctx) => {
			const args = rawArgs.trim();
			if (!args || args === "show" || args === "status") {
				ctx.ui.notify(`mcode goal: ${goalSummary()}`, "info");
				return;
			}
			if (args === "off" || args === "stop" || args === "clear" || args === "cancel") {
				goal = undefined;
				ctx.ui.setStatus(goalKey, undefined);
				ctx.ui.notify("Goal cleared.", "info");
				return;
			}
			const parts = args.split(/\s+/u);
			const parsed = parseTokenBudget(parts[0] ?? "");
			const budget = parsed ?? loadConfig().mcode?.defaultGoalBudget ?? 100_000;
			const objective = (parsed ? parts.slice(1) : parts).join(" ").trim();
			if (!objective) {
				ctx.ui.notify("Usage: /goal <tokens> <objective>  (e.g. /goal 80k fix the failing tests)", "error");
				return;
			}
			goal = { objective, budget, used: 0, warned: false, startedAt: Date.now() };
			ctx.ui.setStatus(goalKey, `goal 0/${formatTokens(budget)}`);
			ctx.ui.notify(`Goal set (${formatTokens(budget)} tokens): ${objective}`, "info");
			pi.appendEntry(goalKey, { objective, budget, startedAt: goal.startedAt });
		},
	});

	// /btw — concurrent side question without polluting the main conversation.
	pi.registerCommand("btw", {
		description: "Ask a side question without adding it to the main conversation: /btw <question>",
		handler: async (rawArgs, ctx) => {
			const question = rawArgs.trim();
			if (!question) {
				ctx.ui.notify("Usage: /btw <question>", "error");
				return;
			}
			const model = ctx.model;
			if (!model) {
				ctx.ui.notify("btw: no model selected", "error");
				return;
			}
			const excerpt = transcriptExcerpt(ctx);
			const prompt = excerpt
				? `Recent conversation (excerpt):\n${excerpt}\n\nSide question: ${question}`
				: `Side question: ${question}`;
			try {
				ctx.ui.setStatus("mcode-btw", "thinking…");
				const response = await ctx.modelRegistry.complete(model, {
					systemPrompt:
						"You answer a side question about the current coding session. Do not modify files or run tools. Be concise and factual; if the excerpt is insufficient, say so.",
					messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
				});
				const answer = assistantText(response).trim() || "(no answer)";
				ctx.ui.setWidget("mcode-btw", answer.split("\n").slice(0, 30));
				ctx.ui.notify(`btw: ${answer.slice(0, 600)}${answer.length > 600 ? "…" : ""}`, "info");
			} catch (error) {
				ctx.ui.notify(`btw failed: ${error instanceof Error ? error.message : String(error)}`, "error");
			} finally {
				ctx.ui.setStatus("mcode-btw", undefined);
			}
		},
	});

	// /review — audit local git changes through the current model.
	pi.registerCommand("review", {
		description: "Review local git changes (staged and unstaged)",
		handler: async (_rawArgs, ctx) => {
			const diff = spawnSync("git", ["diff", "HEAD", "--no-color", "--", "."], {
				cwd: ctx.cwd,
				encoding: "utf8",
				maxBuffer: 8 * 1024 * 1024,
			});
			if (diff.error) {
				ctx.ui.notify(`review: could not run git: ${diff.error.message}`, "error");
				return;
			}
			if (diff.status !== 0) {
				ctx.ui.notify(`review: git diff failed: ${(diff.stderr || "").trim()}`, "error");
				return;
			}
			const patch = (diff.stdout || "").trim();
			if (!patch) {
				ctx.ui.notify("review: no local changes against HEAD", "info");
				return;
			}
			const limited = patch.length > 200_000 ? `${patch.slice(0, 200_000)}\n… (diff truncated)` : patch;
			pi.sendUserMessage(
				`Review the following local changes for correctness, regressions, security risks, and missing tests. Be concise and list findings by file and line.\n\n\`\`\`diff\n${limited}\n\`\`\``,
			);
		},
	});

	// /mcode — runtime status.
	pi.registerCommand("mcode", {
		description: "mcode runtime status: guard, goal, session store, MiniMax retry-after",
		handler: async (_args, ctx) => {
			const lines: string[] = [];
			const snapshot = guard.snapshot();
			lines.push("mcode runtime (native cast-iron)");
			lines.push(
				`  guard: threshold ${snapshot.threshold || "off"}, actions ${snapshot.actions}, signals ${snapshot.signals.length}`,
			);
			for (const signal of guard.recentSignals(3)) lines.push(`    - ${signal.kind}`);
			lines.push(`  goal: ${goalSummary()}`);
			lines.push(`  session store: ${store.size} key(s)`);
			const mm = minimaxRuntimeStatus();
			lines.push(`  minimax-api: ${mm.region} ${mm.baseUrl}, ${mm.keys.length} key(s)`);
			if (mm.lastResponse) {
				const last = mm.lastResponse;
				const retry = last.retryAfterUntil
					? `, retry-after ${Math.max(0, Math.ceil((last.retryAfterUntil - Date.now()) / 1000))}s`
					: "";
				lines.push(`  last response: ${last.status}${last.action ? ` (${last.action})` : ""}${retry}`);
			}
			ctx.ui.notify(lines.join("\n"), "info");
		},
	});

	// PTC store/load — session-local state, persisted as custom session entries.
	pi.registerTool({
		name: "session_store",
		label: "Session Store",
		description:
			"Store, replace or delete a JSON value in the session-local key/value store. Values survive reload/resume and stay out of the prompt history until loaded.",
		promptSnippet: "Save/delete session-local named values that survive reload (session_store)",
		promptGuidelines: [
			"Use session_store to keep multi-step state out of prompt history; retrieve it later with session_load.",
		],
		parameters: Type.Object({
			key: Type.String({ description: "Store key" }),
			value: Type.Optional(Type.Any({ description: "JSON value to store (omit to delete)" })),
			action: Type.Optional(
				Type.Union([Type.Literal("set"), Type.Literal("delete")], {
					description: "Defaults to set when value is present, delete otherwise",
				}),
			),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
			const key = String(params.key ?? "").trim();
			if (!key) {
				return { content: [{ type: "text", text: "session_store: key is required" }], details: { ok: false } };
			}
			const action = params.action ?? (params.value === undefined ? "delete" : "set");
			if (action === "delete") {
				store.delete(key);
				pi.appendEntry(STORE_ENTRY, { key, deleted: true });
				return { content: [{ type: "text", text: `Deleted ${key}` }], details: { ok: true, key, action: "delete" } };
			}
			store.set(key, params.value);
			pi.appendEntry(STORE_ENTRY, { key, value: params.value });
			const serialized = JSON.stringify(params.value);
			return {
				content: [{ type: "text", text: `Stored ${key} (${serialized?.length ?? 0} bytes)` }],
				details: { ok: true, key, action: "set" },
			};
		},
	});

	pi.registerTool({
		name: "session_load",
		label: "Session Load",
		description: "Load a value (or list all keys and values) from the session-local key/value store.",
		promptSnippet: "Load session-local values saved with session_store (session_load)",
		promptGuidelines: ["Use session_load to retrieve state saved with session_store instead of re-deriving it."],
		parameters: Type.Object({
			key: Type.Optional(Type.String({ description: "Key to load; omit to list every stored key" })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
			const key = typeof params.key === "string" ? params.key.trim() : "";
			if (key) {
				if (!store.has(key)) {
					return { content: [{ type: "text", text: `No stored value for ${key}` }], details: { ok: false, key } };
				}
				const value = store.get(key);
				return {
					content: [{ type: "text", text: JSON.stringify(value) }],
					details: { ok: true, key },
				};
			}
			const all = Object.fromEntries([...store.entries()].sort(([a], [b]) => a.localeCompare(b)));
			return {
				content: [{ type: "text", text: JSON.stringify(all) }],
				details: { ok: true, keys: Object.keys(all) },
			};
		},
	});
}
