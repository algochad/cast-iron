/**
 * Forge operating modes.
 *
 * /pdev-mode            pick a mode
 * /pdev-mode plan       switch to a mode by name
 * Ctrl+Tab              cycle through the modes
 * pi --pdev-mode ops    start in a mode
 *
 * Read-only modes (chat, plan) strip the tools that can change anything and
 * block anything that slips through. Ops and SecOps ask before a destructive
 * command runs.
 *
 * Every mode delegates work: it has a session model, an effort level and a
 * budget of concurrent subagents per role. Both are configured with /conf.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadConfig, saveConfig, type PdevConfig } from "./lib/config";
import { applyModelSpec, type ModelSpec } from "./lib/delegation";
import { MODES, MODE_IDS, isDestructiveCommand, isModeId, type ModeDefinition, type ModeId } from "./lib/modes";
import {
	ROLES,
	RoleTracker,
	SUBAGENT_ROLES,
	budgetFor,
	typeFor,
	type RoleId,
	type SubagentInfoLike,
} from "./lib/agents";

const MODE_CHANNEL = "pdev:mode-request";

type Effort = Parameters<ExtensionAPI["setThinkingLevel"]>[0];
type ModelArg = Parameters<ExtensionAPI["setModel"]>[0];

/**
 * Every agent type Forge may spawn, mapped to its role.
 *
 * Both the defaults and the per-mode overrides are included: an agent that
 * was started under one mode still has to be tracked when it finishes, even
 * if the session moved on to another mode in the meantime.
 */
export function roleForType(config: PdevConfig, type: string): RoleId | undefined {
	const wanted = type.trim().toLowerCase();
	if (!wanted) return undefined;
	for (const role of SUBAGENT_ROLES) {
		if (ROLES[role].agentType.toLowerCase() === wanted) return role;
	}
	for (const mode of MODE_IDS) {
		for (const role of SUBAGENT_ROLES) {
			const override = config.modes?.[mode]?.agents?.[role]?.type;
			if (override && override.trim().toLowerCase() === wanted) return role;
		}
	}
	return undefined;
}

export default function pdevModes(pi: ExtensionAPI): void {
	let mode: ModeId = "dev";
	let userTools: string[] | undefined;
	const tracker = new RoleTracker();

	const definition = (): ModeDefinition => MODES[mode];

	const allowedTools = (config: PdevConfig): string[] => {
		const def = definition();
		if (def.tools === "all") return [];
		const allowed = new Set(def.tools);
		// A mode that delegates to subagents needs the Agent tool, even when the
		// mode itself is read-only.
		for (const role of SUBAGENT_ROLES) {
			if (budgetFor(config, mode, role) > 0) allowed.add("Agent");
		}
		return [...allowed];
	};

	const applyTools = () => {
		const def = definition();
		if (def.tools === "all") {
			if (userTools) pi.setActiveTools(userTools);
			return;
		}
		if (!userTools) userTools = pi.getActiveTools();
		const allowed = new Set(allowedTools(loadConfig()));
		const active = pi.getAllTools()
			.filter((tool) => allowed.has(tool.name))
			.map((tool) => tool.name);
		pi.setActiveTools(active);
	};

	/** The line the mode contributes to the system prompt. */
	const guidance = (config: PdevConfig): string => {
		const lines = [definition().guidance];
		const delegations = SUBAGENT_ROLES
			.map((role) => ({ role, max: budgetFor(config, mode, role), type: typeFor(config, mode, role) }))
			.filter((entry) => entry.max > 0);
		if (delegations.length > 0) {
			const parts = delegations.map((entry) => `${entry.max}× ${entry.type}`);
			const names = delegations.map((entry) => entry.type).join('" or "');
			lines.push(
				`You are the session agent (1× session). You may run at most ${parts.join(", ")} in parallel.`,
				`Spawn them with the Agent tool and subagent_type: "${names}" — these Forge agent types are the only ones allowed in this mode.`,
				"Keep working in the session while your subagents run; collect their results before you report.",
			);
		} else {
			lines.push("This mode runs no subagents: do the work in the session yourself.");
		}
		return lines.join("\n");
	};

	/**
	 * The mode's binding, falling back to the session role.
	 *
	 * A mode that names no model keeps the session's; a mode that names no
	 * effort keeps the session's level. That mirrors omp's model roles, where
	 * the role's value wins and the session default fills the gaps.
	 */
	const effectiveSpec = (config: PdevConfig): ModelSpec => {
		const session = config.session ?? {};
		const modeConfig = config.modes?.[mode] ?? {};
		return {
			model: modeConfig.model ?? session.model,
			effort: modeConfig.effort ?? session.effort,
		};
	};

	/** Apply the mode's model and effort level to the session. */
	const applyDelegation = async (ctx?: ExtensionContext) => {
		if (!ctx) return;
		const spec = effectiveSpec(loadConfig());
		if (!spec.model && !spec.effort) return;
		const problem = await applyModelSpec(pi, ctx, spec);
		if (problem) {
			ctx.ui?.notify?.(`Forge: ${problem} — keeping the current model.`, "warning");
		}
	};

	const applyMode = async (next: ModeId, ctx?: ExtensionContext) => {
		mode = next;
		const config = loadConfig();
		config.mode = next;
		saveConfig(config);
		applyTools();
		await applyDelegation(ctx);
		ctx?.ui?.notify?.(`Forge mode: ${MODES[next].label} — ${MODES[next].summary}`, "info");
	};

	const updateStatus = (ctx?: ExtensionContext) => {
		const config = loadConfig();
		const budget = SUBAGENT_ROLES
			.map((role) => ({ role, max: budgetFor(config, mode, role) }))
			.filter((entry) => entry.max > 0)
			.map((entry) => `${entry.max}×${entry.role}`)
			.join(" ");
		const modeConfig = config.modes?.[mode];
		const parts = [`mode: ${MODES[mode].label}`];
		if (budget) parts.push(budget);
		if (modeConfig?.effort) parts.push(modeConfig.effort);
		ctx?.ui?.setStatus?.("pdev-mode", ctx.ui.theme.fg("dim", parts.join(" · ")));
	};

	pi.on("session_start", async (_event, ctx) => {
		const flag = pi.getFlag("pdev-mode");
		const persisted = loadConfig().mode;
		const initial = typeof flag === "string" && isModeId(flag.trim().toLowerCase())
			? (flag.trim().toLowerCase() as ModeId)
			: persisted && isModeId(persisted)
				? persisted
				: "dev";
		mode = initial;
		applyTools();
		await applyDelegation(ctx);
		updateStatus(ctx);
	});

	pi.on("before_agent_start", async (event) => {
		const text = guidance(loadConfig());
		const sections = event?.systemPromptOptions?.sections;
		if (sections && typeof sections === "object") {
			sections.pdev_mode = text;
			return;
		}
		const base = event?.systemPrompt ?? "";
		return { systemPrompt: `${base}\n\n${text}` };
	});

	pi.on("tool_call", async (event, ctx) => {
		const def = definition();
		const config = loadConfig();

		if (event.toolName === "Agent" || event.toolName === "SubagentWorkflow") {
			const governed = SUBAGENT_ROLES.some((role) => budgetFor(config, mode, role) > 0);
			if (event.toolName === "SubagentWorkflow") {
				if (governed) {
					return {
						block: true,
						reason:
							`Forge ${def.id} mode governs agent concurrency, and a workflow script spawns agents behind its back. `
							+ `Spawn parallel Agent calls instead (allowed here: ${allowedAgentTypes(config).join(", ")}).`,
					};
				}
				return;
			}

			const input = event.input as { subagent_type?: string; model?: string; thinking?: string };
			const requested = String(input.subagent_type ?? "").trim();
			const role = roleForType(config, requested);
			if (!role) {
				const allowed = allowedAgentTypes(config);
				if (allowed.length === 0) {
					return {
						block: true,
						reason: `Forge ${def.id} mode runs no subagents.`,
					};
				}
				return {
					block: true,
					reason:
						`Forge ${def.id} mode does not allow "${requested || "general-purpose"}" agents. `
						+ `Allowed here: ${allowed.join(", ")}.`,
				};
			}

			const budget = budgetFor(config, mode, role);
			if (budget <= 0) {
				return {
					block: true,
					reason: `Forge ${def.id} mode does not allow ${role} agents.`,
				};
			}

			const live = tracker.liveCount(role);
			if (live >= budget) {
				return {
					block: true,
					reason:
						`Forge ${def.id} mode allows at most ${budget} ${role} agent${budget === 1 ? "" : "s"} at a time (${live} running). `
						+ `Wait for one to finish, or raise the budget with /conf budget ${mode} ${role} <n>.`,
				};
			}

			// Model and effort delegation for this role.
			const roleConfig = config.agents?.[role];
			if (roleConfig?.model) input.model = roleConfig.model;
			if (roleConfig?.effort) input.thinking = roleConfig.effort;

			tracker.requestApproved(role);
			return;
		}

		if (def.tools !== "all") {
			if (!def.tools.includes(event.toolName)) {
				return {
					block: true,
					reason: `Forge ${def.id} mode is read-only: ${event.toolName} is not available. Switch to dev or general mode to make changes.`,
				};
			}
			return;
		}
		if (!def.confirmDestructive) return;
		if (event.toolName !== "bash" && event.toolName !== "powershell") return;
		const command = String((event.input as { command?: unknown } | undefined)?.command ?? "");
		if (!isDestructiveCommand(command)) return;
		const ok = await ctx.ui.confirm(
			`Forge ${def.id}: destructive command?`,
			`This command looks destructive:\n\n  $ ${command}\n\nRun it anyway?`,
		);
		if (!ok) {
			return { block: true, reason: `Blocked by Forge ${def.id} mode: the user declined the destructive command.` };
		}
	});

	/** The agent types this mode allows, with their budgets. */
	const allowedAgentTypes = (config: PdevConfig): string[] =>
		SUBAGENT_ROLES
			.map((role) => ({ role, max: budgetFor(config, mode, role), type: typeFor(config, mode, role) }))
			.filter((entry) => entry.max > 0)
			.map((entry) => `${entry.type} (${entry.role}, max ${entry.max})`);

	pi.registerFlag("pdev-mode", {
		description: `Start in a Forge mode (${MODE_IDS.join(", ")})`,
		type: "string",
	});

	pi.registerCommand("pdev-mode", {
		description: "Pick or set the Forge mode (chat, plan, dev, general, ops, secops)",
		getArgumentCompletions: (prefix: string) => {
			const typed = prefix.trim().toLowerCase();
			const items = MODE_IDS.filter((id) => id.startsWith(typed)).map((id) => ({ value: id, label: id }));
			return items.length > 0 ? items : null;
		},
		handler: async (args, ctx) => {
			const requested = args.trim().toLowerCase();
			if (!requested) {
				const choice = await ctx.ui.select("Forge mode:", MODE_IDS.map((id) => `${id} — ${MODES[id].summary}`));
				if (!choice) return;
				const id = choice.split(" — ")[0]?.trim() as ModeId | undefined;
				if (id && isModeId(id)) {
					await applyMode(id, ctx);
					updateStatus(ctx);
				}
				return;
			}
			if (!isModeId(requested)) {
				ctx.ui.notify(`Unknown Forge mode: ${requested}. Use one of ${MODE_IDS.join(", ")}.`, "warning");
				return;
			}
			await applyMode(requested, ctx);
			updateStatus(ctx);
		},
	});

	/** Ctrl+Tab cycles through the modes in order. */
	pi.registerShortcut("ctrl+tab", {
		description: "Cycle through the Forge modes",
		handler: async (ctx) => {
			const index = MODE_IDS.indexOf(mode);
			const next = MODE_IDS[(index + 1) % MODE_IDS.length];
			await applyMode(next, ctx);
			updateStatus(ctx);
		},
	});

	/** Track live subagents so the per-role budgets hold. */
	pi.events.on("subagents:created", (payload) => {
		const info = payload as SubagentInfoLike;
		const config = loadConfig();
		const role = info?.type ? roleForType(config, info.type) : undefined;
		if (!role || !info?.id) return;
		tracker.started(info.id, role);
	});

	pi.events.on("subagents:completed", (payload) => {
		const info = payload as SubagentInfoLike;
		if (info?.id) tracker.finished(info.id);
	});

	pi.events.on("subagents:failed", (payload) => {
		const info = payload as SubagentInfoLike;
		const config = loadConfig();
		const role = info?.type ? roleForType(config, info.type) : undefined;
		if (!role) return;
		tracker.failed(role, info?.id);
	});

	/** A budget changed in /conf: the allowed tool set may have changed with it. */
	pi.events.on("pdev:budget", () => {
		applyTools();
	});

	/** /Forge mode <id> routes through the same event bus. */
	pi.events.on(MODE_CHANNEL, (data) => {
		const requested = (data as { mode?: string } | undefined)?.mode?.trim().toLowerCase();
		if (!requested || !isModeId(requested)) return;
		void applyMode(requested);
	});
}
