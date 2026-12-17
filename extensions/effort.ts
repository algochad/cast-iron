/**
 * /effort — the effort (thinking) level of a role.
 *
 * pi's own /thinking changes the level of the running session and forgets it
 * on the next start. /effort binds the level to a role instead: the session,
 * a mode or an agent role, exactly like /conf binds a model. The binding
 * lives in pdev.json, so it survives a restart and every mode inherits it
 * unless it names its own.
 *
 *   /effort                        pick the level for the current model
 *   /effort <level>                set the session's level
 *   /effort mode <mode> <level>    set a mode's level
 *   /effort agent <role> <level>   set an agent role's level
 *   /effort show                   print every role's level
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { EFFORT_LEVELS, loadConfig, saveConfig, type EffortLevel, type PdevConfig } from "./lib/config";
import { findModel, specOf, storeSpec, supportedLevels } from "./lib/delegation";
import { MODE_IDS, isModeId } from "./lib/modes";
import { SUBAGENT_ROLES, type RoleId } from "./lib/agents";

type Kind = "session" | "mode" | "agent";

function isEffort(value: string): value is EffortLevel {
	return (EFFORT_LEVELS as readonly string[]).includes(value);
}

function isRole(value: string): value is RoleId {
	return (SUBAGENT_ROLES as string[]).includes(value);
}

/** The model whose capabilities decide which levels a role may use. */
function roleModel(config: PdevConfig, kind: Kind, id: string, ctx: ExtensionContext) {
	const named =
		kind === "session"
			? config.session?.model
			: kind === "mode"
				? config.modes?.[id]?.model ?? config.session?.model
				: config.agents?.[id]?.model ?? config.session?.model;
	return named ? findModel(ctx, named) : ctx.model;
}

/** "provider/model" for a message about a role's model. */
function modelLabel(model: { provider: string; id: string } | undefined): string {
	return model ? `${model.provider}/${model.id}` : "the session model";
}

export default function forgeEffort(pi: ExtensionAPI): void {
	/** Store a level for a role and apply it where it takes effect now. */
	const setLevel = async (ctx: ExtensionContext, kind: Kind, id: string, level: EffortLevel) => {
		const config = loadConfig();
		const model = roleModel(config, kind, id, ctx);
		const levels = supportedLevels(model);
		if (!levels.includes(level)) {
			ctx.ui.notify(
				`Forge: ${modelLabel(model)} does not support "${level}" — it supports ${levels.join(", ")}.`,
				"warning",
			);
			return;
		}

		storeSpec(config, kind, id, { effort: level });
		saveConfig(config);

		const label = kind === "session" ? "session" : kind === "mode" ? `${id} mode` : `${id} agents`;
		if (kind === "agent") {
			ctx.ui.notify(`Forge: ${label} → effort ${level}`, "info");
			return;
		}

		// A mode that names its own level wins over the session's.
		const activeMode = config.mode ?? "";
		const modeLevel = config.modes?.[activeMode]?.effort;
		const effective = kind === "session" ? modeLevel ?? level : level;
		if (effective !== level) {
			// The live session keeps the mode's level; the session binding is
			// what the other modes inherit.
			ctx.ui.notify(
				`Forge: session effort → ${level} (the ${activeMode} mode keeps ${effective})`,
				"info",
			);
			return;
		}
		if (kind === "mode" && activeMode !== id) {
			ctx.ui.notify(`Forge: ${label} → effort ${level}`, "info");
			return;
		}
		pi.setThinkingLevel(effective as Parameters<ExtensionAPI["setThinkingLevel"]>[0]);
		ctx.ui.notify(`Forge: ${label} → effort ${level}`, "info");
	};

	/** The picker for the current model. */
	const pick = async (ctx: ExtensionContext) => {
		const model = ctx.model;
		if (!model) {
			ctx.ui.notify("Forge: no model is selected — pick one with /model first.", "warning");
			return;
		}
		const levels = supportedLevels(model);
		if (levels.length <= 1) {
			ctx.ui.notify(`Forge: ${modelLabel(model)} does not do reasoning.`, "warning");
			return;
		}
		const current = ctx.thinkingLevel ?? pi.getThinkingLevel?.();
		const options = levels.map((level) => (level === current ? `${level} · current` : level));
		const picked = await ctx.ui.select(`effort level for ${modelLabel(model)}:`, options);
		if (!picked) return;
		const level = picked.split(" ")[0]?.trim() ?? "";
		if (!isEffort(level)) return;
		await setLevel(ctx, "session", "session", level);
	};

	/** Every role's level, so the bindings are visible in one place. */
	const show = (ctx: ExtensionContext) => {
		const config = loadConfig();
		const lines: string[] = ["Forge effort:"];
		const session = specOf(config, "session", "session");
		lines.push(`  session      ${(session.effort ?? "—").padEnd(8)}${session.effort ? "" : "inherits pi's level"}`);
		for (const mode of MODE_IDS) {
			const effort = specOf(config, "mode", mode).effort ?? "—";
			const own = config.modes?.[mode]?.effort ? "" : "inherits the session";
			lines.push(`  ${mode.padEnd(12)} ${effort.padEnd(8)}${own}`);
		}
		lines.push("Forge agent roles:");
		for (const role of SUBAGENT_ROLES) {
			const effort = specOf(config, "agent", role).effort ?? "—";
			const own = config.agents?.[role]?.effort ? "" : "inherits the session";
			lines.push(`  ${role.padEnd(12)} ${effort.padEnd(8)}${own}`);
		}
		ctx.ui.notify(lines.join("\n"), "info");
	};

	pi.registerCommand("effort", {
		description:
			"Set the effort level of the session, a mode or an agent role (bound like a model role, unlike /thinking)",
		getArgumentCompletions: (prefix: string) => {
			const typed = prefix.trim().split(/\s+/);
			const head = typed[0] ?? "";
			if (typed.length <= 1) {
				const options = [...EFFORT_LEVELS, "show", "mode", "agent"].filter((option) => option.startsWith(head));
				return options.length > 0 ? options.map((value) => ({ value, label: value })) : null;
			}
			if (typed.length === 2) {
				const pool = typed[0] === "mode" ? MODE_IDS : typed[0] === "agent" ? SUBAGENT_ROLES : [];
				const options = pool.filter((option) => option.startsWith(typed[1] ?? ""));
				return options.length > 0 ? options.map((value) => ({ value, label: value })) : null;
			}
			if (typed.length === 3 && (typed[0] === "mode" || typed[0] === "agent")) {
				const options = EFFORT_LEVELS.filter((option) => option.startsWith(typed[2] ?? ""));
				return options.length > 0 ? options.map((value) => ({ value, label: value })) : null;
			}
			return null;
		},
		handler: async (args, ctx) => {
			const parts = args.trim().split(/\s+/).filter(Boolean);
			if (parts.length === 0) {
				await pick(ctx);
				return;
			}
			const [head, ...rest] = parts;

			if (head === "show") {
				show(ctx);
				return;
			}
			if (head === "mode") {
				const [mode, level] = rest;
				if (!mode || !isModeId(mode) || !level || !isEffort(level)) {
					ctx.ui.notify(
						`Forge: use /effort mode <mode> <level> — modes: ${MODE_IDS.join(", ")}, levels: ${EFFORT_LEVELS.join(", ")}.`,
						"warning",
					);
					return;
				}
				await setLevel(ctx, "mode", mode, level);
				return;
			}
			if (head === "agent") {
				const [role, level] = rest;
				if (!role || !isRole(role) || !level || !isEffort(level)) {
					ctx.ui.notify(
						`Forge: use /effort agent <role> <level> — roles: ${SUBAGENT_ROLES.join(", ")}, levels: ${EFFORT_LEVELS.join(", ")}.`,
						"warning",
					);
					return;
				}
				await setLevel(ctx, "agent", role, level);
				return;
			}
			if (isEffort(head)) {
				await setLevel(ctx, "session", "session", head);
				return;
			}
			ctx.ui.notify(
				`Forge: try /effort, /effort <level>, /effort mode <mode> <level>, /effort agent <role> <level> or /effort show.`,
				"warning",
			);
		},
	});
}
