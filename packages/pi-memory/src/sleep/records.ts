import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

export type Environment = Readonly<Record<string, string | undefined>>;

export function sleepHome(env: Environment = process.env): string {
	return env.SLEEP_HOME || path.join(homedir(), ".sleep");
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
