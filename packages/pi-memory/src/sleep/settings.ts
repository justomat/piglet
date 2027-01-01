// Sleep settings: every environment variable, the $SLEEP_HOME/env file and the package paths
// that Sleep reads. Each function takes the environment as an argument and reads it when called,
// so a caller can pass a plain object and a changed process.env is seen by the next call.
import { existsSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Environment } from "./records.js";

/** The user's home directory as seen by `env`, then by the OS. */
function userHome(env: Environment): string {
	return (process.platform === "win32" ? env.USERPROFILE : env.HOME) || homedir();
}

/** The Sleep store: $SLEEP_HOME, or ~/.sleep. */
export function sleepHome(env: Environment = process.env): string {
	return env.SLEEP_HOME || path.join(userHome(env), ".sleep");
}

/** A model call started by Sleep sets SLEEP_LLM_INVOKED=1. pi-memory must not load inside it. */
export function memoryDisabled(env: Environment = process.env): boolean {
	return env.SLEEP_LLM_INVOKED === "1";
}

/** No capture, scheduling or dream work: SLEEP_DISABLE=1, or inside a Sleep model call. */
export function sleepDisabled(env: Environment = process.env): boolean {
	return env.SLEEP_DISABLE === "1" || memoryDisabled(env);
}

const here = path.dirname(realpathSync(fileURLToPath(import.meta.url)));
// src/sleep/settings.ts and the bundled dist/*.mjs sit at different depths below the package.
const packageRoot = [path.resolve(here, ".."), path.resolve(here, "../..")].find(dir => existsSync(path.join(dir, "sleep", "prompts"))) ?? process.cwd();

/** The Sleep asset folder (prompts, replay tasks): $SLEEP_REPO, or the package's sleep/ folder. */
export function resolveSleepRoot(env: Environment = process.env): string {
	return env.SLEEP_REPO || path.join(packageRoot, "sleep");
}

/** A bundled Node entry point, such as `sleepctl`, in the package's dist/ folder. */
export function runtimePath(name: string): string {
	return path.join(packageRoot, "dist", `${name}.mjs`);
}

export type SleepEnvFile = {
	file: string;
	values: ReadonlyMap<string, string>;
	/** 1-based numbers of lines that are not blank, a comment or `[export] KEY=value`. */
	invalidLines: readonly number[];
};

/**
 * Parses shell-style `[export] KEY=value` lines. Blank lines and `#` comments are skipped.
 * A value in matching single or double quotes loses the quotes. The first line for a key wins.
 * A malformed line is never
 * guessed at: it is left out of `values` and listed in `invalidLines`, and each caller
 * decides whether that is an error.
 */
export function parseSleepEnv(text: string): Omit<SleepEnvFile, "file"> {
	const values = new Map<string, string>();
	const invalidLines: number[] = [];
	for (const [index, raw] of text.split(/\r?\n/).entries()) {
		const line = raw.trim().replace(/^export\s+/, "");
		if (!line || line.startsWith("#")) continue;
		const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
		if (!match) invalidLines.push(index + 1);
		else if (!values.has(match[1])) values.set(match[1], match[2].trim().replace(/^(['"])(.*)\1$/, "$2"));
	}
	return { values, invalidLines };
}

/** Reads $SLEEP_HOME/env. A missing file is empty; any other read error is thrown. */
export async function readSleepEnvFile(env: Environment): Promise<SleepEnvFile> {
	const file = path.join(sleepHome(env), "env");
	const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return ""; throw error; });
	return { file, ...parseSleepEnv(text) };
}

function fillUnset(env: Environment, values: ReadonlyMap<string, string>, keys?: readonly string[]): Environment {
	const merged = { ...env };
	for (const [key, value] of values) if ((!keys || keys.includes(key)) && merged[key] === undefined) merged[key] = value;
	return merged;
}

const cliSettings = ["SLEEP_MEMORY_DIR", "SLEEP_MODEL", "SLEEP_LLM_TRANSPORT"] as const;

/**
 * The sleepctl settings from $SLEEP_HOME/env, for keys `env` does not set. This is best effort:
 * an unreadable file and malformed lines are ignored, so a broken env file never stops capture
 * or review commands. The model call reads the same file strictly (withSleepEnvFile).
 */
export async function withSleepSettings(env: Environment): Promise<Environment> {
	const { values } = await readSleepEnvFile(env).catch(() => ({ values: new Map<string, string>() }));
	return fillUnset(env, values, cliSettings);
}

/**
 * Every key from $SLEEP_HOME/env that `env` does not set, such as model credentials for the
 * child model process. Throws on an unreadable file or a malformed line, because a model call
 * with half its credentials fails in a way that is harder to diagnose.
 */
export async function withSleepEnvFile(env: Environment): Promise<Environment> {
	const { file, values, invalidLines } = await readSleepEnvFile(env);
	if (invalidLines.length) throw new Error(`Invalid environment setting on line ${invalidLines[0]} of ${file}`);
	return fillUnset(env, values);
}
