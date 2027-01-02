import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseConfig } from "../src/config.ts";
import piVirtualModel, { createVirtualModels } from "../src/index.ts";
import { discoverFamilies } from "../src/resolve.ts";

const m = (provider, id, extra = {}) => ({ provider, id, name: id, api: "x", reasoning: true, contextWindow: 1000, maxTokens: 100, input: ["text"], ...extra });

const CATALOG = [
	m("anthropic", "claude-opus-4-8"),
	m("anthropic", "claude-opus-5"),
	m("anthropic", "claude-opus-5-5"),
	m("anthropic", "claude-opus-5-6", { contextWindow: 2000 }),
	m("anthropic", "claude-haiku-4-5"),
	m("anthropic", "claude-haiku-4-5-20251001"),
	m("aisswitch-anthropic", "claude-opus-5-5"),
	m("aisswitch-anthropic", "claude-fable-5-2", { thinkingLevelMap: { minimal: null, xhigh: "xhigh", max: "max" } }),
	m("aisswitch-anthropic", "deepseek-v4.1-flash-1017"),
	m("aisswitch-anthropic", "deepseek-v4.1-flash-1204"),
	m("openai-codex", "gpt-6.2-astra"),
	m("openai-codex", "gpt-6.3-astra"),
	m("openai-codex", "gpt-6-sol"),
	m("openai-codex", "gpt-6.2-sol"),
	{ provider: "openai-codex", id: "auto", name: "auto", api: "pi-virtual" },
];

function harness(config = {}, catalog = CATALOG, clock = { t: 1_000_000 }) {
	const virtuals = new Map();
	const notices = [];
	const pi = {
		registerVirtualModel: (def) => virtuals.set(`${def.provider}/${def.id}`, def),
		unregisterVirtualModel: (provider, id) => virtuals.delete(`${provider}/${id}`),
	};
	const ctx = {
		hasUI: true,
		ui: { notify: (message) => notices.push(message) },
		modelRegistry: { getAvailable: () => catalog },
	};
	const cachePath = join(mkdtempSync(join(tmpdir(), "pvm-")), "cache.json");
	const vm = createVirtualModels(pi, parseConfig(config), cachePath, () => clock.t);
	return { pi, ctx, vm, virtuals, notices, cachePath, clock };
}

const route = (h, id, request = {}) => {
	const def = h.virtuals.get(id);
	assert.ok(def, `${id} is registered`);
	const out = def.route({ reason: "user", thinkingLevel: "high", messages: [], ...request }, h.ctx);
	return `${out.model.provider}/${out.model.id}:${out.thinkingLevel}`;
};

test("discoverFamilies keeps interleaved families separate and orders members newest first", () => {
	const astra62 = m("openai-codex", "gpt-6.2-astra");
	const opus5 = m("anthropic", "claude-opus-5");
	const astra63 = m("openai-codex", "gpt-6.3-astra");
	const opus55 = m("anthropic", "claude-opus-5-5");
	const otherOpus55 = m("aisswitch-anthropic", "claude-opus-5-5");
	assert.deepEqual(discoverFamilies([astra62, opus5, astra63, opus55, otherOpus55]), [
		{ family: "claude-opus", members: [otherOpus55, opus55, opus5] },
		{ family: "gpt-astra", members: [astra63, astra62] },
	]);
});

test("registers ~latest/<family> for every family across providers", () => {
	const h = harness();
	h.vm.sync(h.ctx);
	assert.deepEqual([...h.virtuals.keys()].sort(), [
		"~latest/claude-fable",
		"~latest/claude-haiku",
		"~latest/claude-opus",
		"~latest/deepseek-flash",
		"~latest/gpt-astra",
		"~latest/gpt-sol",
	]);
	assert.equal(h.virtuals.get("~latest/claude-opus").contextWindow, 2000);
	assert.deepEqual(h.virtuals.get("~latest/claude-fable").thinkingLevels, ["off", "low", "medium", "high", "xhigh", "max"]);
});

test("routes to the newest model of the family on any provider", () => {
	const h = harness();
	h.vm.sync(h.ctx);
	assert.equal(route(h, "~latest/claude-opus"), "anthropic/claude-opus-5-6:high");
	assert.equal(route(h, "~latest/claude-fable"), "aisswitch-anthropic/claude-fable-5-2:high");
	assert.equal(route(h, "~latest/gpt-astra"), "openai-codex/gpt-6.3-astra:high");
	assert.equal(route(h, "~latest/claude-haiku"), "anthropic/claude-haiku-4-5:high");
	assert.equal(route(h, "~latest/deepseek-flash"), "aisswitch-anthropic/deepseek-v4.1-flash-1204:high");
});

test("preferProviders wins over a newer version elsewhere", () => {
	const h = harness({ latest: { preferProviders: ["aisswitch-*"] } });
	h.vm.sync(h.ctx);
	assert.equal(route(h, "~latest/claude-opus"), "aisswitch-anthropic/claude-opus-5-5:high");
	// Families the preferred provider lacks still resolve.
	assert.equal(route(h, "~latest/claude-haiku"), "anthropic/claude-haiku-4-5:high");
});

test("tool follow-ups stay on the model that handled the turn", () => {
	const h = harness();
	h.vm.sync(h.ctx);
	const previous = { model: CATALOG[6], thinkingLevel: "low" };
	assert.equal(route(h, "~latest/claude-opus", { reason: "continuation", previous }), "aisswitch-anthropic/claude-opus-5-5:low");
	assert.equal(route(h, "~latest/claude-opus", { reason: "user", previous }), "anthropic/claude-opus-5-6:high");
	const other = { model: CATALOG[4] };
	assert.equal(route(h, "~latest/claude-opus", { reason: "continuation", previous: other }), "anthropic/claude-opus-5-6:high");
});

test("pins override the newest model", () => {
	const h = harness({ pins: { "~latest/claude-opus": "aisswitch-anthropic/claude-opus-5-5" } });
	h.vm.sync(h.ctx);
	assert.equal(route(h, "~latest/claude-opus"), "aisswitch-anthropic/claude-opus-5-5:high");
});

test("exclude and providers filter families", () => {
	const h = harness({ latest: { providers: ["anthropic"], exclude: ["*/claude-opus-5-6"] } });
	h.vm.sync(h.ctx);
	assert.deepEqual([...h.virtuals.keys()].sort(), ["~latest/claude-haiku", "~latest/claude-opus"]);
	assert.equal(route(h, "~latest/claude-opus"), "anthropic/claude-opus-5-5:high");
});

test("custom models get a ~ provider and fall back on retry", () => {
	const h = harness({
		models: [
			{ provider: "cheap", id: "deepseek-latest", targets: ["aisswitch-anthropic/deepseek-*"] },
			{ id: "smart", targets: ["~latest/claude-opus", "openai-codex/gpt-*-astra"], strategy: "fallback" },
		],
	});
	h.vm.sync(h.ctx);
	assert.equal(route(h, "~cheap/deepseek-latest"), "aisswitch-anthropic/deepseek-v4.1-flash-1204:high");
	assert.equal(route(h, "~virtual/smart"), "anthropic/claude-opus-5-6:high");
	const failed = { model: CATALOG[3], thinkingLevel: "high", message: { stopReason: "error" } };
	assert.equal(route(h, "~virtual/smart", { reason: "retry", failed }), "openai-codex/gpt-6.3-astra:high");
	const previous = { model: CATALOG[11], thinkingLevel: "medium" };
	assert.equal(route(h, "~virtual/smart", { reason: "continuation", previous }), "openai-codex/gpt-6.3-astra:medium");
});

test("custom model with a fixed thinking level", () => {
	const h = harness({ models: [{ provider: "~fast", id: "sol", targets: ["~latest/gpt-sol"], thinkingLevel: "low" }] });
	h.vm.sync(h.ctx);
	assert.equal(route(h, "~fast/sol"), "openai-codex/gpt-6.2-sol:low");
});

test("errors when no model of the family has credentials", () => {
	const h = harness();
	h.vm.sync(h.ctx);
	h.ctx.modelRegistry.getAvailable = () => [];
	assert.throws(() => route(h, "~latest/claude-opus"), /No claude-opus model with credentials/);
});

test("notifies when a ~latest model changes target", () => {
	const catalog = CATALOG.filter((model) => model.id !== "claude-opus-5-6");
	const h = harness({}, catalog);
	h.vm.sync(h.ctx);
	route(h, "~latest/claude-opus");
	catalog.push(CATALOG[3]);
	route(h, "~latest/claude-opus");
	assert.deepEqual(h.notices, ["~latest/claude-opus now routes to anthropic/claude-opus-5-6 (was aisswitch-anthropic/claude-opus-5-5)"]);
});

test("caches families, restores them at startup and drops stale ones", () => {
	const h = harness();
	h.vm.sync(h.ctx);
	const cached = JSON.parse(readFileSync(h.cachePath, "utf8"));
	assert.equal(cached.families.length, 6);

	const fresh = harness();
	writeFileSync(fresh.cachePath, JSON.stringify(cached));
	fresh.vm.restore();
	assert.equal(fresh.virtuals.size, 6);
	fresh.ctx.modelRegistry.getAvailable = () => CATALOG.filter((model) => model.provider === "openai-codex");
	fresh.vm.sync(fresh.ctx);
	assert.deepEqual([...fresh.virtuals.keys()].sort(), ["~latest/gpt-astra", "~latest/gpt-sol"]);
});

test("extension entry point reads config from the agent dir", () => {
	const dir = mkdtempSync(join(tmpdir(), "pvm-agent-"));
	writeFileSync(join(dir, "virtual-models.json"), JSON.stringify({ models: [{ id: "smart", targets: ["~latest/claude-opus"] }] }));
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	const virtuals = new Map();
	const handlers = new Map();
	const commands = new Map();
	try {
		piVirtualModel({
			registerVirtualModel: (def) => virtuals.set(`${def.provider}/${def.id}`, def),
			unregisterVirtualModel: () => {},
			on: (event, handler) => handlers.set(event, handler),
			registerCommand: (name, options) => commands.set(name, options),
		});
	} finally {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
	}
	assert.deepEqual([...virtuals.keys()], ["~virtual/smart"]);
	assert.ok(handlers.has("session_start"));
	assert.ok(commands.has("virtual-models"));
	handlers.get("session_start")({}, { hasUI: false, modelRegistry: { getAvailable: () => CATALOG } });
	assert.ok(virtuals.has("~latest/claude-opus"));
});

const AIS = [
	m("ais", "claude/opus-5-6"),
	m("ais", "claude/fable-5-2"),
	m("ais", "gpt/6.3-astra"),
];
const WITH_AIS = [...CATALOG.filter((model) => model.provider !== "aisswitch-anthropic"), ...AIS];
const LIMIT = "You have hit your usage limit. subscription_sharing_usage_limit_exceeded";
const failedMessage = (provider, model, errorMessage = LIMIT) => ({ role: "assistant", stopReason: "error", provider, model, api: "x", content: [], errorMessage });

test("fallback providers are used only when no other provider has the family", () => {
	const h = harness({ latest: { fallbackProviders: ["ais"] } }, WITH_AIS);
	h.vm.sync(h.ctx);
	// ais has the same version, but anthropic is primary.
	assert.equal(route(h, "~latest/claude-opus"), "anthropic/claude-opus-5-6:high");
	// Only ais has fable.
	assert.equal(route(h, "~latest/claude-fable"), "ais/claude/fable-5-2:high");
	assert.equal(route(h, "~latest/gpt-astra"), "openai-codex/gpt-6.3-astra:high");
});

test("a usage limit fails over to the fallback provider, then returns after the cooldown", async () => {
	const { isRetryableAssistantError } = await import("@earendil-works/pi-ai");
	const h = harness({ latest: { fallbackProviders: ["ais"], cooldownMinutes: 10 } }, WITH_AIS);
	h.vm.sync(h.ctx);
	h.ctx.model = { provider: "~latest", id: "claude-opus" };
	const failed = failedMessage("anthropic", "claude-opus-5-6");
	assert.equal(isRetryableAssistantError(failed), false, "pi would not retry the raw error");

	const result = h.vm.onMessageEnd(failed, h.ctx);
	assert.ok(result, "message is rewritten");
	assert.equal(result.message.piVirtualModelError, LIMIT);
	assert.equal(isRetryableAssistantError(result.message), true, "pi retries the rewritten error");
	assert.match(h.notices[0], /retries on ais\/claude\/opus-5-6/);

	const failedRoute = { model: CATALOG[3], thinkingLevel: "high", message: result.message };
	assert.equal(route(h, "~latest/claude-opus", { reason: "retry", failed: failedRoute }), "ais/claude/opus-5-6:high");
	// Tool follow-ups stay on ais; new messages too, while the cooldown lasts.
	const previous = { model: AIS[0], thinkingLevel: "high" };
	assert.equal(route(h, "~latest/claude-opus", { reason: "continuation", previous }), "ais/claude/opus-5-6:high");
	assert.equal(route(h, "~latest/claude-opus", { reason: "user", previous }), "ais/claude/opus-5-6:high");

	h.clock.t += 11 * 60_000;
	assert.equal(route(h, "~latest/claude-opus", { reason: "user", previous }), "anthropic/claude-opus-5-6:high");
});

test("failover leaves the error alone without an alternative or for other errors", () => {
	const h = harness({ latest: { fallbackProviders: ["ais"] } }, WITH_AIS);
	h.vm.sync(h.ctx);
	// Physical model selected: not ours.
	h.ctx.model = { provider: "anthropic", id: "claude-opus-5-6" };
	assert.equal(h.vm.onMessageEnd(failedMessage("anthropic", "claude-opus-5-6"), h.ctx), undefined);
	// Not a limit or availability error.
	h.ctx.model = { provider: "~latest", id: "claude-opus" };
	assert.equal(h.vm.onMessageEnd(failedMessage("anthropic", "claude-opus-5-6", "400 invalid_request_error: bad tool schema"), h.ctx), undefined);
	assert.equal(h.vm.cooldowns.size, 0);
	// ais itself fails and anthropic is already cooling: nothing left, so the error stays.
	h.vm.onMessageEnd(failedMessage("anthropic", "claude-opus-5-6"), h.ctx);
	assert.equal(h.vm.onMessageEnd(failedMessage("ais", "claude/opus-5-6", "429 Too Many Requests"), h.ctx), undefined);
	// Every provider cools down: the best model is tried anyway.
	assert.equal(route(h, "~latest/claude-opus"), "anthropic/claude-opus-5-6:high");
});

test("custom models skip providers on cooldown", () => {
	const h = harness({ latest: { fallbackProviders: ["ais"] }, models: [{ id: "smart", targets: ["~latest/claude-opus", "~latest/gpt-astra"] }] }, WITH_AIS);
	h.vm.sync(h.ctx);
	h.ctx.model = { provider: "~virtual", id: "smart" };
	const result = h.vm.onMessageEnd(failedMessage("anthropic", "claude-opus-5-6"), h.ctx);
	assert.ok(result);
	const failed = { model: CATALOG[3], thinkingLevel: "high", message: result.message };
	assert.equal(route(h, "~virtual/smart", { reason: "retry", failed }), "ais/claude/opus-5-6:high");
});

test("a model the account cannot use (404) is skipped for that model only", async () => {
	const { isRetryableAssistantError } = await import("@earendil-works/pi-ai");
	const h = harness({ latest: { fallbackProviders: ["ais"] } }, WITH_AIS);
	h.vm.sync(h.ctx);
	h.ctx.model = { provider: "~latest", id: "claude-opus" };
	const notFound = '404 {"type":"error","error":{"type":"not_found_error","message":"model: claude-opus-5-6"}}';
	const result = h.vm.onMessageEnd(failedMessage("anthropic", "claude-opus-5-6", notFound), h.ctx);
	assert.ok(result);
	assert.equal(isRetryableAssistantError(result.message), true);
	assert.equal(h.vm.cooldowns.size, 0, "provider is not on cooldown");
	// Next newest on the same primary provider, not the ais fallback.
	const failed = { model: CATALOG[3], thinkingLevel: "high", message: result.message };
	assert.equal(route(h, "~latest/claude-opus", { reason: "retry", failed }), "anthropic/claude-opus-5-5:high");
	assert.equal(route(h, "~latest/claude-opus"), "anthropic/claude-opus-5-5:high");
	// Persisted, so the next session skips it too.
	const cached = JSON.parse(readFileSync(h.cachePath, "utf8"));
	assert.ok(cached.missingModels["anthropic/claude-opus-5-6"] > h.clock.t);
	const fresh = harness({ latest: { fallbackProviders: ["ais"] } }, WITH_AIS, h.clock);
	writeFileSync(fresh.cachePath, JSON.stringify(cached));
	fresh.vm.restore();
	fresh.vm.sync(fresh.ctx);
	assert.equal(route(fresh, "~latest/claude-opus"), "anthropic/claude-opus-5-5:high");
});

test("writes modelResponseAliases for virtual models into the pi-subagents config", async () => {
	const { mkdirSync } = await import("node:fs");
	const dir = join(mkdtempSync(join(tmpdir(), "pvm-sub-")), "subagent");
	mkdirSync(dir);
	const path = join(dir, "config.json");
	writeFileSync(path, JSON.stringify({ disabledFeatures: ["workflow-scripts"], modelResponseAliases: { "corp/x": ["x-1"], "~latest/gone": ["old"] } }));
	const config = parseConfig({ models: [{ id: "smart", targets: ["~latest/claude-opus", "openai-codex/gpt-6.3-astra"] }] });
	const vm = createVirtualModels({ registerVirtualModel() {}, unregisterVirtualModel() {} }, config, join(dir, "cache.json"), () => 1, path);
	const ctx = { hasUI: false, modelRegistry: { getAvailable: () => CATALOG } };
	vm.sync(ctx);
	const written = JSON.parse(readFileSync(path, "utf8"));
	assert.deepEqual(written.disabledFeatures, ["workflow-scripts"]);
	assert.deepEqual(written.modelResponseAliases["corp/x"], ["x-1"]);
	assert.equal(written.modelResponseAliases["~latest/gone"], undefined);
	assert.deepEqual(written.modelResponseAliases["~latest/claude-opus"], ["claude-opus-4-8", "claude-opus-5", "claude-opus-5-5", "claude-opus-5-6"]);
	assert.deepEqual(written.modelResponseAliases["~latest/deepseek-flash"], ["deepseek-v4.1-flash-1017", "deepseek-v4.1-flash-1204"]);
	assert.deepEqual(written.modelResponseAliases["~virtual/smart"], ["claude-opus-5-6", "gpt-6.3-astra"]);
	const before = readFileSync(path, "utf8");
	vm.sync(ctx);
	assert.equal(readFileSync(path, "utf8"), before);
});

test("leaves the pi-subagents config alone when it is missing, invalid, or disabled", async () => {
	const { existsSync } = await import("node:fs");
	const ctx = { hasUI: false, modelRegistry: { getAvailable: () => CATALOG } };
	const pi = { registerVirtualModel() {}, unregisterVirtualModel() {} };
	const base = mkdtempSync(join(tmpdir(), "pvm-sub-"));
	const absent = join(base, "subagent", "config.json");
	createVirtualModels(pi, parseConfig({}), join(base, "c1.json"), () => 1, absent).sync(ctx);
	assert.equal(existsSync(absent), false);
	const broken = join(base, "broken.json");
	writeFileSync(broken, "{ nope");
	const warnings = [];
	const original = console.warn;
	console.warn = (message) => warnings.push(message);
	try {
		createVirtualModels(pi, parseConfig({}), join(base, "c2.json"), () => 1, broken).sync(ctx);
	} finally {
		console.warn = original;
	}
	assert.equal(readFileSync(broken, "utf8"), "{ nope");
	assert.match(warnings.join("\n"), /not updating/);
	const off = join(base, "off.json");
	writeFileSync(off, "{}");
	createVirtualModels(pi, parseConfig({ subagentAliases: false }), join(base, "c3.json"), () => 1, off).sync(ctx);
	assert.equal(readFileSync(off, "utf8"), "{}");
});
