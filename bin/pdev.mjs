#!/usr/bin/env node
/**
 * pdev — helper CLI for the pdev pi plugin bundle.
 *
 *   pdev list      show every bundled plugin and its version
 *   pdev doctor    check the install: pi, the bundle, the providers, the CLI
 *   pdev install   print the command that installs this bundle into pi
 *   pdev help      this text
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

function readJson(file) {
	try {
		return JSON.parse(readFileSync(file, "utf8"));
	} catch {
		return null;
	}
}

function installedVersion(name) {
	const pkg = readJson(join(root, "node_modules", ...name.split("/"), "package.json"));
	return pkg?.version ?? null;
}

function piVersion() {
	try {
		return execFileSync("pi", ["--version"], { encoding: "utf8" }).trim();
	} catch {
		return null;
	}
}

const pkg = readJson(join(root, "package.json")) ?? {};
const dependencies = pkg.dependencies ?? {};

function list() {
	console.log("pdev " + (pkg.version ?? "?") + " — bundled plugins:");
	for (const [name, range] of Object.entries(dependencies)) {
		const installed = installedVersion(name);
		console.log("  • " + name.padEnd(30) + range.padEnd(12) + (installed ? "installed " + installed : "NOT INSTALLED"));
	}
	console.log("  • " + "pdev providers".padEnd(30) + "nexum (Dialagram router, fronts MiniMax models)");
	console.log("  • " + "pdev minimax".padEnd(30) + "minimax-api: multi-key pool, retry-after, relay headers, region");
	console.log("  • " + "pdev mcode runtime".padEnd(30) + "session store/load, runaway guard, /goal, /btw, /review");
	console.log("  • " + "pdev look".padEnd(30) + "Claude Code theme and chrome");
	console.log("  • " + "pdev modes".padEnd(30) + "chat, plan, dev, general, ops, secops (Ctrl+Tab)");
	console.log("  • " + "pdev playbooks".padEnd(30) + "playbook-reader, playbook-author + 2 bundled playbooks");
	console.log("  • " + "pdev model roles".padEnd(30) + "/conf — bind a model and effort level per role");
}

function doctor() {
	const problems = [];
	const version = piVersion();
	console.log("pi: " + (version ?? "not found on PATH"));
	if (!version) problems.push("pi is not on PATH");

	const missing = Object.keys(dependencies).filter((name) => !installedVersion(name));
	console.log("bundled plugins: " + (missing.length === 0 ? "all installed" : missing.length + " missing"));
	for (const name of missing) problems.push(name + " is not installed — run npm install in " + root);

	const cliPath = join(root, "node_modules", ".bin", "openspec");
	console.log("openspec CLI: " + (existsSync(cliPath) ? "bundled at " + cliPath : "not installed"));
	if (!existsSync(cliPath)) problems.push("the bundled openspec CLI is missing — run npm install in " + root);

	const agentDir = process.env.PI_CODING_AGENT_DIR || join(process.env.HOME ?? "", ".pi", "agent");
	const settings = readJson(join(agentDir, "settings.json"));
	const packages = settings?.packages ?? [];
	const installed = packages.some(
		(entry) =>
			typeof entry === "string" &&
			(entry.includes("pdev") || entry.includes("cast-iron") || resolve(agentDir, entry) === resolve(root)),
	);
	console.log("pi settings: " + (installed ? "pdev is registered" : "pdev is NOT registered in " + join(agentDir, "settings.json")));
	if (!installed) problems.push("install the bundle with: pi install " + root);

	const auth = readJson(join(agentDir, "auth.json"));
	const nexum = auth?.nexum;
	console.log("nexum credential: " + (nexum ? "stored (" + (nexum.type ?? "api_key") + ")" : "none — run /login nexum"));

	console.log(problems.length === 0 ? "\ndoctor: ok" : "\ndoctor: " + problems.length + " issue(s)");
	for (const problem of problems) console.log("  - " + problem);
	process.exitCode = problems.length === 0 ? 0 : 1;
}

function install() {
	console.log("Install this bundle into pi:");
	console.log("  pi install " + root);
	console.log("");
	console.log("From the cast-iron fork:");
	console.log("  pi install git:github.com/algochad/cast-iron");
}

const command = process.argv[2] ?? "list";
switch (command) {
	case "list":
		list();
		break;
	case "doctor":
		doctor();
		break;
	case "install":
		install();
		break;
	case "help":
	case "--help":
	case "-h":
		console.log("pdev — helper CLI for the pdev pi plugin bundle\n");
		console.log("  pdev list      show every bundled plugin and its version");
		console.log("  pdev doctor    check the install: pi, the bundle, the providers, the CLI");
		console.log("  pdev install   print the command that installs this bundle into pi");
		break;
	default:
		console.error("unknown command: " + command + " (try: pdev help)");
		process.exitCode = 1;
}
