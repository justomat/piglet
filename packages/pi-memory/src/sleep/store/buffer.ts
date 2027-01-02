// T0: the capture buffer, one JSONL file per session.
import { appendFile, mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Environment } from "../records.js";
import { atomicWrite, decodeUtf8, isErrorCode, listNames, withFileLock } from "./files.js";
import { storeLayout } from "./layout.js";

export type BufferRecord = Record<string, unknown>;
export type BufferSnapshot = Record<string, BufferRecord[]>;
export type BufferArchiveResult = { moved: string[]; archived_records: number };

export const isObject = (value: unknown): value is BufferRecord => typeof value === "object" && value !== null && !Array.isArray(value);
export const validSession = (name: string): boolean => !/[\\/:<>"|?*\x00-\x1f]/.test(name) && name !== "." && name !== "..";
/** Each buffer file and state.json has its own Node lock beside it. */
export const withWriteLock = <T>(file: string, action: () => Promise<T>): Promise<T> => withFileLock(file + ".node-lock", action);

export function parseBuffer(line: string): BufferRecord | undefined {
	try { const value: unknown = JSON.parse(line); return isObject(value) ? value : undefined; } catch { return undefined; }
}

/** null marks invalid UTF-8; undefined marks a line without a JSON object. */
function parseBufferLine(line: Uint8Array): BufferRecord | undefined | null {
	try { return parseBuffer(decodeUtf8(line)); } catch { return null; }
}

function lines(bytes: Buffer): Buffer[] {
	const result: Buffer[] = [];
	let start = 0;
	for (let i = bytes.indexOf(10); i !== -1; i = bytes.indexOf(10, start)) {
		result.push(bytes.subarray(start, i + 1));
		start = i + 1;
	}
	if (start < bytes.length) result.push(bytes.subarray(start));
	return result;
}

/** T0 rows in file order, keyed by buffer file name; one session or all of them. */
export async function readBuffer(env: Environment = process.env, session = "", cwd = process.cwd(),
	onInvalidUtf8?: (name: string, count: number, firstLine: number) => void): Promise<BufferSnapshot> {
	if (!validSession(session)) throw new Error("Invalid session");
	const dir = storeLayout(env, cwd).buffer;
	const names = session ? [session + ".jsonl"] : await listNames(dir);
	const snapshot: BufferSnapshot = Object.create(null);
	for (const name of names) {
		if (!name.endsWith(".jsonl")) continue;
		try {
			const bytes = await readFile(path.join(dir, name));
			let count = 0, firstLine = 0;
			const rows: BufferRecord[] = [];
			for (const [index, line] of lines(bytes).entries()) {
				const row = parseBufferLine(line);
				if (row === null) {
					count++;
					firstLine ||= index + 1;
				} else if (row) rows.push(row);
			}
			snapshot[name] = rows;
			if (count) onInvalidUtf8?.(name, count, firstLine);
		} catch (error) {
			if (!isErrorCode(error, "ENOENT", "EISDIR")) throw error;
		}
	}
	return snapshot;
}

/** Live then archived T0 files, each directory in name order; the input for instruction mining. */
export async function bufferHistoryFiles(env: Environment = process.env): Promise<string[]> {
	const { buffer, archiveBuffer } = storeLayout(env);
	const files: string[] = [];
	for (const dir of [buffer, archiveBuffer]) {
		for (const name of await listNames(dir)) if (name.endsWith(".jsonl")) files.push(path.join(dir, name));
	}
	return files;
}

/** Appends `row` to its session file unless the same text and kind are already there. */
export async function appendBuffer(row: BufferRecord & { text: string; kind: string }, session: string, env: Environment = process.env): Promise<void> {
	const dir = storeLayout(env).buffer;
	await mkdir(dir, { recursive: true });
	const file = path.join(dir, (session || "anon") + ".jsonl");
	await withWriteLock(file, async () => {
		const current = await readFile(file).catch(error => {
			if (isErrorCode(error, "ENOENT")) return Buffer.alloc(0);
			throw error;
		});
		if (!lines(current).some(line => {
			const other = parseBufferLine(line);
			return other?.text === row.text && other.kind === row.kind;
		})) {
			await appendFile(file, (current.length && current.at(-1) !== 10 ? "\n" : "") + JSON.stringify(row) + "\n", { mode: 0o600 });
		}
	});
}

const identity = (row: BufferRecord) => JSON.stringify(Object.entries(row).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));

/** Moves exactly the snapshot's rows to the archive; rows captured since then stay in T0. */
export async function archiveSnapshot(snapshot: BufferSnapshot, env: Environment = process.env): Promise<BufferArchiveResult> {
	const { buffer, archiveBuffer } = storeLayout(env);
	await mkdir(archiveBuffer, { recursive: true });
	const now = new Date();
	const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
	const moved: string[] = [];
	let archivedRecords = 0;
	for (const [name, rows] of Object.entries(snapshot)) {
		if (!rows.length || !name.endsWith(".jsonl") || !validSession(name.slice(0, -6))) continue;
		const source = path.join(buffer, name);
		await withWriteLock(source, async () => {
			const bytes = await readFile(source).catch(error => { if (!isErrorCode(error, "ENOENT")) throw error; });
			if (!bytes) return;
			const wanted = new Map<string, number>();
			for (const row of rows) { const key = identity(row); wanted.set(key, (wanted.get(key) ?? 0) + 1); }
			const kept: Buffer[] = [], taken: Buffer[] = [];
			for (const line of lines(bytes)) {
				const record = parseBufferLine(line);
				const key = record ? identity(record) : undefined;
				const count = key === undefined ? 0 : wanted.get(key) ?? 0;
				if (key !== undefined && count) { wanted.set(key, count - 1); taken.push(line); }
				else kept.push(line);
			}
			if (!taken.length) return;
			const payload = Buffer.concat(taken);
			let destination: string;
			for (let n = 0; ; n++) {
				destination = path.join(archiveBuffer, `${stamp}-${name.slice(0, -6)}${n ? `-${n}` : ""}.jsonl`);
				try { await writeFile(destination, payload, { flag: "wx", mode: 0o600 }); break; }
				catch (error) { if (!isErrorCode(error, "EEXIST")) throw error; }
			}
			if (kept.length) await atomicWrite(source, Buffer.concat(kept));
			else await unlink(source);
			moved.push(destination);
			archivedRecords += taken.length;
		});
	}
	return { moved, archived_records: archivedRecords };
}

/** Archives one session's T0 rows, or all sessions'; with `olderThanHours`, only files not written since then. */
export async function pruneBuffer(env: Environment = process.env, session = "", olderThanHours = 0): Promise<BufferArchiveResult> {
	const snapshot = await readBuffer(env, session);
	if (olderThanHours) {
		const cutoff = Date.now() - olderThanHours * 3600000;
		const dir = storeLayout(env).buffer;
		for (const name of Object.keys(snapshot)) {
			const info = await stat(path.join(dir, name)).catch(error => { if (!isErrorCode(error, "ENOENT")) throw error; });
			if (!info || info.mtimeMs >= cutoff) delete snapshot[name];
		}
	}
	return archiveSnapshot(snapshot, env);
}
