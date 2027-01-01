import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runNightlyScheduler, type NightlyRunContext } from "../src/sleep/nightly-runner.js";

const stateFile = "pi-memory-nightly.json";
const lockFile = "pi-memory-nightly.lock";
const logFile = path.join("logs", "nightly.log");

describe("runNightlyScheduler", () => {
	let dir: string;
	let home: string;
	let now: Date;
	let output: string[];
	const runNightly = vi.fn<(context: NightlyRunContext) => number | Promise<number>>();

	beforeEach(() => {
		dir = mkdtempSync(path.join(tmpdir(), "pi-memory-nightly-"));
		home = path.join(dir, "sleep");
		now = new Date(2027, 0, 1, 2, 59, 59, 999);
		output = [];
		runNightly.mockReset().mockReturnValue(0);
	});

	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	const start = (args: string[], env = { SLEEP_HOME: home }) => runNightlyScheduler(args, {
		env,
		now: () => now,
		stdout: text => { output.push(text); },
		stderr: text => { output.push(text); },
		runNightly,
	});
	const state = () => JSON.parse(readFileSync(path.join(home, stateFile), "utf8"));
	const report = () => JSON.parse(output.at(-1)!);

	it("uses the previous local day before the slot and the current day at the slot without writing state in dry runs", async () => {
		await expect(start(["--dry-run"])).resolves.toBe(0);
		expect(report()).toEqual({ slot: "2026-12-31T03:00", home, dry_run: true });
		now = new Date(2027, 0, 1, 3, 0);
		await expect(start(["--dry-run"])).resolves.toBe(0);
		expect(report()).toEqual({ slot: "2027-01-01T03:00", home, dry_run: true });
		await expect(start(["--at", "24:00"])).rejects.toThrow("Invalid --at");
		expect(existsSync(home)).toBe(false);
		expect(runNightly).not.toHaveBeenCalled();
	});

	it("keeps the configured wall-clock slot key on a spring-forward day", async () => {
		now = new Date(2027, 2, 14, 3, 5);
		await expect(start(["--at", "02:30", "--dry-run"])).resolves.toBe(0);
		expect(report().slot).toBe("2027-03-14T02:30");
	});

	it("initializes on first catch-up, then claims only the latest slot and records it before invoking the pass", async () => {
		await expect(start(["--catch-up"])).resolves.toBe(0);
		expect(report()).toMatchObject({ slot: "2026-12-31T03:00", verdict: "initialized" });
		expect(state()).toEqual({ lastSlot: "2026-12-31T03:00", lastRunAt: null });
		await start(["--catch-up"]);
		expect(report().verdict).toBe("done");
		expect(runNightly).not.toHaveBeenCalled();

		now = new Date(2027, 0, 4, 8, 31, 10, 142);
		runNightly.mockImplementation(() => {
			expect(state()).toEqual({ lastSlot: "2027-01-04T03:00", lastRunAt: "2027-01-04T08:31:10" });
			expect(existsSync(path.join(home, lockFile))).toBe(false);
			expect(existsSync(path.join(home, `${stateFile}.tmp`))).toBe(false);
			return 7;
		});
		await expect(start(["--catch-up"])).resolves.toBe(7);
		expect(report()).toEqual({ ts: expect.stringMatching(/^2027-01-04T08:31:10[+-]\d{4}$/), slot: "2027-01-04T03:00", verdict: "run" });
		await expect(start([])).resolves.toBe(0);
		expect(report().verdict).toBe("done");
		expect(runNightly).toHaveBeenCalledOnce();
	});

	it("runs without preexisting state on a scheduled invocation and deduplicates overlapping callers", async () => {
		let finish!: (code: number) => void;
		runNightly.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
		const first = start([]);
		try {
			await expect(start(["--catch-up"])).resolves.toBe(0);
			expect(output.map(line => JSON.parse(line).verdict)).toEqual(["run", "done"]);
			expect(state()).toEqual({ lastSlot: "2026-12-31T03:00", lastRunAt: "2027-01-01T02:59:59" });
			expect(runNightly).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ replay: false }));
		} finally {
			finish(0);
			await first;
		}
	});

	it("shares the existing state format and honors a fresh lock while recovering a stale one", async () => {
		mkdirSync(home);
		const original = '{"lastSlot": "2026-12-31T03:00", "lastRunAt": "2026-12-31T03:00:07"}\n';
		writeFileSync(path.join(home, stateFile), original);
		await start([]);
		expect(report().verdict).toBe("done");
		expect(readFileSync(path.join(home, stateFile), "utf8")).toBe(original);

		now = new Date(2027, 0, 1, 4);
		const lock = path.join(home, lockFile);
		writeFileSync(lock, "");
		const fresh = new Date(now.getTime() - 9 * 60 * 1000);
		utimesSync(lock, fresh, fresh);
		await start([]);
		expect(report().verdict).toBe("busy");
		expect(existsSync(lock)).toBe(true);
		expect(state().lastSlot).toBe("2026-12-31T03:00");
		expect(runNightly).not.toHaveBeenCalled();

		const stale = new Date(now.getTime() - 11 * 60 * 1000);
		utimesSync(lock, stale, stale);
		await start([]);
		expect(report().verdict).toBe("run");
		expect(existsSync(lock)).toBe(false);
		expect(runNightly).toHaveBeenCalledOnce();
	});

	it.each(["{not JSON", "[]", "null"])("treats non-object state %s as a first catch-up", async (value) => {
		mkdirSync(home);
		writeFileSync(path.join(home, stateFile), value);
		await start(["--catch-up"]);
		expect(report().verdict).toBe("initialized");
		expect(state().lastRunAt).toBeNull();
		expect(runNightly).not.toHaveBeenCalled();
	});

	it("applies config env and CLI time precedence and appends pass output and scheduler messages to the log", async () => {
		const config = path.join(dir, "config.json");
		writeFileSync(config, JSON.stringify({ at: "02:30", replay: true, env: { SLEEP_HOME: home, PATH: "configured", PI_BIN: "pi-test", OMIT: "", NOT_STRING: 42 } }));
		const env = { SLEEP_HOME: path.join(dir, "ignored"), PATH: "original", OMIT: "retained" };
		runNightly.mockImplementation(({ env: effective, replay, stdout, stderr }) => {
			expect(effective).toEqual({ SLEEP_HOME: home, PATH: "configured", PI_BIN: "pi-test", OMIT: "retained", SLEEP_HOST_TRANSPORT: "pi" });
			expect(replay).toBe(true);
			stdout("pass stdout\n");
			stderr("pass stderr\n");
			return 0;
		});
		await start(["--config", config, "--log"], env);
		await start(["--config", config, "--log", "--catch-up"], env);
		await start(["--config", config, "--at=03:00", "--log", "--dry-run"], env);
		const [run, stdout, stderr, done, dryRun, end] = readFileSync(path.join(home, logFile), "utf8").split("\n");
		expect(JSON.parse(run)).toMatchObject({ slot: "2027-01-01T02:30", verdict: "run" });
		expect([stdout, stderr]).toEqual(["pass stdout", "pass stderr"]);
		expect(JSON.parse(done)).toMatchObject({ slot: "2027-01-01T02:30", verdict: "done" });
		expect(JSON.parse(dryRun)).toEqual({ slot: "2026-12-31T03:00", home, dry_run: true });
		expect(end).toBe("");
		expect(output).toEqual([]);
		expect(env.PATH).toBe("original");
		expect(existsSync(env.SLEEP_HOME)).toBe(false);
		expect(runNightly).toHaveBeenCalledOnce();
	});

	it("uses CLI replay despite an unreadable config and leaves a failed pass claimed", async () => {
		const failure = new Error("nightly pass failed");
		runNightly.mockRejectedValueOnce(failure);
		const env = { SLEEP_HOME: home, SLEEP_HOST_TRANSPORT: "custom" };
		await expect(start(["--config", path.join(dir, "missing.json"), "--replay"], env)).rejects.toBe(failure);
		expect(runNightly).toHaveBeenCalledWith(expect.objectContaining({ replay: true, env }));
		await start([], env);
		expect(report().verdict).toBe("done");
		expect(runNightly).toHaveBeenCalledOnce();
	});
});
