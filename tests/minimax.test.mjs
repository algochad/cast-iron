import assert from "node:assert/strict";
import { test } from "node:test";
import {
	MiniMaxKeyPool,
	apiKeyId,
	classifyKeyFailure,
	collectMiniMaxKeys,
	collectMiniMaxRelayHeaders,
	maskApiKey,
	minimaxModels,
	parseRetryAfter,
	resolveMiniMaxBaseUrl,
	resolveMiniMaxRegion,
	MINIMAX_CN_BASE_URL,
	MINIMAX_GLOBAL_BASE_URL,
} from "../extensions/lib/minimax.ts";

test("collectMiniMaxKeys follows mcode precedence and de-duplicates", () => {
	const keys = collectMiniMaxKeys({
		storedKey: "sk-stored",
		env: {
			MINIMAX_API_KEYS: "sk-a, sk-b\nsk-a",
			MINIMAX_API_KEY: "sk-b sk-c",
		},
		config: {
			apiKeys: [
				"sk-c",
				{ key: "sk-disabled", enabled: false },
				{ key: "sk-d", name: "team" },
				{ key: "${MINIMAX_EXTRA}" },
			],
		},
	});
	assert.deepEqual(
		keys.map((entry) => [entry.key, entry.source, entry.name ?? null]),
		[
			["sk-stored", "stored API key", null],
			["sk-a", "MINIMAX_API_KEYS", null],
			["sk-b", "MINIMAX_API_KEYS", null],
			["sk-c", "MINIMAX_API_KEY", null],
			["sk-d", "pdev.json", "team"],
		],
	);
});

test("apiKeyId is stable and does not reveal the key; maskApiKey hides the middle", () => {
	const id = apiKeyId("sk-1234567890abcdef");
	assert.match(id, /^k_[0-9a-f]{10}$/);
	assert.equal(id, apiKeyId("  sk-1234567890abcdef  "));
	assert.ok(!id.includes("1234567890abcdef"));
	assert.equal(maskApiKey("sk-1234567890abcdef"), "sk-1…cdef");
	assert.equal(maskApiKey("short"), "••••");
});

test("MiniMaxKeyPool rests, rotates, probes and clears keys", () => {
	let now = 1_000;
	const pool = new MiniMaxKeyPool(() => now);
	const keys = collectMiniMaxKeys({
		config: {
			apiKeys: [
				{ key: "sk-aaaaaaaa", name: "a" },
				{ key: "sk-bbbbbbbb", name: "b" },
			],
		},
		env: {},
	});
	const [a, b] = keys;
	assert.equal(pool.pick("minimax-api", keys)?.name, "a");

	// A rate limit rests key a at least 1 minute; a longer Retry-After wins.
	const until = pool.restKey("minimax-api", a.id, "rate", { status: 429, until: now + 5_000 });
	assert.equal(until, now + 60_000);
	assert.deepEqual(pool.rest("minimax-api", a.id), { reason: "rate", until: now + 60_000, status: 429 });
	assert.equal(pool.pick("minimax-api", keys)?.name, "b");
	// Probe only picks a resting key when no healthy key is left.
	assert.equal(pool.probe("minimax-api", keys), undefined);
	assert.equal(pool.earliestBack("minimax-api", keys), now + 60_000);

	// Served clears the rest so the key returns to the rotation.
	pool.served("minimax-api", a.id);
	assert.equal(pool.rest("minimax-api", a.id), undefined);
	assert.equal(pool.pick("minimax-api", keys)?.name, "a");

	// Repeated failures double the cooldown without a server Retry-After.
	const first = pool.restKey("minimax-api", b.id, "rate", { status: 429 });
	assert.equal(first, now + 60_000);
	now = first + 1;
	const second = pool.restKey("minimax-api", b.id, "rate", { status: 429 });
	assert.equal(second, now + 120_000);

	// When all keys are resting, auth-rested keys are skipped in favour of
	// rate-rested keys that can be probed.
	now = 1_000;
	pool.clearProvider("minimax-api");
	pool.restKey("minimax-api", a.id, "auth", { status: 401 });
	assert.equal(pool.probe("minimax-api", keys), undefined);
	pool.restKey("minimax-api", b.id, "rate", { status: 429 });
	assert.equal(pool.probe("minimax-api", keys)?.name, "b");
});

test("classifyKeyFailure attributes key-level failures only", () => {
	assert.equal(classifyKeyFailure(401, ""), "auth");
	assert.equal(classifyKeyFailure(403, ""), "auth");
	assert.equal(classifyKeyFailure(403, "model not found"), undefined);
	assert.equal(classifyKeyFailure(402, ""), "quota");
	assert.equal(classifyKeyFailure(429, "rate limit"), "rate");
	assert.equal(classifyKeyFailure(429, "insufficient quota"), "quota");
	assert.equal(classifyKeyFailure(500, "internal error"), undefined);
	assert.equal(classifyKeyFailure(500, "balance insufficient"), "quota");
});

test("parseRetryAfter honors retry-after-ms, seconds and HTTP dates", () => {
	const now = 1_700_000_000_000;
	assert.equal(parseRetryAfter({ "Retry-After": "5" }, now), now + 5_000);
	assert.equal(parseRetryAfter({ "retry-after-ms": "1500" }, now), now + 1_500);
	assert.equal(
		parseRetryAfter({ "Retry-After": new Date(now + 12_000).toUTCString() }, now),
		now + 12_000,
	);
	assert.equal(parseRetryAfter({ "Retry-After": "not-a-date" }, now), undefined);
	assert.equal(parseRetryAfter(undefined, now), undefined);
});

test("region, base URL and relay headers resolve from config then env", () => {
	const previous = {
		region: process.env.MINIMAX_REGION,
		baseUrl: process.env.MINIMAX_BASE_URL,
		apiBase: process.env.MINIMAX_API_BASE_URL,
		relay: process.env.MINIMAX_RELAY_HEADERS,
	};
	try {
		delete process.env.MINIMAX_REGION;
		delete process.env.MINIMAX_BASE_URL;
		delete process.env.MINIMAX_API_BASE_URL;
		delete process.env.MINIMAX_RELAY_HEADERS;

		assert.equal(resolveMiniMaxRegion({}), "global");
		assert.equal(resolveMiniMaxRegion({ region: "cn" }), "cn");
		assert.equal(resolveMiniMaxBaseUrl({ region: "cn" }), MINIMAX_CN_BASE_URL);
		assert.equal(resolveMiniMaxBaseUrl({}), MINIMAX_GLOBAL_BASE_URL);
		assert.equal(
			resolveMiniMaxBaseUrl({ baseUrl: "https://relay.example/anthropic" }),
			"https://relay.example/anthropic",
		);

		process.env.MINIMAX_REGION = "cn";
		assert.equal(resolveMiniMaxRegion({ region: "global" }), "cn");

		process.env.MINIMAX_API_BASE_URL = "https://env.example/anthropic";
		assert.equal(resolveMiniMaxBaseUrl({ baseUrl: "https://config.example/anthropic" }), "https://config.example/anthropic");
		assert.equal(resolveMiniMaxBaseUrl({}), "https://env.example/anthropic");

		process.env.MINIMAX_RELAY_HEADERS = JSON.stringify({ "X-Relay": "env", "X-Both": "env" });
		assert.deepEqual(
			collectMiniMaxRelayHeaders({ relayHeaders: { "X-Both": "config" } }),
			{ "X-Relay": "env", "X-Both": "config" },
		);
	} finally {
		const restore = (name, value) => {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		};
		restore("MINIMAX_REGION", previous.region);
		restore("MINIMAX_BASE_URL", previous.baseUrl);
		restore("MINIMAX_API_BASE_URL", previous.apiBase);
		restore("MINIMAX_RELAY_HEADERS", previous.relay);
	}
});

test("minimaxModels builds anthropic-messages models with context overrides", () => {
	const models = minimaxModels({
		baseUrl: "https://example.test/anthropic",
		modelContextLimits: { "MiniMax-M3": 500_000 },
	});
	const m3 = models.find((model) => model.id === "MiniMax-M3");
	assert.ok(m3);
	assert.equal(m3.api, "anthropic-messages");
	assert.equal(m3.provider, "minimax-api");
	assert.equal(m3.baseUrl, "https://example.test/anthropic");
	assert.equal(m3.contextWindow, 500_000);
	assert.equal(m3.reasoning, true);
	const m27 = models.find((model) => model.id === "MiniMax-M2.7");
	assert.equal(m27?.contextWindow, 204_800);
});
