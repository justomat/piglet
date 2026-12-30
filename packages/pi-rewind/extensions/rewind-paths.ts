import { createHash } from "node:crypto";
import path from "node:path";

/** Store directory name for a worktree: a short hash of its real path. */
export function storeKeyForWorktree(realWorktree: string): string {
	return createHash("sha256").update(realWorktree).digest("hex").slice(0, 16);
}

/** True when `candidate` is `root` itself or lies below it. Both must be absolute. */
export function isInsideRoot(root: string, candidate: string): boolean {
	const relative = path.relative(root, candidate);
	if (relative === "") return true;
	if (relative === ".." || relative.startsWith(`..${path.sep}`)) return false;
	return !path.isAbsolute(relative);
}

/**
 * Resolve a git path (always `/`-separated and relative to the worktree) to an absolute
 * path inside `root`. Returns undefined for anything that could escape the worktree or
 * touch a `.git` directory.
 */
export function resolveWorktreePath(root: string, gitPath: string): string | undefined {
	if (gitPath === "" || gitPath.includes("\0")) return undefined;
	if (gitPath.startsWith("/") || /^[A-Za-z]:/.test(gitPath)) return undefined;
	const segments = gitPath.split("/");
	for (const segment of segments) {
		if (segment === "" || segment === "." || segment === "..") return undefined;
		if (segment.toLowerCase() === ".git") return undefined;
		if (segment.includes("\\")) return undefined;
	}
	const resolved = path.resolve(root, ...segments);
	if (resolved === path.resolve(root)) return undefined;
	return isInsideRoot(path.resolve(root), resolved) ? resolved : undefined;
}

/**
 * Folders too broad to snapshot on every turn: the user's home folder and filesystem roots.
 * Returns a reason, or undefined when the folder is fine.
 */
export function unsupportedWorktreeReason(realWorktree: string, realHome: string): string | undefined {
	const resolved = path.resolve(realWorktree);
	if (path.parse(resolved).root === resolved) return "the session folder is a filesystem root";
	if (resolved === path.resolve(realHome)) return "the session folder is your home folder";
	return undefined;
}
