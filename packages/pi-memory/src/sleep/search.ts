import path from "node:path";
import type { SearchHit, SearchParams } from "../search.js";
import { clip, descending, markdownRecords, memoryDir, relatedProject, sleepHome, type Environment } from "./records.js";

const stop = new Set("a an and are as at be but by can do for from has have how i in into is it its me my not of on or so that the this to was what when where which who will with you your".split(" "));
const fold = (text: string) => text.toLowerCase().replaceAll("ß", "ss").replaceAll("ς", "σ");
const words = (text: string) => (fold(text).match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter(word => !stop.has(word));
const weight = { t2: 1.25, t1: 1, archived: 0.8 };
type Document = Omit<SearchHit, "score" | "text"> & { body: string; doc: string[]; foldedTags: Set<string> };

export async function searchStore(params: SearchParams, env: Environment = process.env, cwd = process.cwd()): Promise<SearchHit[]> {
	const home = path.resolve(cwd, sleepHome(env));
	const query = [...new Set(words(params.query ?? ""))];
	const tag = fold((params.tag ?? "").trim().replace(/^#+/, ""));
	const directories: Array<[SearchHit["tier"], string]> = [];
	if (params.tier !== "t1") directories.push(["t2", await memoryDir(env, cwd)]);
	if (params.tier !== "t2") {
		directories.push(["t1", path.join(home, "candidates")]);
		if (params.includeArchived) directories.push(["archived", path.join(home, "archive", "candidates")]);
	}
	const seen = new Set<string>();
	const corpus: Document[] = [];
	const projectMatches = new Map<string, Promise<boolean>>();
	for (const [tier, dir] of directories) {
		for (const { ref, file, meta, body } of await markdownRecords(dir)) {
			const status = meta.get("status") ?? "";
			if (tier === "t1" && !params.includeArchived && status !== "provisional") continue;
			const id = meta.get("id") || ref;
			if (seen.has(id)) continue;
			seen.add(id);
			const tags = (meta.get("tags") ?? "").split("|").filter(Boolean);
			const foldedTags = new Set(tags.map(fold));
			if (tag && !foldedTags.has(tag)) continue;
			const recordCwd = meta.get("cwd") ?? "";
			if (params.project) {
				const matches = projectMatches.get(recordCwd) ?? relatedProject(recordCwd, params.project, cwd);
				projectMatches.set(recordCwd, matches);
				if (!await matches) continue;
			}
			const doc = words(body);
			corpus.push({ id, ref, tier, status, kind: meta.get("kind") || "fact", source: meta.get("source") ?? "", date: (meta.get("event_at") || meta.get("ts") || "").slice(0, 10), cwd: recordCwd, tags, path: file, body, doc, foldedTags });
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
