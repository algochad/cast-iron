/**
 * Runaway / repetition guard, ported from MiniMax Code (mcode)'s
 * `packages/agent-modules/runaway-guard`.
 *
 * The guard watches a single agent run for:
 *   - the same tool action called repeatedly with identical arguments,
 *   - the same tool result returned repeatedly,
 *   - the same tool failing with the same error family,
 *   - A-B-A-B action cycles between two distinct actions.
 *
 * It never blocks a call by itself: it emits a signal that the runtime turns
 * into a steering reminder so the model can change strategy or report a
 * blocker. Threshold `0` disables detection.
 */

export type RunawaySignalKind =
	| "exact_action_repeat"
	| "exact_result_repeat"
	| "same_error_family"
	| "abab_action_cycle";

export interface RunawaySignal {
	readonly kind: RunawaySignalKind;
	readonly content: string;
	readonly details: Record<string, unknown>;
}

export interface RunawaySignalRecord {
	readonly kind: RunawaySignalKind;
	readonly detail: string;
	readonly at: number;
}

export interface RunawayGuardSnapshot {
	readonly threshold: number;
	readonly actions: number;
	readonly results: number;
	readonly errors: number;
	readonly signals: readonly RunawaySignalRecord[];
}

/** Deterministic, bounded serialization used for argument/result fingerprints. */
export function stableStringify(value: unknown, maxBytes = 4096): string {
	const parts: string[] = [];
	const seen = new Set<object>();
	let length = 0;
	const push = (text: string): void => {
		length += text.length;
		parts.push(text);
	};
	const write = (input: unknown, depth: number): boolean => {
		if (length > maxBytes) return false;
		if (depth > 16) return false;
		if (input === null || typeof input === "boolean" || typeof input === "number") {
			push(JSON.stringify(input));
			return true;
		}
		if (typeof input === "string") {
			push(JSON.stringify(input.length > 2048 ? `${input.slice(0, 2048)}…` : input));
			return true;
		}
		if (Array.isArray(input)) {
			if (seen.has(input)) return false;
			seen.add(input);
			push("[");
			for (let i = 0; i < input.length; i += 1) {
				if (i > 0) push(",");
				if (!write(input[i], depth + 1)) break;
			}
			push("]");
			seen.delete(input);
			return true;
		}
		if (typeof input === "object") {
			if (seen.has(input)) return false;
			seen.add(input);
			push("{");
			const keys = Object.keys(input as Record<string, unknown>).sort();
			for (let i = 0; i < keys.length; i += 1) {
				const key = keys[i]!;
				if (i > 0) push(",");
				push(JSON.stringify(key));
				push(":");
				if (!write((input as Record<string, unknown>)[key], depth + 1)) break;
			}
			push("}");
			seen.delete(input);
			return true;
		}
		return false;
	};
	write(value, 0);
	return parts.join("").slice(0, maxBytes);
}

/** FNV-1a over the text, returned as 8 hex characters. */
export function hashText(text: string): string {
	let hash = 2166136261;
	for (let i = 0; i < text.length; i += 1) {
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	return (hash >>> 0).toString(16).padStart(8, "0");
}

function resultText(result: unknown): string {
	if (!result || typeof result !== "object") return "";
	const content = (result as { content?: unknown }).content;
	if (!Array.isArray(content)) return "";
	return content
		.map((part) =>
			part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
				? (part as { text: string }).text
				: "",
		)
		.join(" ");
}

/** A stable error fingerprint that ignores ids and concrete numbers. */
export function errorFamily(toolName: string, result: unknown): string {
	const normalized = resultText(result)
		.replace(/[0-9a-f]{8,}/gi, "<id>")
		.replace(/\d+/g, "<n>")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 160);
	return `${toolName}:${hashText(normalized || "error")}`;
}

export function resultFingerprint(result: unknown): string {
	return hashText(stableStringify(result, 2048));
}

export class RunawayGuard {
	private readonly actions = new Map<string, number>();
	private readonly results = new Map<string, number>();
	private readonly errors = new Map<string, number>();
	private readonly sequence: string[] = [];
	private readonly reminded = new Set<string>();
	private readonly signalLog: RunawaySignalRecord[] = [];
	readonly threshold: number;
	private readonly now: () => number;

	constructor(threshold = 3, now: () => number = Date.now) {
		this.threshold = Number.isFinite(threshold) ? Math.max(0, Math.floor(threshold)) : 3;
		this.now = now;
	}

	get signalCount(): number {
		return this.signalLog.length;
	}

	snapshot(): RunawayGuardSnapshot {
		return {
			threshold: this.threshold,
			actions: this.actions.size,
			results: this.results.size,
			errors: this.errors.size,
			signals: this.signalLog.slice(-50),
		};
	}

	recentSignals(limit = 3): readonly RunawaySignalRecord[] {
		return this.signalLog.slice(-limit);
	}

	private emit(signal: RunawaySignal): RunawaySignal {
		this.signalLog.push({
			kind: signal.kind,
			detail: signal.content.slice(0, 120),
			at: this.now(),
		});
		if (this.signalLog.length > 50) this.signalLog.shift();
		return signal;
	}

	observeAction(toolCallId: string, toolName: string, args: unknown): RunawaySignal[] {
		if (this.threshold === 0) return [];
		const signals: RunawaySignal[] = [];
		const signature = `${toolName}:${hashText(stableStringify(args))}`;
		const count = (this.actions.get(signature) ?? 0) + 1;
		this.actions.set(signature, count);
		this.sequence.push(signature);
		if (this.sequence.length > 16) this.sequence.shift();

		if (count === this.threshold && !this.reminded.has(`action:${signature}`)) {
			this.reminded.add(`action:${signature}`);
			signals.push(
				this.emit({
					kind: "exact_action_repeat",
					content: `Runaway guard: ${toolName} has now been called ${count} times with the same arguments and no new result. Stop repeating it, reassess why the previous attempts failed, and either change the approach or report the blocker to the user.`,
					details: { toolCallId, toolName, occurrences: count },
				}),
			);
		}

		// ABAB action cycle: the same two distinct actions alternating twice.
		const seq = this.sequence;
		if (seq.length >= 4) {
			const [a, b, c, d] = seq.slice(-4);
			if (a && b && c && d && a !== b && a === c && b === d) {
				const cycle = `${a}|${b}`;
				const hits = (this.actions.get(`cycle:${cycle}`) ?? 0) + 1;
				this.actions.set(`cycle:${cycle}`, hits);
				if (hits >= 2 && !this.reminded.has(`cycle:${cycle}`)) {
					this.reminded.add(`cycle:${cycle}`);
					signals.push(
						this.emit({
							kind: "abab_action_cycle",
							content:
								"Runaway guard: the last actions form a repeating A-B-A-B cycle. Break the loop: verify what is actually missing, try a different tool or strategy, or summarize the blocker.",
							details: { toolCallId, toolName, occurrences: hits },
						}),
					);
				}
			}
		}
		return signals;
	}

	observeResult(
		toolCallId: string,
		toolName: string,
		result: unknown,
		isError: boolean,
	): RunawaySignal[] {
		if (this.threshold === 0) return [];
		const signals: RunawaySignal[] = [];
		const fp = `${toolName}:${resultFingerprint(result)}`;
		const resultCount = (this.results.get(fp) ?? 0) + 1;
		this.results.set(fp, resultCount);
		if (!isError && resultCount === this.threshold && !this.reminded.has(`result:${fp}`)) {
			this.reminded.add(`result:${fp}`);
			signals.push(
				this.emit({
					kind: "exact_result_repeat",
					content: `Runaway guard: ${toolName} returned the exact same result ${resultCount} times. Repeating the call is not making progress; inspect the result and choose a different next step.`,
					details: { toolCallId, toolName, occurrences: resultCount },
				}),
			);
		}
		if (isError) {
			const family = errorFamily(toolName, result);
			const errorCount = (this.errors.get(family) ?? 0) + 1;
			this.errors.set(family, errorCount);
			if (errorCount === this.threshold && !this.reminded.has(`error:${family}`)) {
				this.reminded.add(`error:${family}`);
				signals.push(
					this.emit({
						kind: "same_error_family",
						content: `Runaway guard: ${toolName} has failed ${errorCount} times with the same error family. Stop retrying the same call; diagnose the root cause or ask the user for the missing input.`,
						details: { toolCallId, toolName, occurrences: errorCount },
					}),
				);
			}
		}
		return signals;
	}
}
