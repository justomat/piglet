import { clip, descending, type Environment } from "./records.js";
import { listTier, memoryDir } from "./store/index.js";

/** Approved memory rendered for a system prompt, with the directory it was read from. */
export interface T2Block {
	dir: string;
	total: number;
	shown: number;
	text: string;
}

const priority = new Map([["preference", 0], ["procedure", 1], ["warning", 2]]);

export async function renderT2(env: Environment = process.env, cwd = process.cwd()): Promise<T2Block> {
	const dir = await memoryDir(env, cwd);
	const budget = Number(env.PI_MEMORY_T2_MAX_CHARS || 16000);
	if (!Number.isInteger(budget)) throw new Error("PI_MEMORY_T2_MAX_CHARS must be an integer");
	const rows = (await listTier("t2", env, cwd, { memoryDir: dir })).map(({ ref, meta, body }) => {
		const when = (meta.get("event_at") || meta.get("ts") || "").slice(0, 10);
		const order = meta.get("promoted_at") || meta.get("ts") || "";
		const line = `- [${ref}] ${when ? when + " " : ""}${clip(body.replace(/\s+/g, " ").trim(), 400)}`;
		return { ref, when, order, line, priority: priority.get(meta.get("kind") ?? "") ?? 3 };
	});
	rows.sort((a, b) => descending(a.when, b.when) || descending(a.order, b.order) || descending(a.ref, b.ref));
	let used = 0;
	const chosen = new Set<string>();
	for (const row of [...rows].sort((a, b) => a.priority - b.priority)) {
		const size = Array.from(row.line).length + 1;
		if (used + size > budget) continue;
		chosen.add(row.ref);
		used += size;
	}
	const lines = rows.filter(row => chosen.has(row.ref)).map(row => row.line);
	const total = rows.length;
	const shown = lines.length;
	if (!shown) return { dir, total, shown, text: "" };
	const parts = [`Approved long-term memory (T2). Each line is a record a person approved. Newer lines win when two conflict. The full record is the file named in brackets, under ${dir}.`, "", ...lines];
	if (shown < total) parts.push("", `${total - shown} other records are not shown. Use memory_search to find them.`);
	return { dir, total, shown, text: parts.join("\n") };
}
