// Where each part of the Sleep store lives under $SLEEP_HOME.
import { homedir } from "node:os";
import path from "node:path";
import { sleepHome, type Environment } from "../records.js";
import { listNames } from "./files.js";

export type StoreLayout = {
	home: string;
	/** T0: one `<session>.jsonl` file per session. */
	buffer: string;
	/** Archived T0 rows and consumed pending proposals. */
	archiveBuffer: string;
	/** T1: active candidates. */
	candidates: string;
	/** T1 history: promoted, superseded or hand-archived candidates. */
	archiveCandidates: string;
	/** Backups of the T2 index taken before each append. */
	archiveMemory: string;
	quarantine: string;
	pending: string;
	state: string;
	/** Serializes T1 writers. */
	candidateLock: string;
	/** Held for one whole dream pass. */
	dreamLock: string;
};

export function storeLayout(env: Environment = process.env, cwd = process.cwd()): StoreLayout {
	const home = path.resolve(cwd, sleepHome(env));
	return {
		home,
		buffer: path.join(home, "buffer"),
		archiveBuffer: path.join(home, "archive", "buffer"),
		candidates: path.join(home, "candidates"),
		archiveCandidates: path.join(home, "archive", "candidates"),
		archiveMemory: path.join(home, "archive", "memory"),
		quarantine: path.join(home, ".quarantine"),
		pending: path.join(home, "pending"),
		state: path.join(home, "state.json"),
		candidateLock: path.join(home, ".candidate-write.node-lock"),
		dreamLock: path.join(home, ".sleep.lock"),
	};
}

/** The T2 directory: SLEEP_MEMORY_DIR, else $SLEEP_HOME/memory, else a legacy Claude project memory that has records. */
export async function memoryDir(env: Environment, cwd: string): Promise<string> {
	const override = env.SLEEP_MEMORY_DIR?.trim();
	if (override) return override === "~" || override.startsWith("~/") ? path.join(homedir(), override.slice(2)) : path.resolve(cwd, override);
	const home = path.resolve(cwd, sleepHome(env), "memory");
	if ((await listNames(home)).some(name => name.endsWith(".md"))) return home;
	const key = path.resolve(cwd).replace(/[^A-Za-z0-9._-]/g, "-").replace(/^-+|-+$/g, "");
	const legacy = path.join(env.CLAUDE_CONFIG_DIR || path.join(homedir(), ".claude-work"), "projects", key, "memory");
	return (await listNames(legacy)).some(name => name.endsWith(".md") && name !== "MEMORY.md") ? legacy : home;
}
