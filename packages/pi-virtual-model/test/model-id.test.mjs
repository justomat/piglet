import assert from "node:assert/strict";
import { test } from "node:test";
import { compareModelIds, parseModelId } from "../src/model-id.ts";

const cases = {
	"claude-opus-5-5": { family: "claude-opus", version: [5, 5] },
	"claude-opus-5": { family: "claude-opus", version: [5] },
	"claude-fable-5-2": { family: "claude-fable", version: [5, 2] },
	"gpt-6.3-astra": { family: "gpt-astra", version: [6, 3] },
	"gpt-6-astra": { family: "gpt-astra", version: [6] },
	"gpt-5.6-luna": { family: "gpt-luna", version: [5, 6] },
	"gpt-5.4": { family: "gpt", version: [5, 4] },
	"glm-5.3-flash": { family: "glm-flash", version: [5, 3] },
	"kimi-k3": { family: "kimi", version: [3] },
	"anthropic/claude-opus-5-5": { family: "claude-opus", version: [5, 5] },
	"openai/gpt-6.3-astra": { family: "gpt-astra", version: [6, 3] },
	"claude/fable-5-2": { family: "claude-fable", version: [5, 2] },
	"gpt/6.3-astra": { family: "gpt-astra", version: [6, 3] },
	"deepseek/v4.1-flash-1017": { family: "deepseek-flash", version: [4, 1], date: { value: 1017, digits: 4 } },
	"kimi/k3": { family: "kimi", version: [3] },
	"o3": { family: "o", version: [3] },
	"o4-mini": { family: "o-mini", version: [4] },
	"deepseek-v4-pro": { family: "deepseek-pro", version: [4] },
	"deepseek-v4.1-flash-1017": { family: "deepseek-flash", version: [4, 1], date: { value: 1017, digits: 4 } },
	"claude-haiku-4-5-20251001": { family: "claude-haiku", version: [4, 5], date: { value: 20251001, digits: 8 } },
	"claude-3-5-sonnet-20241022": { family: "claude-sonnet", version: [3, 5], date: { value: 20241022, digits: 8 } },
	"gpt-4o-2024-08-06": { family: "gpt-4o", version: [], date: { value: 20240806, digits: 8 } },
	"gemini-2.5-pro-preview-05-06": { family: "gemini-pro-preview", version: [2, 5], date: { value: 506, digits: 4 } },
	"gemini-2.5-flash-preview-250520": { family: "gemini-flash-preview", version: [2, 5], date: { value: 20250520, digits: 8 } },
};

for (const [id, expected] of Object.entries(cases)) {
	test(`parses ${id}`, () => assert.deepEqual(parseModelId(id), expected));
}

test("skips IDs that are already aliases or have no version", () => {
	assert.equal(parseModelId("claude-opus-latest"), undefined);
	assert.equal(parseModelId("gpt-4o"), undefined);
	assert.equal(parseModelId("sonnet"), undefined);
});

test("1204 is a date, not a version", () => {
	assert.deepEqual(parseModelId("deepseek-v4.1-flash-1204"), { family: "deepseek-flash", version: [4, 1], date: { value: 1204, digits: 4 } });
	// Not a valid MMDD, so it stays part of the name.
	assert.equal(parseModelId("model-v2-1399").family, "model-1399");
});

const newer = (a, b) => compareModelIds(parseModelId(a), parseModelId(b)) > 0;

test("orders by version, then undated, then date", () => {
	assert.ok(newer("claude-opus-5-5", "claude-opus-5"));
	assert.ok(newer("claude-opus-5", "claude-opus-4-8"));
	assert.ok(newer("gpt-6.3-astra", "gpt-6.2-astra"));
	assert.ok(newer("gpt-6.10-astra", "gpt-6.9-astra"));
	assert.ok(newer("claude-haiku-4-5", "claude-haiku-4-5-20251001"));
	assert.ok(newer("deepseek-v4.1-flash-1204", "deepseek-v4.1-flash-1017"));
	assert.ok(newer("deepseek-v4.2-flash-0105", "deepseek-v4.1-flash-1204"));
});
