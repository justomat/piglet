import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { memoryDir, parseRecord, sleepHome, type Environment } from "./records.js";

export type DoctorOptions = {
	env?: Environment;
	cwd?: string;
	memoryDir?: string;
	targets?: readonly string[];
	needle?: string;
	now?: Date;
};

type Pair = [string, string];
type QueueFinding = { id: string; kind: string; threshold_weeks: number; age_days: number };
type BufferFinding = { issue: "buffer-exceeds-consolidation-window"; session: string; buffer_records: number; window: number; outside_window: number };
export type DoctorFinding =
	| { issue: "duplicate-heading-in-file"; heading: string; count: number; file: string }
	| { issue: "stale-value-in-memory"; file: string; value: string }
	| { issue: "near-duplicate-candidates"; pair: Pair; similarity: number }
	| { issue: "contradicting-candidates"; pair: Pair; similarity: number; older: string; newer: string; suggest: string }
	| ({ issue: "stale-candidate-unrediscovered"; last_seen: string; rediscovered: number } & QueueFinding)
	| ({ issue: "served-ignored" | "unused-candidate-never-served" | "never-served-candidate"; injected: number; rediscovered: number } & QueueFinding)
	| BufferFinding
	| { issue: "candidate-duplicates-memory"; id: string; file: string; similarity: number }
	| { issue: "broken-supersede-link"; id: string; field: "supersedes" | "superseded_by"; missing: string }
	| { issue: "quarantine-awaiting-review"; count: number; newest: string[] };

type Meta = ReturnType<typeof parseRecord>["meta"];
type CandidateFile = ReturnType<typeof parseRecord> & { ref: string; id: string };
const BUFFER_WINDOW = 120; // sleepkit.consolidate.BUFFER_WINDOW, until consolidation has a Node port.
const MIN_SERVED_IGNORED = 2;
const NEVER_SERVED_NOTICE_WEEKS = 2;
const DAY_MS = 86_400_000;
const factLifetime = [4, 8] as const;
const lifetimes = new Map<string, readonly [number, number]>([
	["fact", factLifetime], ["preference", [13, 26]], ["procedure", [8, 12]], ["warning", [52, 52]],
]);
const correction = /\b(?:no longer|not any ?more|instead of|rather than|replaced|deprecated|obsolete|stopped? (?:using|working)|used to|previously|but now|do(?:es)? not|don't|doesn't|isn't|aren't|wasn't|weren't)\b/i;
const utf8 = new TextDecoder("utf8", { fatal: true, ignoreBOM: true });

async function sortedNames(dir: string): Promise<string[]> {
	try {
		return (await readdir(dir)).sort();
	} catch (error) {
		if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")) return [];
		throw error;
	}
}

async function readMarkdown(file: string): Promise<string | undefined> {
	try {
		return utf8.decode(await readFile(file)).replace(/\r\n?/g, "\n");
	} catch {
		// Unreadable records cannot contribute to the report.
		return undefined;
	}
}

async function candidateFiles(dir: string): Promise<CandidateFile[]> {
	const records: CandidateFile[] = [];
	for (const name of await sortedNames(dir)) {
		if (!name.endsWith(".md")) continue;
		const text = await readMarkdown(path.join(dir, name));
		if (text === undefined) continue;
		const record = parseRecord(text);
		const id = record.meta.get("id");
		if (id) records.push({ ...record, id, ref: name.slice(0, -3) });
	}
	return records;
}

const tokens = (text: string) => new Set(text.toLowerCase().match(/[a-z0-9_]+/g) ?? []);

function similarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
	let shared = 0;
	for (const term of a) if (b.has(term)) shared++;
	return shared ? shared / (a.size + b.size - shared) : 0;
}

function roundSimilarity(score: number): number {
	// Python rounds exact ties to even. The binary fractions halfway between hundredths are odd eighths.
	if (Number.isInteger(score * 8) && score * 100 % 1 === 0.5) return Math.round(score * 50) / 50;
	return Number(score.toFixed(2));
}

function olderNewer(a: CandidateFile, b: CandidateFile): Pair {
	const aEvent = a.meta.get("event_at");
	const bEvent = b.meta.get("event_at");
	// Compare world time only when both records carry it; never mix clocks.
	const [left, right] = aEvent && bEvent ? [aEvent, bEvent] : [a.meta.get("ts") ?? "", b.meta.get("ts") ?? ""];
	return left < right || (left === right && a.id <= b.id) ? [a.id, b.id] : [b.id, a.id];
}

function count(meta: Meta, key: string): number {
	const value = meta.get(key)?.trim() ?? "";
	return /^[+-]?\d+$/.test(value) && Number.isFinite(Number(value)) ? Number(value) : 0;
}

function isDate(value: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
	const time = Date.parse(value);
	return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function ageDays(now: Date, stamp: string): number {
	if (!isDate(stamp.slice(0, 10))) return NaN;
	const time = Date.parse(stamp.length === 10 ? stamp + "T00:00:00" : stamp);
	return (now.getTime() - time) / DAY_MS;
}

function queueFindings(pool: CandidateFile[], now: Date): DoctorFinding[] {
	const activity: DoctorFinding[] = [];
	const unused: DoctorFinding[] = [];
	const neverServed: DoctorFinding[] = [];
	const localDay = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
	for (const { id, meta } of pool) {
		const keptUntil = meta.get("kept_until") ?? "";
		if (meta.get("kept") && isDate(keptUntil) && localDay < keptUntil) continue;
		const kind = meta.get("kind") ?? "";
		const [staleWeeks, unusedWeeks] = lifetimes.get(kind.toLowerCase()) ?? factLifetime;
		const ts = meta.get("ts") ?? "";
		const last = meta.get("rediscovered_at") || ts;
		const age = ageDays(now, last);
		const injected = count(meta, "injected");
		const rediscovered = count(meta, "rediscovered");
		if (age >= staleWeeks * 7) {
			activity.push({ issue: "stale-candidate-unrediscovered", id, kind, threshold_weeks: staleWeeks,
				age_days: Math.floor(age), last_seen: last.slice(0, 10), rediscovered });
		}
		if (injected >= MIN_SERVED_IGNORED && rediscovered === 0 && age >= staleWeeks * 7 / 2) {
			activity.push({ issue: "served-ignored", id, kind, injected, rediscovered,
				age_days: Math.floor(age), threshold_weeks: staleWeeks / 2 });
		}
		const createdAge = ageDays(now, ts);
		const queue = { id, kind, age_days: Math.floor(createdAge), injected: 0, rediscovered: 0 };
		if (injected + rediscovered === 0 && createdAge >= unusedWeeks * 7) {
			unused.push({ issue: "unused-candidate-never-served", ...queue, threshold_weeks: unusedWeeks });
		}
		if (!injected && !rediscovered && createdAge >= NEVER_SERVED_NOTICE_WEEKS * 7) {
			neverServed.push({ issue: "never-served-candidate", ...queue, threshold_weeks: NEVER_SERVED_NOTICE_WEEKS });
		}
	}
	return [...activity, ...unused, ...neverServed];
}

async function bufferFindings(dir: string): Promise<BufferFinding[]> {
	const findings: BufferFinding[] = [];
	for (const name of await sortedNames(dir)) {
		if (!name.endsWith(".jsonl")) continue;
		let bytes: Buffer;
		try {
			bytes = await readFile(path.join(dir, name));
		} catch (error) {
			if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "EISDIR")) continue;
			throw error;
		}
		let rows = 0;
		for (let start = 0; start < bytes.length;) {
			const newline = bytes.indexOf(10, start);
			const end = newline < 0 ? bytes.length : newline;
			try {
				const row: unknown = JSON.parse(utf8.decode(bytes.subarray(start, end)));
				if (row !== null && typeof row === "object" && !Array.isArray(row)) rows++;
			} catch {
				// T0 counts only valid object rows; malformed lines are not findings.
			}
			start = end + 1;
		}
		if (rows > BUFFER_WINDOW) findings.push({ issue: "buffer-exceeds-consolidation-window", session: name.slice(0, -6),
			buffer_records: rows, window: BUFFER_WINDOW, outside_window: rows - BUFFER_WINDOW });
	}
	return findings.sort((a, b) => a.session < b.session ? -1 : a.session > b.session ? 1 : 0);
}

// Targets are read relative to cwd but reported using the caller's spelling.
export async function doctor({ env = process.env, cwd = process.cwd(), memoryDir: override,
	targets = [], needle, now = new Date() }: DoctorOptions = {}): Promise<DoctorFinding[]> {
	const home = path.resolve(cwd, sleepHome(env));
	const memory = override || await memoryDir(env, cwd);
	const memoryFiles = (await sortedNames(path.resolve(cwd, memory))).filter(name => name.endsWith(".md"));
	const findings: DoctorFinding[] = [];
	const bodies = new Map<string, string>();
	for (const file of [...targets, ...memoryFiles.map(name => path.join(memory, name))]) {
		const text = await readMarkdown(path.resolve(cwd, file));
		if (text === undefined) continue;
		bodies.set(file, text);
		const headings = new Map<string, number>();
		for (const match of text.matchAll(/^#{1,3}\s+(.+?)\s*$/gm)) {
			const heading = match[1].trim();
			headings.set(heading, (headings.get(heading) ?? 0) + 1);
		}
		for (const heading of [...headings.keys()].sort()) {
			const count = headings.get(heading)!;
			if (count > 1) findings.push({ issue: "duplicate-heading-in-file", heading, count, file });
		}
	}
	const value = needle?.trim().toLowerCase();
	if (needle && value) {
		for (const [file, text] of bodies) {
			if (path.basename(file) !== "MEMORY.md" && text.toLowerCase().includes(value)) {
				findings.push({ issue: "stale-value-in-memory", file, value: needle });
			}
		}
	}

	const active = (await candidateFiles(path.join(home, "candidates"))).filter(row => row.id === row.ref && row.body);
	const pool = active.filter(row => row.meta.get("status") === "provisional");
	const claims = pool.map(row => ({ row, terms: tokens(row.body), corrected: correction.test(row.body) }));
	for (const [i, a] of claims.entries()) {
		for (let j = i + 1; j < claims.length; j++) {
			const b = claims[j];
			const score = similarity(a.terms, b.terms);
			const pair: Pair = [a.row.id, b.row.id];
			if (score >= 0.75) {
				findings.push({ issue: "near-duplicate-candidates", pair, similarity: roundSimilarity(score) });
			} else if (score >= 0.5 && a.corrected !== b.corrected) {
				const [older, newer] = olderNewer(a.row, b.row);
				findings.push({ issue: "contradicting-candidates", pair, similarity: roundSimilarity(score),
					older, newer, suggest: `sleep.py supersede ${older} ${newer}` });
			}
		}
	}
	findings.push(...queueFindings(pool, now), ...await bufferFindings(path.join(home, "buffer")));

	const details = [...bodies].flatMap(([file, text]) => {
		if (path.basename(file) === "MEMORY.md" || !text.trim()) return [];
		const plain = text.replace(/^#{1,6}\s+.*$/gm, " ").replace(/^---[\s\S]*?^---\s*$/gm, " ");
		return [{ file, terms: tokens(Array.from(plain).slice(0, 1200).join("")) }];
	});
	for (const { id, body } of pool) {
		const terms = tokens(Array.from(body).slice(0, 600).join(""));
		for (const detail of details) {
			const score = similarity(terms, detail.terms);
			if (score >= 0.7) findings.push({ issue: "candidate-duplicates-memory", id, file: detail.file, similarity: roundSimilarity(score) });
		}
	}

	const archived = await candidateFiles(path.join(home, "archive", "candidates"));
	const addressable = new Set([...active, ...archived.filter(row => row.id === row.ref && row.body)].map(row => row.id));
	for (const { id, meta } of [...active, ...archived]) {
		for (const field of ["supersedes", "superseded_by"] as const) {
			const missing = meta.get(field)?.split("|").find(Boolean)?.trim();
			if (missing && !addressable.has(missing)) findings.push({ issue: "broken-supersede-link", id, field, missing });
		}
	}
	const parked = (await sortedNames(path.join(home, ".quarantine"))).filter(name => name.endsWith(".json"));
	if (parked.length) findings.push({ issue: "quarantine-awaiting-review", count: parked.length, newest: parked.slice(-3).map(name => name.slice(0, -5)) });
	return findings;
}

export function formatDoctor(findings: readonly DoctorFinding[], json = false): string {
	const sorted = (row: Record<string, unknown>) => Object.fromEntries(Object.keys(row).sort().map(key => [key, row[key]]));
	if (json) return JSON.stringify(findings.map(sorted), null, 2);
	if (!findings.length) return "clean";
	const groups = new Map<string, Array<Record<string, unknown>>>();
	for (const { issue, ...row } of findings) {
		const group = groups.get(issue) ?? [];
		group.push(row);
		groups.set(issue, group);
	}
	const lines: string[] = [];
	for (const issue of [...groups.keys()].sort()) {
		const group = groups.get(issue)!;
		lines.push(`${issue} (${group.length})`);
		for (const row of group.slice(0, 5)) lines.push(`  - ${Array.from(JSON.stringify(sorted(row))).slice(0, 200).join("")}`);
		if (group.length > 5) lines.push(`  - … ${group.length - 5} more (use --json)`);
	}
	return lines.join("\n");
}
