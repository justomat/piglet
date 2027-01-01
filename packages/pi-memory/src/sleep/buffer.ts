import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { sleepHome, type Environment } from "./records.js";

export type BufferRecord = Record<string, unknown>;
export type BufferSnapshot = Record<string, BufferRecord[]>;
export const isObject = (value: unknown): value is BufferRecord => typeof value === "object" && value !== null && !Array.isArray(value);
export const code = (error: unknown, expected: string) => error instanceof Error && "code" in error && error.code === expected;
export const validSession = (name: string) => !/[\\/:<>"|?*\x00-\x1f]/.test(name) && name !== "." && name !== "..";

export function parseBuffer(line: string): BufferRecord | undefined {
	try { const value: unknown = JSON.parse(line); return isObject(value) ? value : undefined; } catch { return undefined; }
}

export async function readBuffer(env: Environment = process.env, session = ""): Promise<BufferSnapshot> {
	if (!validSession(session)) throw new Error("Invalid session");
	const dir = path.join(sleepHome(env), "buffer");
	const names = session ? [session + ".jsonl"] : await readdir(dir).catch(error => {
		if (code(error, "ENOENT")) return [];
		throw error;
	});
	const snapshot: BufferSnapshot = Object.create(null);
	for (const name of names.sort()) {
		if (!name.endsWith(".jsonl")) continue;
		try {
			const text = await readFile(path.join(dir, name), "utf8");
			snapshot[name] = text.split("\n").flatMap(line => { const row = parseBuffer(line); return row ? [row] : []; });
		} catch (error) {
			if (!code(error, "ENOENT") && !code(error, "EISDIR")) throw error;
		}
	}
	return snapshot;
}

export async function withBufferLock<T>(file: string, action: () => Promise<T>): Promise<T> {
	const lockPath = file + ".node-lock";
	const deadline = Date.now() + 3000;
	for (;;) {
		const lock = await open(lockPath, "wx", 0o600).catch(error => {
			if (code(error, "EEXIST") && Date.now() < deadline) return undefined;
			throw error;
		});
		if (!lock) { await setTimeout(25); continue; }
		try { return await action(); } finally {
			try { await lock.close(); } finally { await unlink(lockPath); }
		}
	}
}

export async function atomicWrite(file: string, data: string | Buffer) {
	const temp = path.join(path.dirname(file), `.tmp-${randomUUID()}`);
	try {
		await writeFile(temp, data, { flag: "wx", mode: 0o600 });
		await rename(temp, file);
	} finally { await unlink(temp).catch(error => { if (!code(error, "ENOENT")) throw error; }); }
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

const identity = (row: BufferRecord) => JSON.stringify(Object.entries(row).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));

export async function archiveSnapshot(snapshot: BufferSnapshot, env: Environment = process.env) {
	const home = sleepHome(env);
	const archive = path.join(home, "archive", "buffer");
	await mkdir(archive, { recursive: true });
	const now = new Date();
	const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
	const moved: string[] = [];
	let archivedRecords = 0;
	for (const [name, rows] of Object.entries(snapshot)) {
		if (!rows.length || !name.endsWith(".jsonl") || !validSession(name.slice(0, -6))) continue;
		const source = path.join(home, "buffer", name);
		await withBufferLock(source, async () => {
			const bytes = await readFile(source).catch(error => { if (!code(error, "ENOENT")) throw error; });
			if (!bytes) return;
			const wanted = new Map<string, number>();
			for (const row of rows) { const key = identity(row); wanted.set(key, (wanted.get(key) ?? 0) + 1); }
			const kept: Buffer[] = [], taken: Buffer[] = [];
			for (const line of lines(bytes)) {
				const record = parseBuffer(line.toString("utf8"));
				const key = record && identity(record);
				const count = key === undefined ? 0 : wanted.get(key) ?? 0;
				if (key !== undefined && count) { wanted.set(key, count - 1); taken.push(line); }
				else kept.push(line);
			}
			if (!taken.length) return;
			const payload = Buffer.concat(taken);
			let destination: string;
			for (let n = 0; ; n++) {
				destination = path.join(archive, `${stamp}-${name.slice(0, -6)}${n ? `-${n}` : ""}.jsonl`);
				try { await writeFile(destination, payload, { flag: "wx", mode: 0o600 }); break; }
				catch (error) { if (!code(error, "EEXIST")) throw error; }
			}
			if (kept.length) await atomicWrite(source, Buffer.concat(kept));
			else await unlink(source);
			moved.push(destination);
			archivedRecords += taken.length;
		});
	}
	return { moved, archived_records: archivedRecords };
}
