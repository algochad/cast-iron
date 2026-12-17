#!/usr/bin/env node
/**
 * castiron (forge) — pi, rebranded.
 *
 * Starts pi with the pdev bundle so the session shows the CastIron branding:
 * welcome box, terminal title and theme.
 *
 *   castiron              start a session
 *   castiron "task"       start a session with a prompt
 *   castiron --continue   any pi flag works
 */

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const agentDir = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
const settingsPath = join(agentDir, "settings.json");
const brand = process.env.CASTIRON_BRAND || process.env.FORGE_BRAND || "CastIron";
const args = process.argv.slice(2);

function readSettings() {
	try {
		return JSON.parse(readFileSync(settingsPath, "utf8"));
	} catch {
		return {};
	}
}

function bundleRegistered() {
	const settings = readSettings();
	const packages = settings.packages ?? [];
	const root = dirname(dirname(fileURLToPath(import.meta.url)));
	return packages.some(
		(entry) =>
			typeof entry === "string" &&
			(entry.includes("pdev") || entry.includes("cast-iron") || resolve(agentDir, entry) === resolve(root)),
	);
}

/**
 * pi prints its loaded skills, prompts and extensions at startup unless
 * quietStartup is on. CastIron opens on its own banner instead, so the setting
 * is turned on once — an explicit choice by the user is left alone.
 */
function ensureQuietStartup() {
	const settings = readSettings();
	if (settings.quietStartup !== undefined) return;
	settings.quietStartup = true;
	try {
		writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n", "utf8");
	} catch {
		// a read-only agent dir is not a reason to refuse to start
	}
}

const helpRequested = args.includes("--help") || args.includes("-h") || args.includes("--version");

if (!bundleRegistered() && !helpRequested) {
	console.error("castiron: the pdev/cast-iron bundle is not registered in " + settingsPath);
	console.error("        install it with: pi install <path-to-cast-iron>");
	process.exit(1);
}

ensureQuietStartup();

const child = spawn(process.env.PI_BIN || "pi", args, {
	stdio: "inherit",
	env: { ...process.env, PDEV_BRAND: brand, PDEV_FORGE: "1" },
});

child.on("exit", (code, signal) => {
	if (signal) {
		process.kill(process.pid, signal);
		return;
	}
	process.exit(code ?? 0);
});
