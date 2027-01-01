import { clip, descending, relatedProject, type Environment } from "./records.js";
import { listTier, type RecordTier } from "./store/index.js";
import { foldCase, unicodeWords } from "./tokens.js";

export interface SearchHit {
	id: string;
	ref: string;
	tier: RecordTier;
	status: string;
	kind: string;
	source: string;
	date: string;
	cwd: string;
	tags: string[];
	path: string;
	score: number;
	text: string;
}

export interface SearchParams {
	query?: string;
	tier?: "all" | "t2" | "t1";
	tag?: string;
	project?: string;
	limit?: number;
	includeArchived?: boolean;
}

const stop = new Set("a an and are as at be but by can do for from has have how i in into is it its me my not of on or so that the this to was what when where which who will with you your".split(" "));
const words = (text: string) => unicodeWords(text, { minLength: 2, stop, fold: true });
const weight = { t2: 1.25, t1: 1, archived: 0.8 };
type Document = Omit<SearchHit, "score" | "text"> & { body: string; doc: string[]; foldedTags: Set<string> };

export async function searchStore(params: SearchParams, env: Environment = process.env, cwd = process.cwd()): Promise<SearchHit[]> {
	const query = [...new Set(words(params.query ?? ""))];
	const tag = foldCase((params.tag ?? "").trim().replace(/^#+/, ""));
	const tiers: RecordTier[] = [];
	if (params.tier !== "t1") tiers.push("t2");
	if (params.tier !== "t2") tiers.push("t1", ...params.includeArchived ? ["archived" as const] : []);
	const seen = new Set<string>();
	const corpus: Document[] = [];
	const projectMatches = new Map<string, Promise<boolean>>();
	for (const tier of tiers) {
		const status = tier === "t1" && !params.includeArchived ? "provisional" : undefined;
		for (const { id, ref, file, meta, body } of await listTier(tier, env, cwd, { status })) {
			if (seen.has(id)) continue;
			seen.add(id);
			const tags = (meta.get("tags") ?? "").split("|").filter(Boolean);
			const foldedTags = new Set(tags.map(foldCase));
			if (tag && !foldedTags.has(tag)) continue;
			const recordCwd = meta.get("cwd") ?? "";
			if (params.project) {
				const matches = projectMatches.get(recordCwd) ?? relatedProject(recordCwd, params.project, cwd);
				projectMatches.set(recordCwd, matches);
				if (!await matches) continue;
			}
			const doc = words(body);
			corpus.push({ id, ref, tier, status: meta.get("status") ?? "", kind: meta.get("kind") || "fact", source: meta.get("source") ?? "", date: (meta.get("event_at") || meta.get("ts") || "").slice(0, 10), cwd: recordCwd, tags, path: file, body, doc, foldedTags });
		}
	}
	const n = corpus.length;
	const avg = corpus.reduce((sum, record) => sum + record.doc.length, 0) / n || 1;
	const idf = query.map(word => {
		const df = corpus.reduce((sum, record) => sum + Number(record.doc.includes(word)), 0);
		return Math.log(1 + (n - df + 0.5) / (df + 0.5));
	});
	const ranked = [];
	for (const { body, doc, foldedTags, ...record } of corpus) {
		let score = query.length ? 0 : 1;
		const tf = new Map<string, number>();
		for (const word of doc) tf.set(word, (tf.get(word) ?? 0) + 1);
		for (const [i, word] of query.entries()) {
			const f = tf.get(word) ?? 0;
			if (f) score += idf[i] * f * 2.2 / (f + 1.2 * (0.25 + 0.75 * doc.length / avg));
			if (foldedTags.has(word)) score += idf[i];
		}
		if (score > 0) ranked.push({ ...record, score: score * weight[record.tier], text: clip(body, 1200) });
	}
	ranked.sort((a, b) => b.score - a.score || descending(a.date, b.date));
	return ranked.slice(0, Math.max(1, params.limit ?? 8)).map(hit => ({ ...hit, score: Number(hit.score.toFixed(3)) }));
}
