// Store bookkeeping outside the three tiers: state.json, the quarantine, pending proposals
// and the dream-pass lock.
import { mkdir, open, readFile, rename, stat, unlink } from "node:fs/promises";
import path from "node:path";
import type { Environment } from "../records.js";
import { isObject, withWriteLock } from "./buffer.js";
import { atomicWrite, isErrorCode, listNames } from "./files.js";
import { storeLayout, type StoreLayout } from "./layout.js";

const DREAM_LOCK_STALE_MS = 1800000;

export async function readState(env: Environment): Promise<Record<string, unknown>> {
	try {
		const state: unknown = JSON.parse(await readFile(storeLayout(env).state, "utf8"));
		return isObject(state) ? state : {};
	} catch { return {}; }
}

/** Merges `patch` into state.json and stamps `updated`. */
export async function writeState(env: Environment, patch: Record<string, unknown>): Promise<void> {
	const { home, state } = storeLayout(env);
	await mkdir(home, { recursive: true });
	await withWriteLock(state, async () => {
		const next = { ...await readState(env), ...patch, updated: new Date().toISOString() };
		await atomicWrite(state, JSON.stringify(next, null, 2));
	});
}

/** Parks a refused capture for human review; never replaces an existing entry. */
export async function writeQuarantine(store: StoreLayout, id: string, entry: Record<string, unknown>): Promise<void> {
	await mkdir(store.quarantine, { recursive: true });
	await atomicWrite(path.join(store.quarantine, id + ".json"), JSON.stringify(entry, null, 2), true);
}

/** Ids of parked quarantine entries, oldest id first. */
export async function listQuarantine(env: Environment = process.env, cwd = process.cwd()): Promise<string[]> {
	return (await listNames(storeLayout(env, cwd).quarantine)).filter(name => name.endsWith(".json")).map(name => name.slice(0, -5));
}

/** Readable pending proposals (`.txt` or `.md`), raw text keyed by file name. */
export async function readPending(env: Environment = process.env): Promise<Record<string, string>> {
	const { pending } = storeLayout(env);
	const rows: Record<string, string> = Object.create(null);
	for (const name of await listNames(pending)) {
		if (!/\.(txt|md)$/.test(name)) continue;
		try { rows[name] = await readFile(path.join(pending, name), "utf8"); } catch { /* A manually removed proposal does not stop the pass. */ }
	}
	return rows;
}

/** Best-effort moves of consumed pending proposals into the buffer archive. */
export async function archivePending(names: readonly string[], env: Environment = process.env): Promise<void> {
	const { pending, archiveBuffer } = storeLayout(env);
	await mkdir(archiveBuffer, { recursive: true });
	for (const name of names) {
		if (path.basename(name) !== name) continue;
		try { await rename(path.join(pending, name), path.join(archiveBuffer, "pending-" + name)); } catch { /* Retry on the next pass. */ }
	}
}

/**
 * Takes the dream-pass lock without waiting. A lock older than 30 minutes is stale and is
 * taken over. Returns the release function, or undefined when another pass holds the lock.
 */
export async function tryDreamLock(env: Environment = process.env): Promise<(() => Promise<void>) | undefined> {
	const { home, dreamLock } = storeLayout(env);
	await mkdir(home, { recursive: true });
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			const handle = await open(dreamLock, "wx", 0o600);
			let identity: { dev: number; ino: number };
			try {
				identity = await handle.stat();
				await handle.writeFile(String(process.pid));
			} finally { await handle.close(); }
			return async () => {
				try {
					const held = await stat(dreamLock);
					// Remove only our own lock, never one a later pass took over.
					if (held.dev === identity.dev && held.ino === identity.ino) await unlink(dreamLock);
				} catch (error) { if (!isErrorCode(error, "ENOENT")) throw error; }
			};
		} catch (error) {
			if (!isErrorCode(error, "EEXIST")) throw error;
			const held = await stat(dreamLock).catch(error => { if (!isErrorCode(error, "ENOENT")) throw error; });
			if (held && Date.now() - held.mtimeMs < DREAM_LOCK_STALE_MS) return undefined;
			if (held) await unlink(dreamLock).catch(error => { if (!isErrorCode(error, "ENOENT")) throw error; });
		}
	}
	return undefined;
}
