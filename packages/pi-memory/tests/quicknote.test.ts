import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

type QuickNote = { kind: string; text: string } | null;
type InputHandler = (event: unknown, ctx: unknown) => unknown;

// The extension reads SLEEP_HOME and SLEEPCTL when it is imported, so the store is pointed at a
// scratch directory first and the module is imported afterwards.
const home = mkdtempSync(path.join(tmpdir(), "pi-memory-quicknote-"));
const repo = path.resolve(__dirname, "../sleep");
let parseQuickNote: (input: unknown) => QuickNote;
let input: InputHandler;

beforeAll(async () => {
	vi.stubEnv("SLEEP_HOME", home);
	vi.stubEnv("SLEEP_REPO", repo);
	vi.stubEnv("SLEEPCTL", "");
	vi.stubEnv("SLEEP_DISABLE", "");
	vi.stubEnv("SLEEP_LLM_INVOKED", "");
	const mod = await import("../sleep/extension/index.ts");
	const { nodeSleep } = await import("../src/sleep/host.js");
	parseQuickNote = mod.parseQuickNote;
	const handlers = new Map<string, InputHandler>();
	mod.default({
		on: (event: string, fn: InputHandler) => handlers.set(event, fn),
		registerCommand: () => {},
	}, nodeSleep);
	input = handlers.get("input") as InputHandler;
});

afterAll(() => {
	vi.unstubAllEnvs();
});

function bufferRecords(): Array<Record<string, string>> {
	const dir = path.join(home, "buffer");
	return readdirSync(dir)
		.filter((f) => f.endsWith(".jsonl"))
		.flatMap((f) => readFileSync(path.join(dir, f), "utf8").split("\n").filter(Boolean))
		.map((line) => JSON.parse(line));
}

describe("parseQuickNote", () => {
	it("reads `# <text>` as a preference note", () => {
		expect(parseQuickNote("# always use pnpm here")).toEqual({ kind: "preference", text: "always use pnpm here" });
		expect(parseQuickNote("#\tuse tabs  \n")).toEqual({ kind: "preference", text: "use tabs" });
	});

	it("maps kind prefixes to store kinds", () => {
		expect(parseQuickNote("#pref keep replies short")).toEqual({ kind: "preference", text: "keep replies short" });
		expect(parseQuickNote("#preference: keep replies short")).toEqual({ kind: "preference", text: "keep replies short" });
		expect(parseQuickNote("#warn:prod needs VPN")).toEqual({ kind: "warning", text: "prod needs VPN" });
		expect(parseQuickNote("#Warning prod needs VPN")).toEqual({ kind: "warning", text: "prod needs VPN" });
		expect(parseQuickNote("#proc run make check first")).toEqual({ kind: "procedure", text: "run make check first" });
		expect(parseQuickNote("#procedure: run make check first")).toEqual({ kind: "procedure", text: "run make check first" });
		expect(parseQuickNote("#FACT the API is v2")).toEqual({ kind: "fact", text: "the API is v2" });
	});

	it("leaves everything else to the model", () => {
		for (const text of [
			"",
			"#",
			"#   ",
			"##",
			"## Heading",
			"#!",
			"#!/bin/sh",
			"#123 fix the login bug",
			"#123",
			"#todo look at this",
			"#pref",
			"#pref:   ",
			" # leading space",
			"fix #123 please",
			"# Title\n\nbody of a pasted markdown file",
			"# one\n# two",
		]) {
			expect(parseQuickNote(text), JSON.stringify(text)).toBeNull();
		}
		expect(parseQuickNote(undefined)).toBeNull();
	});
});

describe("quick note input", () => {
	it("saves the note once to T0 and skips the model turn", async () => {
		const notify = vi.fn();
		const ctx = { cwd: "/work/repo", sessionManager: { getSessionId: () => "s-quick" }, ui: { notify } };
		const result = await input({ text: "#warn prod deploy needs VPN", source: "interactive" }, ctx);
		expect(result).toEqual({ action: "handled" });
		expect(notify).toHaveBeenCalledTimes(1);
		expect(notify.mock.calls[0][0]).toMatch(/^memory: saved warning note b\d+[0-9a-f]{4}$/);
		expect(notify.mock.calls[0][1]).toBe("info");
		const records = bufferRecords();
		expect(records).toHaveLength(1);
		expect(records[0]).toMatchObject({ kind: "warning", text: "prod deploy needs VPN", session: "s-quick", cwd: "/work/repo" });
	}, 30000);

	it("ignores text an extension placed", () => {
		expect(input({ text: "# not mine", source: "extension" }, {})).toBeUndefined();
	});

	it("does nothing while sleep is disabled", () => {
		vi.stubEnv("SLEEP_DISABLE", "1");
		try {
			expect(input({ text: "# disabled", source: "interactive" }, {})).toBeUndefined();
		} finally {
			vi.stubEnv("SLEEP_DISABLE", "");
		}
	});
});
