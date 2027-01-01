import { realpath } from "node:fs/promises";
import path from "node:path";
import type { BufferRecord, BufferSnapshot } from "./buffer.js";
import type { CandidateInput, CandidateRecord, CandidateResult } from "./candidates.js";
import type { Environment } from "./records.js";
import { isPipelinePayload, redact } from "./safety.js";

export const BUFFER_WINDOW = 120;
export const PROPOSAL_SEP = "===PROPOSAL===";
export const MIN_BODY = 30;

// Python's multiline anchors delimit only LF; JavaScript's also split at CR and Unicode line separators.
const header = /(?:^|(?<=\n))(source|kind|trust|tags|event_at|evidence)\s*:\s*([^\n]+)(?=\n|$)/g;
const headerLine = /(?:^|(?<=\n))(source|kind|trust|tags|event_at|evidence)\s*:[^\n]*(?=\n|$)/;
const separatorLine = /(?:^|(?<=\n))[^A-Za-z0-9\n]*PROPOSAL[^A-Za-z0-9\n]*(?=\n|$)/i;
const defaultFields = { source: "agent", kind: "fact", trust: "observed", tags: "", event_at: "", evidence: "" };
export type Proposal = { fields: typeof defaultFields; body: string };
type ParseMode = "marker" | "header" | "none";

export function parseProposal(text: string): Proposal {
	const fields = { ...defaultFields };
	for (const match of text.matchAll(header)) fields[match[1] as keyof typeof fields] = match[2].trim();
	return { fields, body: text.replace(header, "").trim() };
}

export function splitBlocks(text = ""): { blocks: string[]; mode: ParseMode } {
	if (separatorLine.test(text)) {
		const [leading, ...parts] = text.split(separatorLine);
		const blocks = parts.filter(block => block.trim());
		// A closing marker alone can still delimit a leading proposal, not a preamble.
		const firstHeader = leading.search(headerLine);
		if (firstHeader >= 0) blocks.unshift(leading.slice(firstHeader));
		return { blocks, mode: "marker" };
	}

	const lines = text.split("\n");
	const blocks: string[] = [];
	for (let i = 0; i < lines.length;) {
		if (!headerLine.test(lines[i])) { i++; continue; }
		let end = i + 1;
		while (end < lines.length && headerLine.test(lines[end])) end++;
		let startBody = end;
		while (startBody < lines.length && !lines[startBody].trim()) startBody++;
		let endBody = startBody;
		while (endBody < lines.length && lines[endBody].trim()) endBody++;
		if (endBody > startBody) {
			blocks.push([...lines.slice(i, end), "", ...lines.slice(startBody, endBody)].join("\n").trim());
			i = endBody;
		} else i = end;
	}
	return { blocks, mode: blocks.length ? "header" : "none" };
}

function parseBlocks(blocks: readonly string[]): Proposal[] {
	const proposals: Proposal[] = [];
	for (const block of blocks) {
		let chunk = block.trim();
		if (chunk.startsWith("```")) chunk = chunk.includes("\n") ? chunk.slice(chunk.indexOf("\n") + 1) : "";
		const { fields, body } = parseProposal(chunk);
		const lines = body.replace(/^`+|`+$/g, "").trim().split("\n");
		while (/^=+$/.test(lines.at(-1)?.trim() ?? "")) lines.pop();
		while (/^=+$/.test(lines[0]?.trim() ?? "")) lines.shift();
		const clean = lines.join("\n").trim();
		if (Array.from(clean).length >= MIN_BODY) proposals.push({ fields, body: clean });
	}
	return proposals;
}

export function parseStdout(text: string): Proposal[] {
	return parseBlocks(splitBlocks(text).blocks);
}

type MaybePromise<T> = T | Promise<T>;
export interface ModelRequest {
	systemPromptFile: string;
	userPrompt: string;
	addDirs: string[];
	allowedTools: "Read";
	model?: string;
	budgetUsd: number;
}
export interface ModelResult { exit: number; stdout?: string | null; stderr?: string | null }
export type ArchiveResult = { moved: string[]; archived_records: number; remaining?: { records: number; files: number; bytes: number } };
export interface DistillDependencies {
	bufferDir: string;
	systemPromptFile: string;
	runModel(request: ModelRequest): MaybePromise<ModelResult>;
	/** Snapshot rows in file order, under their original buffer filenames. */
	readBufferFiles(session?: string): MaybePromise<BufferSnapshot>;
	/** Candidate frontier, oldest first. */
	listCandidates(): MaybePromise<readonly Pick<CandidateRecord, "id" | "meta" | "body">[]>;
	/** The gated store write: redaction, quarantine, trust ceiling and deduplication. Throws on operational failure. */
	addCandidate(input: CandidateInput): MaybePromise<CandidateResult>;
	/** All readable pending entries, with raw text indexed by filename. */
	readPending(): MaybePromise<Readonly<Record<string, string>>>;
	/** Best-effort moves to the pending archive; already missing/unmovable files may be skipped. */
	archivePending(names: string[]): MaybePromise<void>;
	/** Archive matching snapshot rows only; concurrent captures and unread bytes must survive. */
	archiveBufferRecords(snapshot: BufferSnapshot): MaybePromise<ArchiveResult>;
}
export interface DistillOptions {
	session?: string;
	model?: string;
	budgetUsd?: number;
	promptFile?: string;
	dryRun?: boolean;
	archive?: boolean;
	env?: Environment;
}

type IngestResult = { proposals: number; accepted: number; refused: { body: string; result: string }[]; accepted_ids: string[] };
type ProjectResult = IngestResult & {
	consumed: boolean;
	parse?: { mode: ParseMode; blocks: number };
	warn?: string;
	ok?: false;
	llm_exit: number;
	llm_tail: string;
};
type BufferReport = {
	buffer_records: number;
	unaddressed: number;
	outside_window: number;
	warn?: string;
	session_backlog?: Record<string, number>;
	sessions_over_window?: number;
};
type DistillSummary =
	| { ok: true; reason: "buffer empty"; proposals: 0; accepted: 0; consumed: false }
	| (BufferReport & IngestResult & {
		ok?: boolean;
		reason?: "no project address in buffer";
		consumed: boolean;
		llm_exit: number | null;
		llm_tail?: string;
		parse?: ProjectResult["parse"];
		per_project?: (ProjectResult & { origin: string; buffer_records: number })[];
	});
export type DistillResult =
	| (BufferReport & { ok: true; dry_run: true; projects: string[]; would_send: string })
	| (DistillSummary & { pruned?: ArchiveResult });

const head = (text: string, length: number) => Array.from(text).slice(0, length).join("");
const redactedTail = (text: string) => redact(Array.from(text).slice(-400).join("")).text;
const str = (value: unknown, fallback = "") => typeof value === "string" ? value : fallback;
const formatBuffer = (rows: readonly BufferRecord[]) => rows.map(row =>
	`- [${str(row.kind, "fact")}|${str(row.source, "?")}] ${str(row.text).replaceAll("\n", " ")}`).join("\n");

async function canonical(project: string): Promise<string> {
	try {
		return await realpath(project);
	} catch {
		// Observations can outlive the project directory. Resolve existing parent aliases.
		const parent = path.dirname(project);
		return parent === project ? project : path.join(await canonical(parent), path.basename(project));
	}
}

async function projectGroups(records: readonly BufferRecord[]) {
	const groups = new Map<string, { origin: string; rows: BufferRecord[] }>();
	const addresses = new Map<string, string>();
	let unaddressed = 0;
	for (const row of records) {
		const cwd = str(row.cwd).trim();
		const origin = path.resolve(cwd);
		if (!cwd || origin === path.parse(origin).root) { unaddressed++; continue; }
		let key = addresses.get(origin);
		if (key === undefined) {
			key = await canonical(origin);
			addresses.set(origin, key);
		}
		// Group aliases together but keep the recorded path spelling for filing (e.g. macOS /private).
		const group = groups.get(key) ?? { origin, rows: [] };
		group.rows.push(row);
		groups.set(key, group);
	}
	return { groups, unaddressed };
}

export async function bufferProjects(records: readonly BufferRecord[]): Promise<string[]> {
	return [...(await projectGroups(records)).groups.keys()].sort();
}

export async function bufferCwd(records: readonly BufferRecord[]): Promise<string> {
	const { groups } = await projectGroups(records);
	return groups.size === 1 ? groups.values().next().value!.origin : "";
}

async function existingPool(deps: DistillDependencies, origin: string): Promise<string> {
	const project = await canonical(origin);
	const lines: string[] = [];
	for (const row of [...await deps.listCandidates()].reverse()) {
		const status = row.meta.get("status"), cwd = row.meta.get("cwd");
		if ((status !== "provisional" && status !== "refused") || !cwd || isPipelinePayload(row.body)) continue;
		if (await canonical(path.resolve(cwd)) !== project) continue;
		lines.push(`- id=${row.id} status=${status} :: ${head(row.body.replaceAll("\n", " "), 160)}`);
		if (lines.length >= BUFFER_WINDOW) break;
	}
	return lines.join("\n");
}

async function ingestRecords(deps: Pick<DistillDependencies, "addCandidate">, proposals: readonly Proposal[],
	session: string, cwd: string, honorProvenance: boolean): Promise<IngestResult> {
	const refused: IngestResult["refused"] = [], accepted_ids: string[] = [];
	for (const { fields, body } of proposals) {
		const result = await deps.addCandidate({
			text: body, kind: fields.kind, source: honorProvenance ? fields.source : "agent",
			trust: honorProvenance ? fields.trust : "observed", session, cwd,
			evidence: fields.evidence.split(",").filter(Boolean), tags: fields.tags.split("|").filter(tag => tag.trim()),
			eventAt: fields.event_at,
		});
		if (result.ok) accepted_ids.push(result.id);
		else refused.push({ body: head(body, 60), result: result.reason });
	}
	return { proposals: proposals.length, accepted: accepted_ids.length, refused, accepted_ids };
}

export async function ingestPending(deps: Pick<DistillDependencies, "readPending" | "addCandidate" | "archivePending">,
	{ session, cwd, env = process.env }: { session?: string; cwd?: string; env?: Environment } = {}): Promise<IngestResult> {
	const pending = await deps.readPending();
	const names = Object.keys(pending).filter(name => name.endsWith(".txt") || name.endsWith(".md")).sort();
	// Only this hand-authored channel can request provenance. The store still applies its gates.
	const proposals = names.map(name => parseProposal(pending[name].replace(/\r\n?/g, "\n")));
	const result = await ingestRecords(deps, proposals, session || env.SLEEP_SESSION || "", cwd || process.cwd(), true);
	if (names.length) await deps.archivePending(names);
	return result;
}

async function consolidateProject(deps: DistillDependencies, rows: BufferRecord[], origin: string,
	options: DistillOptions): Promise<ProjectResult> {
	const known = await existingPool(deps, origin);
	const response = await deps.runModel({
		systemPromptFile: options.promptFile || deps.systemPromptFile,
		userPrompt: `Wake-phase observations from this session (T0 buffer):\n\n${formatBuffer(rows)}\n\n`
			+ `Already-known memory (do NOT restate these; only supersede or add):\n\n${known || "(none)"}\n\n`
			+ "Emit your proposals now, to stdout, in the format from the output contract.",
		addDirs: [deps.bufferDir], allowedTools: "Read", model: options.model, budgetUsd: options.budgetUsd ?? 0.5,
	});
	if (response.exit !== 0) return {
		ok: false, llm_exit: response.exit, proposals: 0, accepted: 0, refused: [], accepted_ids: [],
		consumed: false, llm_tail: redactedTail(response.stderr ?? ""),
	};
	const answer = response.stdout ?? "";
	const { blocks, mode } = splitBlocks(answer);
	const session = options.session || (options.env ?? process.env).SLEEP_SESSION || "";
	const stdout = await ingestRecords(deps, parseBlocks(blocks), session, origin, false);
	// A gate refusal consumes a proposal; malformed/empty stdout and pending alone do not consume T0.
	const consumed = stdout.proposals > 0 || /^no proposals\.?$/i.test(answer.trim());
	const pending = await ingestPending(deps, { session, cwd: origin, env: options.env });
	return {
		proposals: stdout.proposals + pending.proposals, accepted: stdout.accepted + pending.accepted,
		refused: [...stdout.refused, ...pending.refused], accepted_ids: [...stdout.accepted_ids, ...pending.accepted_ids],
		consumed, parse: { mode, blocks: blocks.length },
		...(!consumed ? { warn: "the model answered, but no block matched the proposal contract" } : {}),
		llm_exit: response.exit, llm_tail: redactedTail(answer),
	};
}

export async function distill(deps: DistillDependencies, options: DistillOptions = {}): Promise<DistillResult> {
	const files = await deps.readBufferFiles(options.session);
	const sources = Object.entries(files).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
	const records = sources.flatMap(([, rows]) => rows).filter(row => !isPipelinePayload(str(row.text)));
	if (!records.length) return { ok: true, reason: "buffer empty", proposals: 0, accepted: 0, consumed: false };
	const { groups, unaddressed } = await projectGroups(records);
	const windows = [...groups.values()].map(({ origin, rows }) => ({ origin, rows, sent: rows.slice(-BUFFER_WINDOW) }));
	const outside = windows.reduce((total, { rows, sent }) => total + rows.length - sent.length, 0);
	const report: BufferReport = { buffer_records: records.length, unaddressed, outside_window: outside };
	if (outside > 0) report.warn = `${outside} of ${records.length} buffer records fell outside the ${BUFFER_WINDOW}-record window and were not read or archived`;
	if (options.session === undefined) {
		const backlog = sources.filter(([, rows]) => rows.length > BUFFER_WINDOW)
			.map(([name, rows]) => [name.slice(0, -6), rows.length - BUFFER_WINDOW] as const);
		if (backlog.length) {
			report.session_backlog = Object.fromEntries(backlog);
			report.sessions_over_window = backlog.length;
		}
	}
	if (options.dryRun) return {
		ok: true, dry_run: true, ...report, projects: windows.map(({ origin }) => origin),
		would_send: head(formatBuffer(windows.flatMap(({ sent }) => sent)), 2000),
	};
	if (!windows.length) return {
		ok: false, reason: "no project address in buffer", ...report, proposals: 0, accepted: 0,
		refused: [], accepted_ids: [], llm_exit: null, consumed: false,
	};

	const completed = new Set<BufferRecord>();
	const results = [];
	for (const { origin, rows, sent } of windows) {
		const result = await consolidateProject(deps, sent, origin, options);
		if (result.consumed) for (const row of sent) completed.add(row);
		results.push({ result, origin, buffer_records: rows.length });
	}
	const result = results.length === 1 ? results[0].result : {
		ok: results.every(({ result }) => result.ok !== false),
		proposals: results.reduce((sum, { result }) => sum + result.proposals, 0),
		accepted: results.reduce((sum, { result }) => sum + result.accepted, 0),
		refused: results.flatMap(({ result }) => result.refused),
		accepted_ids: results.flatMap(({ result }) => result.accepted_ids),
		llm_exit: null, consumed: completed.size > 0,
		per_project: results.map(({ result, ...project }) => ({ ...result, ...project })),
	};
	const archived = options.archive && completed.size ? {
		pruned: await deps.archiveBufferRecords(Object.fromEntries(sources.map(([name, rows]) =>
			[name, rows.filter(row => completed.has(row))]))),
	} : {};
	return { ...result, ...report, ...archived };
}

export const URGENCY_DEFAULT = 2;
const urgencyWeights = new Map([
	["buffer-exceeds-consolidation-window", 3], ["stale-candidate-unrediscovered", 2],
	["unused-candidate-never-served", 2], ["served-ignored", 2], ["broken-supersede-link", 1],
	["quarantine-awaiting-review", 1], ["contradicting-candidates", 1], ["near-duplicate-candidates", 1],
	["candidate-duplicates-memory", 1], ["stale-value-in-memory", 1],
]);
type Findings = readonly ({ issue?: string } | null)[];
export function urgency(findings: Findings = []): { score: number; detail: string } {
	let score = 0, bestWeight = 0, bestIssue = "";
	const counts = new Map<string, number>();
	for (const finding of findings) {
		const issue = finding?.issue ?? "";
		const weight = urgencyWeights.get(issue) ?? 0;
		if (!weight) continue;
		score += weight;
		counts.set(issue, (counts.get(issue) ?? 0) + 1);
		if (weight > bestWeight) { bestWeight = weight; bestIssue = issue; }
	}
	const parts = [...counts.keys()].sort().map(issue => `${issue} x${counts.get(issue)}`).join(", ");
	return { score, detail: score ? `${bestIssue} (+${score}; ${parts})` : "" };
}

export function hoursSince(timestamp: unknown, now = new Date()): number | null {
	if (typeof timestamp !== "string" || !/^\d{4}-\d{2}-\d{2}(?:[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:[.,]\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(timestamp)) return null;
	const day = timestamp.slice(0, 10);
	if (!Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) return null;
	const then = Date.parse(timestamp.length === 10 ? `${day}T00:00:00` : timestamp.replace(",", "."));
	return Number.isFinite(then) ? (now.getTime() - then) / 3_600_000 : null;
}

export function sleepGate(records: number, minRecords: number, minIntervalHours: number, lastSleep: unknown,
	urgencyScore = 0, minUrgency = URGENCY_DEFAULT, now = new Date()): { ok: boolean; reason: string } {
	if (records < minRecords) return { ok: false, reason: `buffer has ${records} record(s), needs ${minRecords}` };
	const elapsed = hoursSince(lastSleep, now);
	if (elapsed !== null && elapsed < minIntervalHours) {
		if (urgencyScore > 0 && minUrgency > 0 && urgencyScore >= minUrgency) return {
			ok: true, reason: `ran early: urgency ${urgencyScore} >= ${minUrgency} | last sleep ${elapsed.toFixed(1)}h ago, minimum interval ${minIntervalHours}h waived`,
		};
		return { ok: false, reason: `last sleep ${elapsed.toFixed(1)}h ago, minimum interval ${minIntervalHours}h` };
	}
	return { ok: true, reason: "policy satisfied" };
}

export interface SleepDependencies extends DistillDependencies {
	bufferCounts(): MaybePromise<{ records: number }>;
	doctor(): MaybePromise<Findings>;
	readState(): MaybePromise<Record<string, unknown>>;
	/** Merge this patch into the current state rather than replacing it. */
	writeState(patch: Record<string, unknown>): MaybePromise<unknown>;
	acquireLock(): MaybePromise<boolean>;
	releaseLock(): MaybePromise<void>;
	now?(): Date;
}
export interface SleepOptions extends Omit<DistillOptions, "archive" | "promptFile"> {
	minRecords?: number;
	minIntervalHours?: number;
	minUrgency?: number;
	force?: boolean;
	findings?: Findings;
}
type GateReport = { min_records: number; min_interval_hours: number; min_urgency: number; urgency: number; urgency_detail?: string };
export type SleepResult =
	| { action: "skipped" | "would-run"; reason: string; buffer_records: number; gate: GateReport }
	| { action: "locked"; reason: string; buffer_records: number }
	| (DistillSummary & {
		action: "ran";
		pruned: ArchiveResult | { skipped: true; reason: "no records consumed" };
	});

function stateTimestamp(date: Date): string {
	const offset = -date.getTimezoneOffset();
	const pad = (n: number) => String(n).padStart(2, "0");
	const hours = pad(Math.floor(Math.abs(offset) / 60)), minutes = pad(Math.abs(offset) % 60);
	return new Date(date.getTime() + offset * 60_000).toISOString().slice(0, 19) + (offset < 0 ? "-" : "+") + hours + minutes;
}

export async function runSleep(deps: SleepDependencies, options: SleepOptions = {}): Promise<SleepResult> {
	const { minRecords = 3, minIntervalHours = 6, minUrgency = URGENCY_DEFAULT } = options;
	const now = () => deps.now?.() ?? new Date();
	const { records } = await deps.bufferCounts();
	const { score, detail } = urgency(minUrgency > 0 ? options.findings ?? await deps.doctor() : []);
	const state = await deps.readState();
	const { ok, reason } = sleepGate(records, minRecords, minIntervalHours, state.last_sleep, score, minUrgency, now());
	const gate = {
		min_records: minRecords, min_interval_hours: minIntervalHours, min_urgency: minUrgency, urgency: score,
		...(detail ? { urgency_detail: detail } : {}),
	};
	if (!ok && !options.force) {
		const skipped = { action: "skipped", reason, buffer_records: records, gate } as const;
		if (!options.dryRun) {
			const latest = await deps.readState();
			await deps.writeState({
				last_sleep_attempt: stateTimestamp(now()), last_sleep_skip: skipped,
				sleep_skip_count: Number(latest.sleep_skip_count ?? 0) + 1,
			});
		}
		return skipped;
	}
	if (options.dryRun) return { action: "would-run", reason: ok ? reason : `${reason} (forced)`, buffer_records: records, gate };
	if (!await deps.acquireLock()) return { action: "locked", reason: "another consolidation is running", buffer_records: records };
	try {
		const result = await distill(deps, { ...options, budgetUsd: options.budgetUsd ?? 1, dryRun: false, archive: true });
		if (!("consumed" in result)) throw new Error("Sleep cannot return a dry-run preview");
		const latest = await deps.readState();
		await deps.writeState({
			last_sleep: stateTimestamp(now()), sleep_count: Number(latest.sleep_count ?? 0) + 1,
			last_sleep_result: {
				proposals: result.proposals, accepted: result.accepted,
				refused: "refused" in result ? result.refused : null,
				llm_exit: "llm_exit" in result ? result.llm_exit : null,
				buffer_records: "buffer_records" in result ? result.buffer_records : null,
				outside_window: "outside_window" in result ? result.outside_window : null, gate: null,
			},
		});
		return {
			...result, action: "ran",
			pruned: result.pruned ?? { skipped: true, reason: "no records consumed" },
		};
	} finally {
		await deps.releaseLock();
	}
}
