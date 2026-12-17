#!/usr/bin/env node
/**
 * The Forge look for pi.
 *
 * Theme (white with blue and orange accents), the wordmark banner, the spinner
 * with rotating verbs, the terminal title and the hidden thinking label.
 *
 * Toggle with "/forge look on|off"; the choice is stored in pdev.json.
 */

import { basename } from "node:path";
import type { ExtensionAPI, Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { loadConfig, saveConfig } from "./lib/config";

export const LOOK_THEME = "forge";

const SPINNER_FRAMES = ["✻", "✼", "✽"];
const VERBS = [
	"Thinking",
	"Pondering",
	"Cogitating",
	"Calculating",
	"Reticulating",
	"Computing",
	"Synthesizing",
	"Marinating",
	"Percolating",
	"Simmering",
	"Noodling",
	"Wrangling",
	"Tinkering",
	"Scheming",
	"Brewing",
	"Concocting",
	"Manifesting",
	"Unraveling",
	"Vibing",
];

/**
 * The wordmark, one letter per glyph: seven columns wide, six rows tall.
 *
 * The letters are drawn here rather than pasted as one block so the columns
 * always line up, whatever the word is.
 */
const GLYPHS: Record<string, string[]> = {
	A: [" █████ ", "██   ██", "███████", "██   ██", "██   ██", "██   ██"],
	C: ["███████", "██     ", "██     ", "██     ", "██     ", "███████"],
	E: ["███████", "██     ", "█████  ", "██     ", "██     ", "███████"],
	F: ["███████", "██     ", "██████ ", "██     ", "██     ", "██     "],
	G: ["███████", "██   ██", "██     ", "██  ███", "██   ██", "███████"],
	I: ["███████", "  ██   ", "  ██   ", "  ██   ", "  ██   ", "███████"],
	N: ["██   ██", "███  ██", "██ █ ██", "██  ███", "██   ██", "██   ██"],
	O: ["███████", "██   ██", "██   ██", "██   ██", "██   ██", "███████"],
	R: ["███████", "██   ██", "██████ ", "██  ██ ", "██   ██", "██    █"],
	S: ["███████", "██     ", "███████", "     ██", "     ██", "███████"],
	T: ["███████", "   ██  ", "   ██  ", "   ██  ", "   ██  ", "   ██  "],
};

/** Default product name shown in the wordmark, header and terminal title. */
export const DEFAULT_BRAND = "CastIron";

/** The wordmark rows, split into the first letter and the rest. */
function wordmark(word: string): { head: string; tail: string }[] {
	const letters = word.toUpperCase().split("");
	const first = letters[0] ? GLYPHS[letters[0]] : undefined;
	if (!first) return [];
	return first.map((head, row) => ({
		head,
		tail: " " + letters.slice(1).map((letter) => GLYPHS[letter]?.[row] ?? " ".repeat(7)).join(" "),
	}));
}

/** A run of text with one color. */
interface Span {
	text: string;
	color?: ThemeColor;
	bold?: boolean;
}

class WelcomeBox implements Component {
	private cachedWidth: number | undefined;
	private cachedLines: string[] | undefined;

	constructor(
		private readonly theme: Theme,
		private readonly lines: Span[][],
	) {}

	render(width: number): string[] {
		if (this.cachedLines && this.cachedWidth === width) return this.cachedLines;
		this.cachedWidth = width;

		const inner = Math.max(10, width - 4);
		const frame = (text: string) => this.theme.fg("accent", text);
		const out: string[] = [frame("╭" + "─".repeat(inner + 2) + "╮")];

		for (const spans of this.lines) {
			const fitted = this.fit(spans, inner);
			const text = fitted
				.map((span) => {
					const body = span.bold ? this.theme.bold(span.text) : span.text;
					return span.color ? this.theme.fg(span.color, body) : body;
				})
				.join("");
			const used = fitted.reduce((sum, span) => sum + visibleWidth(span.text), 0);
			const padding = " ".repeat(Math.max(0, inner - used));
			out.push(frame("│") + " " + text + padding + " " + frame("│"));
		}

		out.push(frame("╰" + "─".repeat(inner + 2) + "╯"));
		this.cachedLines = out;
		return out;
	}

	/** Cut the spans so the line fits the box without losing a span's color. */
	private fit(spans: Span[], width: number): Span[] {
		const out: Span[] = [];
		let remaining = width;
		for (const span of spans) {
			if (remaining <= 0) break;
			const spanWidth = visibleWidth(span.text);
			if (spanWidth <= remaining) {
				out.push(span);
				remaining -= spanWidth;
				continue;
			}
			out.push({ ...span, text: truncateToWidth(span.text, remaining, "") });
			remaining = 0;
		}
		return out;
	}

	invalidate(): void {
		this.cachedWidth = undefined;
		this.cachedLines = undefined;
	}
}

export default function forgeLook(pi: ExtensionAPI): void {
	let verbIndex = 0;
	let enabled = loadConfig().look !== "off";

	pi.on("session_start", async (_event, ctx) => {
		enabled = loadConfig().look !== "off";
		if (!enabled || ctx.mode !== "tui") return;

		const theme = ctx.ui.theme;
		ctx.ui.setWorkingIndicator({
			frames: SPINNER_FRAMES.map((frame) => theme.fg("accent", frame)),
			intervalMs: 120,
		});
		ctx.ui.setHiddenThinkingLabel("Thinking…");

		const themeResult = ctx.ui.setTheme(LOOK_THEME);
		if (!themeResult.success) {
			ctx.ui.notify("forge: the theme could not be applied (" + (themeResult.error ?? "unknown") + ")", "warning");
		}

		const brand =
			process.env.PDEV_BRAND ?? process.env.CASTIRON_BRAND ?? loadConfig().brand ?? DEFAULT_BRAND;
		const title = loadConfig().title ?? brand;
		ctx.ui.setHeader((_tui, headerTheme) =>
			new WelcomeBox(headerTheme, [
				...wordmark(brand).map((row) => [
					{ text: row.head, color: "mdHeading" as ThemeColor },
					{ text: row.tail, color: "text" as ThemeColor },
				]),
				[],
				[
					{ text: title, color: "mdHeading" as ThemeColor, bold: true },
					{ text: " · pi coding agent", color: "dim" as ThemeColor },
				],
				[{ text: "/help · /model · /plan · /forge", color: "dim" as ThemeColor }],
			]),
		);

		ctx.ui.setTitle(theme.fg("accent", "✻") + " " + brand + " · " + basename(ctx.cwd));
	});

	pi.on("agent_start", async (_event, ctx) => {
		if (!enabled || ctx.mode !== "tui") return;
		const verb = VERBS[verbIndex % VERBS.length];
		verbIndex += 1;
		ctx.ui.setWorkingMessage(verb + "…");
	});

	pi.on("agent_settled", async (_event, ctx) => {
		if (!enabled || ctx.mode !== "tui") return;
		ctx.ui.setWorkingMessage();
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		ctx.ui.setWorkingIndicator();
		ctx.ui.setHiddenThinkingLabel();
	});

	/** Lets /forge flip the look without a restart. */
	pi.registerCommand("forge-look", {
		description: "Toggle the Forge look",
		handler: async (args, ctx) => {
			const next = args.trim().toLowerCase();
			const config = loadConfig();
			const value = next === "on" ? "on" : next === "off" ? "off" : config.look === "off" ? "on" : "off";
			config.look = value;
			saveConfig(config);
			enabled = value === "on";
			ctx.ui.notify("Forge look " + value + ". Restart pi to see the full theme.", "info");
		},
	});
}
