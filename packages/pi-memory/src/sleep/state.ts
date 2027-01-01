import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { atomicWrite, isObject, withBufferLock } from "./buffer.js";
import { sleepHome, type Environment } from "./records.js";
import type { ReplayQuality, ReplayState } from "./replay.js";

const file = (env: Environment) => path.join(sleepHome(env), "state.json");
export async function readState(env: Environment): Promise<Record<string, unknown>> {
	try {
		const state: unknown = JSON.parse(await readFile(file(env), "utf8"));
		return isObject(state) ? state : {};
	} catch { return {}; }
}

export async function writeState(env: Environment, patch: Record<string, unknown>) {
	await mkdir(sleepHome(env), { recursive: true });
	await withBufferLock(file(env), async () => {
		const state = { ...await readState(env), ...patch, updated: new Date().toISOString() };
		await atomicWrite(file(env), JSON.stringify(state, null, 2));
	});
}

function isQuality(value: unknown): value is ReplayQuality {
	return isObject(value) && typeof value.ran === "string" && typeof value.samples === "number" && typeof value.answered === "number" && typeof value.treatment_delivered === "boolean" && typeof value.helpful === "number" && typeof value.harmed === "number" && typeof value.tie === "number" && isObject(value.tally);
}

export async function readReplayState(env: Environment): Promise<ReplayState> {
	const state = await readState(env);
	return { last_replay: typeof state.last_replay === "string" ? state.last_replay : null, replay_quality: isQuality(state.replay_quality) ? state.replay_quality : null };
}
