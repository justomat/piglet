import { mkdir, readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { atomicWrite, parseBuffer, type BufferRecord } from "./buffer.js";
import { sleepHome, type Environment } from "./records.js";
import { isPipelinePayload, relayReason } from "./safety.js";

const minSessionsDefault = 2;
const minCharsDefault = 12;
const maxCharsDefault = 2000;
const whitespace = /[\p{White_Space}\x1c-\x1f]+/gu;
const trim = (text: string) => text.replace(/^[\p{White_Space}\x1c-\x1f]+|[\p{White_Space}\x1c-\x1f]+$/gu, "");
const word = String.raw`[\p{L}\p{N}_]`;
const recurring = (
	"always|never|prefer(?:s|ence)?|instead of|by default|every time|whenever|" +
	"from now on|when(?:ever)? (?:you|i)|her zaman|asla|varsayılan|bundan sonra|" +
	`tercih|her (?:sefer|defa)|${word}+(?:dığında|diğinde|duğunda|düğünde|tığında|tiğinde|tuğunda|tüğünde)`
).replace(/[iı]/g, "[iı]");
// Python's word boundaries count Unicode letters and numbers, including Turkish ones.
const durable = new RegExp(`(?<!${word})(?:${recurring})(?!${word})`, "iu");

export type MinedInstruction = {
	key: string;
	text: string;
	count: number;
	sessions: string[];
	cwd: string;
	ids: string[];
	first: string;
	last: string;
};

type InstructionOptions = { env?: Environment; minSessions?: number; minChars?: number; maxChars?: number };

export type MinedCandidate = {
	text: string;
	kind: "preference";
	source: "user";
	trust: "observed";
	cwd: string;
	evidence: string[];
	notes: string;
};

// The candidate store owns persistence, duplicate checks, and quarantine.
type MinedCandidateResult = { ok: true; id: string } | { ok: false; reason: string };
export type AddMinedCandidate = (candidate: MinedCandidate) => MinedCandidateResult | Promise<MinedCandidateResult>;

export type MineOptions = { env?: Environment; minSessions?: number } & (
	{ dryRun: true; addCandidate?: AddMinedCandidate } | { dryRun?: boolean; addCandidate: AddMinedCandidate }
);

export type MineReport = {
	records: number;
	instructions: number;
	emitted: string[];
	already_there: string[];
	dry_run: boolean;
	task_proposals: number;
	proposal_file: string;
};

function compareText(a: string, b: string): number {
	for (let i = 0; i < a.length && i < b.length;) {
		const left = a.codePointAt(i)!;
		const right = b.codePointAt(i)!;
		if (left !== right) return left - right;
		i += left > 0xffff ? 2 : 1;
	}
	return a.length - b.length;
}

export async function readMineCorpus(env: Environment = process.env): Promise<BufferRecord[]> {
	const home = sleepHome(env);
	const rows: BufferRecord[] = [];
	const decoder = new TextDecoder("utf8", { fatal: true, ignoreBOM: true });
	// Keep _file as the fallback session for old records with no explicit session.
	for (const dir of [path.join(home, "buffer"), path.join(home, "archive", "buffer")]) {
		const names = await readdir(dir).catch(() => []);
		for (const name of names.sort(compareText)) {
			if (!name.endsWith(".jsonl")) continue;
			const file = path.join(dir, name);
			const bytes = await readFile(file).catch(() => undefined);
			if (!bytes) continue;
			for (const line of decoder.decode(bytes).split(/\r\n?|\n/)) {
				const row = parseBuffer(trim(line));
				if (row) rows.push({ ...row, _file: file });
			}
		}
	}
	return rows;
}

export function normalizeInstruction(text: string): string {
	return trim(text).replace(whitespace, " ").toLowerCase().replace(/^[ .!?:;—-]+|[ .!?:;—-]+$/g, "");
}

async function canonicalProject(project: string): Promise<string> {
	try {
		return await realpath(project);
	} catch {
		const parent = path.dirname(project);
		return parent === project ? project : path.join(await canonicalProject(parent), path.basename(project));
	}
}

const field = (value: unknown) => typeof value === "string" ? value : "";

function dominantCwd(cwds: string[]): string {
	const counts = new Map<string, number>();
	for (const cwd of cwds) {
		const value = cwd.replace(/\/+$/, "");
		if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
	}
	let dominant = "", count = 0;
	for (const [cwd, n] of counts) {
		if (n > count || (n === count && Array.from(cwd).length > Array.from(dominant).length)) {
			dominant = cwd;
			count = n;
		}
	}
	return dominant;
}

export async function mineInstructions(records: Iterable<BufferRecord>, {
	env = process.env, minSessions = minSessionsDefault, minChars = minCharsDefault, maxChars = maxCharsDefault,
}: InstructionOptions = {}): Promise<MinedInstruction[]> {
	const projects = new Map<string, Promise<string>>();
	const groups = new Map<string, { row: MinedInstruction; sessions: Set<string>; cwds: string[] }>();
	for (const record of records) {
		if (record.source !== "user" || record.relayed) continue;
		const text = trim(field(record.text));
		if (isPipelinePayload(text)) continue;
		const relay = relayReason(text, env);
		// A transport marker describes the current process, not the historical prompt.
		// Like mine.py, reject only when the prompt itself has a relay shape.
		if (relay && !relay.startsWith("machine-driven session (")) continue;
		const length = Array.from(text).length;
		if (length < minChars || length > maxChars || text.startsWith("/")) continue;
		const key = normalizeInstruction(text);
		if (!durable.test(key)) continue;
		const cwd = field(record.cwd);
		const projectCwd = trim(cwd);
		const absolute = projectCwd ? path.resolve(projectCwd) : "";
		const project = projects.get(absolute) ?? (absolute ? canonicalProject(absolute) : Promise.resolve(""));
		projects.set(absolute, project);
		const groupKey = JSON.stringify([key, await project]);
		let group = groups.get(groupKey);
		if (!group) {
			group = { row: { key, text, count: 0, sessions: [], cwd: "", ids: [], first: "", last: "" }, sessions: new Set(), cwds: [] };
			groups.set(groupKey, group);
		}
		const { row } = group;
		row.count++;
		const id = field(record.id);
		if (id && row.ids.length < 8) row.ids.push(id);
		const session = field(record.session) || field(record._file);
		if (session) group.sessions.add(session);
		group.cwds.push(cwd);
		const ts = field(record.ts);
		if (ts && (!row.first || ts < row.first)) row.first = ts;
		if (ts && (!row.last || ts > row.last)) row.last = ts;
	}
	const rows: MinedInstruction[] = [];
	for (const { row, sessions, cwds } of groups.values()) {
		if (sessions.size < minSessions) continue;
		rows.push({ ...row, sessions: [...sessions], cwd: dominantCwd(cwds) });
	}
	return rows.sort((a, b) => b.count - a.count || compareText(a.key, b.key));
}

function taskId(text: string): string {
	return "mined-" + text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
}

export function taskProposals(rows: readonly MinedInstruction[]) {
	return rows.map(row => ({
		criteria: `The answer follows the stated instruction: ${row.text}`,
		cwd: row.cwd,
		id: taskId(row.text),
		prompt: "Recall what I have told you about this, and answer without asking " +
			`a clarifying question. My standing instruction, said in ${row.sessions.length} sessions: ${row.text}`,
		said_in: row.sessions.length,
		source: "mine" as const,
	}));
}

function localTimestamp(date: Date) {
	const offset = -date.getTimezoneOffset();
	const minutes = Math.abs(offset);
	const zone = `${offset < 0 ? "-" : "+"}${String(Math.floor(minutes / 60)).padStart(2, "0")}${String(minutes % 60).padStart(2, "0")}`;
	return new Date(date.getTime() + offset * 60000).toISOString().slice(0, 19) + zone;
}

async function writeTaskProposals(tasks: ReturnType<typeof taskProposals>, env: Environment): Promise<string> {
	const replay = path.join(sleepHome(env), "replay");
	await mkdir(replay, { recursive: true });
	const file = path.join(replay, "task-proposals.json");
	await atomicWrite(file, JSON.stringify({
		generated: localTimestamp(new Date()),
		note: "written by `sleepctl mine`; promote a task into replay/tasks.json " +
			"by hand, and add criteria_keywords there or it scores not measurable",
		tasks,
	}, null, 2));
	return file;
}

export async function mine(options: MineOptions): Promise<MineReport> {
	const { env = process.env, minSessions, dryRun = false } = options;
	const corpus = await readMineCorpus(env);
	const rows = await mineInstructions(corpus, { env, minSessions });
	const tasks = taskProposals(rows);
	const report: MineReport = {
		records: corpus.length, instructions: rows.length, emitted: [], already_there: [],
		dry_run: dryRun, task_proposals: tasks.length, proposal_file: "",
	};
	if (options.dryRun) {
		report.emitted = rows.map(row => "(would add) " + Array.from(row.text).slice(0, 70).join(""));
		return report;
	}
	if (rows.length) report.proposal_file = await writeTaskProposals(tasks, env);
	for (const row of rows) {
		const result = await options.addCandidate({
			text: row.text, kind: "preference", source: "user", trust: "observed",
			cwd: row.cwd, evidence: row.ids, notes: `mined: said verbatim in ${row.sessions.length} sessions`,
		});
		if (result.ok) report.emitted.push(result.id);
		else report.already_there.push(result.reason);
	}
	return report;
}
