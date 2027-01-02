import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sleep, { type SleepExtensionAPI } from "../src/sleep/extension.js";
import { nodeSleep } from "../src/sleep/host.js";
import type { SleepHook, SleepInvokeResult, SleepRuntime } from "../src/sleep/runtime.js";

type Handler = (event: unknown, ctx: unknown) => unknown;
type Command = { handler: (args: string, ctx: unknown) => Promise<void> };

/** A Pi host that records what the extension registers, so a test can fire the events itself. */
function fakePi() {
	const handlers = new Map<string, Handler>();
	const options = new Map<string, unknown>();
	const commands = new Map<string, Command>();
	const pi = {
		on: (event: string, fn: Handler, opts?: unknown) => {
			handlers.set(event, fn);
			if (opts !== undefined) options.set(event, opts);
			return () => {};
		},
		registerCommand: (name: string, command: Command) => commands.set(name, command),
	};
	const fire = (event: string, payload: unknown, ctx: unknown = {}) => {
		const fn = handlers.get(event);
		if (!fn) throw new Error(`no handler for ${event}`);
		return fn(payload, ctx);
	};
	return { api: pi as unknown as SleepExtensionAPI, fire, options, commands };
}

/** A SleepRuntime that records calls and answers invoke() from a script. */
function fakeRuntime(answer: (args: string[]) => SleepInvokeResult = () => ({ ok: true, stdout: "" })) {
	const invoked: string[][] = [];
	const hooks: SleepHook[] = [];
	const detached: Array<{ args: string[]; log?: string }> = [];
	const runtime: SleepRuntime = {
		repo: "/pkg/sleep",
		cliPath: "/pkg/dist/sleepctl.mjs",
		async invoke(args) { invoked.push(args); return answer(args); },
		async hook(hook) { hooks.push(hook); },
		detach(args, log) { detached.push({ args, log }); },
	};
	return { runtime, invoked, hooks, detached };
}

const BLOCK = "<provisional-memory unverified=\"true\">\n- use pnpm\n</provisional-memory>";
const ctx = (extra: Record<string, unknown> = {}) => ({ cwd: "/work/repo", sessionManager: { getSessionId: () => "s-1" }, ...extra });
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
	vi.stubEnv("SLEEP_HOME", mkdtempSync(path.join(tmpdir(), "pi-memory-extension-")));
	vi.stubEnv("SLEEP_REPO", "");
	vi.stubEnv("SLEEPCTL", "");
	vi.stubEnv("SLEEP_DISABLE", "");
	vi.stubEnv("SLEEP_LLM_INVOKED", "");
	vi.stubEnv("SLEEP_MIN_RECORDS", "");
	vi.stubEnv("SLEEP_MIN_INTERVAL", "");
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("sleep extension registration", () => {
	it("exports the runtime's paths for the skill and the T2 tools", () => {
		const { runtime } = fakeRuntime();
		sleep(fakePi().api, runtime);
		expect(process.env.SLEEPCTL).toBe("/pkg/dist/sleepctl.mjs");
		expect(process.env.SLEEP_REPO).toBe("/pkg/sleep");
	});

	it("does not export a default SLEEP_HOME", () => {
		vi.stubEnv("HOME", process.env.SLEEP_HOME);
		vi.stubEnv("SLEEP_HOME", undefined);
		sleep(fakePi().api, fakeRuntime().runtime);
		expect(process.env.SLEEP_HOME).toBeUndefined();
	});

	it("keeps a SLEEP_REPO the human set", () => {
		vi.stubEnv("SLEEP_REPO", "/mine");
		sleep(fakePi().api, fakeRuntime().runtime);
		expect(process.env.SLEEP_REPO).toBe("/mine");
	});

	it("writes the load trace under SLEEP_HOME", async () => {
		const home = process.env.SLEEP_HOME!;
		const pi = fakePi();
		sleep(pi.api, fakeRuntime().runtime);
		await pi.fire("session_start", { reason: "startup" }, ctx());
		expect(process.env.SLEEP_HOME).toBe(home);
		const log = readFileSync(path.join(home, "logs", "extension.log"), "utf8");
		expect(log).toMatch(/\tsession_start\treason=startup cwd=\/work\/repo repo=\/pkg\/sleep sleepctl=\/pkg\/dist\/sleepctl.mjs\n/);
		expect(log).toMatch(/\tpublish\tnothing to publish project=\/work\/repo ok=true/);
	});
});

describe("sleep extension input", () => {
	it("copies a prompt into T0 and re-ranks the block by it, without intercepting", async () => {
		const pi = fakePi();
		const fake = fakeRuntime();
		sleep(pi.api, fake.runtime);
		expect(pi.fire("input", { text: "  fix the login bug  ", source: "interactive" }, ctx())).toBeUndefined();
		await flush();
		expect(fake.hooks).toEqual([{
			mode: "capture",
			payload: { hook_event_name: "UserPromptSubmit", prompt: "fix the login bug", session_id: "s-1", cwd: "/work/repo", pi_source: "interactive" },
		}]);
		expect(fake.invoked).toEqual([["inject", "--project", "/work/repo", "--query", "fix the login bug"]]);
	});

	it("ignores text an extension placed and empty text", () => {
		const pi = fakePi();
		const fake = fakeRuntime();
		sleep(pi.api, fake.runtime);
		expect(pi.fire("input", { text: "# not mine", source: "extension" }, ctx())).toBeUndefined();
		expect(pi.fire("input", { text: "   ", source: "interactive" }, ctx())).toBeUndefined();
		expect(fake.hooks).toEqual([]);
		expect(fake.invoked).toEqual([]);
	});

	it("saves a quick note through sleepctl capture and skips the model turn", async () => {
		const pi = fakePi();
		const fake = fakeRuntime(() => ({ ok: true, stdout: "OK b1700000000abcd\n" }));
		sleep(pi.api, fake.runtime);
		const notify = vi.fn();
		const result = await pi.fire("input", { text: "#warn prod needs VPN", source: "interactive" }, ctx({ ui: { notify } }));
		expect(result).toEqual({ action: "handled" });
		expect(fake.invoked).toEqual([["capture", "--text=prod needs VPN", "--source", "user", "--kind", "warning", "--session", "s-1", "--cwd", "/work/repo"]]);
		expect(fake.hooks).toEqual([]);
		expect(notify).toHaveBeenCalledWith("memory: saved warning note b1700000000abcd", "info");
	});

	it("reports a quick note that was not saved", async () => {
		const pi = fakePi();
		sleep(pi.api, fakeRuntime(() => ({ ok: false, reason: "sleep disabled" })).runtime);
		const notify = vi.fn();
		await pi.fire("input", { text: "# keep it", source: "interactive" }, ctx({ ui: { notify } }));
		expect(notify).toHaveBeenCalledWith("memory: note not saved: sleep disabled", "error");
	});

	it("treats a `#` line with images as a prompt", async () => {
		const pi = fakePi();
		const fake = fakeRuntime();
		sleep(pi.api, fake.runtime);
		expect(pi.fire("input", { text: "# look at this", source: "interactive", images: [{ type: "image" }] }, ctx())).toBeUndefined();
		expect(fake.hooks.map((hook) => hook.mode)).toEqual(["capture"]);
	});

	it("does nothing while sleep is disabled", () => {
		vi.stubEnv("SLEEP_DISABLE", "1");
		const pi = fakePi();
		const fake = fakeRuntime();
		sleep(pi.api, fake.runtime);
		expect(pi.fire("input", { text: "# disabled", source: "interactive" }, ctx())).toBeUndefined();
		expect(pi.fire("input", { text: "hello", source: "interactive" }, ctx())).toBeUndefined();
		expect(fake.invoked).toEqual([]);
		expect(fake.hooks).toEqual([]);
	});
});

describe("sleep extension context", () => {
	it("appends the provisional block to live requests only, as a read-only handler", async () => {
		const pi = fakePi();
		sleep(pi.api, fakeRuntime(() => ({ ok: true, stdout: BLOCK + "\n" })).runtime);
		expect(pi.options.get("context")).toEqual({ mutatesMessages: false });
		const messages = [{ role: "user", content: "hi", timestamp: 1 }];
		expect(pi.fire("context", { messages })).toBeUndefined(); // nothing loaded yet
		await pi.fire("session_start", { reason: "startup" }, ctx());
		const result = pi.fire("context", { messages }) as { messages: Array<Record<string, unknown>> };
		expect(result.messages).toHaveLength(2);
		expect(result.messages[0]).toBe(messages[0]);
		expect(result.messages[1]).toMatchObject({ role: "custom", customType: "sleep-provisional-memory", content: BLOCK, display: false, details: { unverified: true } });
		expect(pi.fire("context", { messages, source: "agent" })).toMatchObject({ messages: { length: 2 } });
		expect(pi.fire("context", { messages, source: "summarizer" })).toBeUndefined();
	});

	it("publishes nothing when the store has no provisional block", async () => {
		const pi = fakePi();
		sleep(pi.api, fakeRuntime(() => ({ ok: true, stdout: "no records\n" })).runtime);
		await pi.fire("session_start", { reason: "startup" }, ctx());
		expect(pi.fire("context", { messages: [] })).toBeUndefined();
	});

	it("drops the block on shutdown", async () => {
		const pi = fakePi();
		sleep(pi.api, fakeRuntime(() => ({ ok: true, stdout: BLOCK })).runtime);
		await pi.fire("session_start", { reason: "startup" }, ctx());
		await pi.fire("session_shutdown", { reason: "quit" });
		expect(pi.fire("context", { messages: [] })).toBeUndefined();
	});
});

describe("sleep extension tool capture", () => {
	it("records a successful call that carried a path, with the start event's key", async () => {
		const pi = fakePi();
		const fake = fakeRuntime();
		sleep(pi.api, fake.runtime);
		await pi.fire("tool_execution_start", { toolCallId: "t1", toolName: "edit", args: { path: " src/a.ts ", content: "body" } });
		await pi.fire("tool_execution_end", { toolCallId: "t1", toolName: "edit", isError: false }, ctx());
		await pi.fire("tool_execution_start", { toolCallId: "t2", toolName: "read", args: { file_path: "missing.ts" } });
		await pi.fire("tool_execution_end", { toolCallId: "t2", toolName: "read", isError: true }, ctx());
		await pi.fire("tool_execution_start", { toolCallId: "t3", toolName: "bash", args: { command: "ls" } });
		await pi.fire("tool_execution_end", { toolCallId: "t3", toolName: "bash", isError: false }, ctx());
		expect(fake.hooks).toEqual([{
			mode: "capture-tool",
			payload: { hook_event_name: "PostToolUse", tool_name: "edit", tool_input: { path: "src/a.ts" }, session_id: "s-1", cwd: "/work/repo" },
		}]);
	});
});

describe("sleep extension wake", () => {
	it("wakes through the gate after an accepted compaction and after the agent settles", async () => {
		vi.stubEnv("SLEEP_MIN_RECORDS", "5");
		const pi = fakePi();
		const fake = fakeRuntime();
		sleep(pi.api, fake.runtime);
		pi.fire("session_compact", { accepted: false, rejectionCause: "too small" }, ctx());
		expect(fake.detached).toEqual([]);
		pi.fire("session_compact", { reason: "threshold" }, ctx());
		await pi.fire("agent_settled", { aborted: false }, ctx({ isIdle: () => true }));
		expect(fake.detached).toEqual([
			{ args: ["sleep", "--min-records", "5"], log: undefined },
			{ args: ["sleep", "--min-records", "5"], log: undefined },
		]);
		expect(fake.invoked).toEqual([["inject", "--project", "/work/repo"]]);
	});
});

describe("/sleep command", () => {
	it("awaits, detaches or rejects per the parsed verb", async () => {
		const pi = fakePi();
		const fake = fakeRuntime(() => ({ ok: true, stdout: "T0 3 records\n" }));
		sleep(pi.api, fake.runtime);
		const notify = vi.fn();
		const command = pi.commands.get("sleep")!;
		await command.handler("", ctx({ ui: { notify } }));
		expect(fake.invoked).toEqual([["status", "-v"]]);
		expect(notify).toHaveBeenLastCalledWith("T0 3 records", "info");
		await command.handler("replay --run", ctx({ ui: { notify } }));
		expect(fake.detached).toEqual([{ args: ["replay", "--run"], log: "replay.log" }]);
		expect(notify).toHaveBeenLastCalledWith("sleep: replay runs detached, the result is written into ~.sleep/logs", "info");
		await command.handler("wake", ctx({ ui: { notify } }));
		expect(notify).toHaveBeenLastCalledWith("unknown /sleep subcommand: wake", "error");
		expect(fake.invoked).toHaveLength(1);
	});
});

describe("sleep extension with nodeSleep", () => {
	it("saves a quick note once to T0", async () => {
		const pi = fakePi();
		sleep(pi.api, nodeSleep);
		const notify = vi.fn();
		const result = await pi.fire("input", { text: "#warn prod deploy needs VPN", source: "interactive" }, { cwd: "/work/repo", sessionManager: { getSessionId: () => "s-quick" }, ui: { notify } });
		expect(result).toEqual({ action: "handled" });
		expect(notify).toHaveBeenCalledTimes(1);
		expect(notify.mock.calls[0][0]).toMatch(/^memory: saved warning note b\d+[0-9a-f]{4}$/);
		expect(notify.mock.calls[0][1]).toBe("info");
		const dir = path.join(process.env.SLEEP_HOME!, "buffer");
		const records = readdirSync(dir)
			.filter((f) => f.endsWith(".jsonl"))
			.flatMap((f) => readFileSync(path.join(dir, f), "utf8").split("\n").filter(Boolean))
			.map((line) => JSON.parse(line));
		expect(records).toHaveLength(1);
		expect(records[0]).toMatchObject({ kind: "warning", text: "prod deploy needs VPN", session: "s-quick", cwd: "/work/repo" });
	}, 30000);
});
