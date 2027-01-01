// Read-only views of the markdown tiers for search, context rendering and reports.
import type { Environment } from "../records.js";
import { listNames, readMarkdownDir, type MarkdownRecord } from "./files.js";
import { memoryDir, storeLayout } from "./layout.js";

/** t2 = approved memory, t1 = active candidates, archived = candidate history. */
export type RecordTier = "t2" | "t1" | "archived";
/** A record as readers see it: `id` falls back to the file name. */
export type TierRecord = MarkdownRecord & { id: string; tier: RecordTier };
export type TierOptions = { status?: string; memoryDir?: string };

/**
 * Records in one tier that have a body and are not retracted, in file-name order. Unlike
 * the review verbs' listing, a record needs no id here, as in Sleep's Python readers.
 */
export async function listTier(tier: RecordTier, env: Environment = process.env, cwd = process.cwd(), options: TierOptions = {}): Promise<TierRecord[]> {
	const store = storeLayout(env, cwd);
	const dir = tier === "t2" ? options.memoryDir ?? await memoryDir(env, cwd) : tier === "t1" ? store.candidates : store.archiveCandidates;
	return (await readMarkdownDir(dir)).flatMap(record => {
		const status = record.meta.get("status");
		if (!record.body || status === "retracted" || (options.status !== undefined && status !== options.status)) return [];
		return [{ ...record, id: record.meta.get("id") || record.ref, tier }];
	});
}

/** Names of every `.md` file in the T2 directory, including the MEMORY.md index, in name order. */
export async function memoryFileNames(dir: string): Promise<string[]> {
	return (await listNames(dir)).filter(name => name.endsWith(".md"));
}
