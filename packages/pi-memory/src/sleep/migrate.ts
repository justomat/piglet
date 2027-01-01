import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { CandidateInput, CandidateResult } from "./candidates.js";
import type { MemoryKind } from "./capture.js";
import { parseRecord, type Environment } from "./records.js";
import { isPipelinePayload, quarantineReason, redact, relayReason } from "./safety.js";

export type ArchiveImportInput = CandidateInput & {
	kind: MemoryKind;
	source: "user";
	trust: "observed";
	confirmed: boolean;
	redacted: boolean;
	relayOverride?: string;
};

type ArchiveImportResult = CandidateResult & { message?: string };

export type MigrationOptions = {
	sourceDir: string;
	homeCwd: string;
	scratchRules?: readonly (readonly [pattern: string, cwd: string])[];
	dryRun?: boolean;
	approveArchive?: boolean;
	env?: Environment;
	// The caller supplies active T1, archived T1 and T2 directories in the live destination.
	evidenceDirs: readonly string[];
	/** Live T1 writer (normally addCandidate), including its usual capture safety checks. */
	capture?: (input: CandidateInput) => CandidateResult | Promise<CandidateResult>;
	/** Explicit T2 writer; preserve evidence, redaction and relay audit metadata. */
	importArchive?: (input: ArchiveImportInput) => ArchiveImportResult | Promise<ArchiveImportResult>;
};

type Preview = { text: string };
type Written = Preview & { id: string; why: string };
export type MigrationReport = {
	t2: (Preview & { kind: MemoryKind; tags: string[] } | Written)[];
	t1: ((Preview | Written) & { cwd: string })[];
	skipped: (Preview & { why: string; cwd?: string })[];
};

const entryPattern = /^<!-- (\d{4}-\d{2}-\d{2}) [\d:]+ \[([0-9a-z]+)\] -->\s*$/gm;
const sourcePattern = /^\[(S\d+)\]\s+(\S+)/gm;
const tagPattern = /(?<![\p{L}\p{N}_/#])#([a-z][a-z0-9-]{1,31})(?![\p{L}\p{N}_])/gu;
const kindByTag: readonly (readonly [string, MemoryKind])[] = [
	["preference", "preference"], ["lesson", "warning"], ["bug", "warning"],
	["convention", "procedure"], ["procedure", "procedure"],
];
const tagsOf = (text: string) => [...new Set(Array.from(text.matchAll(tagPattern), match => match[1]))];
const preview = (text: string) => Array.from(redact(text).text).slice(0, 80).join("");
const missing = (error: unknown) => error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR");
const utf8 = new TextDecoder("utf8", { fatal: true, ignoreBOM: true });
const readUtf8 = async (file: string) => utf8.decode(await readFile(file)).replace(/\r\n?/g, "\n");

function parseMemory(text: string) {
	const sources = new Map(Array.from(text.matchAll(sourcePattern), match => [match[1], match[2]]));
	const marks = [...text.matchAll(entryPattern)];
	return marks.flatMap((mark, i) => {
		const date = mark[1], session = mark[2];
		const body = text.slice(mark.index + mark[0].length, marks[i + 1]?.index).trim();
		if (!body) return [];
		if (!body.startsWith("# Seeded context")) return [{ date, session, text: body, evidence: [] }];
		return Array.from(body.split("\n## Transcript sources", 1)[0].matchAll(/^- (.+)$/gm), ([, bullet]) => ({
			date, session, text: bullet.replace(/\s*\[S\d+\]/g, "").trim(),
			evidence: [...bullet.matchAll(/\[(S\d+)\]/g)].flatMap(([, ref]) => sources.get(ref) ?? []),
		}));
	});
}

function parseScratchpad(text: string) {
	let date = "";
	return text.split("\n").flatMap(line => {
		const marker = /^<!-- (\d{4}-\d{2}-\d{2})/.exec(line);
		if (marker) date = marker[1];
		const open = /^- \[ \] (.+)$/.exec(line);
		return open ? [{ date, text: open[1].trim() }] : [];
	});
}

function entryKey(prefix: string, text: string): string {
	// Match the evidence IDs already written by the legacy migration.
	return `pi-memory:${prefix}#${createHash("sha1").update(text, "utf8").digest("hex").slice(0, 10)}`;
}

async function existingKeys(dirs: readonly string[]): Promise<Set<string>> {
	const keys = new Set<string>();
	for (const dir of dirs) {
		const entries = await readdir(dir, { withFileTypes: true }).catch(error => {
			if (missing(error)) return [];
			throw error;
		});
		for (const entry of entries) {
			if (!entry.isFile() || !entry.name.endsWith(".md") || entry.name === "MEMORY.md") continue;
			try {
				const { meta } = parseRecord(await readUtf8(path.join(dir, entry.name)));
				for (const key of meta.get("evidence")?.split("|") ?? []) {
					if (key.startsWith("pi-memory:")) keys.add(key);
				}
			} catch {
				// Unreadable or non-UTF-8 records cannot contribute evidence keys.
			}
		}
	}
	return keys;
}

/** Read only the legacy store. Live writers are supplied explicitly by the calling command. */
export async function migratePiMemory(options: MigrationOptions): Promise<MigrationReport> {
	const { sourceDir, homeCwd, dryRun, capture, importArchive } = options;
	const approved = options.approveArchive === true;
	if (!dryRun && !capture) throw new Error("Live migration requires a T1 capture callback");
	if (!dryRun && approved && !importArchive) throw new Error("--approve-archive requires an archive import callback");
	const rules = (options.scratchRules ?? []).map(([pattern, cwd]) => ({ pattern: new RegExp(pattern, "i"), cwd }));
	const entries = parseMemory(await readUtf8(path.join(sourceDir, "MEMORY.md")));
	const scratch = path.join(sourceDir, "SCRATCHPAD.md");
	const hasScratch = await stat(scratch).then(info => info.isFile(), error => {
		if (missing(error)) return false;
		throw error;
	});
	const items = hasScratch ? parseScratchpad(await readUtf8(scratch)) : [];
	const report: MigrationReport = { t2: [], t1: [], skipped: [] };
	const seen = dryRun ? new Set<string>() : await existingKeys(options.evidenceDirs);
	for (const entry of entries) {
		const key = entryKey(`MEMORY.md@${entry.date}[${entry.session}]`, entry.text);
		const tags = [...tagsOf(entry.text), "migrated"].slice(0, 6);
		const kind = kindByTag.find(([tag]) => tags.includes(tag))?.[1] ?? "fact";
		const text = preview(entry.text);
		if (seen.has(key)) report.skipped.push({ text, why: "already migrated" });
		else if (dryRun) report.t2.push({ kind, tags, text });
		else if (!approved) report.skipped.push({ text, why: "use --approve-archive to import approved MEMORY.md entries" });
		else if (importArchive) {
			if (!entry.text || isPipelinePayload(entry.text)) {
				report.skipped.push({ text, why: entry.text ? "internal Sleep payload, not memory" : "empty" });
				continue;
			}
			const red = redact(entry.text);
			const relay = relayReason(red.text, options.env ?? process.env);
			const reason = quarantineReason(red.text, relay ? "inferred" : "user");
			if (reason) {
				report.skipped.push({ text, why: `quarantined: ${reason}` });
				continue;
			}
			const result = await importArchive({
				text: red.text, kind, source: "user", trust: "observed", confirmed: kind === "preference",
				redacted: red.redacted, ...(relay ? { relayOverride: "migration approved by user; heuristic was inferred" } : {}),
				session: entry.session, cwd: homeCwd, evidence: [key, ...entry.evidence], tags,
				eventAt: entry.date, notes: "migrated from pi-memory MEMORY.md",
			});
			if (result.ok) {
				seen.add(key);
				report.t2.push({ text, id: result.id, why: result.message ?? "" });
			} else report.skipped.push({ text, why: result.reason });
		}
	}
	for (const item of items) {
		const cwd = rules.find(rule => rule.pattern.test(item.text))?.cwd ?? homeCwd;
		const key = entryKey(`SCRATCHPAD.md@${item.date}`, item.text);
		const text = preview(item.text);
		if (seen.has(key)) report.skipped.push({ text, why: "already migrated" });
		else if (dryRun) report.t1.push({ cwd, text });
		else if (capture) {
			const result = await capture({
				text: `Open item: ${item.text}`, kind: "warning", source: "user", trust: "observed", cwd,
				tags: ["todo", "migrated", ...tagsOf(item.text)].slice(0, 6), eventAt: item.date,
				evidence: [key], notes: "migrated open scratchpad item",
			});
			if (result.ok) {
				seen.add(key);
				report.t1.push({ text, cwd, id: result.id, why: "" });
			} else report.skipped.push({ text, cwd, why: result.reason });
		}
	}
	return report;
}
