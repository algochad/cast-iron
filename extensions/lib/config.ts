/**
 * pdev configuration, stored next to pi's own settings.
 *
 * Location: <pi agent dir>/pdev.json (default ~/.pi/agent/pdev.json).
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

/** Effort (thinking) levels pi accepts. */
export const EFFORT_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

export type EffortLevel = (typeof EFFORT_LEVELS)[number];

/** Model + effort for one agent role. */
export interface PdevRoleConfig {
	/** Model as "provider/model". Empty means the agent inherits the session model. */
	model?: string;
	/** Effort level for this role's model calls. */
	effort?: EffortLevel;
}

/** Per-mode override for one role. */
export interface PdevModeAgentConfig {
	/** Max concurrent agents of this role in this mode. */
	max?: number;
	/** Agent type to spawn for this role in this mode. */
	type?: string;
}

/** Everything one mode delegates: its model, its effort and its agent budgets. */
export interface PdevModeConfig {
	/** Model as "provider/model". Empty means the session model is kept. */
	model?: string;
	/** Effort level for this mode's session model. */
	effort?: EffortLevel;
	/** Per-role budgets and type overrides. */
	agents?: Record<string, PdevModeAgentConfig>;
}

export interface PdevMinimaxKeyConfig {
	key: string;
	name?: string;
	enabled?: boolean;
}

/** MiniMax API (mcode) provider settings. */
export interface PdevMinimaxConfig {
	region?: "global" | "cn";
	baseUrl?: string;
	apiKeys?: Array<string | PdevMinimaxKeyConfig>;
	relayHeaders?: Record<string, string>;
	modelContextLimits?: Record<string, number>;
}

/** mcode runtime feature settings. */
export interface PdevMcCodeConfig {
	/** Runaway/repetition guard reminder threshold (default 3). 0 disables it. */
	guardAfterOccurrences?: number;
	/** Default token budget for `/goal` when omitted (default 100000). */
	defaultGoalBudget?: number;
}

export interface PdevConfig {
	/** Product name shown in the welcome box and the terminal title. */
	brand?: string;
	/** Active operating mode. */
	mode?: string;
	/** Claude Code look: on (default) or off. */
	look?: "on" | "off";
	/** Label shown in the pdev welcome box. */
	title?: string;
	/** ponytail level pdev treats as the bundle default. */
	ponytail?: { defaultMode?: string };
	/** Use a globally installed openspec CLI instead of the bundled one. */
	openspec?: { preferGlobalCli?: boolean };
	/** The session's own model and effort — the base role every mode falls back to. */
	session?: { model?: string; effort?: EffortLevel };
	/** Per-mode model, effort and agent budgets. */
	modes?: Record<string, PdevModeConfig>;
	/** Per-role model and effort. */
	agents?: Record<string, PdevRoleConfig>;
	/** MiniMax API provider settings (region, keys, relay headers, limits). */
	minimax?: PdevMinimaxConfig;
	/** mcode runtime features (runaway guard, goal defaults). */
	mcode?: PdevMcCodeConfig;
}

export function configPath(): string {
	return join(getAgentDir(), "pdev.json");
}

export function loadConfig(): PdevConfig {
	try {
		const parsed = JSON.parse(readFileSync(configPath(), "utf8")) as PdevConfig;
		return parsed && typeof parsed === "object" ? parsed : {};
	} catch {
		return {};
	}
}

export function saveConfig(config: PdevConfig): void {
	const file = configPath();
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, JSON.stringify(config, null, 2) + "\n", "utf8");
}

/** The delegation block of one mode. */
export function modeConfig(config: PdevConfig, mode: string): PdevModeConfig {
	return config.modes?.[mode] ?? {};
}

/** The delegation block of one agent role. */
export function roleConfig(config: PdevConfig, role: string): PdevRoleConfig {
	return config.agents?.[role] ?? {};
}

/** The budget override of one role in one mode, if any. */
export function budgetOverride(config: PdevConfig, mode: string, role: string): number | undefined {
	return config.modes?.[mode]?.agents?.[role]?.max;
}

/** The agent type override of one role in one mode, if any. */
export function typeOverride(config: PdevConfig, mode: string, role: string): string | undefined {
	return config.modes?.[mode]?.agents?.[role]?.type;
}

/** ponytail reads its own default from ~/.config/ponytail/config.json. */
export function ponytailConfigPath(): string {
	const xdg = process.env.XDG_CONFIG_HOME;
	if (xdg) return join(xdg, "ponytail", "config.json");
	if (process.platform === "win32") {
		return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "ponytail", "config.json");
	}
	return join(homedir(), ".config", "ponytail", "config.json");
}

export type PonytailMode = "off" | "lite" | "full" | "ultra";

export function readPonytailDefaultMode(): PonytailMode | undefined {
	const env = process.env.PONYTAIL_DEFAULT_MODE?.trim().toLowerCase();
	if (env === "off" || env === "lite" || env === "full" || env === "ultra") return env;
	try {
		const parsed = JSON.parse(readFileSync(ponytailConfigPath(), "utf8")) as { defaultMode?: string };
		const mode = parsed?.defaultMode?.trim().toLowerCase();
		if (mode === "off" || mode === "lite" || mode === "full" || mode === "ultra") return mode;
	} catch {
		// no config file yet
	}
	return undefined;
}

export function writePonytailDefaultMode(mode: PonytailMode): void {
	const file = ponytailConfigPath();
	let config: Record<string, unknown> = {};
	try {
		const parsed = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) config = parsed;
	} catch {
		// start from an empty config
	}
	config.defaultMode = mode;
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, JSON.stringify(config, null, 2) + "\n", "utf8");
}
