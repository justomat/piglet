import path from "node:path";
import type { SleepDependencies } from "./consolidate.js";
import { doctor } from "./hygiene.js";
import type { Environment } from "./records.js";
import { resolveSleepRoot } from "./settings.js";
import { addCandidate, archivePending, archiveSnapshot, listCandidates, readBuffer, readPending, readState, storeLayout, tryDreamLock, writeState } from "./store/index.js";

export function dreamStore(env: Environment, cwd: string, runModel: SleepDependencies["runModel"]): SleepDependencies {
	let release: (() => Promise<void>) | undefined;
	return {
		bufferDir: storeLayout(env).buffer,
		systemPromptFile: path.join(resolveSleepRoot(env), "prompts", "consolidate.md"),
		runModel,
		readBufferFiles: session => readBuffer(env, session),
		listCandidates: () => listCandidates(undefined, env, cwd),
		addCandidate: input => addCandidate(input, env, cwd),
		readPending: () => readPending(env),
		archivePending: names => archivePending(names, env),
		archiveBufferRecords: snapshot => archiveSnapshot(snapshot, env),
		async bufferCounts() { return { records: Object.values(await readBuffer(env)).reduce((n, rows) => n + rows.length, 0) }; },
		doctor: () => doctor({ env, cwd }),
		readState: () => readState(env),
		writeState: patch => writeState(env, patch),
		async acquireLock() {
			release = await tryDreamLock(env);
			return release !== undefined;
		},
		async releaseLock() {
			try { await release?.(); } finally { release = undefined; }
		},
	};
}
