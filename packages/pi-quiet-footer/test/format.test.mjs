import assert from "node:assert/strict";
import test from "node:test";
import { formatModel, formatTokens, partsWidth, statsParts } from "../src/format.ts";

const base = { tokens: 223_000, cacheHitRate: 99.6, cost: 3.407, contextPercent: 15.04, contextWindow: 1_000_000, autoCompaction: true };
const text = (stats) => statsParts(stats).map((p) => p.text).join(" · ");

test("formats the agreed quiet stats line", () => {
	assert.equal(text(base), "223k tokens · 99.6% cached · $3.41 · 15% of 1M");
});

test("hides empty items and shows auto-compact only when off", () => {
	const line = text({ ...base, tokens: 0, cacheHitRate: undefined, cost: 0, autoCompaction: false });
	assert.equal(line, "15% of 1M · auto-compact off");
});

test("context shows one decimal below 10% and ? after compaction", () => {
	assert.equal(text({ ...base, tokens: 0, cacheHitRate: undefined, cost: 0, contextPercent: 4.2 }), "4.2% of 1M");
	assert.equal(text({ ...base, tokens: 0, cacheHitRate: undefined, cost: 0, contextPercent: 3 }), "3% of 1M");
	assert.equal(text({ ...base, tokens: 0, cacheHitRate: undefined, cost: 0, contextPercent: null }), "? of 1M");
});

test("warning colors follow context and cache thresholds", () => {
	const tone = (stats, needle) => statsParts(stats).find((p) => p.text.includes(needle)).tone;
	assert.equal(tone(base, "of"), "dim");
	assert.equal(tone({ ...base, contextPercent: 75 }, "of"), "warning");
	assert.equal(tone({ ...base, contextPercent: 95 }, "of"), "error");
	assert.equal(tone({ ...base, cacheHitRate: 50 }, "cached"), "warning");
});

test("context never gets a drop priority; tokens drop first", () => {
	const parts = statsParts(base);
	assert.deepEqual(parts.map((p) => p.drop), [3, 2, 1, 0]);
});

test("model label shows the thinking level once", () => {
	assert.equal(formatModel({ selected: "claude-opus", routed: "claude-opus-5-5", thinking: "medium" }), "claude-opus → claude-opus-5-5 · medium");
	assert.equal(formatModel({ selected: "gpt-6.2-sol", thinking: "medium" }), "gpt-6.2-sol · medium");
	assert.equal(formatModel({ selected: "plain-model" }), "plain-model");
});

test("token and width helpers", () => {
	assert.deepEqual([999, 1000, 1234, 223_000, 1_000_000, 5_100_000, 12_000_000].map(formatTokens), ["999", "1k", "1.2k", "223k", "1M", "5.1M", "12M"]);
	assert.equal(partsWidth([{ text: "ab" }, { text: "cde" }]), 2 + 3 + 3);
});
