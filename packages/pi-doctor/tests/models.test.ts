import { describe, expect, it } from "vitest";
import { checkModels, type ModelEntry, matchModelPattern } from "../src/checks/models.ts";

const models: ModelEntry[] = [
	{ provider: "anthropic", id: "claude-opus-4-5", hasAuth: true },
	{ provider: "anthropic", id: "claude-sonnet-4-5", hasAuth: true },
	{ provider: "openai", id: "gpt-5", hasAuth: false },
	{ provider: "~latest", id: "claude-opus", hasAuth: true },
];

describe("matchModelPattern", () => {
	it("matches provider/id globs, bare ids and strips thinking suffixes", () => {
		expect(matchModelPattern("anthropic/*", models)).toHaveLength(2);
		expect(matchModelPattern("anthropic/*:high", models)).toHaveLength(2);
		expect(matchModelPattern("gpt-5", models)).toEqual([models[2]]);
		expect(matchModelPattern("~latest/claude-opus", models)).toEqual([models[3]]);
		expect(matchModelPattern("nothing/*", models)).toEqual([]);
	});
});

describe("checkModels", () => {
	it("is ok when defaults and patterns resolve with credentials", () => {
		const findings = checkModels({ defaultProvider: "~latest", defaultModel: "claude-opus", enabledModels: ["anthropic/*"], models });
		expect(findings).toEqual([
			{ status: "ok", message: "default model ~latest/claude-opus" },
			{ status: "ok", message: "1 enabledModels patterns resolve" },
		]);
	});

	it("errors for an unknown provider or model", () => {
		expect(checkModels({ defaultProvider: "ghost", defaultModel: "x", models })[0]).toMatchObject({ status: "error", message: expect.stringContaining('defaultProvider "ghost"') });
		expect(checkModels({ defaultProvider: "anthropic", defaultModel: "claude-9", models })[0]).toMatchObject({ status: "error", message: expect.stringContaining("not in the model registry") });
	});

	it("warns about missing credentials and dead patterns", () => {
		const findings = checkModels({ defaultProvider: "openai", defaultModel: "gpt-5", enabledModels: ["openai/*", "old/*"], models });
		expect(findings).toEqual([
			expect.objectContaining({ status: "warn", message: 'defaultModel "openai/gpt-5" has no credentials', fix: expect.stringContaining("/login openai") }),
			expect.objectContaining({ status: "warn", message: 'enabledModels "openai/*" matches only models without credentials' }),
			expect.objectContaining({ status: "warn", message: 'enabledModels "old/*" matches no model' }),
		]);
	});

	it("reports registry errors and an empty credential set", () => {
		expect(checkModels({ models, registryError: "bad models.json" })[0]?.status).toBe("error");
		expect(checkModels({ models: [{ provider: "x", id: "y", hasAuth: false }] })[0]).toMatchObject({ status: "warn", message: "no model has credentials" });
	});
});
