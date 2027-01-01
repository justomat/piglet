import { readFile, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

export type Environment = Readonly<Record<string, string | undefined>>;

export function sleepHome(env: Environment = process.env): string {
	return env.SLEEP_HOME || path.join(homedir(), ".sleep");
}

async function names(dir: string): Promise<string[]> {
	try {
		return await readdir(dir);
	} catch (error) {
		if (error instanceof Error && "code" in error && ["ENOENT", "ENOTDIR"].some(code => code === error.code)) return [];
		throw error;
	}
}

export async function memoryDir(env: Environment, cwd: string): Promise<string> {
	const override = env.SLEEP_MEMORY_DIR?.trim();
	if (override) return override === "~" || override.startsWith("~/") ? path.join(homedir(), override.slice(2)) : path.resolve(cwd, override);
	const home = path.resolve(cwd, sleepHome(env), "memory");
	if ((await names(home)).some(name => name.endsWith(".md"))) return home;
	const key = path.resolve(cwd).replace(/[^A-Za-z0-9._-]/g, "-").replace(/^-+|-+$/g, "");
	const legacy = path.join(env.CLAUDE_CONFIG_DIR || path.join(homedir(), ".claude-work"), "projects", key, "memory");
	return (await names(legacy)).some(name => name.endsWith(".md") && name !== "MEMORY.md") ? legacy : home;
}

export function parseRecord(text: string): { meta: ReadonlyMap<string, string>; body: string } {
	text = text.replace(/\r\n?/g, "\n");
	const meta = new Map<string, string>();
	const end = text.startsWith("---\n") ? text.indexOf("\n---", 4) : -1;
	if (end < 0) return { meta, body: text.trim() };
	for (const line of text.slice(4, end).split("\n")) {
		const colon = line.indexOf(":");
		if (colon >= 0) meta.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
	}
	return { meta, body: text.slice(end + 4).trim() };
}

export async function markdownRecords(dir: string) {
	const records = [];
	for (const name of await names(dir)) {
		if (!name.endsWith(".md") || name === "MEMORY.md") continue;
		const file = path.join(dir, name);
		try {
			const { meta, body } = parseRecord(new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(await readFile(file)));
			if (body && meta.get("status") !== "retracted") records.push({ ref: name.slice(0, -3), file, meta, body });
		} catch {
			// Ignore unreadable entries and non-UTF-8 files, as the Python reader does.
		}
	}
	return records;
}

async function canonical(p: string): Promise<string> {
	try {
		return await realpath(p);
	} catch {
		const parent = path.dirname(p);
		return parent === p ? p : path.join(await canonical(parent), path.basename(p));
	}
}

function contains(from: string, to: string): boolean {
	const relative = path.relative(from, to);
	return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export async function projectContains(root: string, child: string, cwd: string): Promise<boolean> {
	if (!root) return true;
	if (!child) return false;
	const [parent, target] = await Promise.all([canonical(path.resolve(cwd, root)), canonical(path.resolve(cwd, child))]);
	return contains(parent, target);
}

export async function relatedProject(a: string, b: string, cwd: string): Promise<boolean> {
	if (!b) return true;
	if (!a) return false;
	const [left, right] = await Promise.all([canonical(path.resolve(cwd, a)), canonical(path.resolve(cwd, b))]);
	return contains(left, right) || contains(right, left);
}

export function clip(text: string, limit: number): string {
	const chars = Array.from(text);
	return chars.length > limit ? chars.slice(0, Math.max(0, limit - 1)).join("").trimEnd() + "…" : text;
}

export const descending = (a: string, b: string): number => a < b ? 1 : a > b ? -1 : 0;
