import { describe, expect, it } from "vitest";
import { checkDuplicateCommands, checkToolCollisions } from "../src/checks/commands.ts";

describe("checkDuplicateCommands", () => {
	it("groups :N suffixed commands and names their sources", () => {
		const findings = checkDuplicateCommands([
			{ name: "btw:1", origin: "npm:@geraldi/piglet" },
			{ name: "btw:2", origin: "npm:@geraldi/pi-btw" },
			{ name: "skill:tdd", origin: "/skills" },
		]);
		expect(findings).toHaveLength(1);
		expect(findings[0]).toMatchObject({ status: "warn", message: expect.stringContaining("/btw is registered 2 times") });
		expect(findings[0]?.message).toContain("npm:@geraldi/pi-btw");
	});

	it("is ok without duplicates", () => {
		expect(checkDuplicateCommands([{ name: "doctor", origin: "x" }])).toEqual([{ status: "ok", message: "1 commands, no duplicate names" }]);
	});
});

describe("checkToolCollisions", () => {
	const builtins = new Set(["read", "grep"]);

	it("reports duplicate tool names as errors", () => {
		const findings = checkToolCollisions(
			[
				{ name: "web_search", source: "npm:a" },
				{ name: "web_search", source: "npm:b" },
			],
			builtins,
		);
		expect(findings[0]).toMatchObject({ status: "error", message: expect.stringContaining('"web_search" is registered 2 times') });
	});

	it("lists built-in tools replaced by extensions as information", () => {
		const findings = checkToolCollisions(
			[
				{ name: "read", source: "builtin" },
				{ name: "grep", source: "npm:@ff-labs/pi-fff" },
			],
			builtins,
		);
		expect(findings.map((finding) => finding.status)).toEqual(["ok", "ok"]);
		expect(findings[1]?.message).toContain("grep (npm:@ff-labs/pi-fff)");
	});
});
