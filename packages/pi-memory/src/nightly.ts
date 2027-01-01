// Daily dream pass at a fixed local time (03:00 by default) on Windows, macOS and Linux.
//
// The extension keeps one OS scheduler entry in sync with the settings, so the pass runs
// every day even when Pi is closed:
//
//   macOS    launchd agent       ~/Library/LaunchAgents/dev.geraldi.pi-memory.nightly.plist
//   Linux    systemd user timer  ~/.config/systemd/user/pi-memory-nightly.{service,timer}
//            (Persistent=true runs a missed day at boot), or a crontab block without systemd
//   Windows  Task Scheduler      task "pi-memory-nightly"
//
// Every backend runs the same command: `<node> <pkg>/dist/sleepctl.mjs scheduler --config <file>
// --log`. The config file holds PATH, PI_BIN and SLEEP_HOME, because schedulers start jobs
// with a bare environment (and Windows limits a task command to 261 characters). The pass
// reaches the model through headless `pi -p`.
//
// At session start Pi also runs the command with --catch-up, which acts only when the slot
// was missed (the machine was off). When no backend can be installed, a timer inside Pi
// fires at the slot time while Pi is open. pi-nightly.py holds a once-per-slot lock, so the
// callers never run the pass twice.
//
// Settings (global ~/.pi/agent/settings.json, then <project>/.pi/settings.json):
//   "pi-memory": { "nightly": true, "nightlyAt": "03:00", "nightlyReplay": false }
// Environment overrides: PI_MEMORY_NIGHTLY=on|off, PI_MEMORY_NIGHTLY_AT=HH:MM.
// `"nightly": false` removes the scheduler entry at the next session start.
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { resolvePi } from "./pi-bin.js";
import { runtimePath, sleepRoot } from "./sleep/paths.js";

export interface NightlyConfig {
	enabled: boolean;
	at: { hour: number; minute: number };
	replay: boolean;
}

export const NIGHTLY_DEFAULTS: NightlyConfig = { enabled: true, at: { hour: 3, minute: 0 }, replay: false };
export const LAUNCHD_LABEL = "dev.geraldi.pi-memory.nightly";
export const UNIT = "pi-memory-nightly";
export const TASK = "pi-memory-nightly";
export const CRON_BEGIN = "# BEGIN pi-memory-nightly (managed by @geraldi/pi-memory)";
export const CRON_END = "# END pi-memory-nightly";

// ---------------------------------------------------------------- settings ----

export function parseAt(value: unknown): NightlyConfig["at"] | null {
	const m = /^(\d{1,2}):(\d{2})$/.exec(String(value ?? "").trim());
	if (!m) return null;
	const hour = Number(m[1]);
	const minute = Number(m[2]);
	return hour < 24 && minute < 60 ? { hour, minute } : null;
}

export function formatAt(at: NightlyConfig["at"]): string {
	return `${String(at.hour).padStart(2, "0")}:${String(at.minute).padStart(2, "0")}`;
}

function readSection(file: string): Record<string, unknown> {
	try {
		const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
		const section = raw["pi-memory"];
		return section && typeof section === "object" ? (section as Record<string, unknown>) : {};
	} catch {
		return {};
	}
}

function safeAgentDir(): string {
	try {
		return getAgentDir();
	} catch {
		return path.join(os.homedir(), ".pi", "agent");
	}
}

export function loadNightlyConfig(cwd: string, env = process.env, agentDir = safeAgentDir()): NightlyConfig {
	const merged = { ...readSection(path.join(agentDir, "settings.json")), ...readSection(path.join(cwd, ".pi", "settings.json")) };
	const config: NightlyConfig = {
		enabled: typeof merged.nightly === "boolean" ? merged.nightly : NIGHTLY_DEFAULTS.enabled,
		at: parseAt(merged.nightlyAt) ?? NIGHTLY_DEFAULTS.at,
		replay: typeof merged.nightlyReplay === "boolean" ? merged.nightlyReplay : NIGHTLY_DEFAULTS.replay,
	};
	const flag = String(env.PI_MEMORY_NIGHTLY ?? "").trim().toLowerCase();
	if (["off", "0", "false", "no"].includes(flag)) config.enabled = false;
	if (["on", "1", "true", "yes"].includes(flag)) config.enabled = true;
	config.at = parseAt(env.PI_MEMORY_NIGHTLY_AT) ?? config.at;
	return config;
}

/** Next slot start after `now`, local time. */
export function nextSlot(now: Date, at: NightlyConfig["at"]): Date {
	const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), at.hour, at.minute, 0, 0);
	if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
	return next;
}

// ------------------------------------------------------------ job command ----

export interface JobSpec {
	node: string;
	runner: string;
	configPath: string;
	config: NightlyConfig;
	/** Written to configPath; read by pi-nightly.py before sleepkit loads. */
	env: Record<string, string>;
}

export function jobCommand(spec: JobSpec, catchUp = false): string[] {
	return [spec.node, spec.runner, "scheduler", "--config", spec.configPath, "--log", ...(catchUp ? ["--catch-up"] : [])];
}

export function configFileText(spec: JobSpec): string {
	return `${JSON.stringify({ at: formatAt(spec.config.at), replay: spec.config.replay, env: spec.env }, null, 2)}\n`;
}

/** Quote for a POSIX shell (cron). */
export const shQuote = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
/** Quote for a Windows command line (Task Scheduler /TR) and systemd ExecStart. */
export const dqQuote = (s: string) => (/^[\w@%+=:,./\\-]+$/.test(s) ? s : `"${s.replace(/"/g, '\\"')}"`);
const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function buildPlist(spec: JobSpec): string {
	const args = jobCommand(spec).map((a) => `\t\t<string>${xml(a)}</string>`).join("\n");
	const log = path.join(spec.env.SLEEP_HOME, "logs", "nightly.log");
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>${LAUNCHD_LABEL}</string>
	<key>ProgramArguments</key>
	<array>
${args}
	</array>
	<key>StartCalendarInterval</key>
	<dict>
		<key>Hour</key>
		<integer>${spec.config.at.hour}</integer>
		<key>Minute</key>
		<integer>${spec.config.at.minute}</integer>
	</dict>
	<key>RunAtLoad</key>
	<false/>
	<key>StandardOutPath</key>
	<string>${xml(log)}</string>
	<key>StandardErrorPath</key>
	<string>${xml(log)}</string>
</dict>
</plist>
`;
}

export function buildSystemdUnits(spec: JobSpec): { service: string; timer: string } {
	const exec = jobCommand(spec).map(dqQuote).join(" ");
	return {
		service: `[Unit]
Description=@geraldi/pi-memory daily dream pass

[Service]
Type=oneshot
ExecStart=${exec}
`,
		timer: `[Unit]
Description=@geraldi/pi-memory daily dream pass at ${formatAt(spec.config.at)}

[Timer]
OnCalendar=*-*-* ${formatAt(spec.config.at)}:00
Persistent=true

[Install]
WantedBy=timers.target
`,
	};
}

export function buildCronBlock(spec: JobSpec): string {
	const { hour, minute } = spec.config.at;
	return `${CRON_BEGIN}\n${minute} ${hour} * * * ${jobCommand(spec).map(shQuote).join(" ")}\n${CRON_END}`;
}

/** Replace (or drop, with block="") the managed block in a crontab. */
export function mergeCrontab(current: string, block: string): string {
	const lines = current.split("\n");
	const out: string[] = [];
	let inside = false;
	for (const line of lines) {
		if (line === CRON_BEGIN) inside = true;
		else if (line === CRON_END) inside = false;
		else if (!inside) out.push(line);
	}
	const body = out.join("\n").replace(/\n+$/, "");
	const parts = [body, block].filter(Boolean);
	return parts.length ? `${parts.join("\n")}\n` : "";
}

export function windowsTaskArgs(spec: JobSpec): string[] {
	return ["/Create", "/F", "/TN", TASK, "/SC", "DAILY", "/ST", formatAt(spec.config.at), "/TR", jobCommand(spec).map(dqQuote).join(" ")];
}

// --------------------------------------------------------------- backends ----

export interface ExecResult {
	ok: boolean;
	stdout: string;
}

export interface Host {
	platform: NodeJS.Platform;
	home: string;
	env: NodeJS.ProcessEnv;
	exec(cmd: string, args: string[], input?: string): Promise<ExecResult>;
	readFile(p: string): string | null;
	writeFile(p: string, text: string): void;
	removeFile(p: string): void;
	runDetached(cmd: string[]): void;
}

export type Backend = "launchd" | "systemd" | "cron" | "schtasks" | "none";

interface BackendImpl {
	name: Backend;
	install(spec: JobSpec): Promise<boolean>;
	remove(): Promise<void>;
	present(): Promise<boolean>;
}

const uid = () => (typeof process.getuid === "function" ? process.getuid() : 0);

function launchd(host: Host): BackendImpl {
	const plist = path.join(host.home, "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`);
	const domain = `gui/${uid()}`;
	return {
		name: "launchd",
		present: async () => (await host.exec("launchctl", ["print", `${domain}/${LAUNCHD_LABEL}`])).ok,
		install: async (spec) => {
			host.writeFile(plist, buildPlist(spec));
			await host.exec("launchctl", ["bootout", `${domain}/${LAUNCHD_LABEL}`]);
			return (await host.exec("launchctl", ["bootstrap", domain, plist])).ok;
		},
		remove: async () => {
			await host.exec("launchctl", ["bootout", `${domain}/${LAUNCHD_LABEL}`]);
			host.removeFile(plist);
		},
	};
}

function systemd(host: Host): BackendImpl {
	const dir = path.join(host.env.XDG_CONFIG_HOME || path.join(host.home, ".config"), "systemd", "user");
	const ctl = (...args: string[]) => host.exec("systemctl", ["--user", ...args]);
	return {
		name: "systemd",
		present: async () => (await ctl("is-enabled", `${UNIT}.timer`)).ok,
		install: async (spec) => {
			const units = buildSystemdUnits(spec);
			host.writeFile(path.join(dir, `${UNIT}.service`), units.service);
			host.writeFile(path.join(dir, `${UNIT}.timer`), units.timer);
			await ctl("daemon-reload");
			return (await ctl("enable", "--now", `${UNIT}.timer`)).ok;
		},
		remove: async () => {
			await ctl("disable", "--now", `${UNIT}.timer`);
			host.removeFile(path.join(dir, `${UNIT}.service`));
			host.removeFile(path.join(dir, `${UNIT}.timer`));
			await ctl("daemon-reload");
		},
	};
}

function cron(host: Host): BackendImpl {
	const read = async () => {
		const r = await host.exec("crontab", ["-l"]);
		return r.ok ? r.stdout : "";
	};
	return {
		name: "cron",
		present: async () => (await read()).includes(CRON_BEGIN),
		install: async (spec) => (await host.exec("crontab", ["-"], mergeCrontab(await read(), buildCronBlock(spec)))).ok,
		remove: async () => {
			const current = await read();
			if (current.includes(CRON_BEGIN)) await host.exec("crontab", ["-"], mergeCrontab(current, ""));
		},
	};
}

function schtasks(host: Host): BackendImpl {
	return {
		name: "schtasks",
		present: async () => (await host.exec("schtasks", ["/Query", "/TN", TASK])).ok,
		install: async (spec) => (await host.exec("schtasks", windowsTaskArgs(spec))).ok,
		remove: async () => {
			await host.exec("schtasks", ["/Delete", "/F", "/TN", TASK]);
		},
	};
}

/** The scheduler this machine offers, in order of preference. */
export async function pickBackend(host: Host): Promise<BackendImpl | null> {
	if (host.platform === "darwin") return launchd(host);
	if (host.platform === "win32") return schtasks(host);
	if ((await host.exec("systemctl", ["--user", "show-environment"])).ok) return systemd(host);
	const probe = await host.exec("crontab", ["-l"]);
	// `crontab -l` fails without a crontab too, but then it prints nothing on stdout.
	if (probe.ok || (await host.exec("sh", ["-c", "command -v crontab"])).ok) return cron(host);
	return null;
}

function fingerprintPath(spec: JobSpec): string {
	return path.join(spec.env.SLEEP_HOME, "pi-memory-nightly.schedule.json");
}

export type SyncResult = { backend: Backend; action: "installed" | "unchanged" | "removed" | "absent" | "failed" };

/** Make the OS scheduler match `spec.config`. Safe to call at every session start. */
export async function syncSchedule(spec: JobSpec, host: Host): Promise<SyncResult> {
	const backend = await pickBackend(host);
	const fpFile = fingerprintPath(spec);
	if (!backend) return { backend: "none", action: "failed" };
	if (!spec.config.enabled) {
		const had = host.readFile(fpFile) !== null || (await backend.present());
		if (!had) return { backend: backend.name, action: "absent" };
		await backend.remove();
		host.removeFile(fpFile);
		return { backend: backend.name, action: "removed" };
	}
	host.writeFile(spec.configPath, configFileText(spec));
	const fingerprint = JSON.stringify({ backend: backend.name, command: jobCommand(spec), at: spec.config.at });
	if (host.readFile(fpFile) === fingerprint && (await backend.present())) return { backend: backend.name, action: "unchanged" };
	const ok = await backend.install(spec);
	if (ok) host.writeFile(fpFile, fingerprint);
	return { backend: backend.name, action: ok ? "installed" : "failed" };
}

// --------------------------------------------------------------- real host ----

export const realHost = (): Host => ({
	platform: process.platform,
	home: os.homedir(),
	env: process.env,
	exec: (cmd, args, input) =>
		new Promise((resolve) => {
			try {
				const child = execFile(cmd, args, { timeout: 15000, windowsHide: true }, (err, stdout) =>
					resolve({ ok: !err, stdout: String(stdout ?? "") }),
				);
				child.on("error", () => resolve({ ok: false, stdout: "" }));
				if (input !== undefined) child.stdin?.end(input);
			} catch {
				resolve({ ok: false, stdout: "" });
			}
		}),
	readFile: (p) => {
		try {
			return readFileSync(p, "utf8");
		} catch {
			return null;
		}
	},
	writeFile: (p, text) => {
		mkdirSync(path.dirname(p), { recursive: true });
		writeFileSync(p, text);
	},
	removeFile: (p) => rmSync(p, { force: true }),
	runDetached: (cmd) => {
		try {
			const child = spawn(cmd[0], cmd.slice(1), { stdio: "ignore", detached: true, windowsHide: true });
			child.on("error", () => {});
			child.unref();
		} catch {
			// retried at the next session start or slot
		}
	},
});

export function buildSpec(config: NightlyConfig, env: NodeJS.ProcessEnv = process.env, platform = process.platform): JobSpec | null {
	const runner = runtimePath("sleepctl");
	if (!existsSync(runner)) return null;
	const sleepHome = env.SLEEP_HOME || path.join(os.homedir(), ".sleep");
	const jobEnv: Record<string, string> = { SLEEP_HOME: sleepHome, PATH: env.PATH || env.Path || "", SLEEP_REPO: env.SLEEP_REPO || sleepRoot };
	const pi = resolvePi(env, platform);
	if (pi) jobEnv.PI_BIN = pi;
	return {
		node: process.execPath,
		runner,
		configPath: path.join(sleepHome, "pi-memory-nightly.config.json"),
		config,
		env: jobEnv,
	};
}

// --------------------------------------------------------------- extension ----

export function registerNightly(pi: ExtensionAPI, host: Host = realHost(), clock: () => Date = () => new Date()) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let config: NightlyConfig = NIGHTLY_DEFAULTS;
	let lastSync: SyncResult | null = null;
	let lastKey = "";
	const disabled = () => process.env.SLEEP_DISABLE === "1" || process.env.SLEEP_LLM_INVOKED === "1";

	const arm = (spec: JobSpec) => {
		if (timer) clearTimeout(timer);
		timer = undefined;
		const fallback = !lastSync || lastSync.action === "failed";
		if (!fallback || !config.enabled || disabled()) return;
		const now = clock();
		// At most an hour per wait, so a sleeping machine or a clock change cannot strand it.
		const delay = Math.min(nextSlot(now, config.at).getTime() - now.getTime() + 1000, 60 * 60 * 1000);
		timer = setTimeout(() => {
			host.runDetached(jobCommand(spec));
			arm(spec);
		}, delay);
		timer.unref?.();
	};

	pi.on("session_start", async (_event, ctx) => {
		if (disabled()) return;
		config = loadNightlyConfig(ctx?.cwd || process.cwd());
		const spec = buildSpec(config);
		if (!spec) return;
		const key = JSON.stringify([config, jobCommand(spec), spec.env]);
		if (key !== lastKey || lastSync?.action === "failed") {
			lastKey = key;
			lastSync = await syncSchedule(spec, host).catch(() => ({ backend: "none" as const, action: "failed" as const }));
		}
		if (config.enabled) host.runDetached(jobCommand(spec, true));
		arm(spec);
	});

	pi.on("session_shutdown", () => {
		if (timer) clearTimeout(timer);
		timer = undefined;
	});

	return { isArmed: () => timer !== undefined, config: () => config, lastSync: () => lastSync };
}

