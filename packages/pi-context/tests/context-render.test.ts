import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { buildContextReport } from "../src/context-report.ts";
import { allocateBarCells, displayPath, formatTokens, plainPaint, renderContextReport } from "../src/context-render.ts";

describe("formatTokens", () => {
	it("uses k and M suffixes", () => {
		expect(formatTokens(950)).toBe("950");
		expect(formatTokens(1000)).toBe("1k");
		expect(formatTokens(12_345)).toBe("12.3k");
		expect(formatTokens(1_250_000)).toBe("1.3M");
		expect(formatTokens(-1500)).toBe("-1.5k");
	});
});

describe("allocateBarCells", () => {
	it("allocates all cells proportionally", () => {
		expect(allocateBarCells([50, 25, 25], 4)).toEqual([2, 1, 1]);
		expect(allocateBarCells([1, 1, 1], 10).reduce((a, b) => a + b, 0)).toBe(10);
	});

	it("gives every positive value at least one cell", () => {
		const cells = allocateBarCells([1, 0, 1000], 10);
		expect(cells).toEqual([1, 0, 9]);
	});

	it("returns zeros for an empty total", () => {
		expect(allocateBarCells([0, 0], 5)).toEqual([0, 0]);
	});
});

describe("displayPath", () => {
	it("shortens paths under cwd and home", () => {
		expect(displayPath("/repo/AGENTS.md", "/repo", "/home/me")).toBe("AGENTS.md");
		expect(displayPath("/home/me/.pi/AGENTS.md", "/repo", "/home/me")).toBe("~/.pi/AGENTS.md");
		expect(displayPath("/etc/x", "/repo", "/home/me")).toBe("/etc/x");
	});
});

describe("renderContextReport", () => {
	const report = buildContextReport({
		model: { provider: "anthropic", id: "claude-x", name: "Claude X" },
		usage: { tokens: 20_000, contextWindow: 200_000, percent: 10 },
		settings: {},
		systemPrompt: `base ${"A".repeat(4000)}`,
		contextFiles: [{ path: "/repo/AGENTS.md", content: "A".repeat(4000) }],
		skills: [],
		tools: [{ name: "read", description: "Read a file", parameters: { type: "object" } }],
		messages: [],
	});

	it("renders plain lines that fit the width", () => {
		const lines = renderContextReport(report, { width: 70, paint: plainPaint, cwd: "/repo" });
		const text = lines.join("\n");
		expect(text).toContain("Claude X (anthropic/claude-x)");
		expect(text).toContain("20k / 200k tokens (10.0%)");
		expect(text).toContain("Auto-compaction at 183.6k (reserve 16.4k)");
		expect(text).toContain("AGENTS.md");
		expect(text).toContain("Unattributed");
		expect(text).toContain("estimates");
		for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(70);
	});

	it("passes colors through the paint function", () => {
		const colors = new Set<string>();
		renderContextReport(report, {
			width: 70,
			paint: (color, text) => {
				colors.add(color);
				return text;
			},
			cwd: "/repo",
		});
		expect(colors.has("accent")).toBe(true);
		expect(colors.has("warning")).toBe(true);
	});
});
