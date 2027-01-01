import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

const LOCK = "pi-memory-nightly.lock";
const STATE = "pi-memory-nightly.json";
const LOCK_STALE_MS = 10 * 60 * 1000;

export interface NightlyRunContext {
	replay: boolean;
	env: NodeJS.ProcessEnv;
	// Use these sinks for pass output so --log redirects it with the scheduler messages.
	stdout(text: string): void;
	stderr(text: string): void;
}

export interface NightlyRunnerOptions {
	runNightly(context: NightlyRunContext): number | Promise<number>;
	env?: NodeJS.ProcessEnv;
	now?: () => Date;
	stdout?: (text: string) => void;
	stderr?: (text: string) => void;
}

const pad = (value: number, width = 2) => String(value).padStart(width, "0");

function currentSlotKey(now: Date, at: unknown): string {
	const match = typeof at === "string" && /^\s*(\d{1,2})\s*:\s*(\d{1,2})\s*$/.exec(at);
	if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) throw new Error(`Invalid --at ${JSON.stringify(at)}; expected HH:MM`);
	const hour = Number(match[1]);
	const minute = Number(match[2]);
	const before = now.getHours() * 60 + now.getMinutes() < hour * 60 + minute;
	// Adjust the calendar date without letting Date normalize the slot's wall time during DST.
	const date = new Date(0);
	date.setUTCFullYear(now.getFullYear(), now.getMonth(), now.getDate() - Number(before));
	return `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}T${pad(hour)}:${pad(minute)}`;
}

function localTimestamp(now: Date): string {
	return `${pad(now.getFullYear(), 4)}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
}

function object(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function readObject(file: string): Record<string, unknown> | null {
	try {
		return object(JSON.parse(new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(readFileSync(file))));
	} catch {
		return null;
	}
}

function claimSlot(home: string, key: string, catchUp: boolean, now: Date): "run" | "done" | "initialized" | "busy" {
	mkdirSync(home, { recursive: true });
	const lock = path.join(home, LOCK);
	const stateFile = path.join(home, STATE);
	try {
		if (now.getTime() - statSync(lock).mtimeMs > LOCK_STALE_MS) unlinkSync(lock);
	} catch {
		// A missing or concurrently removed lock is handled by the exclusive open below.
	}

	let fd: number;
	try {
		fd = openSync(lock, "wx");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST") return "busy";
		throw error;
	}
	try {
		const state = readObject(stateFile);
		if (state?.lastSlot === key) return "done";
		const initialized = state === null && catchUp;
		const tmp = `${stateFile}.tmp`;
		writeFileSync(tmp, JSON.stringify({ lastSlot: key, lastRunAt: initialized ? null : localTimestamp(now) }) + "\n");
		renameSync(tmp, stateFile);
		return initialized ? "initialized" : "run";
	} finally {
		closeSync(fd);
		try { unlinkSync(lock); } catch { /* The next caller can recover a stale lock. */ }
	}
}

/** Scheduler entry for a Node CLI. The caller supplies the nightly pass and uses the returned exit code. */
export async function runNightlyScheduler(argv: readonly string[], options: NightlyRunnerOptions): Promise<number> {
	const { values } = parseArgs({
		args: [...argv],
		options: {
			config: { type: "string" },
			at: { type: "string" },
			"catch-up": { type: "boolean" },
			replay: { type: "boolean" },
			log: { type: "boolean" },
			"dry-run": { type: "boolean" },
			help: { type: "boolean", short: "h" },
		},
	});
	let stdout = options.stdout ?? ((text: string) => { process.stdout.write(text); });
	let stderr = options.stderr ?? ((text: string) => { process.stderr.write(text); });
	if (values.help) {
		stdout("Usage: nightly-runner [--config FILE] [--at HH:MM] [--catch-up] [--replay] [--log] [--dry-run]\n");
		return 0;
	}

	const config = values.config ? readObject(values.config) : null;
	const now = options.now?.() ?? new Date();
	const slot = currentSlotKey(now, values.at || config?.at || "03:00");
	const replay = values.replay || Boolean(config?.replay);
	const env = { ...(options.env ?? process.env) };
	for (const [key, value] of Object.entries(object(config?.env) ?? {})) {
		if (typeof value === "string" && value) env[key] = value;
	}
	const homeDirectory = process.platform === "win32" ? env.USERPROFILE : env.HOME;
	const home = env.SLEEP_HOME || path.join(homeDirectory || homedir(), ".sleep");

	let logFd: number | undefined;
	if (values.log) {
		const dir = path.join(home, "logs");
		mkdirSync(dir, { recursive: true });
		const fd = openSync(path.join(dir, "nightly.log"), "a");
		logFd = fd;
		stdout = stderr = (text) => writeFileSync(fd, text);
	}
	try {
		if (values["dry-run"]) {
			stdout(JSON.stringify({ slot, home, dry_run: true }) + "\n");
			return 0;
		}
		const verdict = claimSlot(home, slot, values["catch-up"] ?? false, now);
		const offset = -now.getTimezoneOffset();
		const zone = `${offset < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(offset) / 60))}${pad(Math.abs(offset) % 60)}`;
		stdout(JSON.stringify({ ts: localTimestamp(now) + zone, slot, verdict }) + "\n");
		if (verdict !== "run") return 0;
		// The claim is already recorded (and unlocked), even if the pass fails.
		env.SLEEP_HOME = home;
		env.SLEEP_HOST_TRANSPORT ??= "pi";
		return await options.runNightly({ replay, env, stdout, stderr });
	} finally {
		if (logFd !== undefined) closeSync(logFd);
	}
}
