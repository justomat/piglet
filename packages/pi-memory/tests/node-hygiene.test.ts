import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { doctor, formatDoctor } from "../src/sleep/hygiene.js";

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function store() {
	const cwd = mkdtempSync(path.join(tmpdir(), "piglet-node-hygiene-"));
	roots.push(cwd);
	const home = path.join(cwd, "sleep");
	const memory = path.join(cwd, "memory");
	const options = { cwd, env: { SLEEP_HOME: home, SLEEP_MEMORY_DIR: memory }, now: new Date("2026-04-01T12:00:00Z") };
	const put = (name: string, text: string | Buffer) => {
		const file = path.join(cwd, name);
		mkdirSync(path.dirname(file), { recursive: true });
		writeFileSync(file, text);
		return file;
	};
	const candidate = (id: string, body: string, meta: Record<string, string> = {}, dir = "sleep/candidates") => {
		const fields = { id, status: "provisional", kind: "fact", ts: "2026-04-01T12:00:00+0000", ...meta };
		return put(`${dir}/${id}.md`, `---\n${Object.entries(fields).map(([key, value]) => `${key}: ${value}`).join("\n")}\n---\n${body}\n`);
	};
	return { cwd, home, memory, options, put, candidate };
}

function tree(dir: string): unknown {
	return readdirSync(dir, { withFileTypes: true }).map(entry => {
		const file = path.join(dir, entry.name);
		return [entry.name, entry.isDirectory() ? tree(file) : readFileSync(file).toString("base64")];
	});
}

describe("doctor", () => {
	it("is read-only even if the store does not exist", async () => {
		const { cwd, home, memory, options } = store();
		expect(await doctor(options)).toEqual([]);
		expect(existsSync(home)).toBe(false);
		expect(existsSync(memory)).toBe(false);
		expect(readdirSync(cwd)).toEqual([]);
	});

	it("scans repeated headings and stale values by file, including supplied targets", async () => {
		const { cwd, put, options } = store();
		const deploy = put("memory/deploy.md", "---\r\nnotes: old.example\r\n---\r\n## Related\r\nFirst\r\n### Related\r\nSecond\r\n");
		put("memory/other.md", "## Related\nOnly once in this file.\n");
		put("memory/MEMORY.md", "- Old.Example index entry\n");
		put("memory/ignored.txt", "Old.Example\n");
		put("extra.txt", "# Notes\nold.EXAMPLE\n# Notes\n");
		const before = tree(cwd);
		const needle = "  OLD.example  ";
		expect(await doctor({ ...options, needle, targets: ["missing.md", "extra.txt"] })).toEqual([
			{ issue: "duplicate-heading-in-file", heading: "Notes", count: 2, file: "extra.txt" },
			{ issue: "duplicate-heading-in-file", heading: "Related", count: 2, file: deploy },
			{ issue: "stale-value-in-memory", file: "extra.txt", value: needle },
			{ issue: "stale-value-in-memory", file: deploy, value: needle },
		]);
		expect(tree(cwd)).toEqual(before);
	});

	it("compares valid provisional claims with each other and with memory bodies, not the index", async () => {
		const { put, candidate, options } = store();
		const text = "Use rtk proxy for raw passthrough.";
		const file = put("override/terminal.md", `---\nstatus: promoted\n---\n# Wrapper\n\n${text}\n`);
		put("override/MEMORY.md", text);
		put("memory/wrong.md", text);
		candidate("a", text);
		candidate("b", text.toUpperCase(), { kept: "true", kept_until: "2026-05-01" });
		candidate("done", text, { status: "superseded" });
		candidate("unaddressable", text, { id: "wrong" });
		candidate("no-id", text, { id: "" });
		candidate("archived", text, {}, "sleep/archive/candidates");
		expect(await doctor({ ...options, memoryDir: "override" })).toEqual([
			{ issue: "near-duplicate-candidates", pair: ["a", "b"], similarity: 1 },
			{ issue: "candidate-duplicates-memory", id: "a", file: path.relative(options.cwd, file), similarity: 1 },
			{ issue: "candidate-duplicates-memory", id: "b", file: path.relative(options.cwd, file), similarity: 1 },
		]);
	});

	it("orders a contradictory pair on world time only when both claims carry it", async () => {
		const { candidate, options } = store();
		const old = "The deploy host is mars.internal and we push from prod.";
		const fix = "The deploy host is no longer mars.internal; we push from staging now.";
		const recordedLate = "2026-04-01T12:00:00+0000";
		const recordedEarly = "2026-03-29T12:00:00+0000";
		candidate("cdoc", old, { ts: recordedLate, event_at: "2026-02-01" });
		candidate("cfix", fix, { ts: recordedEarly, event_at: "2026-03-01" });
		candidate("crefused", fix, { status: "refused" });
		const hit = { issue: "contradicting-candidates", pair: ["cdoc", "cfix"], similarity: 0.6 };
		expect(await doctor(options)).toEqual([
			{ ...hit, older: "cdoc", newer: "cfix", suggest: "sleepctl supersede cdoc cfix" },
		]);
		candidate("cfix", fix, { ts: recordedEarly });
		expect(await doctor(options)).toEqual([
			{ ...hit, older: "cfix", newer: "cdoc", suggest: "sleepctl supersede cfix cdoc" },
		]);
		candidate("cdoc", old, { ts: recordedLate, status: "superseded" });
		expect(await doctor(options)).toEqual([]);
	});

	it("breaks time ties by candidate id and rounds overlap as the Python report does", async () => {
		const { candidate, options } = store();
		candidate("a", "the deploy host uses mars");
		candidate("b", "the deploy host uses mars no longer staging");
		expect(await doctor(options)).toEqual([
			{ issue: "contradicting-candidates", pair: ["a", "b"], similarity: 0.62,
				older: "a", newer: "b", suggest: "sleepctl supersede a b" },
		]);
	});

	it("does not turn two correction markers or two ordinary overlapping claims into a contradiction", async () => {
		const { candidate, options } = store();
		candidate("a", "The deployment host is no longer mars.internal; push from staging.");
		candidate("b", "The deployment host is no longer venus.internal; push from sandbox.");
		candidate("c", "Blue paint has a matte stucco finish with opaque tint.");
		candidate("d", "Red paint has a matte plaster finish with opaque tint and flecks.");
		expect(await doctor(options)).toEqual([]);
	});

	it("uses kind lifetimes, rediscovery clocks and keep windows for queue findings", async () => {
		const { candidate, options } = store();
		const recent = "2026-03-02T12:00:00+0000";
		const old = "2026-01-31T12:00:00+0000";
		candidate("active", "artifacts use cargo features", { ts: old, rediscovered_at: recent, rediscovered: "3" });
		candidate("kept-served", "dashboard polls over http", { ts: old, injected: "3", kept: "true", kept_until: "2026-04-20" });
		candidate("kept-unused", "switching expects clipboard synchronization", { ts: old, kept: "true", kept_until: "2026-04-20" });
		candidate("old", "server mirrors release tags", { ts: old, injected: "n/a", kept: "true", kept_until: "2026-03-31" });
		candidate("preference", "highlight test severity by color", { ts: recent, kind: "preference" });
		candidate("served", "checkout reads local registry", { ts: old, kind: "preference", injected: "2", rediscovered: "bad" });
		candidate("invalid", "preserve cache fabric order", { ts: "2026-02-30T12:00:00+0000", injected: "2" });
		expect(await doctor(options)).toEqual([
			{ issue: "stale-candidate-unrediscovered", id: "active", kind: "fact", threshold_weeks: 4, age_days: 30, last_seen: "2026-03-02", rediscovered: 3 },
			{ issue: "stale-candidate-unrediscovered", id: "old", kind: "fact", threshold_weeks: 4, age_days: 60, last_seen: "2026-01-31", rediscovered: 0 },
			{ issue: "served-ignored", id: "served", kind: "preference", threshold_weeks: 6.5, age_days: 60, injected: 2, rediscovered: 0 },
			{ issue: "unused-candidate-never-served", id: "old", kind: "fact", threshold_weeks: 8, age_days: 60, injected: 0, rediscovered: 0 },
			{ issue: "never-served-candidate", id: "old", kind: "fact", threshold_weeks: 2, age_days: 60, injected: 0, rediscovered: 0 },
			{ issue: "never-served-candidate", id: "preference", kind: "preference", threshold_weeks: 2, age_days: 30, injected: 0, rediscovered: 0 },
		]);
	});

	it("counts only valid JSON objects against each source session's buffer window", async () => {
		const { put, options } = store();
		const rows = '{"session":"different-from-filename"}\n';
		put("sleep/buffer/long.jsonl", rows.repeat(121) + "{}");
		put("sleep/buffer/full.jsonl", Buffer.concat([
			Buffer.from(rows.repeat(120) + '[]\nnull\n23\n}{\n{"text":"'), Buffer.from([0xff]), Buffer.from('"}\n'),
		]));
		put("sleep/buffer/small.jsonl", rows.repeat(20));
		put("sleep/buffer/ignored.txt", rows.repeat(121));
		expect(await doctor(options)).toEqual([
			{ issue: "buffer-invalid-utf8", session: "full", count: 1, first_line: 125 },
			{ issue: "buffer-exceeds-consolidation-window", session: "long", buffer_records: 122, window: 120, outside_window: 2 },
		]);
	});

	it("reports dangling supersede links across the archive and parked quarantine entries", async () => {
		const { cwd, candidate, put, options } = store();
		candidate("cnew", "the latest configuration", { supersedes: "cold|ignored-second-id", superseded_by: "missing-newer" });
		candidate("cold", "the old configuration", { status: "promoted", supersedes: "missing-older", superseded_by: "cnew" }, "sleep/archive/candidates");
		for (const id of ["b4", "b2", "b3", "b1"]) put(`sleep/.quarantine/${id}.json`, "{}");
		put("sleep/.quarantine/ignored.txt", "ignored");
		const before = tree(cwd);
		expect(await doctor(options)).toEqual([
			{ issue: "broken-supersede-link", id: "cnew", field: "superseded_by", missing: "missing-newer" },
			{ issue: "broken-supersede-link", id: "cold", field: "supersedes", missing: "missing-older" },
			{ issue: "quarantine-awaiting-review", count: 4, newest: ["b2", "b3", "b4"] },
		]);
		expect(tree(cwd)).toEqual(before);
	});
});

describe("formatDoctor", () => {
	it("prints a clean result, sorted capped groups, or an uncapped JSON report", () => {
		const headings = Array.from({ length: 6 }, (_, i) => ({
			issue: "duplicate-heading-in-file" as const, heading: "Heading " + i, count: 2, file: "note.md",
		}));
		const findings = [{ issue: "stale-value-in-memory" as const, file: "note.md", value: "old.example" }, ...headings];
		expect(formatDoctor([])).toBe("clean");
		expect(formatDoctor([], true)).toBe("[]");
		const lines = formatDoctor(findings).split("\n");
		expect(lines[0]).toBe("duplicate-heading-in-file (6)");
		expect(lines.slice(1, 6).every(line => line.startsWith("  - {"))).toBe(true);
		expect(lines[6]).toBe("  - … 1 more (use --json)");
		expect(lines[7]).toBe("stale-value-in-memory (1)");
		expect(formatDoctor(findings)).not.toContain("Heading 5");
		expect(JSON.parse(formatDoctor(findings, true))).toEqual(findings);
	});
});
