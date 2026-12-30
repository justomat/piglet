import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	buildCronBlock,
	buildPlist,
	buildSpec,
	buildSystemdUnits,
	CRON_BEGIN,
	type Host,
	type JobSpec,
	jobCommand,
	loadNightlyConfig,
	mergeCrontab,
	NIGHTLY_DEFAULTS,
	nextSlot,
	parseAt,
	registerNightly,
	syncSchedule,
	windowsTaskArgs,
} from "../src/nightly.js";
import { resolvePython, which } from "../src/python.js";

const at3 = { hour: 3, minute: 0 };
const tmp = () => mkdtempSync(path.join(tmpdir(), "pi-memory-nightly-"));

function spec(overrides: Partial<JobSpec> = {}): JobSpec {
	const home = tmp();
	return {
		python: "/usr/bin/python3",
		runner: "/pkg/sleep/pi-nightly.py",
		configPath: path.join(home, "pi-memory-nightly.config.json"),
		config: { ...NIGHTLY_DEFAULTS },
		env: { SLEEP_HOME: home, PATH: "/usr/bin:/bin", SLEEP_HOST_TRANSPORT: "pi" },
		...overrides,
	};
}

/** In-memory host: files in a Map, commands answered by `answer`, every call recorded. */
function fakeHost(platform: NodeJS.Platform, answer: (cmd: string, args: string[]) => boolean | string = () => true) {
	const files = new Map<string, string>();
	const calls: string[] = [];
	const detached: string[][] = [];
	const host: Host = {
		platform,
		home: "/home/u",
		env: {},
		exec: async (cmd, args, input) => {
			calls.push([cmd, ...args].join(" ") + (input !== undefined ? ` <<${input.length}` : ""));
			if (cmd === "crontab" && args[0] === "-" && input !== undefined) files.set("crontab", input);
			const a = answer(cmd, args);
			if (cmd === "crontab" && args[0] === "-l") {
				const tab = files.get("crontab");
				return tab === undefined ? { ok: false, stdout: "" } : { ok: true, stdout: tab };
			}
			return { ok: a !== false, stdout: typeof a === "string" ? a : "" };
		},
		readFile: (p) => files.get(p) ?? null,
		writeFile: (p, t) => void files.set(p, t),
		removeFile: (p) => void files.delete(p),
		runDetached: (cmd) => void detached.push(cmd),
	};
	return { host, files, calls, detached };
}

afterEach(() => {
	delete process.env.PI_MEMORY_NIGHTLY;
});

describe("settings", () => {
	it("parses HH:MM and finds the next slot", () => {
		expect(parseAt("03:00")).toEqual(at3);
		expect(parseAt("24:00")).toBeNull();
		expect(nextSlot(new Date(2026, 11, 31, 2, 59), at3)).toEqual(new Date(2026, 11, 31, 3, 0));
		expect(nextSlot(new Date(2026, 11, 31, 3, 0), at3)).toEqual(new Date(2027, 0, 1, 3, 0));
	});

	it("reads global, then project settings, then the environment", () => {
		const agent = tmp();
		const cwd = tmp();
		expect(loadNightlyConfig(cwd, {}, agent)).toEqual({ enabled: true, at: at3, replay: false });
		writeFileSync(path.join(agent, "settings.json"), JSON.stringify({ "pi-memory": { nightly: false, nightlyAt: "04:30" } }));
		expect(loadNightlyConfig(cwd, {}, agent)).toMatchObject({ enabled: false, at: { hour: 4, minute: 30 } });
		mkdirSync(path.join(cwd, ".pi"));
		writeFileSync(path.join(cwd, ".pi", "settings.json"), JSON.stringify({ "pi-memory": { nightly: true, nightlyReplay: true } }));
		expect(loadNightlyConfig(cwd, {}, agent)).toEqual({ enabled: true, at: { hour: 4, minute: 30 }, replay: true });
		expect(loadNightlyConfig(cwd, { PI_MEMORY_NIGHTLY: "off", PI_MEMORY_NIGHTLY_AT: "01:15" }, agent)).toMatchObject({
			enabled: false,
			at: { hour: 1, minute: 15 },
		});
	});
});

describe("job artifacts", () => {
	const s = spec({ python: "/opt/py thon/python3" });

	it("runs the same command on every OS", () => {
		expect(jobCommand(s)).toEqual(["/opt/py thon/python3", "/pkg/sleep/pi-nightly.py", "--config", s.configPath, "--log"]);
		expect(jobCommand(s, true).at(-1)).toBe("--catch-up");
	});

	it("macOS: launchd plist at the slot time, no environment secrets", () => {
		const plist = buildPlist(s);
		expect(plist).toContain("<string>/opt/py thon/python3</string>");
		expect(plist).toMatch(/<key>Hour<\/key>\s*<integer>3<\/integer>/);
		expect(plist).not.toContain("EnvironmentVariables");
	});

	it("Linux: systemd timer catches up after downtime; cron line quotes paths", () => {
		const units = buildSystemdUnits(s);
		expect(units.timer).toContain("OnCalendar=*-*-* 03:00:00");
		expect(units.timer).toContain("Persistent=true");
		expect(units.service).toContain('ExecStart="/opt/py thon/python3" /pkg/sleep/pi-nightly.py');
		expect(buildCronBlock(s)).toContain("0 3 * * * '/opt/py thon/python3' /pkg/sleep/pi-nightly.py");
	});

	it("Linux: crontab merge keeps foreign lines and is idempotent", () => {
		const block = buildCronBlock(s);
		const once = mergeCrontab("MAILTO=x\n5 * * * * other\n", block);
		expect(mergeCrontab(once, block)).toBe(once);
		expect(once.startsWith("MAILTO=x\n5 * * * * other\n# BEGIN")).toBe(true);
		expect(mergeCrontab(once, "")).toBe("MAILTO=x\n5 * * * * other\n");
		expect(mergeCrontab("", "")).toBe("");
	});

	it("Windows: daily task with a quoted command", () => {
		const args = windowsTaskArgs(spec({ python: "C:\\Program Files\\Python313\\python.exe", runner: "C:\\pkg\\pi-nightly.py" }));
		expect(args.slice(0, 8)).toEqual(["/Create", "/F", "/TN", "pi-memory-nightly", "/SC", "DAILY", "/ST", "03:00"]);
		expect(args[9].startsWith('"C:\\Program Files\\Python313\\python.exe" C:\\pkg\\pi-nightly.py --config')).toBe(true);
	});
});

describe("syncSchedule", () => {
	it("macOS: installs once, then reports unchanged, then removes when turned off", async () => {
		const { host, files, calls } = fakeHost("darwin");
		const s = spec();
		expect(await syncSchedule(s, host)).toEqual({ backend: "launchd", action: "installed" });
		expect(files.get("/home/u/Library/LaunchAgents/dev.geraldi.pi-memory.nightly.plist")).toContain("pi-nightly.py");
		expect(JSON.parse(files.get(s.configPath) ?? "{}")).toMatchObject({ at: "03:00", replay: false, env: { SLEEP_HOST_TRANSPORT: "pi" } });
		expect(calls.some((c) => c.startsWith("launchctl bootstrap gui/"))).toBe(true);
		expect(await syncSchedule(s, host)).toEqual({ backend: "launchd", action: "unchanged" });
		expect(await syncSchedule({ ...s, config: { ...s.config, enabled: false } }, host)).toEqual({ backend: "launchd", action: "removed" });
		expect(files.has("/home/u/Library/LaunchAgents/dev.geraldi.pi-memory.nightly.plist")).toBe(false);
	});

	it("Linux with systemd: writes units and enables the timer", async () => {
		const { host, files, calls } = fakeHost("linux");
		expect(await syncSchedule(spec(), host)).toEqual({ backend: "systemd", action: "installed" });
		expect(files.get("/home/u/.config/systemd/user/pi-memory-nightly.timer")).toContain("Persistent=true");
		expect(calls).toContain("systemctl --user enable --now pi-memory-nightly.timer");
	});

	it("Linux without systemd: falls back to a crontab block", async () => {
		const { host, files } = fakeHost("linux", (cmd) => cmd !== "systemctl");
		const s = spec();
		expect(await syncSchedule(s, host)).toEqual({ backend: "cron", action: "installed" });
		expect(files.get("crontab")).toContain(CRON_BEGIN);
		expect(await syncSchedule({ ...s, config: { ...s.config, enabled: false } }, host)).toEqual({ backend: "cron", action: "removed" });
		expect(files.get("crontab")).toBe("");
	});

	it("Windows: creates and deletes the scheduled task", async () => {
		const { host, calls } = fakeHost("win32");
		const s = spec();
		expect(await syncSchedule(s, host)).toEqual({ backend: "schtasks", action: "installed" });
		expect(calls.some((c) => c.startsWith("schtasks /Create /F /TN pi-memory-nightly /SC DAILY /ST 03:00"))).toBe(true);
		expect(await syncSchedule({ ...s, config: { ...s.config, enabled: false } }, host)).toEqual({ backend: "schtasks", action: "removed" });
		expect(calls).toContain("schtasks /Delete /F /TN pi-memory-nightly");
	});

	it("reports failure when the scheduler refuses", async () => {
		const { host } = fakeHost("darwin", (cmd, args) => !(cmd === "launchctl" && args[0] === "bootstrap"));
		expect((await syncSchedule(spec(), host)).action).toBe("failed");
	});
});

describe("registerNightly", () => {
	function fakePi() {
		const handlers = new Map<string, (e: unknown, ctx: unknown) => unknown>();
		return {
			pi: { on: (event: string, fn: (e: unknown, ctx: unknown) => unknown) => handlers.set(event, fn) } as never,
			fire: (event: string, ctx: unknown = {}) => handlers.get(event)?.({}, ctx),
		};
	}
	const repo = path.resolve(__dirname, "../sleep");

	it("syncs the scheduler and runs a catch-up check at session start", async () => {
		const old = { ...process.env };
		process.env.SLEEP_REPO = repo;
		process.env.SLEEP_HOME = tmp();
		try {
			const { host, detached } = fakeHost("darwin");
			const { pi, fire } = fakePi();
			const n = registerNightly(pi, host);
			await fire("session_start", { cwd: tmp() });
			expect(n.lastSync()).toEqual({ backend: "launchd", action: "installed" });
			expect(detached).toHaveLength(1);
			expect(detached[0].slice(-2)).toEqual(["--log", "--catch-up"]);
			expect(n.isArmed()).toBe(false);
		} finally {
			process.env = old;
		}
	});

	it("falls back to an in-process timer when no scheduler works, and stays off when disabled", async () => {
		const old = { ...process.env };
		process.env.SLEEP_REPO = repo;
		process.env.SLEEP_HOME = tmp();
		try {
			const failing = fakeHost("linux", () => false);
			const a = fakePi();
			const n = registerNightly(a.pi, failing.host);
			await a.fire("session_start", { cwd: tmp() });
			expect(n.lastSync()).toEqual({ backend: "none", action: "failed" });
			expect(n.isArmed()).toBe(true);
			await a.fire("session_shutdown");
			expect(n.isArmed()).toBe(false);

			process.env.PI_MEMORY_NIGHTLY = "off";
			const off = fakeHost("darwin", (_cmd, args) => args[0] !== "print");
			const b = fakePi();
			const m = registerNightly(b.pi, off.host);
			await b.fire("session_start", { cwd: tmp() });
			expect(off.detached).toEqual([]);
			expect(m.lastSync()?.action).toBe("absent");
		} finally {
			process.env = old;
		}
	});
});

describe("python and spec resolution", () => {
	it("finds .exe files through PATHEXT on Windows", () => {
		const dir = tmp();
		writeFileSync(path.join(dir, "python.exe"), "");
		expect(which("python", { PATH: dir, PATHEXT: ".EXE" }, "win32")).toBe(path.join(dir, "python.exe"));
		expect(resolvePython({ PATH: dir, PATHEXT: ".EXE" }, "win32")).toBe(path.join(dir, "python.exe"));
		expect(resolvePython({ PATH: "", PI_MEMORY_PYTHON: "/x/py" }, "linux")).toBe("/x/py");
		expect(resolvePython({ PATH: "" }, "linux")).toBe("python3");
	});

	it("builds a spec from the packaged runner", () => {
		const home = tmp();
		const s = buildSpec(NIGHTLY_DEFAULTS, { SLEEP_REPO: path.resolve(__dirname, "../sleep"), SLEEP_HOME: home, PATH: "/usr/bin" });
		expect(s?.runner.endsWith(path.join("sleep", "pi-nightly.py"))).toBe(true);
		expect(s?.configPath).toBe(path.join(home, "pi-memory-nightly.config.json"));
		expect(buildSpec(NIGHTLY_DEFAULTS, { SLEEP_REPO: "/nope" })).toBeNull();
	});
});
