import assert from "node:assert/strict";
import { test } from "node:test";
import {
	RunawayGuard,
	errorFamily,
	hashText,
	resultFingerprint,
	stableStringify,
} from "../extensions/lib/runaway-guard.ts";

test("stableStringify is key-order independent and bounded", () => {
	assert.equal(stableStringify({ b: 1, a: [2, { d: 4, c: 3 }] }), stableStringify({ a: [2, { c: 3, d: 4 }], b: 1 }));
	assert.ok(stableStringify({ blob: "x".repeat(10_000) }, 100).length <= 100);
	assert.equal(hashText("abc"), hashText("abc"));
	assert.notEqual(hashText("abc"), hashText("abd"));
});

test("errorFamily ignores concrete numbers and long ids", () => {
	const a = errorFamily("bash", { content: [{ type: "text", text: "Command failed with exit 1 in session 1234567890ab" }] });
	const b = errorFamily("bash", { content: [{ type: "text", text: "Command failed with exit 42 in session abcdef123456" }] });
	assert.equal(a, b);
	assert.notEqual(a, errorFamily("read", { content: [{ type: "text", text: "Command failed with exit 1 in session 1234567890ab" }] }));
});

test("exact action and result repeats emit one signal at the threshold", () => {
	let now = 100;
	const guard = new RunawayGuard(3, () => now++);
	const signals = [];
	for (let i = 0; i < 4; i += 1) {
		signals.push(...guard.observeAction(`call-${i}`, "bash", { command: "pytest" }));
		signals.push(
			...guard.observeResult(`call-${i}`, "bash", { content: [{ type: "text", text: "same output" }] }, false),
		);
	}
	assert.deepEqual(
		signals.map((signal) => signal.kind),
		["exact_action_repeat", "exact_result_repeat"],
	);
	assert.equal(signals[0].details.occurrences, 3);
	assert.equal(guard.snapshot().signals.length, 2);
	assert.equal(guard.recentSignals(1).length, 1);
});

test("ABAB action cycles are detected", () => {
	const guard = new RunawayGuard(10);
	const emitted = [];
	const cycle = [
		["read", { path: "a.ts" }],
		["bash", { command: "test -f a.ts" }],
		["read", { path: "a.ts" }],
		["bash", { command: "test -f a.ts" }],
		["read", { path: "a.ts" }],
		["bash", { command: "test -f a.ts" }],
	];
	cycle.forEach(([name, args], i) => {
		emitted.push(...guard.observeAction(`c${i}`, name, args));
	});
	assert.equal(emitted.length, 1);
	assert.equal(emitted[0].kind, "abab_action_cycle");
});

test("same error family emits after threshold and threshold 0 disables everything", () => {
	const guard = new RunawayGuard(2);
	const err = (n) => ({ content: [{ type: "text", text: `ENOENT file /tmp/${n}` }] });
	assert.deepEqual(guard.observeResult("1", "read", err(1), true), []);
	const second = guard.observeResult("2", "read", err(2), true);
	assert.equal(second.length, 1);
	assert.equal(second[0].kind, "same_error_family");

	const off = new RunawayGuard(0);
	for (let i = 0; i < 5; i += 1) {
		assert.deepEqual(off.observeAction(`x${i}`, "bash", { command: "true" }), []);
		assert.deepEqual(off.observeResult(`x${i}`, "bash", { text: "same" }, true), []);
	}
	assert.equal(off.snapshot().signals.length, 0);
});

test("resultFingerprint distinguishes different results", () => {
	assert.notEqual(resultFingerprint({ content: [{ type: "text", text: "a" }] }), resultFingerprint({ content: [{ type: "text", text: "b" }] }));
});
