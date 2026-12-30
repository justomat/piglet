import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { formatHits, pythonSearcher, registerMemorySearch, type SearchHit, searchArgs } from "../src/search.js";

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

describe("searchArgs", () => {
	it("builds a safe command line", () => {
		expect(searchArgs({ query: " -rf  npm ", tag: "todo", project: "/w", limit: 99, includeArchived: true })).toEqual([
			"-m", "sleepkit.search", "--json", "--tier", "all", "--limit", "25",
			"--tag", "todo", "--project", "/w", "--archive", "--", "-rf", "npm",
		]);
		expect(searchArgs({ tier: "t2" })).toEqual(["-m", "sleepkit.search", "--json", "--tier", "t2", "--limit", "8"]);
	});
});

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

	it("searches a real store through Python", async () => {
		const repo = path.resolve(__dirname, "../sleep");
		const home = mkdtempSync(path.join(tmpdir(), "pi-memory-search-"));
		const env = { ...process.env, SLEEP_HOME: home, PYTHONPATH: repo };
		execFileSync("python3", ["sleep.py", "capture", "--text", "unused"], { cwd: repo, env });
		execFileSync(
			"python3",
			["-c", "from sleepkit import store; print(store.add_candidate('Deploys need the VPN.', source='user', cwd='/w', tags=['deploy']))"],
			{ cwd: repo, env },
		);
		const old = { ...process.env };
		Object.assign(process.env, { SLEEP_HOME: home, SLEEP_REPO: repo });
		try {
			const found = await pythonSearcher(searchArgs({ query: "vpn deploys" }));
			expect(Array.isArray(found) && found[0].text).toBe("Deploys need the VPN.");
		} finally {
			process.env = old;
		}
	});
});
