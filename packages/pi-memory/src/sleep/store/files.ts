// File primitives shared by every part of the Sleep store: one lock, one atomic write,
// one timestamp and one frontmatter format.
import { randomBytes } from "node:crypto";
import { link, open, readFile, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { setTimeout } from "node:timers/promises";

export type RecordMeta = ReadonlyMap<string, string>;
/** One markdown record file: `ref` is the file name without `.md`. */
export type MarkdownRecord = { ref: string; file: string; meta: RecordMeta; body: string };

const fieldOrder = ["id", "ts", "event_at", "source", "trust", "kind", "status", "session", "cwd", "tags", "evidence",
	"supersedes", "superseded_by", "valid_from", "valid_until", "redacted", "notes"];
const utf8 = new TextDecoder("utf8", { fatal: true, ignoreBOM: true });

export const isErrorCode = (error: unknown, ...expected: string[]): boolean =>
	error instanceof Error && "code" in error && expected.some(value => value === error.code);
export const randomHex = (bytes: number): string => randomBytes(bytes).toString("hex");
/** Store ids: a one-letter prefix, the Unix second and four random hex digits. */
export const newId = (prefix: "b" | "c" | "q"): string => `${prefix}${Math.floor(Date.now() / 1000)}${randomHex(2)}`;
export const decodeUtf8 = (bytes: Uint8Array): string => utf8.decode(bytes);
export const readUtf8 = async (file: string): Promise<string> => decodeUtf8(await readFile(file));

/** Local time as `YYYY-MM-DDTHH:MM:SS+HHMM`, the stamp Sleep writes into records and state. */
export function localTimestamp(date = new Date()): string {
	const offset = -date.getTimezoneOffset();
	const n = Math.abs(offset);
	const zone = `${offset < 0 ? "-" : "+"}${String(Math.floor(n / 60)).padStart(2, "0")}${String(n % 60).padStart(2, "0")}`;
	return new Date(date.getTime() + offset * 60000).toISOString().slice(0, 19) + zone;
}

/** Orders names by code point, as Python's `sorted` does. */
export function compareCodePoints(a: string, b: string): number {
	for (let i = 0; i < a.length && i < b.length;) {
		const left = a.codePointAt(i)!;
		const right = b.codePointAt(i)!;
		if (left !== right) return left - right;
		i += left > 0xffff ? 2 : 1;
	}
	return a.length - b.length;
}

/** Sorted directory entries; a missing directory is empty. */
export async function listNames(dir: string): Promise<string[]> {
	const names = await readdir(dir).catch(error => {
		if (isErrorCode(error, "ENOENT", "ENOTDIR")) return [];
		throw error;
	});
	return names.sort(compareCodePoints);
}

/** Replaces `file` in one step. With `exclusive`, an existing file is never replaced (EEXIST). */
export async function atomicWrite(file: string, data: string | Uint8Array, exclusive = false): Promise<void> {
	const tmp = path.join(path.dirname(file), `.sleep-write-${randomHex(8)}`);
	const handle = await open(tmp, "wx", 0o600);
	try {
		try {
			await handle.writeFile(data);
		} finally {
			await handle.close();
		}
		if (exclusive) await link(tmp, file);
		else await rename(tmp, file);
	} finally {
		await rm(tmp, { force: true });
	}
}

// This lock coordinates Node writers only; Python's flock is not interoperable.
/** Runs `action` while holding `lockFile`, created exclusively; waits up to three seconds for another holder. */
export async function withFileLock<T>(lockFile: string, action: () => Promise<T>): Promise<T> {
	const deadline = Date.now() + 3000;
	for (;;) {
		const lock = await open(lockFile, "wx", 0o600).catch(error => {
			if (isErrorCode(error, "EEXIST") && Date.now() < deadline) return undefined;
			throw error;
		});
		if (!lock) {
			await setTimeout(25);
			continue;
		}
		try {
			return await action();
		} finally {
			try {
				await lock.close();
			} finally {
				await rm(lockFile);
			}
		}
	}
}

export function parseRecord(text: string): { meta: RecordMeta; body: string } {
	text = text.replace(/\r\n?/g, "\n");
	const meta = new Map<string, string>();
	const end = text.startsWith("---\n") ? text.indexOf("\n---", 4) : -1;
	if (end < 0) return { meta, body: text.trim() };
	for (const line of text.slice(4, end).split("\n")) {
		const colon = line.indexOf(":");
		if (colon >= 0) meta.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
	}
	return { meta, body: text.slice(end + 4).trim() };
}

export function emitRecord(meta: RecordMeta, body: string): string {
	const keys = [...fieldOrder, ...[...meta.keys()].filter(key => !key.startsWith("_") && !fieldOrder.includes(key)).sort()];
	// A caller's note or evidence is one field, never additional frontmatter.
	const fields = keys.flatMap(key => meta.has(key) ? [`${key}: ${meta.get(key)!.replace(/\r\n|[\r\n]/g, " ")}`] : []);
	return ["---", ...fields, "---", body.trim(), ""].join("\n");
}

export async function readMarkdownRecord(file: string): Promise<MarkdownRecord | undefined> {
	try {
		return { ...parseRecord(await readUtf8(file)), ref: path.basename(file, ".md"), file };
	} catch {
		// Unreadable entries and non-UTF-8 files are not records, as in the Python reader.
		return undefined;
	}
}

/** Every readable `.md` record in `dir` except the `MEMORY.md` index, in name order. */
export async function readMarkdownDir(dir: string): Promise<MarkdownRecord[]> {
	const records: MarkdownRecord[] = [];
	for (const name of await listNames(dir)) {
		if (!name.endsWith(".md") || name === "MEMORY.md") continue;
		const record = await readMarkdownRecord(path.join(dir, name));
		if (record) records.push(record);
	}
	return records;
}
