/**
 * pdev agent roles.
 *
 * A role is a named kind of subagent a pdev mode may run. Each role maps to a
 * pi-subagents agent type shipped by this bundle (agents/pdev-*.md), to a
 * model, to an effort (thinking) level and to a per-mode concurrency budget.
 *
 * The session role is not a subagent: it is the chat session itself, which
 * counts as one actor in every mode.
 */

import type { ModeId } from "./modes";
import type { PdevConfig } from "./config";

export type RoleId = "session" | "developer" | "search" | "scan" | "advanced";

export interface RoleDefinition {
	id: RoleId;
	label: string;
	/** pi-subagents agent type spawned for this role. Empty for the session. */
	agentType: string;
	/** What the role is for — shown by /conf. */
	purpose: string;
}

export const ROLES: Record<RoleId, RoleDefinition> = {
	session: {
		id: "session",
		label: "Session",
		agentType: "",
		purpose: "the session chat itself — always one, never spawned",
	},
	developer: {
		id: "developer",
		label: "Developer",
		agentType: "pdev-developer",
		purpose: "writes code, implements changes, runs the tests",
	},
	search: {
		id: "search",
		label: "Search",
		agentType: "pdev-search",
		purpose: "read-only parallel search across the codebase",
	},
	scan: {
		id: "scan",
		label: "Scan",
		agentType: "pdev-scan",
		purpose: "read-only operational scan: logs, services, configuration",
	},
	advanced: {
		id: "advanced",
		label: "Advanced search",
		agentType: "pdev-advanced",
		purpose: "read-only security sweep: dependencies, secrets, exposure",
	},
};

export const ROLE_IDS = Object.keys(ROLES) as RoleId[];

/** Roles that are real subagents (everything except the session itself). */
export const SUBAGENT_ROLES: RoleId[] = ROLE_IDS.filter((role) => role !== "session");

/** Default concurrency budgets per mode. /conf overrides them per mode+role. */
export const DEFAULT_BUDGETS: Record<ModeId, Partial<Record<RoleId, number>>> = {
	chat: { session: 1 },
	plan: { session: 1, search: 3 },
	dev: { session: 1, developer: 2 },
	general: { session: 1, developer: 2 },
	ops: { session: 1, scan: 3 },
	secops: { session: 1, advanced: 3 },
};

/** Max concurrent agents of a role in a mode. 0 means the role is off. */
export function budgetFor(config: PdevConfig, mode: string, role: string): number {
	const override = config.modes?.[mode]?.agents?.[role]?.max;
	if (typeof override === "number") return override;
	return DEFAULT_BUDGETS[mode as ModeId]?.[role as RoleId] ?? 0;
}

/** Agent type spawned for a role in a mode. */
export function typeFor(config: PdevConfig, mode: string, role: string): string {
	return config.modes?.[mode]?.agents?.[role]?.type ?? ROLES[role as RoleId]?.agentType ?? "";
}

/** Shape of the subagent lifecycle payloads pi-subagents emits. */
export interface SubagentInfoLike {
	id?: string;
	type?: string;
	status?: string;
}

/**
 * Counts the agents alive per role.
 *
 * Two sources are combined because neither is sufficient alone: pi-subagents
 * reports an agent only once it actually starts, while a model may request a
 * whole fan-out in one message — and pi preflights those sibling calls
 * sequentially, so the burst has to be counted at request time or the budget
 * would be blown before the first agent exists.
 */
export class RoleTracker {
	/** Allowed requests that no agent has confirmed yet. */
	private readonly pending = new Map<RoleId, number>();
	/** Confirmed agents, by agent id. */
	private readonly live = new Map<string, RoleId>();

	liveCount(role: RoleId): number {
		let count = this.pending.get(role) ?? 0;
		for (const tracked of this.live.values()) {
			if (tracked === role) count++;
		}
		return count;
	}

	/** A spawn request was allowed; it will become a live agent. */
	requestApproved(role: RoleId): void {
		this.pending.set(role, (this.pending.get(role) ?? 0) + 1);
	}

	/** An agent confirmed its creation. */
	started(id: string, role: RoleId): void {
		const pending = this.pending.get(role) ?? 0;
		if (pending > 0) this.pending.set(role, pending - 1);
		this.live.set(id, role);
	}

	/** An agent finished, whatever the outcome. */
	finished(id: string): void {
		this.live.delete(id);
	}

	/**
	 * A spawn failed. When the agent was never seen starting, the pending
	 * request it came from has to be released, or the budget would leak.
	 */
	failed(role: RoleId, id?: string): void {
		if (id && this.live.delete(id)) return;
		const pending = this.pending.get(role) ?? 0;
		if (pending > 0) this.pending.set(role, pending - 1);
	}
}
