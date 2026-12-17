/**
 * Nexum (Dialagram) router provider + MiniMax on top of it.
 *
 * - `nexum` exposes every model the router serves, discovered live from
 *   GET /v1/models, with a static fallback catalog so the provider is usable
 *   while offline. MiniMax models the router fronts show up here too; pi's
 *   built-in `minimax` provider still serves MiniMax directly.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createProvider, openAICompletionsApi } from "@earendil-works/pi-ai/compat";
import { NEXUM_PROVIDER_ID, ROUTER_BASE_URL, fetchRouterModels, routerEntryToModel, staticModel } from "./lib/router";

/**
 * Router models pi already knows, used as the offline fallback for the router.
 *
 * These are the ids the router served when this list was last checked; the
 * live catalog always wins when the router is reachable. The "-thinking"
 * variants are the ones that reason — a plain variant ignores the effort
 * level entirely.
 */
const ROUTER_FALLBACK = [
	{ id: "qwen-3.8-max-thinking", name: "Qwen 3.8 Max (thinking)", contextWindow: 500000, maxTokens: 16000 },
	{ id: "qwen-3.8-max", name: "Qwen 3.8 Max", contextWindow: 500000, maxTokens: 16000 },
	{ id: "qwen-3.7-max-thinking", name: "Qwen 3.7 Max (thinking)", contextWindow: 500000, maxTokens: 16000 },
	{ id: "qwen-3.7-plus-thinking", name: "Qwen 3.7 Plus (thinking)", contextWindow: 500000, maxTokens: 16000 },
	{ id: "qwen-4-max-thinking", name: "Qwen 4 Max (thinking)", contextWindow: 500000, maxTokens: 16000 },
	{ id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", contextWindow: 500000, maxTokens: 16000 },
	{ id: "nexum-router", name: "Nexum Router", contextWindow: 500000, maxTokens: 16000 },
	{ id: "xiaomi-mimo-2.6", name: "Xiaomi MiMo 2.6", contextWindow: 500000, maxTokens: 16000 },
];

function credentialKey(credential: unknown): string | undefined {
	if (!credential || typeof credential !== "object") return undefined;
	const key = (credential as { key?: unknown }).key;
	return typeof key === "string" && key.length > 0 ? key : undefined;
}

export default function registerProviders(pi: ExtensionAPI): void {
	pi.registerProvider(
		createProvider({
			id: NEXUM_PROVIDER_ID,
			name: "Nexum (Dialagram)",
			baseUrl: ROUTER_BASE_URL,
			auth: {
				apiKey: {
					name: "Nexum (Dialagram) API key",
					async login(interaction) {
						interaction.notify({ type: "progress", message: "Paste a Nexum/Dialagram API key (dgr_…)" });
						const raw = await interaction.prompt({
							type: "secret",
							message: "Nexum API key",
							placeholder: "dgr_live_…",
						});
						const key = raw.trim();
						if (!key) throw new Error("No API key provided");
						interaction.notify({ type: "progress", message: "Validating the key against the Dialagram router…" });
						await fetchRouterModels(key, interaction.signal);
						interaction.notify({ type: "progress", message: "Key accepted" });
						return { type: "api_key", key };
					},
					async resolve({ ctx, credential }) {
						const stored = credentialKey(credential);
						const env = await ctx.env("NEXUM_API_KEY");
						const key = stored ?? env;
						if (!key) return undefined;
						return { auth: { apiKey: key }, source: stored ? "stored API key" : "NEXUM_API_KEY" };
					},
				},
			},
			models: ROUTER_FALLBACK.map((model) =>
				staticModel(NEXUM_PROVIDER_ID, model.id, model.name, model.contextWindow, model.maxTokens, ["text", "image"]),
			),
			fetchModels: async (context) => {
				const key = credentialKey(context.credential) ?? process.env.NEXUM_API_KEY;
				if (!key) return [];
				const entries = await fetchRouterModels(key, context.signal);
				return entries
					.map((entry) => routerEntryToModel(entry, NEXUM_PROVIDER_ID))
					.filter((model) => model.id.length > 0);
			},
			api: openAICompletionsApi(),
		}),
	);

}
