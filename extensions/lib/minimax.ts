/**
 * MiniMax API provider helpers, ported from MiniMax Code (mcode).
 *
 * mcode's `minimax_api` route is an Anthropic-compatible BYOK provider with:
 *   - global (`api.minimax.io/anthropic`) and CN (`api.minimaxi.com/anthropic`)
 *     regions plus a user base URL override,
 *   - multiple API keys with in-memory cooldown/resting, exponential backoff
 *     and Retry-After-aware probing,
 *   - custom relay headers,
 *   - per-model context-window overrides,
 *   - 413 fallback hints and key attribution for 401/402/403/429 responses.
 *
 * None of that shadows pi's built-in `minimax` provider: the extension registers
 * the additional `minimax-api` provider and applies relay headers to all three
 * MiniMax provider ids.
 */

import { createHash } from "node:crypto";
import type { Model } from "@earendil-works/pi-ai";
import type { PdevConfig } from "./config";

export const MINIMAX_API_PROVIDER_ID = "minimax-api";
export const MINIMAX_API_PROVIDER_NAME = "MiniMax API (mcode)";
export const MINIMAX_API = "anthropic-messages" as const;

export const MINIMAX_GLOBAL_BASE_URL = "https://api.minimax.io/anthropic";
export const MINIMAX_CN_BASE_URL = "https://api.minimaxi.com/anthropic";

/** Provider ids whose outgoing requests accept the mcode relay headers. */
export const MINIMAX_PROVIDER_IDS = ["minimax", "minimax-cn", MINIMAX_API_PROVIDER_ID] as const;

export type MiniMaxRegion = "global" | "cn";

export interface MiniMaxKeySpec {
	readonly id: string;
	readonly key: string;
	readonly name?: string;
	readonly enabled: boolean;
	readonly source: string;
}

export interface MiniMaxConfiguredKey {
	key: string;
	name?: string;
	enabled?: boolean;
}

export interface MiniMaxConfig {
	region?: MiniMaxRegion;
	baseUrl?: string;
	apiKeys?: Array<string | MiniMaxConfiguredKey>;
	relayHeaders?: Record<string, string>;
	modelContextLimits?: Record<string, number>;
}

/** Default model catalog matching pi's current built-in MiniMax models. */
export const MINIMAX_FALLBACK = [
	{
		id: "MiniMax-M3.1-Flash",
		name: "MiniMax M3.1 Flash",
		contextWindow: 1_000_000,
		maxTokens: 524_288,
		input: ["text", "image"] as ("text" | "image")[],
		thinkingLevelMap: {
			off: null,
			minimal: null,
			low: "low",
			medium: "medium",
			high: "high",
			xhigh: "xhigh",
			max: "max",
		} as Record<string, string | null>,
		compat: { forceAdaptiveThinking: true },
	},
	{
		id: "MiniMax-M3",
		name: "MiniMax M3",
		contextWindow: 1_000_000,
		maxTokens: 524_288,
		input: ["text", "image"] as ("text" | "image")[],
	},
	{
		id: "MiniMax-M2.7",
		name: "MiniMax M2.7",
		contextWindow: 204_800,
		maxTokens: 131_072,
		input: ["text"] as ("text" | "image")[],
	},
	{
		id: "MiniMax-M2.7-highspeed",
		name: "MiniMax M2.7 Highspeed",
		contextWindow: 204_800,
		maxTokens: 131_072,
		input: ["text"] as ("text" | "image")[],
	},
];

export function resolveMiniMaxRegion(config?: MiniMaxConfig): MiniMaxRegion {
	const env = process.env.MINIMAX_REGION?.trim().toLowerCase();
	if (env === "cn" || env === "china") return "cn";
	if (env === "global" || env === "intl" || env === "international") return "global";
	return config?.region === "cn" ? "cn" : "global";
}

export function resolveMiniMaxBaseUrl(config?: MiniMaxConfig): string {
	const explicit = config?.baseUrl?.trim();
	if (explicit) return explicit;
	const env = process.env.MINIMAX_BASE_URL?.trim() || process.env.MINIMAX_API_BASE_URL?.trim();
	if (env) return env;
	return resolveMiniMaxRegion(config) === "cn" ? MINIMAX_CN_BASE_URL : MINIMAX_GLOBAL_BASE_URL;
}

export function minimaxConfig(config: PdevConfig | undefined): MiniMaxConfig {
	const raw = config?.minimax;
	return raw && typeof raw === "object" ? raw : {};
}

function expandEnvReference(value: string): string | undefined {
	const trimmed = value.trim();
	if (!trimmed) return undefined;
	const match = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(trimmed);
	if (match) return process.env[match[1] ?? ""]?.trim() || undefined;
	return trimmed;
}

export function splitApiKeys(text: string): string[] {
	return [
		...new Set(
			text
				.split(/[\s,]+/u)
				.map((part) => part.trim())
				.filter(Boolean),
		),
	];
}

/** Stable, non-secret key identifier used by the pool and `/minimax` output. */
export function apiKeyId(value: string): string {
	return `k_${createHash("sha256").update(value.trim()).digest("hex").slice(0, 10)}`;
}

export function maskApiKey(value: string): string {
	const trimmed = value.trim();
	if (trimmed.length <= 8) return "••••";
	return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

/**
 * Collect keys in mcode's precedence order: stored credential, then
 * `MINIMAX_API_KEYS`, then `MINIMAX_API_KEY`, then configured keys. Duplicates
 * keep their first place and disabled configured keys are skipped.
 */
export function collectMiniMaxKeys(input: {
	storedKey?: string;
	config?: MiniMaxConfig;
	env?: Record<string, string | undefined>;
}): MiniMaxKeySpec[] {
	const env = input.env ?? process.env;
	const seen = new Set<string>();
	const keys: MiniMaxKeySpec[] = [];
	const push = (raw: string | undefined, source: string, name?: string) => {
		const key = raw ? expandEnvReference(raw) : undefined;
		if (!key || seen.has(key)) return;
		seen.add(key);
		keys.push({ id: apiKeyId(key), key, enabled: true, source, ...(name ? { name } : {}) });
	};

	push(input.storedKey, "stored API key");

	for (const part of splitApiKeys(env.MINIMAX_API_KEYS ?? "")) push(part, "MINIMAX_API_KEYS");
	for (const part of splitApiKeys(env.MINIMAX_API_KEY ?? "")) push(part, "MINIMAX_API_KEY");

	for (const entry of input.config?.apiKeys ?? []) {
		if (typeof entry === "string") {
			push(entry, "pdev.json");
			continue;
		}
		if (!entry || typeof entry !== "object") continue;
		if (entry.enabled === false) continue;
		if (typeof entry.key !== "string") continue;
		push(entry.key, "pdev.json", typeof entry.name === "string" ? entry.name.trim() || undefined : undefined);
	}
	return keys;
}

/** Relay headers from `MINIMAX_RELAY_HEADERS` (JSON object) overlaid by pdev.json. */
export function collectMiniMaxRelayHeaders(config?: MiniMaxConfig): Record<string, string> {
	const headers: Record<string, string> = {};
	const envRaw = process.env.MINIMAX_RELAY_HEADERS?.trim();
	if (envRaw) {
		try {
			const parsed = JSON.parse(envRaw) as unknown;
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				for (const [name, value] of Object.entries(parsed)) {
					if (typeof value === "string" && name.trim()) headers[name.trim()] = value;
				}
			}
		} catch {
			/* Ignore malformed relay header JSON; the command can set headers explicitly. */
		}
	}
	for (const [name, value] of Object.entries(config?.relayHeaders ?? {})) {
		if (typeof value === "string" && name.trim()) headers[name.trim()] = value;
	}
	return headers;
}

export type ApiKeyRestReason = "auth" | "rate" | "quota";

export interface ApiKeyRestView {
	readonly reason: ApiKeyRestReason;
	readonly status?: number;
	readonly until: number;
}

interface RestEntry extends ApiKeyRestView {
	readonly n: number;
}

const KEY_FALLBACK_COOLDOWN_MS = 60_000;
const KEY_LONGEST_RETRY_MS = 10 * 60_000;
const KEY_LONGEST_RATE_REST_MS = 30 * 60_000;
const KEY_RATE_FORGET_MS = 30 * 60_000;
const POOL_LIMIT = 4096;

/**
 * In-memory multi-key cooldown pool, ported from mcode's ByokKeyPool.
 * A refused key rests at least 1 minute (doubling up to 10 minutes); a rate /
 * quota limited key rests up to 30 minutes. A vendor Retry-After/reset time is
 * honored when longer. A successful answer clears the key's rest.
 */
export class MiniMaxKeyPool {
	private readonly rests = new Map<string, RestEntry>();
	private readonly history = new Map<string, RestEntry>();
	readonly now: () => number;

	constructor(now: () => number = Date.now) {
		this.now = now;
	}

	private static slot(providerKey: string, keyId: string): string {
		return `${providerKey}#${keyId}`;
	}

	rest(providerKey: string, keyId: string): ApiKeyRestView | undefined {
		const slot = MiniMaxKeyPool.slot(providerKey, keyId);
		const entry = this.rests.get(slot);
		if (!entry) return undefined;
		if (entry.until <= this.now()) {
			this.rests.delete(slot);
			return undefined;
		}
		return {
			reason: entry.reason,
			until: entry.until,
			...(entry.status ? { status: entry.status } : {}),
		};
	}

	resting(providerKey: string, keyId: string): boolean {
		return this.rest(providerKey, keyId) !== undefined;
	}

	restKey(
		providerKey: string,
		keyId: string,
		reason: ApiKeyRestReason,
		input: { readonly status?: number; readonly until?: number } = {},
	): number {
		const now = this.now();
		const slot = MiniMaxKeyPool.slot(providerKey, keyId);
		const n = this.repeats(slot, reason, now);
		const longest = reason === "auth" ? KEY_LONGEST_RETRY_MS : KEY_LONGEST_RATE_REST_MS;
		const doubled = Math.min(longest, KEY_FALLBACK_COOLDOWN_MS * 2 ** (n - 1));
		const until = Math.max(now + doubled, input.until ?? 0);
		const live = this.rests.get(slot);
		if (live && live.until > until) return live.until;
		const entry: RestEntry = {
			reason,
			until,
			n,
			...(input.status ? { status: input.status } : {}),
		};
		this.bound(this.rests);
		this.bound(this.history);
		this.rests.set(slot, entry);
		this.history.set(slot, entry);
		return until;
	}

	private repeats(slot: string, reason: ApiKeyRestReason, now: number): number {
		const previous = this.rests.get(slot) ?? this.history.get(slot);
		if (!previous || previous.reason !== reason) return 1;
		if (previous.until + KEY_RATE_FORGET_MS <= now) return 1;
		return previous.n + (previous.until > now ? 0 : 1);
	}

	clearKey(providerKey: string, keyId: string): void {
		const slot = MiniMaxKeyPool.slot(providerKey, keyId);
		this.rests.delete(slot);
		this.history.delete(slot);
	}

	clearProvider(providerKey: string): void {
		const prefix = `${providerKey}#`;
		for (const map of [this.rests, this.history] as const) {
			for (const slot of [...map.keys()]) if (slot.startsWith(prefix)) map.delete(slot);
		}
	}

	served(providerKey: string, keyId: string): void {
		const slot = MiniMaxKeyPool.slot(providerKey, keyId);
		this.rests.delete(slot);
		this.history.delete(slot);
	}

	pick<T extends { readonly id: string }>(providerKey: string, keys: readonly T[]): T | undefined {
		return keys.find((key) => !this.resting(providerKey, key.id));
	}

	probe<T extends { readonly id: string }>(providerKey: string, keys: readonly T[]): T | undefined {
		let best: { key: T; until: number } | undefined;
		for (const key of keys) {
			const rest = this.rest(providerKey, key.id);
			if (!rest) return undefined;
			if (rest.reason === "auth") continue;
			if (!best || rest.until < best.until) best = { key, until: rest.until };
		}
		return best?.key;
	}

	earliestBack(providerKey: string, keys: readonly { readonly id: string }[]): number | undefined {
		let earliest: number | undefined;
		for (const key of keys) {
			const rest = this.rest(providerKey, key.id);
			if (rest && (earliest === undefined || rest.until < earliest)) earliest = rest.until;
		}
		return earliest;
	}

	private bound(map: Map<string, unknown>): void {
		while (map.size >= POOL_LIMIT) {
			const oldest = map.keys().next().value;
			if (oldest === undefined) return;
			map.delete(oldest);
		}
	}
}

/**
 * Which failures belong to the key rather than the shared endpoint.
 * 401/403 = auth (unless the body names a model), 402/429 and used-up quota
 * wording = quota/rate. 5xx and network errors do not rotate keys.
 */
export function classifyKeyFailure(
	status: number,
	bodyText: string,
): ApiKeyRestReason | undefined {
	if (status === 401) return "auth";
	if (status === 403) {
		if (/model|context|unsupported|not found/i.test(bodyText)) return undefined;
		return "auth";
	}
	if (status === 402) return "quota";
	if (status === 429) {
		if (/quota|credit|allowance|usage|balance|insufficient/i.test(bodyText)) return "quota";
		return "rate";
	}
	if (status >= 500 && /quota|credit|allowance|balance|insufficient/i.test(bodyText)) return "quota";
	return undefined;
}

/** Parse mcode's Retry-After / retry-after-ms / rate-limit reset headers. */
export function parseRetryAfter(headers: Record<string, string> | undefined, now = Date.now()): number | undefined {
	if (!headers) return undefined;
	const pick = (name: string): string | undefined => {
		for (const [key, value] of Object.entries(headers)) {
			if (key.toLowerCase() === name) return value;
		}
		return undefined;
	};
	const msRaw = pick("retry-after-ms");
	if (msRaw) {
		const ms = Number(msRaw);
		if (Number.isFinite(ms) && ms >= 0) return now + Math.min(ms, 7 * 24 * 60 * 60 * 1000);
	}
	const raw = pick("retry-after");
	if (!raw) return undefined;
	const seconds = Number(raw);
	if (Number.isFinite(seconds) && seconds >= 0) return now + Math.min(seconds * 1000, 7 * 24 * 60 * 60 * 1000);
	const date = Date.parse(raw);
	if (Number.isFinite(date) && date > now) return Math.min(date, now + 7 * 24 * 60 * 60 * 1000);
	return undefined;
}

export function minimaxModel(
	providerId: string,
	baseUrl: string,
	model: (typeof MINIMAX_FALLBACK)[number],
	contextWindowOverride?: number,
): Model<"anthropic-messages"> {
	return {
		id: model.id,
		name: model.name,
		api: MINIMAX_API,
		provider: providerId,
		baseUrl,
		reasoning: true,
		input: model.input,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: contextWindowOverride ?? model.contextWindow,
		maxTokens: model.maxTokens,
		...(model.thinkingLevelMap ? { thinkingLevelMap: model.thinkingLevelMap } : {}),
		...(model.compat ? { compat: model.compat } : {}),
	};
}

/** Build the fallback MiniMax model list with user context-window overrides. */
export function minimaxModels(config?: MiniMaxConfig): Model<"anthropic-messages">[] {
	const baseUrl = resolveMiniMaxBaseUrl(config);
	return MINIMAX_FALLBACK.map((model) =>
		minimaxModel(
			MINIMAX_API_PROVIDER_ID,
			baseUrl,
			model,
			config?.modelContextLimits?.[model.id],
		),
	);
}
