import { describe, expect, it } from "vitest";
import { formatRestorePlan, parseRawTreeDiff, planRestore, type TreeChange } from "../extensions/rewind-plan.ts";

const Z = "0".repeat(40);
const A = "a".repeat(40);
const B = "b".repeat(40);

function change(path: string, status: TreeChange["status"], oldMode = "100644", newMode = "100644"): TreeChange {
	return { path, status, oldMode, newMode };
}

describe("parseRawTreeDiff", () => {
	it("parses NUL-separated diff-tree --raw records", () => {
		const fields = [
			`:000000 100644 ${Z} ${A} A`,
			"added file.txt",
			`:100644 000000 ${A} ${Z} D`,
			"gone.txt",
			`:100644 100755 ${A} ${B} M`,
			"src/run.sh",
			`:100644 120000 ${A} ${B} T`,
			"link",
		];
		expect(parseRawTreeDiff(fields)).toEqual([
			{ path: "added file.txt", status: "A", oldMode: "000000", newMode: "100644" },
			{ path: "gone.txt", status: "D", oldMode: "100644", newMode: "000000" },
			{ path: "src/run.sh", status: "M", oldMode: "100644", newMode: "100755" },
			{ path: "link", status: "T", oldMode: "100644", newMode: "120000" },
		]);
	});

	it("rejects unexpected lines", () => {
		expect(() => parseRawTreeDiff(["garbage", "x"])).toThrow(/Unexpected/);
	});
});

describe("planRestore", () => {
	it("classifies current→target changes as overwrite, delete and recreate", () => {
		const plan = planRestore(
			[change("b.txt", "D"), change("a.txt", "M"), change("c.txt", "A"), change("d", "T")],
			[],
		);
		expect(plan).toEqual([
			{ path: "a.txt", action: "overwrite", changedOutsidePi: false },
			{ path: "b.txt", action: "delete", changedOutsidePi: false },
			{ path: "c.txt", action: "recreate", changedOutsidePi: false },
			{ path: "d", action: "overwrite", changedOutsidePi: false },
		]);
	});

	it("marks files that changed since Pi's last snapshot", () => {
		const plan = planRestore([change("a.txt", "M"), change("b.txt", "D")], [change("b.txt", "A"), change("z.txt", "M")]);
		expect(plan.map((c) => [c.path, c.changedOutsidePi])).toEqual([
			["a.txt", false],
			["b.txt", true],
		]);
	});

	it("skips nested repositories (gitlinks)", () => {
		const plan = planRestore([change("vendor/lib", "D", "160000", "000000"), change("a.txt", "M")], []);
		expect(plan.map((c) => c.path)).toEqual(["a.txt"]);
	});
});

describe("formatRestorePlan", () => {
	it("lists files changed outside Pi first and truncates long lists", () => {
		const plan = planRestore(
			[change("a.txt", "M"), change("b.txt", "D"), change("c.txt", "A"), change("d.txt", "M")],
			[change("c.txt", "D")],
		);
		const text = formatRestorePlan("Restore files to this point?", plan, 2);
		const lines = text.split("\n");
		expect(lines[0]).toBe("Restore files to this point? 4 files change:");
		expect(lines[1]).toBe("  recreate  c.txt  ! changed outside Pi");
		expect(lines[2]).toBe("  overwrite a.txt");
		expect(lines[3]).toBe("  … and 2 more");
		expect(lines[4]).toMatch(/^1 file was changed outside Pi/);
	});
});
