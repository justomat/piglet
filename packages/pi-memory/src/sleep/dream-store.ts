import { mkdir, readFile, readdir, rename, stat, open, unlink } from "node:fs/promises";
import path from "node:path";
import { archiveSnapshot, code, readBuffer } from "./buffer.js";
import { addCandidate, listCandidates } from "./candidates.js";
import type { SleepDependencies } from "./consolidate.js";
import { doctor } from "./hygiene.js";
import { sleepHome, type Environment } from "./records.js";
import { resolveSleepRoot } from "./settings.js";
import { readState, writeState } from "./state.js";

export function dreamStore(env: Environment, cwd: string, runModel: SleepDependencies["runModel"]): SleepDependencies {
	const home = sleepHome(env);
	const pending = path.join(home, "pending");
	const lock = path.join(home, ".sleep.lock");
	let lockIdentity: { dev: number; ino: number } | undefined;
	return {
		bufferDir: path.join(home, "buffer"),
		systemPromptFile: path.join(resolveSleepRoot(env), "prompts", "consolidate.md"),
		runModel,
		readBufferFiles: session => readBuffer(env, session),
		listCandidates: () => listCandidates(undefined, env, cwd),
		addCandidate: input => addCandidate(input, env, cwd),
		async readPending() {
			const names = await readdir(pending).catch(error => { if (code(error, "ENOENT")) return []; throw error; });
			const rows: Record<string, string> = Object.create(null);
			for (const name of names.sort()) {
				if (!/\.(txt|md)$/.test(name)) continue;
				try { rows[name] = await readFile(path.join(pending, name), "utf8"); } catch { /* A manually removed proposal does not stop the pass. */ }
			}
			return rows;
		},
		async archivePending(names) {
			const dir = path.join(home, "archive", "buffer");
			await mkdir(dir, { recursive: true });
			for (const name of names) {
				if (path.basename(name) !== name) continue;
				try { await rename(path.join(pending, name), path.join(dir, "pending-" + name)); } catch { /* Retry on the next pass. */ }
			}
		},
		archiveBufferRecords: snapshot => archiveSnapshot(snapshot, env),
		async bufferCounts() { return { records: Object.values(await readBuffer(env)).reduce((n, rows) => n + rows.length, 0) }; },
		doctor: () => doctor({ env, cwd }),
		readState: () => readState(env),
		writeState: patch => writeState(env, patch),
		async acquireLock() {
			await mkdir(home, { recursive: true });
			for (let attempt = 0; attempt < 2; attempt++) {
				try {
					const handle = await open(lock, "wx", 0o600);
					try {
						lockIdentity = await handle.stat();
						await handle.writeFile(String(process.pid));
					} finally { await handle.close(); }
					return true;
				} catch (error) {
					if (!code(error, "EEXIST")) throw error;
					const held = await stat(lock).catch(error => { if (!code(error, "ENOENT")) throw error; });
					if (held && Date.now() - held.mtimeMs < 1800000) return false;
					if (held) await unlink(lock).catch(error => { if (!code(error, "ENOENT")) throw error; });
				}
			}
			return false;
		},
		async releaseLock() {
			try {
				const held = await stat(lock);
				if (held.dev === lockIdentity?.dev && held.ino === lockIdentity.ino) await unlink(lock);
			} catch (error) { if (!code(error, "ENOENT")) throw error; }
			finally { lockIdentity = undefined; }
		},
	};
}
