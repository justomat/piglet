import { describe, expect, it } from "vitest";
import { type ConfiguredPackageFacts, parsePackageSource } from "../src/checks/packages.ts";
import { checkSuggestions, SUGGESTED_PACKAGES } from "../src/checks/suggestions.ts";
import { reportLines, summarize } from "../src/report.ts";
import { worstStatus } from "../src/types.ts";

function pkg(source: string, overrides: Partial<ConfiguredPackageFacts> = {}): ConfiguredPackageFacts {
	return { source, scope: "user", parsed: parsePackageSource(source), installPath: "/x", exists: true, bundledPackageNames: [], ...overrides };
}

const suggested = [
	{ name: "a", description: "does a" },
	{ name: "@s/b", description: "does b" },
	{ name: "c", description: "does c" },
];

describe("checkSuggestions", () => {
	it("suggests only packages that are not configured", () => {
		expect(checkSuggestions([pkg("npm:a@1.0.0"), pkg("../b", { manifestName: "@s/b" })], suggested)).toEqual([
			{ status: "info", message: "c: does c", fix: "Optional: `pi install npm:c`" },
		]);
	});

	it("counts packages inside a collection", () => {
		expect(checkSuggestions([pkg("npm:all", { bundledPackageNames: ["a", "@s/b", "c"] })], suggested)).toEqual([
			{ status: "ok", message: "all suggested packages are configured" },
		]);
	});

	it("does not count suggestions as problems", () => {
		const findings = checkSuggestions([]);
		expect(findings).toHaveLength(SUGGESTED_PACKAGES.length);
		const result = { id: "s", group: "Suggestions", title: "Package", status: worstStatus(findings), findings, durationMs: 1 };
		expect(summarize([result])).toEqual({ errors: 0, warnings: 0 });
		expect(reportLines([result])[0]?.text).toBe("All 1 checks passed");
	});
});
