/**
 * /conf — Forge model roles.
 *
 * The layout follows omp's model roles: every role (the session, a mode, an
 * agent role) is bound to one "provider/model:effort" value.
 *
 *   /conf                              open the model-role table
 *   /conf show                         print the table
 *   /conf role <session|mode> <value>  bind a role: "provider/model:effort"
 *   /conf agent <role> <value>         bind an agent role
 *   /conf budget <mode> <role> <n>     set the concurrency budget
 *   /conf reset                        drop every override
 *
 * "—" clears the binding and keeps whatever the session runs on.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	EFFORT_LEVELS,
	loadConfig,
	saveConfig,
	type EffortLevel,
	type PdevConfig,
	type PdevModeConfig,
	type PdevRoleConfig,
} from "./lib/config";
import {
	applyModelSpec,
	findModel,
	formatModelSpec,
	INHERIT,
	parseModelSpec,
	specOf,
	storeSpec,
	supportedLevels,
	type ModelSpec,
} from "./lib/delegation";
import { MODE_IDS, MODES, isModeId, type ModeId } from "./lib/modes";
import { DEFAULT_BUDGETS, ROLES, ROLE_IDS, SUBAGENT_ROLES, type RoleId } from "./lib/agents";

function isRole(value: string): value is RoleId {
	return (ROLE_IDS as string[]).includes(value);
}

function modelId(model: { provider: string; id: string }): string {
	return `${model.provider}/${model.id}`;
}

function budgetOf(config: PdevConfig, mode: string, role: string): number {
	const override = config.modes?.[mode]?.agents?.[role]?.max;
	if (typeof override === "number") return override;
	return DEFAULT_BUDGETS[mode as ModeId]?.[role as RoleId] ?? 0;
}

/** The model-role table, in omp's style. */
function table(config: PdevConfig): string {
	const lines: string[] = ["Forge model roles:"];
	const session = formatModelSpec(specOf(config, "session", "session"));
	lines.push(`  session      ${session.padEnd(34)}${session === "—" ? "keeps the pi session model" : "the live session model"}`);
	for (const mode of MODE_IDS) {
		const spec = formatModelSpec(specOf(config, "mode", mode));
		const budgets = SUBAGENT_ROLES
			.map((role) => ({ role, max: budgetOf(config, mode, role) }))
			.filter((entry) => entry.max > 0)
			.map((entry) => `${entry.max}×${entry.role}`);
		const agents = budgets.length > 0 ? budgets.join(" ") : "no agents";
		lines.push(`  ${mode.padEnd(12)} ${spec.padEnd(34)}${agents}`);
	}
	lines.push("Forge agent roles:");
	for (const role of SUBAGENT_ROLES) {
		const spec = formatModelSpec(specOf(config, "agent", role));
		lines.push(`  ${role.padEnd(12)} ${spec.padEnd(34)}${ROLES[role].agentType}`);
	}
	return lines.join("\n");
}

export default function pdevConf(pi: ExtensionAPI): void {
	/** Pick a model, then an effort the model actually supports. */
	const pickSpec = async (ctx: ExtensionContext, title: string, current: ModelSpec): Promise<ModelSpec | undefined> => {
		const models = ctx.modelRegistry?.getAvailable?.() ?? [];
		const options = [INHERIT, ...models.map((model) => modelId(model)).sort((a, b) => a.localeCompare(b))];
		const picked = await ctx.ui.select(title, options);
		if (picked === undefined) return undefined;
		if (picked === INHERIT) return { model: undefined, effort: undefined };

		const model = findModel(ctx, picked);
		const levels = supportedLevels(model);
		const level = await ctx.ui.select(`effort level for ${picked}:`, [
			INHERIT,
			...levels.filter((candidate) => candidate !== "off" || current.effort !== undefined),
		]);
		if (level === undefined) return undefined;
		if (level === INHERIT) return { model: picked, effort: undefined };
		return { model: picked, effort: level as EffortLevel };
	};

	/** Apply a role's binding when it is the live one. */
	const applyNow = async (ctx: ExtensionContext, kind: "session" | "mode" | "agent", id: string) => {
		const config = loadConfig();
		if (kind === "agent") return;
		const active = kind === "session" || config.mode === id;
		if (!active) return;
		const spec = kind === "session"
			? specOf(config, "session", "session")
			: { model: config.modes?.[id]?.model ?? config.session?.model, effort: config.modes?.[id]?.effort ?? config.session?.effort };
		const problem = await applyModelSpec(pi, ctx, spec);
		if (problem) ctx.ui.notify(`Forge: ${problem}.`, "warning");
	};

	const bind = async (ctx: ExtensionContext, kind: "session" | "mode" | "agent", id: string, spec: ModelSpec) => {
		const config = loadConfig();
		storeSpec(config, kind, id, spec);
		saveConfig(config);
		await applyNow(ctx, kind, id);
		const label = kind === "session" ? "session" : kind === "mode" ? `${id} mode` : `${id} agents`;
		ctx.ui.notify(`Forge ${label} → ${formatModelSpec(spec)}`, "info");
	};

	const setBudget = async (ctx: ExtensionContext, mode: string, role: string, max: number) => {
		const config = loadConfig();
		if (!config.modes) config.modes = {};
		if (!config.modes[mode]) config.modes[mode] = {};
		const modeConfig: PdevModeConfig = config.modes[mode];
		if (!modeConfig.agents) modeConfig.agents = {};
		modeConfig.agents[role] = { ...(modeConfig.agents[role] ?? {}), max };
		saveConfig(config);
		pi.events.emit("pdev:budget", { mode, role, max });
		ctx.ui.notify(`Forge ${mode} mode → ${role}: max ${max}`, "info");
	};

	const menu = async (ctx: ExtensionContext) => {
		const choice = await ctx.ui.select("Forge model roles:", [
			"Model roles (session + modes)",
			"Agent roles",
			"Agent budgets",
			"Show configuration",
			"Reset to defaults",
		]);
		if (!choice) return;

		if (choice === "Show configuration") {
			ctx.ui.notify(table(loadConfig()), "info");
			return;
		}
		if (choice === "Reset to defaults") {
			const config = loadConfig();
			delete config.modes;
			delete config.agents;
			delete config.session;
			saveConfig(config);
			ctx.ui.notify("Forge model roles reset to the built-in defaults.", "info");
			return;
		}
		if (choice === "Agent budgets") {
			const mode = await ctx.ui.select("Forge mode:", MODE_IDS.map((id) => `${id} — ${MODES[id].summary}`));
			if (!mode) return;
			const modeId = mode.split(" — ")[0]?.trim() ?? mode;
			if (!isModeId(modeId)) return;
			const role = await ctx.ui.select("Forge agent role:", SUBAGENT_ROLES.map((id) => `${id} — ${ROLES[id].purpose}`));
			if (!role) return;
			const roleId = role.split(" — ")[0]?.trim() ?? role;
			if (!isRole(roleId)) return;
			const current = budgetOf(loadConfig(), modeId, roleId);
			const answer = await ctx.ui.input(`max concurrent ${roleId} agents in ${modeId} mode:`, String(current));
			if (answer === undefined) return;
			const max = Number.parseInt(answer.trim(), 10);
			if (!Number.isFinite(max) || max < 0) {
				ctx.ui.notify("Forge: the budget must be a number of 0 or more.", "warning");
				return;
			}
			await setBudget(ctx, modeId, roleId, max);
			return;
		}
		if (choice === "Agent roles") {
			const role = await ctx.ui.select("Forge agent role:", SUBAGENT_ROLES.map((id) => `${id} — ${ROLES[id].purpose}`));
			if (!role) return;
			const roleId = role.split(" — ")[0]?.trim() ?? role;
			if (!isRole(roleId)) return;
			const config = loadConfig();
			const spec = await pickSpec(ctx, `model for ${roleId} agents:`, specOf(config, "agent", roleId));
			if (!spec) return;
			await bind(ctx, "agent", roleId, spec);
			return;
		}
		// Model roles: the session and every mode.
		const config = loadConfig();
		const options = [
			`session — ${formatModelSpec(specOf(config, "session", "session"))}`,
			...MODE_IDS.map((mode) => `${mode} — ${formatModelSpec(specOf(config, "mode", mode))}`),
		];
		const picked = await ctx.ui.select("Forge model role:", options);
		if (!picked) return;
		const id = picked.split(" — ")[0]?.trim() ?? picked;
		const kind: "session" | "mode" = id === "session" ? "session" : "mode";
		if (kind === "mode" && !isModeId(id)) return;
		const current = specOf(config, kind, id);
		const spec = await pickSpec(ctx, `model for ${id}:`, current);
		if (!spec) return;
		await bind(ctx, kind, id, spec);
	};

	pi.registerCommand("conf", {
		description: "Forge model roles: bind a model and an effort level to the session, a mode or an agent role",
		getArgumentCompletions: (prefix: string) => {
			const typed = prefix.trim().split(/\s+/);
			if (typed.length <= 1) {
				const options = ["show", "reset", "role", "agent", "budget", "session"]
					.filter((option) => option.startsWith(typed[0] ?? ""))
					.map((option) => ({ value: option, label: option }));
				return options.length > 0 ? options : null;
			}
			if (typed[0] === "role" || typed[0] === "session") {
				const options = ["session", ...MODE_IDS]
					.filter((option) => option.startsWith(typed[1] ?? ""))
					.map((option) => ({ value: option, label: option }));
				return options.length > 0 ? options : null;
			}
			if (typed[0] === "agent") {
				const options = SUBAGENT_ROLES
					.filter((option) => option.startsWith(typed[1] ?? ""))
					.map((option) => ({ value: option, label: option }));
				return options.length > 0 ? options : null;
			}
			if (typed[0] === "budget") {
				const options = MODE_IDS
					.filter((option) => option.startsWith(typed[1] ?? ""))
					.map((option) => ({ value: option, label: option }));
				return options.length > 0 ? options : null;
			}
			return null;
		},
		handler: async (args, ctx) => {
			const parts = args.trim().split(/\s+/).filter(Boolean);
			if (parts.length === 0) {
				await menu(ctx);
				return;
			}
			const [head, ...rest] = parts;

			if (head === "show") {
				ctx.ui.notify(table(loadConfig()), "info");
				return;
			}
			if (head === "reset") {
				const config = loadConfig();
				delete config.modes;
				delete config.agents;
				delete config.session;
				saveConfig(config);
				ctx.ui.notify("Forge model roles reset to the built-in defaults.", "info");
				return;
			}
			if (head === "session") {
				const spec = rest.length > 0 ? parseModelSpec(rest.join(" ")) : await pickSpec(ctx, "model for the session:", specOf(loadConfig(), "session", "session"));
				if (!spec) return;
				await bind(ctx, "session", "session", spec);
				return;
			}
			if (head === "role") {
				const [id, ...value] = rest;
				if (!id || (id !== "session" && !isModeId(id))) {
					ctx.ui.notify(`Forge: unknown role "${id ?? ""}". Use session or one of ${MODE_IDS.join(", ")}.`, "warning");
					return;
				}
				const kind: "session" | "mode" = id === "session" ? "session" : "mode";
				const spec = value.length > 0 ? parseModelSpec(value.join(" ")) : await pickSpec(ctx, `model for ${id}:`, specOf(loadConfig(), kind, id));
				if (!spec) return;
				await bind(ctx, kind, id, spec);
				return;
			}
			if (head === "agent") {
				const [role, ...value] = rest;
				if (!role || !isRole(role)) {
					ctx.ui.notify(`Forge: unknown agent role "${role ?? ""}". Use one of ${SUBAGENT_ROLES.join(", ")}.`, "warning");
					return;
				}
				const spec = value.length > 0 ? parseModelSpec(value.join(" ")) : await pickSpec(ctx, `model for ${role} agents:`, specOf(loadConfig(), "agent", role));
				if (!spec) return;
				await bind(ctx, "agent", role, spec);
				return;
			}
			if (head === "budget") {
				const [mode, role, value] = rest;
				if (!mode || !isModeId(mode) || !role || !isRole(role)) {
					ctx.ui.notify(`Forge: use /conf budget <mode> <role> <n> — modes: ${MODE_IDS.join(", ")}, roles: ${SUBAGENT_ROLES.join(", ")}.`, "warning");
					return;
				}
				const max = Number.parseInt(String(value ?? ""), 10);
				if (!Number.isFinite(max) || max < 0) {
					ctx.ui.notify("Forge: the budget must be a number of 0 or more.", "warning");
					return;
				}
				await setBudget(ctx, mode, role, max);
				return;
			}
			ctx.ui.notify("Forge: try /conf show, /conf role <session|mode>, /conf agent <role>, /conf budget or /conf reset.", "warning");
		},
	});
}
