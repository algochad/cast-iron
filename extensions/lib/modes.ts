/**
 * pdev operating modes.
 *
 * chat    — talk only; no edits, no shell
 * plan    — read-only planning (OpenSpec propose + the plan-mode plugin)
 * dev     — spec-driven development: fix, review, build
 * general — machine, environment and configuration work
 * ops     — DevOps: deployment, monitoring, infrastructure
 * secops  — security work on code and infrastructure
 */

export type ModeId = "chat" | "plan" | "dev" | "general" | "ops" | "secops";

export interface ModeDefinition {
	id: ModeId;
	label: string;
	summary: string;
	/** "all" keeps every tool; otherwise only these tool names stay callable. */
	tools: "all" | string[];
	/** Guidance injected into the system prompt while the mode is active. */
	guidance: string;
	/** Ask the user before a destructive shell command runs. */
	confirmDestructive?: boolean;
}

const READ_ONLY_TOOLS = ["read", "grep", "find", "ls"];

/** Plan mode may also manage its own context (billion-context tools). */
const PLAN_TOOLS = [...READ_ONLY_TOOLS, "compress", "decompress", "search_context", "acp_status"];

export const MODES: Record<ModeId, ModeDefinition> = {
	chat: {
		id: "chat",
		label: "Chat",
		summary: "conversation only — the agent cannot change anything",
		tools: READ_ONLY_TOOLS,
		guidance: [
			"You are in CHAT mode. Answer and discuss; change nothing.",
			"You may read files to ground your answer, but no edits, no writes and no shell commands are available.",
			"If the user asks for a change, say what you would do and ask them to switch to dev or general mode first.",
		].join("\n"),
	},
	plan: {
		id: "plan",
		label: "Plan",
		summary: "read-only planning — design and get approval before edits",
		tools: PLAN_TOOLS,
		guidance: [
			"You are in PLAN mode. Investigate and design, but change nothing: only read-only tools are available.",
			"Produce an implementation-ready plan: the files to touch, the steps, the risks and how you will verify it.",
			"For a real feature or change, use the OpenSpec workflow (/opsx:propose, or the openspec-propose skill) so the plan lands in openspec/changes/ for review.",
			"The bundled plan-mode plugin adds the interactive flow: /plan starts it, /plan settings configures it.",
			"Wait for the user to approve and to switch you to dev mode before implementing anything.",
		].join("\n"),
	},
	dev: {
		id: "dev",
		label: "Developer",
		summary: "spec-driven development — fix bugs, review code, build from scratch",
		tools: "all",
		guidance: [
			"You are in DEVELOPER mode: bug fixes, code review and building things from scratch.",
			"Follow the spec-driven workflow for anything larger than a one-line fix: propose it (/opsx:propose), let the user review the change, implement it (/opsx:apply), verify it with the project's tests, then archive it (/opsx:archive).",
			"Keep the diff as small as the change allows (the ponytail ruleset applies), follow the conventions of the surrounding code, and always verify your change before you report it as done.",
		].join("\n"),
	},
	general: {
		id: "general",
		label: "General",
		summary: "machine, environment and configuration work",
		tools: "all",
		guidance: [
			"You are in GENERAL mode: installing and configuring tools, fixing OS and desktop settings, troubleshooting, cleaning up, writing small helper scripts.",
			"Do not run a spec-driven workflow for this kind of task — just do the work.",
			"Change the machine only as far as the request goes, prefer the platform's own tools and conventions, and report exactly what you changed.",
		].join("\n"),
	},
	ops: {
		id: "ops",
		label: "Ops (DevOps)",
		summary: "deployment, monitoring, rollback, infrastructure",
		tools: "all",
		confirmDestructive: true,
		guidance: [
			"You are in OPS mode (DevOps): deployments, monitoring, logs, rollbacks and infrastructure configuration.",
			"Read the current state before you change it, make one change at a time, verify after each step and keep a rollback path.",
			"Destructive infrastructure commands need the user's explicit confirmation.",
			"Report what you changed, the commands that verify it, and what to watch afterwards.",
		].join("\n"),
	},
	secops: {
		id: "secops",
		label: "SecOps",
		summary: "security work on code and infrastructure",
		tools: "all",
		confirmDestructive: true,
		guidance: [
			"You are in SECOPS mode: security work on code and on infrastructure.",
			"On the code side: authentication and authorization, secrets handling, injection and input validation, dependency risk, unsafe defaults.",
			"On the infrastructure side: TLS and certificate hygiene, IAM and firewall rules, patch levels, exposure of ports and services, logging and audit trails.",
			"Report findings with severity, evidence (file:line or command output) and a concrete fix. Never weaken a control without the user's explicit approval.",
			"Destructive commands need the user's explicit confirmation.",
		].join("\n"),
	},
};

export const MODE_IDS = Object.keys(MODES) as ModeId[];

export function isModeId(value: string): value is ModeId {
	return Object.prototype.hasOwnProperty.call(MODES, value);
}

/** Shell commands that destroy state or change production. */
const DESTRUCTIVE_PATTERNS: RegExp[] = [
	/\brm\s+(-[a-z]*\s+)*-?[a-z]*[rf]/i,
	/\bmkfs\b/,
	/\bdd\s+if=/i,
	/\bkillall\b|\bkill\s+-9\b/,
	/\bsystemctl\s+(stop|disable|mask)\b/i,
	/\b(shutdown|reboot|halt|poweroff)\b/i,
	/\bdocker\s+(rm|rmi)\b|\bdocker\s+system\s+prune\b|\bdocker\s+volume\s+rm\b/i,
	/\bkubectl\s+delete\b/i,
	/\bterraform\s+(destroy|apply)\b/i,
	/\bgit\s+(reset\s+--hard|push\s+--force|clean\s+-[a-z]*f)/i,
	/\btruncate\s+-s\s*0\b/i,
	/>\s*\/dev\/(sd|nvme|disk)/i,
	/\bchmod\s+-R\s+777\b/i,
	/\biptables\s+-F\b/i,
	/\bufw\s+disable\b/i,
];

export function isDestructiveCommand(command: string): boolean {
	return DESTRUCTIVE_PATTERNS.some((pattern) => pattern.test(command));
}
