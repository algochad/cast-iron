/**
 * MiniMax API provider + mcode provider features, native to pi 1.8.
 *
 * Ported from MiniMax Code (mcode):
 *   - `minimax-api` Anthropic-compatible provider, global/CN regions and base
 *     URL override (`MINIMAX_BASE_URL` / pdev.json),
 *   - multiple API keys (stored key, `MINIMAX_API_KEYS`, `MINIMAX_API_KEY`,
 *     pdev.json `minimax.apiKeys`) with in-memory cooldown and retry probing,
 *   - key attribution for 401/402/403/429 responses with Retry-After /
 *     retry-after-ms honoring,
 *   - custom relay headers on `minimax`, `minimax-cn` and `minimax-api`,
 *   - per-model context-window overrides.
 *
 * pi's built-in `minimax` provider stays untouched; `/minimax` manages this
 * provider's settings.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createProvider, anthropicMessagesApi } from "@earendil-works/pi-ai/compat";
import type { Model } from "@earendil-works/pi-ai";
import { loadConfig, saveConfig, type PdevConfig, type PdevMinimaxKeyConfig } from "./lib/config";
import {
	MINIMAX_API,
	MINIMAX_API_PROVIDER_ID,
	MINIMAX_API_PROVIDER_NAME,
	MINIMAX_PROVIDER_IDS,
	MiniMaxKeyPool,
	apiKeyId,
	classifyKeyFailure,
	collectMiniMaxKeys,
	collectMiniMaxRelayHeaders,
	maskApiKey,
	minimaxConfig,
	minimaxModels,
	parseRetryAfter,
	resolveMiniMaxBaseUrl,
	resolveMiniMaxRegion,
	type MiniMaxKeySpec,
} from "./lib/minimax";

const pool = new MiniMaxKeyPool();

let activeKey: MiniMaxKeySpec | undefined;
let lastResponse:
	| {
			status: number;
			at: number;
			provider?: string;
			keyId?: string;
			retryAfterUntil?: number;
			action?: string;
	  }
	| undefined;

export interface MiniMaxRuntimeStatus {
	provider: string;
	region: "global" | "cn";
	baseUrl: string;
	keys: MiniMaxKeySpec[];
	activeKeyId?: string;
	rests: Array<{ id: string; label: string; reason: string; until: number; status?: number }>;
	relayHeaders: string[];
	lastResponse?: typeof lastResponse;
}

export function minimaxRuntimeStatus(): MiniMaxRuntimeStatus {
	const config = loadConfig();
	const mm = minimaxConfig(config);
	const storedKey =
		activeKey?.source === "stored API key" ? activeKey.key : undefined;
	const keys = collectMiniMaxKeys({ storedKey, config: mm });
	return {
		provider: MINIMAX_API_PROVIDER_ID,
		region: resolveMiniMaxRegion(mm),
		baseUrl: resolveMiniMaxBaseUrl(mm),
		keys,
		activeKeyId: activeKey?.id,
		rests: keys
			.map((key) => ({ key, rest: pool.rest(MINIMAX_API_PROVIDER_ID, key.id) }))
			.filter((entry) => entry.rest)
			.map((entry) => ({
				id: entry.key.id,
				label: keyLabel(entry.key),
				reason: entry.rest!.reason,
				until: entry.rest!.until,
				...(entry.rest!.status ? { status: entry.rest!.status } : {}),
			})),
		relayHeaders: Object.keys(collectMiniMaxRelayHeaders(mm)),
		lastResponse,
	};
}

function keyLabel(key: MiniMaxKeySpec): string {
	return key.name ? `${key.name} (${maskApiKey(key.key)})` : maskApiKey(key.key);
}

function normalizeConfiguredKeys(keys: Array<string | PdevMinimaxKeyConfig> | undefined): PdevMinimaxKeyConfig[] {
	const result: PdevMinimaxKeyConfig[] = [];
	for (const entry of keys ?? []) {
		if (typeof entry === "string") {
			const key = entry.trim();
			if (key) result.push({ key });
			continue;
		}
		if (!entry || typeof entry !== "object" || typeof entry.key !== "string") continue;
		const key = entry.key.trim();
		if (!key) continue;
		result.push({
			key,
			...(typeof entry.name === "string" && entry.name.trim() ? { name: entry.name.trim() } : {}),
			...(entry.enabled === false ? { enabled: false } : {}),
		});
	}
	return result;
}

function buildProvider(config: PdevConfig) {
	const mm = minimaxConfig(config);
	const baseUrl = resolveMiniMaxBaseUrl(mm);
	const models = minimaxModels(mm);
	return createProvider({
		id: MINIMAX_API_PROVIDER_ID,
		name: MINIMAX_API_PROVIDER_NAME,
		baseUrl,
		auth: {
			apiKey: {
				name: "MiniMax API key",
				async login(interaction) {
					interaction.notify({
						type: "progress",
						message: "Paste a MiniMax API key (or set MINIMAX_API_KEYS for rotation).",
					});
					const raw = await interaction.prompt({
						type: "secret",
						message: "MiniMax API key",
						placeholder: "sk-…",
					});
					const key = raw.trim();
					if (!key) throw new Error("No API key provided");
					return { type: "api_key", key };
				},
				async resolve({ ctx, credential }) {
					const current = loadConfig();
					const keys = collectMiniMaxKeys({
						storedKey: credential?.key,
						config: minimaxConfig(current),
					});
					if (keys.length === 0) return undefined;
					const picked =
						pool.pick(MINIMAX_API_PROVIDER_ID, keys) ??
						pool.probe(MINIMAX_API_PROVIDER_ID, keys) ??
						keys[0];
					if (!picked) return undefined;
					activeKey = picked;
					const env = await ctx.env("MINIMAX_API_KEY");
					return {
						auth: { apiKey: picked.key },
						source: picked.source ?? (env ? "MINIMAX_API_KEY" : "API key"),
					};
				},
			},
		},
		models,
		api: anthropicMessagesApi(),
	});
}

function refreshProvider(pi: ExtensionAPI): void {
	const config = loadConfig();
	try {
		pi.unregisterProvider(MINIMAX_API_PROVIDER_ID);
	} catch {
		/* Not registered yet or pi version without unregister: register still replaces. */
	}
	pi.registerProvider(buildProvider(config));
}

function formatUntil(until: number, now = Date.now()): string {
	const ms = Math.max(0, until - now);
	if (ms < 60_000) return `${Math.ceil(ms / 1000)}s`;
	return `${Math.ceil(ms / 60_000)}m`;
}

function statusText(): string {
	const status = minimaxRuntimeStatus();
	const lines: string[] = [];
	lines.push(`MiniMax API (mcode) — ${status.provider}`);
	lines.push(`  region: ${status.region}`);
	lines.push(`  baseUrl: ${status.baseUrl}`);
	lines.push(`  keys: ${status.keys.length}`);
	for (const key of status.keys) {
		const rest = pool.rest(MINIMAX_API_PROVIDER_ID, key.id);
		const marker = status.activeKeyId === key.id ? "*" : "-";
		const restText = rest ? ` resting(${rest.reason}, ${formatUntil(rest.until)})` : "";
		lines.push(`  ${marker} ${key.id} ${keyLabel(key)} [${key.source}]${restText}`);
	}
	if (status.keys.length === 0) {
		lines.push("  (no keys) add with /minimax keys add <key> [name] or /login minimax-api");
	}
	lines.push(
		`  relay headers: ${status.relayHeaders.length ? status.relayHeaders.join(", ") : "none"}`,
	);
	if (status.lastResponse) {
		const last = status.lastResponse;
		const retry = last.retryAfterUntil
			? ` retry-after:${formatUntil(last.retryAfterUntil)}`
			: "";
		const key = last.keyId ? ` key:${last.keyId}` : "";
		const action = last.action ? ` action:${last.action}` : "";
		lines.push(`  last response: ${last.status}${key}${action}${retry}`);
	}
	return lines.join("\n");
}

function commandHandler(pi: ExtensionAPI) {
	return async (rawArgs: string, ctx: { ui: { notify(message: string, type?: "info" | "warning" | "error"): void } }) => {
		const args = rawArgs.trim();
		if (!args || args === "show" || args === "status") {
			ctx.ui.notify(statusText(), "info");
			return;
		}
		const parts = args.split(/\s+/u);
		const group = parts[0]?.toLowerCase();
		if (group === "keys") {
			const action = (parts[1] ?? "list").toLowerCase();
			const config = loadConfig();
			const mm = { ...minimaxConfig(config) };
			const keys = normalizeConfiguredKeys(mm.apiKeys);
			if (action === "list") {
				ctx.ui.notify(statusText(), "info");
				return;
			}
			if (action === "clear") {
				delete mm.apiKeys;
				saveConfig({ ...config, minimax: mm });
				pool.clearProvider(MINIMAX_API_PROVIDER_ID);
				ctx.ui.notify("Cleared pdev.json MiniMax API keys (stored/env keys remain).", "info");
				return;
			}
			if (action === "add") {
				const key = parts[2]?.trim();
				if (!key) {
					ctx.ui.notify("Usage: /minimax keys add <key> [name]", "error");
					return;
				}
				const name = parts.slice(3).join(" ").trim();
				const id = apiKeyId(key);
				const filtered = keys.filter((entry) => apiKeyId(entry.key) !== id);
				filtered.push({ key, ...(name ? { name } : {}) });
				mm.apiKeys = filtered;
				saveConfig({ ...config, minimax: mm });
				pool.clearProvider(MINIMAX_API_PROVIDER_ID);
				refreshProvider(pi);
				ctx.ui.notify(`Added MiniMax key ${id}${name ? ` (${name})` : ""}.`, "info");
				return;
			}
			if (action === "remove" || action === "rm" || action === "delete") {
				const target = parts[2]?.trim();
				if (!target) {
					ctx.ui.notify("Usage: /minimax keys remove <id|name|index>", "error");
					return;
				}
				const index = Number(target);
				const next = keys.filter((entry, i) => {
					if (Number.isInteger(index) && index >= 1 && index <= keys.length) return i !== index - 1;
					return entry.name !== target && apiKeyId(entry.key) !== target;
				});
				if (next.length === keys.length) {
					ctx.ui.notify(`No pdev.json key matched ${target}.`, "warning");
					return;
				}
				if (next.length > 0) mm.apiKeys = next;
				else delete mm.apiKeys;
				saveConfig({ ...config, minimax: mm });
				pool.clearProvider(MINIMAX_API_PROVIDER_ID);
				refreshProvider(pi);
				ctx.ui.notify(`Removed ${keys.length - next.length} MiniMax key(s).`, "info");
				return;
			}
			ctx.ui.notify("Usage: /minimax keys [list|add|remove|clear]", "error");
			return;
		}
		if (group === "region") {
			const region = parts[1]?.toLowerCase();
			if (region !== "global" && region !== "cn") {
				ctx.ui.notify("Usage: /minimax region global|cn", "error");
				return;
			}
			const config = loadConfig();
			const mm = { ...minimaxConfig(config), region: region as "global" | "cn" };
			saveConfig({ ...config, minimax: mm });
			refreshProvider(pi);
			ctx.ui.notify(`MiniMax region set to ${region} (${resolveMiniMaxBaseUrl(mm)}).`, "info");
			return;
		}
		if (group === "base-url" || group === "baseurl") {
			const target = parts.slice(1).join(" ").trim();
			if (!target) {
				ctx.ui.notify("Usage: /minimax base-url <url|default>", "error");
				return;
			}
			const config = loadConfig();
			const mm = { ...minimaxConfig(config) };
			if (target === "default" || target === "reset") delete mm.baseUrl;
			else mm.baseUrl = target;
			saveConfig({ ...config, minimax: mm });
			refreshProvider(pi);
			ctx.ui.notify(`MiniMax base URL: ${resolveMiniMaxBaseUrl(mm)}`, "info");
			return;
		}
		if (group === "header" || group === "headers") {
			const name = parts[1]?.trim();
			const value = parts.slice(2).join(" ").trim();
			if (!name) {
				ctx.ui.notify("Usage: /minimax header <name> <value|->", "error");
				return;
			}
			const config = loadConfig();
			const mm = { ...minimaxConfig(config) };
			const headers = { ...(mm.relayHeaders ?? {}) };
			if (!value || value === "-") delete headers[name];
			else headers[name] = value;
			if (Object.keys(headers).length > 0) mm.relayHeaders = headers;
			else delete mm.relayHeaders;
			saveConfig({ ...config, minimax: mm });
			ctx.ui.notify(
				Object.keys(headers).length
					? `Relay headers: ${Object.keys(headers).join(", ")}`
					: "Relay headers cleared.",
				"info",
			);
			return;
		}
		if (group === "limit") {
			const modelId = parts[1]?.trim();
			const limitRaw = parts[2]?.trim();
			const limit = limitRaw ? Number(limitRaw) : NaN;
			if (!modelId || !Number.isFinite(limit) || limit <= 0) {
				ctx.ui.notify("Usage: /minimax limit <modelId> <contextWindow|0-to-clear>", "error");
				return;
			}
			const config = loadConfig();
			const mm = { ...minimaxConfig(config) };
			const limits = { ...(mm.modelContextLimits ?? {}) };
			if (limit === 0) delete limits[modelId];
			else limits[modelId] = Math.floor(limit);
			if (Object.keys(limits).length > 0) mm.modelContextLimits = limits;
			else delete mm.modelContextLimits;
			saveConfig({ ...config, minimax: mm });
			refreshProvider(pi);
			ctx.ui.notify(`Context limit for ${modelId}: ${limit === 0 ? "default" : Math.floor(limit)}`, "info");
			return;
		}
		ctx.ui.notify("Usage: /minimax [show|keys|region|base-url|header|limit]", "error");
	};
}

export default function registerMiniMax(pi: ExtensionAPI): void {
	const config = loadConfig();
	pi.registerProvider(buildProvider(config));

	pi.on("before_provider_headers", (event, ctx) => {
		const provider = ctx.model?.provider;
		if (!provider || !(MINIMAX_PROVIDER_IDS as readonly string[]).includes(provider)) return;
		const headers = collectMiniMaxRelayHeaders(minimaxConfig(loadConfig()));
		for (const [name, value] of Object.entries(headers)) event.headers[name] = value;
	});

	pi.on("after_provider_response", (event, ctx) => {
		const provider = ctx.model?.provider;
		if (!provider || !(MINIMAX_PROVIDER_IDS as readonly string[]).includes(provider)) return;
		const now = Date.now();
		const retryUntil = parseRetryAfter(event.headers, now);
		let action: string | undefined;

		if (event.status >= 200 && event.status < 300) {
			if (provider === MINIMAX_API_PROVIDER_ID && activeKey) {
				pool.served(MINIMAX_API_PROVIDER_ID, activeKey.id);
				action = "served";
			}
		} else if (provider === MINIMAX_API_PROVIDER_ID && activeKey) {
			const reason = classifyKeyFailure(event.status, "");
			if (reason) {
				const until = pool.restKey(MINIMAX_API_PROVIDER_ID, activeKey.id, reason, {
					status: event.status,
					...(retryUntil ? { until: retryUntil } : {}),
				});
				action = `rest:${reason}:${new Date(until).toISOString()}`;
			}
		}
		lastResponse = {
			status: event.status,
			at: now,
			provider,
			...(provider === MINIMAX_API_PROVIDER_ID && activeKey ? { keyId: activeKey.id } : {}),
			...(retryUntil ? { retryAfterUntil: retryUntil } : {}),
			...(action ? { action } : {}),
		};
	});

	pi.registerCommand("minimax", {
		description: "Manage the MiniMax API (mcode) provider: status, keys, region, relay headers",
		handler: commandHandler(pi),
	});
}

export function resetMiniMaxRuntimeForTests(): void {
	activeKey = undefined;
	lastResponse = undefined;
	pool.clearProvider(MINIMAX_API_PROVIDER_ID);
}

export { pool as minimaxKeyPool, MINIMAX_API };
export type { Model };
