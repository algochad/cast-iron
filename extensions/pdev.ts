/**
 * pdev bundle control: status of every bundled plugin, the Claude Code look
 * toggle, the ponytail default, and the bundled OpenSpec CLI.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import {
	loadConfig,
	readPonytailDefaultMode,
	saveConfig,
	writePonytailDefaultMode,
	type PonytailMode,
} from "./lib/config";
import { formatModelSpec } from "./lib/delegation";
import { SUBAGENT_ROLES, budgetFor } from "./lib/agents";
import { DEFAULT_BRAND } from "./forge-look";

const BUNDLED = [
	{ name: "@tintinweb/pi-subagents", what: "Claude Code style sub-agents and workflows" },
	{ name: "@narumitw/pi-plan-mode", what: "Codex style /plan mode with plan review" },
	{ name: "pi-mcp-extension", what: "MCP client (stdio, SSE, streamable HTTP, OAuth)" },
	{ name: "@boozedog/pi-codemode", what: "codemode: typed TypeScript tool execution" },
	{ name: "@dietrichgebert/ponytail", what: "ponytail: the lazy senior dev ruleset" },
	{ name: "openspec-pi", what: "OpenSpec spec-driven development" },
	{ name: "billion-context-pi", what: "context compression: compress / decompress / search_context" },
	{ name: "@fission-ai/openspec", what: "OpenSpec CLI (bundled, no global install needed)" },
];

function bundleRoot(): string | undefined {
	try {
		const url = import.meta.url;
		if (!url.startsWith("file://")) return undefined;
		return dirname(dirname(fileURLToPath(url)));
	} catch {
		return undefined;
	}
}

/** Put the bundled OpenSpec CLI on PATH so it works without a global install. */
function ensureOpenspecOnPath(): string | undefined {
	const config = loadConfig();
	if (config.openspec?.preferGlobalCli || process.env.PDEV_OPENSPEC === "global") return undefined;
	const root = bundleRoot();
	if (!root) return undefined;
	const bin = join(root, "node_modules", ".bin");
	if (!existsSync(bin)) return undefined;
	const current = process.env.PATH ?? "";
	if (current.split(":").includes(bin)) return bin;
	process.env.PATH = bin + ":" + current;
	return bin;
}

function packageJson(): { dependencies?: Record<string, string> } {
	try {
		const root = bundleRoot();
		if (!root) return {};
		return JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
	} catch {
		return {};
	}
}

export default function pdevExtension(pi: ExtensionAPI): void {
	pi.on("session_start", async (_event, ctx) => {
		const bin = ensureOpenspecOnPath();
		if (bin && ctx.hasUI) {
			const brand =
				process.env.PDEV_BRAND ?? process.env.CASTIRON_BRAND ?? loadConfig().brand ?? DEFAULT_BRAND;
			ctx.ui.setStatus("forge", ctx.ui.theme.fg("dim", brand));
		}
	});

	/** The bundle status, under its Forge name and its old one. */
	const status = async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
			const sub = args.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
			const config = loadConfig();

			if (sub === "brand") {
				const name = args.trim().split(/\s+/).slice(1).join(" ");
				if (!name) {
					ctx.ui.notify("Usage: /forge brand <name>", "warning");
					return;
				}
				const brandConfig = loadConfig();
				brandConfig.brand = name;
				saveConfig(brandConfig);
				ctx.ui.notify("Brand set to " + name + ". Restart pi to see it.", "info");
				return;
			}

			if (sub === "mode") {
				const target = args.trim().split(/\s+/)[1]?.toLowerCase();
				if (!target) {
					ctx.ui.notify("Usage: /forge mode chat|plan|dev|general|ops|secops", "warning");
					return;
				}
				pi.events.emit("pdev:mode-request", { mode: target });
				return;
			}

			if (sub === "look") {
				const mode = args.trim().split(/\s+/)[1]?.toLowerCase();
				const value = mode === "on" ? "on" : mode === "off" ? "off" : config.look === "off" ? "on" : "off";
				config.look = value;
				saveConfig(config);
				ctx.ui.notify("Claude Code look " + value + ".", "info");
				return;
			}

			if (sub === "ponytail") {
				const mode = args.trim().split(/\s+/)[1]?.toLowerCase() as PonytailMode | undefined;
				if (mode === "off" || mode === "lite" || mode === "full" || mode === "ultra") {
					writePonytailDefaultMode(mode);
					ctx.ui.notify("ponytail default set to " + mode + ".", "info");
				} else {
					ctx.ui.notify("Usage: /forge ponytail off|lite|full|ultra", "warning");
				}
				return;
			}

			const dependencies = packageJson().dependencies ?? {};
			const brand =
				process.env.PDEV_BRAND ?? process.env.CASTIRON_BRAND ?? config.brand ?? DEFAULT_BRAND;
			const lines: string[] = [brand + " bundle:"];
			for (const plugin of BUNDLED) {
				lines.push("  • " + plugin.name + " — " + plugin.what + " (" + (dependencies[plugin.name] ?? "bundled") + ")");
			}
			lines.push("  • providers — nexum (Dialagram router; MiniMax models the router fronts come with it), minimax-api");
			lines.push("  • look — " + (config.look === "off" ? "off" : "on"));
			lines.push("  • brand — " + brand);
			const activeMode = config.mode ?? "dev";
			lines.push("  • mode — " + activeMode);
			lines.push("  • ponytail — " + (readPonytailDefaultMode() ?? "full (ponytail default)"));

			// Model roles: what each mode and agent role is bound to.
			const sessionSpec = formatModelSpec({ model: config.session?.model, effort: config.session?.effort });
			lines.push("  • session model — " + sessionSpec);
			const modeSpec = formatModelSpec({
				model: config.modes?.[activeMode]?.model ?? config.session?.model,
				effort: config.modes?.[activeMode]?.effort ?? config.session?.effort,
			});
			lines.push("  • " + activeMode + " mode model — " + modeSpec);
			const budgets = SUBAGENT_ROLES
				.map((role) => ({ role, max: budgetFor(config, activeMode, role) }))
				.filter((entry) => entry.max > 0)
				.map((entry) => entry.max + "\u00d7" + entry.role);
			lines.push("  • " + activeMode + " mode agents — " + (budgets.length > 0 ? budgets.join(", ") : "none"));

			const nexumAuth = ctx.modelRegistry.getProviderAuthStatus("nexum");
			lines.push("  • nexum auth — " + (nexumAuth.configured ? "configured" : "not configured (run /login nexum)"));

			const themeNames = ctx.ui.getAllThemes().map((theme) => theme.name);
			lines.push("  • theme — " + (ctx.ui.theme.name ?? "unknown") + (themeNames.includes("forge") ? " (forge loaded)" : ""));

			const openspec = await pi.exec("openspec", ["--version"], { timeout: 15_000 }).catch(() => undefined);
			lines.push("  • openspec CLI — " + (openspec?.stdout?.trim() || "not found on PATH"));

			const models = ctx.modelRegistry.getAll();
			const nexumModels = models.filter((model) => model.provider === "nexum").length;
			const builtinMinimax = models.filter((model) => model.provider === "minimax").length;
			lines.push("  • models — nexum: " + nexumModels + ", pi's built-in minimax: " + builtinMinimax);
			lines.push("  • active tools — " + pi.getActiveTools().join(", "));

			ctx.ui.notify(lines.join("\n"), "info");
	};

	pi.registerCommand("forge", {
		description: "Forge bundle status: plugins, providers, look and ponytail",
		handler: status,
	});
	pi.registerCommand("pdev", {
		description: "Alias for /forge",
		handler: status,
	});
}
