/**
 * Model delegation: how a role (a pdev mode, an agent role, or the session
 * itself) is bound to a model and an effort level.
 *
 * The value format follows omp's model roles: "provider/model:effort", e.g.
 * "nexum/qwen-3.8-max:high". A role without a model keeps whatever the
 * session runs on; a role without an effort keeps the session's level.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { EFFORT_LEVELS, type EffortLevel, type PdevConfig } from "./config";

/** Sentinel used in pickers for "do not set this". */
export const INHERIT = "— inherit —";

export interface ModelSpec {
	model?: string;
	effort?: EffortLevel;
}

/** Split "provider/model:effort" into its parts. A bare model keeps the effort. */
export function parseModelSpec(value: string): ModelSpec {
	const trimmed = value.trim();
	if (!trimmed || trimmed === INHERIT) return {};
	const separator = trimmed.lastIndexOf(":");
	if (separator > 0) {
		const suffix = trimmed.slice(separator + 1).trim().toLowerCase();
		const base = trimmed.slice(0, separator).trim();
		if (base && (EFFORT_LEVELS as readonly string[]).includes(suffix)) {
			return { model: base, effort: suffix as EffortLevel };
		}
	}
	return { model: trimmed };
}

/** Render a role's binding the way omp writes it: "provider/model:effort". */
export function formatModelSpec(spec: ModelSpec): string {
	if (!spec.model) return "—";
	return spec.effort ? `${spec.model}:${spec.effort}` : spec.model;
}

/**
 * The effort levels a model actually supports.
 *
 * pi clamps a level it cannot honour, so offering it would be a lie: a model
 * without reasoning only supports "off", and "xhigh"/"max" exist only when the
 * model maps them to something the provider understands.
 */
export function supportedLevels(
	model: { reasoning?: boolean; thinkingLevelMap?: Record<string, string | null> } | undefined,
): string[] {
	if (!model?.reasoning) return ["off"];
	return EFFORT_LEVELS.filter((level) => {
		const mapped = model.thinkingLevelMap?.[level];
		if (mapped === null) return false;
		if (level === "xhigh" || level === "max") return mapped !== undefined;
		return true;
	});
}

/** The spec a role currently carries. */
export function specOf(config: PdevConfig, kind: "session" | "mode" | "agent", id: string): ModelSpec {
	if (kind === "session") {
		return { model: config.session?.model, effort: config.session?.effort };
	}
	if (kind === "mode") {
		const mode = config.modes?.[id];
		return { model: mode?.model, effort: mode?.effort };
	}
	const role = config.agents?.[id];
	return { model: role?.model, effort: role?.effort };
}

/** Store a role's spec. */
export function storeSpec(config: PdevConfig, kind: "session" | "mode" | "agent", id: string, spec: ModelSpec): void {
	if (kind === "session") {
		if (!config.session) config.session = {};
		if (spec.model) config.session.model = spec.model;
		else delete config.session.model;
		if (spec.effort) config.session.effort = spec.effort;
		else delete config.session.effort;
		return;
	}
	if (kind === "mode") {
		if (!config.modes) config.modes = {};
		if (!config.modes[id]) config.modes[id] = {};
		const mode = config.modes[id];
		if (spec.model) mode.model = spec.model;
		else delete mode.model;
		if (spec.effort) mode.effort = spec.effort;
		else delete mode.effort;
		return;
	}
	if (!config.agents) config.agents = {};
	if (!config.agents[id]) config.agents[id] = {};
	const role = config.agents[id];
	if (spec.model) role.model = spec.model;
	else delete role.model;
	if (spec.effort) role.effort = spec.effort;
	else delete role.effort;
}

/** Find the model a role names in the available catalogue. */
export function findModel(ctx: ExtensionContext, model: string) {
	const available = ctx.modelRegistry?.getAvailable?.() ?? [];
	return available.find(
		(entry) => `${entry.provider}/${entry.id}` === model || entry.id === model,
	);
}

/**
 * Apply a role's binding to the live session.
 *
 * Returns a message when something could not be applied, so the caller can
 * tell the user instead of silently keeping the old model.
 */
export async function applyModelSpec(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	spec: ModelSpec,
): Promise<string | undefined> {
	if (spec.model) {
		const target = findModel(ctx, spec.model);
		if (!target) {
			return `the model "${spec.model}" is not available (no credentials?)`;
		}
		const ok = await pi.setModel(target as Parameters<ExtensionAPI["setModel"]>[0]);
		if (!ok) {
			return `could not switch to "${spec.model}"`;
		}
	}
	if (spec.effort) {
		pi.setThinkingLevel(spec.effort as Parameters<ExtensionAPI["setThinkingLevel"]>[0]);
	}
	return undefined;
}
