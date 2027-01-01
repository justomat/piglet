// T1: candidate records, their review verbs and the T2 writes those verbs make.
import { mkdir, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Environment } from "../records.js";
import { isPipelinePayload, quarantineReason, redact, relayReason } from "../safety.js";
import { asciiTokens, charBigrams, jaccard } from "../tokens.js";
import { atomicWrite, emitRecord, isErrorCode, localTimestamp, newId, readMarkdownDir, readMarkdownRecord, readUtf8, withFileLock, type MarkdownRecord } from "./files.js";
import { memoryDir, storeLayout, type StoreLayout } from "./layout.js";
import { writeQuarantine } from "./state.js";

export type CandidateInput = {
	text: string;
	kind?: string;
	source?: string;
	trust?: string;
	session?: string;
	cwd?: string;
	evidence?: readonly string[];
	supersedes?: readonly string[];
	notes?: string;
	tags?: readonly string[];
	eventAt?: string;
};
export type CandidateRecord = MarkdownRecord & { id: string };
export type CandidateResult = { ok: true; id: string } | { ok: false; reason: string };
export type ReviewResult = { ok: true; message: string } | { ok: false; reason: string };
export type PromotionOptions = { memoryDir?: string; dryRun?: boolean; confirmed?: boolean };
export type DemotionOptions = { memoryDir?: string; dryRun?: boolean; note?: string };

const kinds = ["fact", "preference", "procedure", "warning"];
const trusts = ["speculative", "observed", "verified"] as const;
const sourceCeilings = new Map([["user", 2], ["agent", 1], ["inferred", 0]]);
const indexBegin = "<!-- sleep:begin (managed by sleepctl; lines here are appended, never rewritten) -->";
const indexEnd = "<!-- sleep:end -->";

const recordPath = (dir: string, id: string) => path.join(dir, id + ".md");
const prefix = (text: string, limit: number) => Array.from(text).slice(0, limit).join("");
const now = () => localTimestamp();

async function withCandidateLock<T>(env: Environment, cwd: string, write: () => Promise<T>): Promise<T> {
	const { home, candidateLock } = storeLayout(env, cwd);
	await mkdir(home, { recursive: true });
	return withFileLock(candidateLock, write);
}

/** Archived candidates need only an id; active ones must also be addressable by file name and have a body. */
async function readCandidates(dir: string, archived = false): Promise<CandidateRecord[]> {
	const records: CandidateRecord[] = [];
	for (const record of await readMarkdownDir(dir)) {
		const id = record.meta.get("id");
		if (id && (archived || (id === record.ref && record.body))) records.push({ ...record, id });
	}
	return records;
}

/** Active T1 candidates a review verb can address, in id order; optionally only one status. */
export async function listCandidates(status?: string, env: Environment = process.env, cwd = process.cwd()): Promise<CandidateRecord[]> {
	const records = await readCandidates(storeLayout(env, cwd).candidates);
	return status ? records.filter(record => record.meta.get("status") === status) : records;
}

/** Archived T1 candidates that carry an id, including ones without a body. */
export function listArchivedCandidates(env: Environment = process.env, cwd = process.cwd()): Promise<CandidateRecord[]> {
	return readCandidates(storeLayout(env, cwd).archiveCandidates, true);
}

async function findCandidate(store: StoreLayout, id: string): Promise<CandidateRecord | undefined> {
	if (!id || /[\\/:\x00-\x1f]/.test(id) || id === "." || id === "..") return undefined;
	for (const dir of [store.candidates, store.archiveCandidates]) {
		const record = await readMarkdownRecord(recordPath(dir, id));
		if (record?.body && record.meta.get("id") === id) return { ...record, id };
	}
	return undefined;
}

export function getCandidate(id: string, env: Environment = process.env, cwd = process.cwd()): Promise<CandidateRecord | undefined> {
	return findCandidate(storeLayout(env, cwd), id);
}

async function recordRediscovery(record: CandidateRecord, session: string) {
	const current = session.trim();
	if (!current) return;
	const meta = new Map(record.meta);
	const sessions = (meta.get("rediscovered_in") ?? "").split("|").filter(Boolean);
	const own = meta.get("session")?.trim();
	if (own && !sessions.includes(own)) sessions.push(own);
	if (sessions.includes(current)) return;
	const count = Number(meta.get("rediscovered") || "0") + 1;
	if (!Number.isSafeInteger(count)) return;
	meta.set("rediscovered", String(count));
	meta.set("rediscovered_in", [...sessions, current].join("|"));
	meta.set("rediscovered_at", now());
	await atomicWrite(record.file, emitRecord(meta, record.body));
	return `duplicate of ${record.id} (rediscovered in a later session: ${count} distinct sessions now; use \`sleepctl show ${record.id}\` to review)`;
}

function cleanTags(tags: readonly string[]) {
	const normalized = tags.map(tag => tag.trim().toLowerCase().replace(/[^a-z0-9._:+-]+/g, "-").replace(/^-+|-+$/g, ""));
	return [...new Set(normalized.filter(Boolean))].slice(0, 6).map(tag => tag.slice(0, 32)).join("|");
}

export async function addCandidate(input: CandidateInput, env: Environment = process.env, cwd = process.cwd()): Promise<CandidateResult> {
	const original = input.text.trim();
	if (!original) return { ok: false, reason: "empty" };
	if (isPipelinePayload(original)) return { ok: false, reason: "internal Sleep payload, not memory" };
	const { text, redacted } = redact(original);
	let source = input.source ?? "agent";
	if (source === "user" && relayReason(text, env)) source = "inferred";
	const reason = quarantineReason(text, source);
	const store = storeLayout(env, cwd);
	if (reason) {
		const id = newId("q");
		await writeQuarantine(store, id, { id, reason, source, text, ts: now() });
		return { ok: false, reason: "quarantined: " + reason };
	}
	return withCandidateLock(env, cwd, async () => {
		const active = await readCandidates(store.candidates);
		const words = asciiTokens(text), grams = charBigrams(text);
		let duplicate: CandidateRecord | undefined, best = 0;
		for (const record of active) {
			const score = jaccard(words, asciiTokens(record.body));
			best = Math.max(score, best);
			if (!duplicate && score >= 0.36 && jaccard(grams, charBigrams(record.body)) >= 0.6) duplicate = record;
		}
		if (duplicate) {
			const rediscovered = source === "agent" ? await recordRediscovery(duplicate, input.session ?? "") : undefined;
			const { id } = duplicate;
			return { ok: false, reason: rediscovered ?? `duplicate of ${id} (${best.toFixed(2)}); use \`sleepctl supersede ${id} new-text\`` };
		}
		let refused: CandidateRecord | undefined;
		best = 0;
		for (const record of [...active, ...await readCandidates(store.archiveCandidates, true)]) {
			if (record.meta.get("status") !== "refused") continue;
			const score = jaccard(grams, charBigrams(record.body));
			if (score > best) { refused = record; best = score; }
		}
		if (refused && best >= 0.42) return { ok: false, reason: `duplicate of earlier refusal ${refused.id} (${best.toFixed(2)}); this idea was judged and rejected` };

		const ts = now(), id = newId("c");
		const date = /\b(\d{4}-\d{2}-\d{2})\b/;
		const stated = input.eventAt?.trim().match(/^\d{4}-\d{2}-\d{2}$/)?.[0];
		const event = (stated && stated !== ts.slice(0, 10) ? stated : date.exec(text)?.[1]) ?? "";
		const trust = trusts[Math.min(sourceCeilings.get(source) ?? 0, Math.max(0, trusts.findIndex(value => value === (input.trust ?? "observed"))))];
		const meta = new Map(Object.entries({
			id, ts, event_at: event === ts.slice(0, 10) ? "" : event,
			source: sourceCeilings.has(source) ? source : "inferred", trust,
			kind: input.kind && kinds.includes(input.kind) ? input.kind : "fact", status: "provisional",
			session: input.session || env.SLEEP_SESSION || "", cwd: input.cwd || cwd,
			tags: cleanTags(input.tags ?? []), evidence: input.evidence?.join("|") ?? "", supersedes: input.supersedes?.join("|") ?? "",
			superseded_by: "", redacted: String(redacted), notes: input.notes ?? "",
		}));
		const dir = store.candidates;
		await mkdir(dir, { recursive: true });
		await atomicWrite(recordPath(dir, id), emitRecord(meta, text), true);
		return { ok: true, id };
	});
}

async function setStatus(store: StoreLayout, record: CandidateRecord, status: string, extra: Record<string, string> = {}) {
	const meta = new Map([...record.meta, ...Object.entries({ status, reviewed: now(), ...extra })]);
	const dir = status === "promoted" ? store.archiveCandidates : store.candidates;
	const dest = recordPath(dir, record.id);
	await atomicWrite(record.file, emitRecord(meta, record.body));
	if (dest !== record.file) {
		await mkdir(dir, { recursive: true });
		await rename(record.file, dest);
	}
}

export async function recordInjection(ids: readonly string[], env: Environment, cwd: string): Promise<void> {
	if (!ids.length) return;
	await withCandidateLock(env, cwd, async () => {
		for (const id of ids) {
			try {
				const row = await getCandidate(id, env, cwd);
				if (!row || row.meta.get("status") !== "provisional") continue;
				const meta = new Map(row.meta);
				const count = Number(meta.get("injected") || 0);
				if (!Number.isSafeInteger(count) || count < 0) continue;
				meta.set("injected", String(count + 1));
				meta.set("injected_at", now());
				await atomicWrite(row.file, emitRecord(meta, row.body));
			} catch { /* A missing stamp does not prevent rendering. */ }
		}
	}).catch(() => {});
}

export async function refuse(id: string, note = "", env: Environment = process.env, cwd = process.cwd()): Promise<ReviewResult> {
	const store = storeLayout(env, cwd);
	if (!await findCandidate(store, id)) return { ok: false, reason: `no such candidate: ${id}` };
	return withCandidateLock(env, cwd, async () => {
		const record = await findCandidate(store, id);
		if (!record) return { ok: false, reason: `no such candidate: ${id}` };
		await setStatus(store, record, "refused", note ? { notes: note } : {});
		return { ok: true, message: `refused ${id}` };
	});
}

function slugify(text: string) {
	return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48).replace(/-+$/g, "") || "note";
}

function indexBounds(text: string) {
	const start = text.indexOf(indexBegin);
	return { start, end: start < 0 ? -1 : text.indexOf(indexEnd, start + indexBegin.length) };
}

async function appendIndexLine(store: StoreLayout, dir: string, line: string) {
	const index = path.join(dir, "MEMORY.md");
	const existing = await readUtf8(index).catch(error => {
		if (isErrorCode(error, "ENOENT")) return "";
		throw error;
	});
	const normalize = (text: string) => text.replace(/\s+/g, " ");
	if (normalize(existing).includes(normalize(line).trim())) return "skipped (already indexed)";
	const { end } = indexBounds(existing);
	const newline = existing.includes("\r\n") ? "\r\n" : "\n";
	const updated = end >= 0
		? existing.slice(0, end) + line + newline + existing.slice(end)
		: existing + (existing.endsWith("\n") ? "" : newline) + [indexBegin, line, indexEnd, ""].join(newline);
	if (existing) {
		try {
			await mkdir(store.archiveMemory, { recursive: true });
			await writeFile(path.join(store.archiveMemory, "MEMORY.md.bak-" + now().replaceAll(":", "").replace("+", "_")), existing, { mode: 0o600 });
		} catch {
			// Index backup is best-effort, as in Sleep's Python store.
		}
	}
	await atomicWrite(index, updated);
	return "appended";
}

export async function promote(id: string, options: PromotionOptions = {}, env: Environment = process.env, cwd = process.cwd()): Promise<ReviewResult> {
	const store = storeLayout(env, cwd);
	const review = async (): Promise<ReviewResult> => {
		const record = await findCandidate(store, id);
		if (!record) return { ok: false, reason: `no such candidate: ${id}` };
		const { body } = record;
		const meta = new Map(record.meta);
		const status = meta.get("status");
		if (status === "promoted") return { ok: false, reason: `already promoted: ${id}` };
		if (status === "refused") return { ok: false, reason: `refusing to promote a record judged wrong: ${id}; clear the refusal first if that judgement changed` };
		const source = meta.get("source") ?? "inferred";
		if (source !== "user" && meta.get("trust") === "speculative") return { ok: false, reason: `refusing to persist speculative memory from source=${source}; re-record with the user's own words or run a replay first` };
		if (meta.get("kind") === "preference" && source !== "user" && options.confirmed !== true) {
			return { ok: false, reason: `refusing to persist a preference from source=${source}: a statement about what the user wants needs the user's own words, not an agent's reading of them. If the user read this record and confirmed it, re-run with --confirmed-by-user` };
		}
		const verdict: Record<string, string> = options.confirmed === true ? { source: "user", confirmed_by: "user", confirmed_at: now() } : {};
		for (const [key, value] of Object.entries(verdict)) meta.set(key, value);
		const dir = options.memoryDir ? path.resolve(cwd, options.memoryDir) : await memoryDir(env, cwd);
		const first = prefix(body.split(".", 1)[0], 60);
		let slug = slugify(first || id);
		const taken = await stat(recordPath(dir, slug)).then(() => true, error => {
			if (isErrorCode(error, "ENOENT")) return false;
			throw error;
		});
		if (taken) slug = `${slugify(first)}-${id.slice(-4)}`;
		const dest = recordPath(dir, slug);
		if (options.dryRun) return { ok: true, message: `would write ${dest} (+ index line)` };
		const stamp = now();
		meta.set("status", "promoted");
		meta.set("promoted_at", stamp);
		if (!meta.has("valid_from")) meta.set("valid_from", stamp);
		await mkdir(dir, { recursive: true });
		try {
			await atomicWrite(dest, emitRecord(meta, body), true);
		} catch (error) {
			if (isErrorCode(error, "EEXIST")) return { ok: false, reason: `permanent record already exists: ${dest}` };
			throw error;
		}
		const line = `- **${slug}**: [detail](${slug}.md). ${prefix(body.replaceAll("\n", " "), 160)} _(promoted ${stamp.slice(0, 10)}, source=${meta.get("source") ?? "?"})_`;
		const indexed = await appendIndexLine(store, dir, line);
		await setStatus(store, record, "promoted", { ...verdict, promoted_to: dest, promoted_at: now() });
		return { ok: true, message: `wrote ${dest}; index ${indexed}` };
	};
	if (options.dryRun) return review();
	if (!await findCandidate(store, id)) return { ok: false, reason: `no such candidate: ${id}` };
	return withCandidateLock(env, cwd, review);
}

async function removeIndexLine(dir: string, slug: string) {
	const file = path.join(dir, "MEMORY.md");
	const existing = await readUtf8(file).catch(error => {
		if (isErrorCode(error, "ENOENT")) return "";
		throw error;
	});
	const { start, end } = indexBounds(existing);
	if (end < 0) return false;
	const block = existing.slice(start, end);
	const updated = block.split("\n").filter(line => /^\s*- \*\*([^*]+)\*\*:/.exec(line)?.[1] !== slug).join("\n");
	if (block === updated) return false;
	await atomicWrite(file, existing.slice(0, start) + updated + existing.slice(end));
	return true;
}

async function isFile(file: string) {
	return stat(file).then(info => info.isFile(), error => {
		if (isErrorCode(error, "ENOENT", "ENOTDIR")) return false;
		throw error;
	});
}

async function findPermanent(dir: string, ref: string) {
	const key = ref.trim();
	if (!key) return undefined;
	for (const record of await readMarkdownDir(dir)) {
		if (record.meta.get("status") !== "retracted" && (record.ref === key || record.meta.get("id") === key)) return record;
	}
	return undefined;
}

export async function demote(id: string, options: DemotionOptions = {}, env: Environment = process.env, cwd = process.cwd()): Promise<ReviewResult> {
	const store = storeLayout(env, cwd);
	const review = async (dryRun: boolean): Promise<ReviewResult> => {
		let candidate = await findCandidate(store, id);
		if (candidate && candidate.meta.get("status") !== "promoted") return { ok: false, reason: `not promoted (nothing to demote): ${id}` };
		const dir = options.memoryDir ? path.resolve(cwd, options.memoryDir) : await memoryDir(env, cwd);
		const stamp = now();
		const fromCandidate = candidate !== undefined;
		const oldDest = candidate?.meta.get("promoted_to") || "";
		let slug = oldDest ? path.basename(oldDest, ".md") : "";
		let permanent: MarkdownRecord | undefined;
		let unreadable = false;
		if (candidate) {
			const live = slug ? recordPath(dir, slug) : "";
			const dest = live && await isFile(live) ? live : oldDest;
			if (dryRun) return { ok: true, message: `would retract ${slug || id} (drop index line, mark candidate refused)` };
			if (dest && await isFile(dest)) {
				permanent = await readMarkdownRecord(dest);
				unreadable = !permanent;
			}
		} else {
			permanent = await findPermanent(dir, id);
			if (!permanent) return { ok: false, reason: `no such candidate: ${id}` };
			slug = path.basename(permanent.file, ".md");
			if (dryRun) return { ok: true, message: `would retract ${slug} (drop index line, mark T2 retracted)` };
			const origin = permanent.meta.get("id");
			if (origin) candidate = await findCandidate(store, origin);
		}
		if (permanent) {
			const meta = new Map(permanent.meta);
			meta.set("status", "retracted");
			meta.set("retracted_at", stamp);
			if (options.note) meta.set("note", options.note);
			await atomicWrite(permanent.file, emitRecord(meta, permanent.body));
		}
		const dropped = slug ? await removeIndexLine(dir, slug) : false;
		const note = options.note || (!fromCandidate ? "retracted from T2" : "");
		if (candidate) await setStatus(store, candidate, "refused", { reviewed: stamp, ...(note ? { notes: note } : {}) });
		const detail = fromCandidate ? (unreadable ? " (T2 default not found)" : "") : (dropped ? "" : " (index line not found)");
		return { ok: true, message: `retracted ${slug || id}${detail}` };
	};
	if (options.dryRun) return review(true);
	const check = await review(true);
	return check.ok ? withCandidateLock(env, cwd, () => review(false)) : check;
}

export async function keep(id: string, weeks = 8, env: Environment = process.env, cwd = process.cwd()): Promise<ReviewResult> {
	const store = storeLayout(env, cwd);
	if (!await findCandidate(store, id)) return { ok: false, reason: `no such candidate: ${id}` };
	return withCandidateLock(env, cwd, async () => {
		const record = await findCandidate(store, id);
		if (!record) return { ok: false, reason: `no such candidate: ${id}` };
		const status = record.meta.get("status");
		if (status !== "provisional") return { ok: false, reason: `${id} is ${status ?? "None"}, not provisional` };
		const days = weeks * 7;
		if (!Number.isFinite(days)) return { ok: false, reason: "weeks must be a number" };
		// Python round() rounds a half to the nearest even number of days.
		const rounded = Math.round(days);
		const duration = Math.max(1, rounded - Number(days % 1 === 0.5 && rounded % 2 === 1));
		const today = now().slice(0, 10);
		const until = new Date(today + "T00:00:00Z");
		until.setUTCDate(until.getUTCDate() + duration);
		if (!Number.isFinite(until.getTime())) return { ok: false, reason: "weeks out of range" };
		const date = until.toISOString().slice(0, 10);
		const meta = new Map([...record.meta, ["kept", today], ["kept_until", date]]);
		await atomicWrite(record.file, emitRecord(meta, record.body));
		return { ok: true, message: `kept ${id} until ${date} (${duration} day(s))` };
	});
}

export async function supersede(oldId: string, newId: string, env: Environment = process.env, cwd = process.cwd()): Promise<ReviewResult> {
	const store = storeLayout(env, cwd);
	if (!await findCandidate(store, oldId)) return { ok: false, reason: `no such candidate: ${oldId}` };
	return withCandidateLock(env, cwd, async () => {
		const oldRecord = await findCandidate(store, oldId);
		if (!oldRecord) return { ok: false, reason: `no such candidate: ${oldId}` };
		const stamp = now();
		await setStatus(store, oldRecord, "superseded", { superseded_by: newId, valid_until: stamp });
		const newRecord = await findCandidate(store, newId);
		if (!newRecord) return { ok: false, reason: `no such candidate: ${newId}` };
		await setStatus(store, newRecord, "provisional", { supersedes: oldId, valid_from: stamp });
		return { ok: true, message: "superseded" };
	});
}
