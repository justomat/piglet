import { describe, expect, it } from "vitest";
import { parseQuickNote, parseSleepCommand, quickNoteArgs } from "../src/sleep/user-input.js";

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

describe("quickNoteArgs", () => {
	it("adds session and cwd only when known", () => {
		expect(quickNoteArgs({ kind: "warning", text: "prod needs VPN" }, "s-1", "/work")).toEqual(
			["capture", "--text=prod needs VPN", "--source", "user", "--kind", "warning", "--session", "s-1", "--cwd", "/work"]);
		expect(quickNoteArgs({ kind: "fact", text: "v2" }, "", "")).toEqual(["capture", "--text=v2", "--source", "user", "--kind", "fact"]);
	});
});

describe("parseSleepCommand", () => {
	const awaited = (args: string, invocation: string[]) =>
		expect(parseSleepCommand(args), args).toMatchObject({ invocation, detached: false });
	const background = (args: string, invocation: string[], log = "hook.log") =>
		expect(parseSleepCommand(args), args).toMatchObject({ invocation, detached: true, log });

	it("defaults to a verbose status", () => {
		expect(parseSleepCommand("")).toEqual({ verb: "status", argc: 0, invocation: ["status", "-v"], detached: false });
		expect(parseSleepCommand(undefined)).toMatchObject({ verb: "status", invocation: ["status", "-v"] });
		awaited("  status  ", ["status", "-v"]);
		awaited("review", ["status", "-v"]);
	});

	it("maps awaited verbs to sleepctl arguments", () => {
		awaited("capture keep  replies short", ["capture", "--text=keep replies short", "--source", "user", "--kind", "preference"]);
		awaited("mine", ["mine"]);
		awaited("mine --dry-run", ["mine", "--dry-run"]);
		awaited("nightly dry-run --force", ["nightly", "--dry-run", "--force"]);
		awaited("show b1234", ["show", "b1234"]);
		awaited("show", ["show", ""]);
		awaited("promote b1234 extra", ["promote", "b1234"]);
		awaited("refuse b1234", ["refuse", "b1234"]);
		awaited("prune", ["prune"]);
		awaited("doctor", ["doctor"]);
		awaited("replay", ["replay"]);
	});

	it("detaches the model calls", () => {
		background("sleep", ["sleep"]);
		background("sleep --FORCE", ["sleep", "--force"]);
		background("nightly", ["nightly"]);
		background("nightly force", ["nightly", "--force"]);
		background("replay --run", ["replay", "--run"], "replay.log");
	});

	it("counts arguments and reports an unknown verb", () => {
		expect(parseSleepCommand("capture a b c")).toMatchObject({ verb: "capture", argc: 3 });
		expect(parseSleepCommand("wake now")).toEqual({ verb: "wake", argc: 1, unknown: true });
	});
});
