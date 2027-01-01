import { describe, expect, it } from "vitest";
import { formatHits, registerMemorySearch, type SearchHit } from "../src/search.js";

const hit = (over: Partial<SearchHit> = {}): SearchHit => ({
	id: "c1",
	ref: "preference-mise",
	tier: "t2",
	status: "promoted",
	kind: "preference",
	source: "user",
	date: "2026-11-02",
	cwd: "/home/u",
	tags: ["preference", "npm"],
	path: "/m/preference-mise.md",
	score: 3.2,
	text: "Use mise for global npm installs.",
	...over,
});

function registered(search: Parameters<typeof registerMemorySearch>[1]) {
	let tool: { name: string; execute: (id: string, p: unknown) => Promise<{ content: Array<{ text: string }> }> } | undefined;
	registerMemorySearch({ registerTool: (t: never) => (tool = t) } as never, search);
	if (!tool) throw new Error("not registered");
	return tool;
}

describe("formatHits", () => {
	it("labels approved and unverified records", () => {
		const text = formatHits([hit(), hit({ tier: "t1", status: "provisional", ref: "c2", text: "Maybe yarn." })], "npm");
		expect(text).toContain("[T2 preference 2026-11-02] preference-mise (approved) #preference #npm");
		expect(text).toContain("(provisional, unverified)");
		expect(formatHits([], "x")).toBe('No memory matches "x".');
	});
});

describe("memory_search tool", () => {
	it("returns hits, asks for input, and reports failures", async () => {
		const tool = registered(async () => [hit()]);
		expect(tool.name).toBe("memory_search");
		expect((await tool.execute("1", { query: "npm" })).content[0].text).toContain("Use mise");
		expect((await tool.execute("1", {})).content[0].text).toBe("Give a query, a tag or a project.");
		const failing = registered(async () => ({ error: "boom" }));
		expect((await failing.execute("1", { query: "x" })).content[0].text).toBe("memory_search failed: boom");
	});

	it("passes search text and filters directly and caps the limit", async () => {
		const tool = registered(async (params) => {
			expect(params).toEqual({ query: "-vpn", tag: "infra", project: "/work", limit: 25 });
			return [hit()];
		});
		await tool.execute("1", { query: "-vpn", tag: "infra", project: "/work", limit: 99 });
	});
});
