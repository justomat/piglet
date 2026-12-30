import { describe, expect, it } from "vitest";
import { formatJson, formatText, reportLines } from "../src/report.ts";
import { runChecks } from "../src/runner.ts";
import type { CheckResult } from "../src/types.ts";

describe("runChecks", () => {
	it("isolates failures and timeouts so the report still completes", async () => {
		const results = await runChecks(
			[
				{ id: "good", group: "A", title: "Good", run: () => [{ status: "ok", message: "fine" }] },
				{ id: "boom", group: "A", title: "Boom", run: () => { throw new Error("kaput"); } },
				{ id: "slow", group: "B", title: "Slow", timeoutMs: 20, run: () => new Promise(() => {}) },
				{ id: "empty", group: "B", title: "Empty", run: async () => [] },
			],
			1_000,
		);
		expect(results.map((result) => [result.id, result.status])).toEqual([
			["good", "ok"],
			["boom", "warn"],
			["slow", "warn"],
			["empty", "ok"],
		]);
		expect(results[1]?.findings[0]?.message).toBe("check could not run: kaput");
		expect(results[2]?.findings[0]?.message).toContain("timed out after 20 ms");
	});

	it("runs checks in parallel", async () => {
		const started = Date.now();
		const sleep = () => new Promise<[]>((resolve) => setTimeout(() => resolve([]), 50));
		await runChecks(Array.from({ length: 5 }, (_, i) => ({ id: `c${i}`, group: "G", title: "T", run: sleep })));
		expect(Date.now() - started).toBeLessThan(200);
	});
});

const results: CheckResult[] = [
	{ id: "a", group: "Install", title: "Pi version", status: "ok", durationMs: 1, findings: [{ status: "ok", message: "1.12.0 (latest)" }] },
	{
		id: "b",
		group: "Models",
		title: "Models",
		status: "error",
		durationMs: 1,
		findings: [
			{ status: "error", message: 'defaultModel "x" is not in the model registry', fix: "Pick a model with /model" },
			{ status: "warn", message: "pattern matches nothing" },
		],
	},
];

describe("report", () => {
	it("formats grouped text with status symbols and fixes", () => {
		expect(formatText(results)).toBe(
			[
				"Pi doctor: 1 error, 1 warning across 2 checks",
				"",
				"Install",
				"  ✓ Pi version: 1.12.0 (latest)",
				"",
				"Models",
				'  ✗ Models: defaultModel "x" is not in the model registry',
				"      → Pick a model with /model",
				"  ! Models: pattern matches nothing",
				"",
			].join("\n"),
		);
	});

	it("says all checks passed when there are no problems", () => {
		expect(reportLines([results[0]!])[0]?.text).toBe("All 1 checks passed");
	});

	it("emits raw JSON with a summary", () => {
		const parsed = JSON.parse(formatJson(results));
		expect(parsed.summary).toEqual({ errors: 1, warnings: 1 });
		expect(parsed.checks[1].findings[0].fix).toBe("Pick a model with /model");
	});
});
