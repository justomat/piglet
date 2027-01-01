import { readFile } from "node:fs/promises";
import path from "node:path";
import { sleepHome, type Environment } from "./records.js";

export async function withSleepSettings(env: Environment): Promise<Environment> {
	const merged = { ...env };
	const text = await readFile(path.join(sleepHome(env), "env"), "utf8").catch(() => "");
	for (const line of text.split(/\r?\n/)) {
		const match = /^\s*(?:export\s+)?(SLEEP_MEMORY_DIR|SLEEP_MODEL|SLEEP_LLM_TRANSPORT)\s*=\s*(.*?)\s*$/.exec(line);
		if (!match || merged[match[1]] !== undefined) continue;
		merged[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
	}
	return merged;
}
