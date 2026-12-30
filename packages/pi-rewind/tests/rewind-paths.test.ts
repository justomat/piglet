import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	isInsideRoot,
	resolveWorktreePath,
	storeKeyForWorktree,
	unsupportedWorktreeReason,
} from "../extensions/rewind-paths.ts";

const root = path.resolve("/work/project");

describe("resolveWorktreePath", () => {
	it("resolves normal git paths inside the worktree", () => {
		expect(resolveWorktreePath(root, "src/a.ts")).toBe(path.join(root, "src", "a.ts"));
		expect(resolveWorktreePath(root, "a file.txt")).toBe(path.join(root, "a file.txt"));
		expect(resolveWorktreePath(root, "..hidden")).toBe(path.join(root, "..hidden"));
	});

	it("rejects paths that escape the worktree or touch .git", () => {
		for (const bad of [
			"",
			"../outside.txt",
			"src/../../outside",
			"/etc/passwd",
			"C:/Windows/system.ini",
			".git/config",
			"sub/.GIT/hooks/pre-commit",
			"a//b",
			"./a",
			"a\\..\\..\\b",
			"nul\0byte",
		]) {
			expect(resolveWorktreePath(root, bad), bad).toBeUndefined();
		}
	});
});

describe("isInsideRoot", () => {
	it("accepts the root and its descendants only", () => {
		expect(isInsideRoot(root, root)).toBe(true);
		expect(isInsideRoot(root, path.join(root, "a", "b"))).toBe(true);
		expect(isInsideRoot(root, path.join(root, "..hidden"))).toBe(true);
		expect(isInsideRoot(root, path.resolve("/work/project-other"))).toBe(false);
		expect(isInsideRoot(root, path.resolve("/work"))).toBe(false);
	});
});

describe("unsupportedWorktreeReason", () => {
	it("refuses the home folder and filesystem roots", () => {
		const home = path.resolve("/Users/me");
		expect(unsupportedWorktreeReason(home, home)).toMatch(/home/);
		expect(unsupportedWorktreeReason(path.parse(home).root, home)).toMatch(/root/);
		expect(unsupportedWorktreeReason(path.join(home, "src", "app"), home)).toBeUndefined();
	});
});

describe("storeKeyForWorktree", () => {
	it("is a stable short hash", () => {
		expect(storeKeyForWorktree("/a")).toMatch(/^[0-9a-f]{16}$/);
		expect(storeKeyForWorktree("/a")).toBe(storeKeyForWorktree("/a"));
		expect(storeKeyForWorktree("/a")).not.toBe(storeKeyForWorktree("/b"));
	});
});
