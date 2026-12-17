/**
 * Shared Dialagram (Nexum) router client.
 *
 * The router speaks the OpenAI-compatible wire at https://dialagram.me/router/v1
 * and fronts several vendors (DeepSeek, Qwen, Meta Muse, MiniMax, ...).
 */

import type { Model } from "@earendil-works/pi-ai";

/**
 * The router's OpenAI-compatible endpoint.
 *
 * PDEV_NEXUM_BASE_URL points the provider at another router (a proxy, a
 * self-hosted gateway) and at a mock, which is how the effort level is
 * verified on the wire.
 */
export const ROUTER_BASE_URL = process.env.PDEV_NEXUM_BASE_URL ?? "https://dialagram.me/router/v1";
export const NEXUM_PROVIDER_ID = "nexum";
export const ROUTER_API = "openai-completions" as const;
export const DEFAULT_MAX_TOKENS = 16000;
export const DEFAULT_CONTEXT_WINDOW = 200_000;

export interface RouterModelEntry {
	id?: unknown;
	display_name?: unknown;
	owned_by?: unknown;
	context_window?: unknown;
	context_length?: unknown;
	max_input_tokens?: unknown;
	max_output_tokens?: unknown;
	limit?: { context?: unknown; output?: unknown };
}

/** Coerce an unknown router field to a positive finite number. */
export function positiveNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** Coerce an unknown router field to a non-empty trimmed string. */
export function nonEmptyString(value: unknown): string | undefined {
	const text = typeof value === "string" ? value.trim() : "";
	return text.length > 0 ? text : undefined;
}

/** Fetch the live model catalog from the router. */
export async function fetchRouterModels(apiKey: string, signal?: AbortSignal): Promise<RouterModelEntry[]> {
	const response = await fetch(`${ROUTER_BASE_URL}/models`, {
		headers: { Authorization: `Bearer ${apiKey}` },
		signal: signal ?? AbortSignal.timeout(15_000),
	});
	if (!response.ok) {
		throw new Error(`Dialagram router rejected the request (HTTP ${response.status})`);
	}
	const payload = (await response.json()) as { data?: unknown };
	if (!Array.isArray(payload.data)) {
		throw new Error("Dialagram router returned an unexpected /v1/models payload");
	}
	return payload.data.filter((entry): entry is RouterModelEntry => entry !== null && typeof entry === "object");
}

/**
 * The router speaks the OpenAI-compatible wire, so pi would auto-detect
 * "supportsReasoningEffort" from the base URL and get it wrong for
 * https://dialagram.me — the effort level would be accepted by pi and then
 * silently dropped before the request went out. Saying it explicitly is what
 * makes the effort level reach the router.
 *
 * The map is pi's level -> the router's reasoning_effort value. "off" is
 * "none"; the router ignores it on the "-thinking" model variants (those
 * reason by default), so use a plain variant when you want no reasoning.
 */
const ROUTER_COMPAT: Model<"openai-completions">["compat"] = {
	supportsReasoningEffort: true,
};

/** pi's effort level -> the router's reasoning_effort value. */
const ROUTER_THINKING_MAP: NonNullable<Model<"openai-completions">["thinkingLevelMap"]> = {
	off: "none",
	minimal: "low",
	low: "low",
	medium: "medium",
	high: "high",
	xhigh: "xhigh",
	max: "max",
};

/** Map a router catalog entry onto a pi chat model. */
export function routerEntryToModel(entry: RouterModelEntry, providerId: string, idOverride?: string): Model<"openai-completions"> {
	const id = idOverride ?? nonEmptyString(entry.id) ?? "";
	const contextWindow =
		positiveNumber(entry.context_window) ??
		positiveNumber(entry.limit?.context) ??
		positiveNumber(entry.context_length) ??
		DEFAULT_CONTEXT_WINDOW;
	const maxTokens =
		positiveNumber(entry.max_output_tokens) ?? positiveNumber(entry.limit?.output) ?? DEFAULT_MAX_TOKENS;
	return {
		id,
		name: nonEmptyString(entry.display_name) ?? id,
		api: ROUTER_API,
		provider: providerId,
		baseUrl: ROUTER_BASE_URL,
		reasoning: true,
		input: ["text", "image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow,
		maxTokens,
		compat: ROUTER_COMPAT,
		thinkingLevelMap: ROUTER_THINKING_MAP,
	};
}

/** Static fallback catalog, used when the router is unreachable. */
export function staticModel(
	providerId: string,
	id: string,
	name: string,
	contextWindow: number,
	maxTokens: number,
	input: ("text" | "image")[],
): Model<"openai-completions"> {
	return {
		id,
		name,
		api: ROUTER_API,
		provider: providerId,
		baseUrl: ROUTER_BASE_URL,
		reasoning: true,
		input,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow,
		maxTokens,
		compat: ROUTER_COMPAT,
		thinkingLevelMap: ROUTER_THINKING_MAP,
	};
}
