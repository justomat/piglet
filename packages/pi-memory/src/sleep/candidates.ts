import { randomBytes } from "node:crypto";
import { link, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { memoryDir, parseRecord, sleepHome, type Environment } from "./records.js";
import { isPipelinePayload, quarantineReason, redact, relayReason } from "./safety.js";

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
export type CandidateRecord = { id: string; file: string; meta: ReadonlyMap<string, string>; body: string };
export type CandidateResult = { ok: true; id: string } | { ok: false; reason: string };
export type ReviewResult = { ok: true; message: string } | { ok: false; reason: string };
export type PromotionOptions = { memoryDir?: string; dryRun?: boolean; confirmed?: boolean };
export type DemotionOptions = { memoryDir?: string; dryRun?: boolean; note?: string };

const kinds = ["fact", "preference", "procedure", "warning"];
const trusts = ["speculative", "observed", "verified"] as const;
const sourceCeilings = new Map([["user", 2], ["agent", 1], ["inferred", 0]]);
const fieldOrder = ["id", "ts", "event_at", "source", "trust", "kind", "status", "session", "cwd", "tags", "evidence",
	"supersedes", "superseded_by", "valid_from", "valid_until", "redacted", "notes"];
const indexBegin = "<!-- sleep:begin (managed by sleepctl; lines here are appended, never rewritten) -->";
const indexEnd = "<!-- sleep:end -->";

const code = (error: unknown, ...expected: string[]) => error instanceof Error && "code" in error && expected.some(value => value === error.code);
const homeDir = (env: Environment, cwd: string) => path.resolve(cwd, sleepHome(env));
const activeDir = (home: string) => path.join(home, "candidates");
const archiveDir = (home: string) => path.join(home, "archive", "candidates");
const recordPath = (dir: string, id: string) => path.join(dir, id + ".md");
const readUtf8 = async (file: string) => new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(await readFile(file));
const randomHex = (bytes: number) => randomBytes(bytes).toString("hex");
const newId = (prefix: "c" | "q") => `${prefix}${Math.floor(Date.now() / 1000)}${randomHex(2)}`;
const prefix = (text: string, limit: number) => Array.from(text).slice(0, limit).join("");

function now() {
	const date = new Date();
	const offset = -date.getTimezoneOffset();
	const n = Math.abs(offset);
	const zone = `${offset < 0 ? "-" : "+"}${String(Math.floor(n / 60)).padStart(2, "0")}${String(n % 60).padStart(2, "0")}`;
	return new Date(date.getTime() + offset * 60000).toISOString().slice(0, 19) + zone;
}

function emitRecord(meta: ReadonlyMap<string, string>, body: string) {
	const keys = [...fieldOrder, ...[...meta.keys()].filter(key => !key.startsWith("_") && !fieldOrder.includes(key)).sort()];
	// A caller's note or evidence is one field, never additional frontmatter.
	const fields = keys.flatMap(key => meta.has(key) ? [`${key}: ${meta.get(key)!.replace(/\r\n|[\r\n]/g, " ")}`] : []);
	return ["---", ...fields, "---", body.trim(), ""].join("\n");
}

async function atomicWrite(file: string, text: string, exclusive = false) {
	const tmp = path.join(path.dirname(file), `.sleep-write-${randomHex(8)}`);
	const handle = await open(tmp, "wx", 0o600);
	try {
		try {
			await handle.writeFile(text);
		} finally {
			await handle.close();
		}
		// A rename can replace an existing file; new records must never do so.
		if (exclusive) await link(tmp, file);
		else await rename(tmp, file);
	} finally {
		await rm(tmp, { force: true });
	}
}

// This lock coordinates Node writers only; Python's flock is not interoperable.
async function withCandidateLock<T>(home: string, write: () => Promise<T>): Promise<T> {
	await mkdir(home, { recursive: true });
	const file = path.join(home, ".candidate-write.node-lock");
	const deadline = Date.now() + 3000;
	for (;;) {
		const lock = await open(file, "wx", 0o600).catch(async error => {
			if (!code(error, "EEXIST") || Date.now() >= deadline) throw error;
			await setTimeout(25);
		});
		if (!lock) continue;
		try {
			return await write();
		} finally {
			await lock.close();
			await rm(file);
		}
	}
}

async function readCandidate(file: string) {
	try {
		return { ...parseRecord(await readUtf8(file)), file };
	} catch {
		return undefined;
	}
}

async function markdownNames(dir: string) {
	const names = await readdir(dir).catch(error => {
		if (code(error, "ENOENT", "ENOTDIR")) return [];
		throw error;
	});
	return names.filter(name => name.endsWith(".md")).sort();
}

async function readCandidates(dir: string, archived = false): Promise<CandidateRecord[]> {
	const records: CandidateRecord[] = [];
	for (const name of await markdownNames(dir)) {
		const record = await readCandidate(path.join(dir, name));
		const id = record?.meta.get("id");
		if (record && id && (archived || (id === name.slice(0, -3) && record.body))) records.push({ ...record, id });
	}
	return records;
}

export async function listCandidates(status?: string, env: Environment = process.env, cwd = process.cwd()): Promise<CandidateRecord[]> {
	const records = await readCandidates(activeDir(homeDir(env, cwd)));
	return status ? records.filter(record => record.meta.get("status") === status) : records;
}

async function findCandidate(home: string, id: string): Promise<CandidateRecord | undefined> {
	if (!id || /[\\/:\x00-\x1f]/.test(id) || id === "." || id === "..") return undefined;
	for (const dir of [activeDir(home), archiveDir(home)]) {
		const record = await readCandidate(recordPath(dir, id));
		if (record?.body && record.meta.get("id") === id) return { ...record, id };
	}
	return undefined;
}

export function getCandidate(id: string, env: Environment = process.env, cwd = process.cwd()): Promise<CandidateRecord | undefined> {
	return findCandidate(homeDir(env, cwd), id);
}

const tokens = (text: string) => new Set(text.toLowerCase().match(/[a-z0-9_]+/g));
function bigrams(text: string) {
	const chars = Array.from(text.toLowerCase());
	return new Set(chars.slice(1).map((char, i) => chars[i] + char));
}

function jaccard(a: Set<string>, b: Set<string>) {
	if (!a.size || !b.size) return 0;
	let shared = 0;
	for (const item of a) if (b.has(item)) shared++;
	return shared / (a.size + b.size - shared);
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
	const home = homeDir(env, cwd);
	if (reason) {
		const dir = path.join(home, ".quarantine");
		await mkdir(dir, { recursive: true });
		const id = newId("q");
		await atomicWrite(path.join(dir, id + ".json"), JSON.stringify({ id, reason, source, text, ts: now() }, null, 2), true);
		return { ok: false, reason: "quarantined: " + reason };
	}
	return withCandidateLock(home, async () => {
		const active = await readCandidates(activeDir(home));
		const words = tokens(text), grams = bigrams(text);
		let duplicate: CandidateRecord | undefined, best = 0;
		for (const record of active) {
			const score = jaccard(words, tokens(record.body));
			best = Math.max(score, best);
			if (!duplicate && score >= 0.36 && jaccard(grams, bigrams(record.body)) >= 0.6) duplicate = record;
		}
		if (duplicate) {
			const rediscovered = source === "agent" ? await recordRediscovery(duplicate, input.session ?? "") : undefined;
			const { id } = duplicate;
			return { ok: false, reason: rediscovered ?? `duplicate of ${id} (${best.toFixed(2)}); use \`sleepctl supersede ${id} new-text\`` };
		}
		let refused: CandidateRecord | undefined;
		best = 0;
		for (const record of [...active, ...await readCandidates(archiveDir(home), true)]) {
			if (record.meta.get("status") !== "refused") continue;
			const score = jaccard(grams, bigrams(record.body));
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
		const dir = activeDir(home);
		await mkdir(dir, { recursive: true });
		await atomicWrite(recordPath(dir, id), emitRecord(meta, text), true);
		return { ok: true, id };
	});
}

async function setStatus(home: string, record: CandidateRecord, status: string, extra: Record<string, string> = {}) {
	const meta = new Map([...record.meta, ...Object.entries({ status, reviewed: now(), ...extra })]);
	const dir = status === "promoted" ? archiveDir(home) : activeDir(home);
	const dest = recordPath(dir, record.id);
	await atomicWrite(record.file, emitRecord(meta, record.body));
	if (dest !== record.file) {
		await mkdir(dir, { recursive: true });
		await rename(record.file, dest);
	}
}

export async function recordInjection(ids: readonly string[], env: Environment, cwd: string): Promise<void> {
	if (!ids.length) return;
	await withCandidateLock(homeDir(env, cwd), async () => {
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
	const home = homeDir(env, cwd);
	if (!await findCandidate(home, id)) return { ok: false, reason: `no such candidate: ${id}` };
	return withCandidateLock(home, async () => {
		const record = await findCandidate(home, id);
		if (!record) return { ok: false, reason: `no such candidate: ${id}` };
		await setStatus(home, record, "refused", note ? { notes: note } : {});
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

async function appendIndexLine(home: string, dir: string, line: string) {
	const index = path.join(dir, "MEMORY.md");
	const existing = await readUtf8(index).catch(error => {
		if (code(error, "ENOENT")) return "";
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
		const archive = path.join(home, "archive", "memory");
		try {
			await mkdir(archive, { recursive: true });
			await writeFile(path.join(archive, "MEMORY.md.bak-" + now().replaceAll(":", "").replace("+", "_")), existing, { mode: 0o600 });
		} catch {
			// Index backup is best-effort, as in Sleep's Python store.
		}
	}
	await atomicWrite(index, updated);
	return "appended";
}

export async function promote(id: string, options: PromotionOptions = {}, env: Environment = process.env, cwd = process.cwd()): Promise<ReviewResult> {
	const home = homeDir(env, cwd);
	const review = async (): Promise<ReviewResult> => {
		const record = await findCandidate(home, id);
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
			if (code(error, "ENOENT")) return false;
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
			if (code(error, "EEXIST")) return { ok: false, reason: `permanent record already exists: ${dest}` };
			throw error;
		}
		const line = `- **${slug}**: [detail](${slug}.md). ${prefix(body.replaceAll("\n", " "), 160)} _(promoted ${stamp.slice(0, 10)}, source=${meta.get("source") ?? "?"})_`;
		const indexed = await appendIndexLine(home, dir, line);
		await setStatus(home, record, "promoted", { ...verdict, promoted_to: dest, promoted_at: now() });
		return { ok: true, message: `wrote ${dest}; index ${indexed}` };
	};
	if (options.dryRun) return review();
	if (!await findCandidate(home, id)) return { ok: false, reason: `no such candidate: ${id}` };
	return withCandidateLock(home, review);
}

async function removeIndexLine(dir: string, slug: string) {
	const file = path.join(dir, "MEMORY.md");
	const existing = await readUtf8(file).catch(error => {
		if (code(error, "ENOENT")) return "";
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
		if (code(error, "ENOENT", "ENOTDIR")) return false;
		throw error;
	});
}

async function findPermanent(dir: string, ref: string) {
	const key = ref.trim();
	if (!key) return undefined;
	for (const name of await markdownNames(dir)) {
		if (name === "MEMORY.md") continue;
		const record = await readCandidate(path.join(dir, name));
		if (record && record.meta.get("status") !== "retracted"
			&& (name.slice(0, -3) === key || record.meta.get("id") === key)) return record;
	}
	return undefined;
}

export async function demote(id: string, options: DemotionOptions = {}, env: Environment = process.env, cwd = process.cwd()): Promise<ReviewResult> {
	const home = homeDir(env, cwd);
	const review = async (dryRun: boolean): Promise<ReviewResult> => {
		let candidate = await findCandidate(home, id);
		if (candidate && candidate.meta.get("status") !== "promoted") return { ok: false, reason: `not promoted (nothing to demote): ${id}` };
		const dir = options.memoryDir ? path.resolve(cwd, options.memoryDir) : await memoryDir(env, cwd);
		const stamp = now();
		const fromCandidate = candidate !== undefined;
		const oldDest = candidate?.meta.get("promoted_to") || "";
		let slug = oldDest ? path.basename(oldDest, ".md") : "";
		let permanent: Awaited<ReturnType<typeof readCandidate>>;
		let unreadable = false;
		if (candidate) {
			const live = slug ? recordPath(dir, slug) : "";
			const dest = live && await isFile(live) ? live : oldDest;
			if (dryRun) return { ok: true, message: `would retract ${slug || id} (drop index line, mark candidate refused)` };
			if (dest && await isFile(dest)) {
				permanent = await readCandidate(dest);
				unreadable = !permanent;
			}
		} else {
			permanent = await findPermanent(dir, id);
			if (!permanent) return { ok: false, reason: `no such candidate: ${id}` };
			slug = path.basename(permanent.file, ".md");
			if (dryRun) return { ok: true, message: `would retract ${slug} (drop index line, mark T2 retracted)` };
			const origin = permanent.meta.get("id");
			if (origin) candidate = await findCandidate(home, origin);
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
		if (candidate) await setStatus(home, candidate, "refused", { reviewed: stamp, ...(note ? { notes: note } : {}) });
		const detail = fromCandidate ? (unreadable ? " (T2 default not found)" : "") : (dropped ? "" : " (index line not found)");
		return { ok: true, message: `retracted ${slug || id}${detail}` };
	};
	if (options.dryRun) return review(true);
	const check = await review(true);
	return check.ok ? withCandidateLock(home, () => review(false)) : check;
}

export async function keep(id: string, weeks = 8, env: Environment = process.env, cwd = process.cwd()): Promise<ReviewResult> {
	const home = homeDir(env, cwd);
	if (!await findCandidate(home, id)) return { ok: false, reason: `no such candidate: ${id}` };
	return withCandidateLock(home, async () => {
		const record = await findCandidate(home, id);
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
	const home = homeDir(env, cwd);
	if (!await findCandidate(home, oldId)) return { ok: false, reason: `no such candidate: ${oldId}` };
	return withCandidateLock(home, async () => {
		const oldRecord = await findCandidate(home, oldId);
		if (!oldRecord) return { ok: false, reason: `no such candidate: ${oldId}` };
		const stamp = now();
		await setStatus(home, oldRecord, "superseded", { superseded_by: newId, valid_until: stamp });
		const newRecord = await findCandidate(home, newId);
		if (!newRecord) return { ok: false, reason: `no such candidate: ${newId}` };
		await setStatus(home, newRecord, "provisional", { supersedes: oldId, valid_from: stamp });
		return { ok: true, message: "superseded" };
	});
}
