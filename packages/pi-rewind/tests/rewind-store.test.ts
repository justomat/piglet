import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { KEEP_REF, RewindStore, TooManyFilesError } from "../extensions/rewind-store.ts";

const cleanups: string[] = [];
afterEach(() => {
	for (const dir of cleanups.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
	const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
	cleanups.push(dir);
	return dir;
}

function write(root: string, file: string, content: string): void {
	mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
	writeFileSync(path.join(root, file), content);
}

function read(root: string, file: string): string {
	return readFileSync(path.join(root, file), "utf8");
}

async function openStore(worktree: string, options: { maxFileBytes?: number; maxFiles?: number } = {}) {
	const storeDir = path.join(tempDir("pi-rewind-store-"), "store");
	return RewindStore.open({
		storeDir,
		worktree,
		indexFile: path.join(storeDir, "session-index", "test.index"),
		...options,
	});
}

function projectGit(cwd: string, ...args: string[]): string {
	return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
}

function hashFile(file: string): string {
	return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/** Snapshot, change files, snapshot, restore the first snapshot: content must match exactly. */
async function exerciseRestore(worktree: string) {
	write(worktree, "keep.txt", "unchanged\n");
	write(worktree, "edit.txt", "original\n");
	write(worktree, "gone/deep/file.txt", "will be deleted\n");
	write(worktree, "script.sh", "#!/bin/sh\necho hi\n");
	chmodSync(path.join(worktree, "script.sh"), 0o755);
	const store = await openStore(worktree);
	const before = await store.snapshot();

	write(worktree, "edit.txt", "changed by the agent\n");
	rmSync(path.join(worktree, "gone"), { recursive: true });
	write(worktree, "new/dir/created.txt", "created later\n");
	chmodSync(path.join(worktree, "script.sh"), 0o644);
	const after = await store.snapshot();
	expect(after.commit).not.toBe(before.commit);

	const changes = await store.diff(after.commit, before.commit);
	expect(changes.map((c) => [c.path, c.status])).toEqual([
		["edit.txt", "M"],
		["gone/deep/file.txt", "A"],
		["new/dir/created.txt", "D"],
		["script.sh", "M"],
	]);

	const result = await store.restore(before.commit, after.commit);
	expect(result).toEqual({ written: 3, deleted: 1 });
	expect(read(worktree, "keep.txt")).toBe("unchanged\n");
	expect(read(worktree, "edit.txt")).toBe("original\n");
	expect(read(worktree, "gone/deep/file.txt")).toBe("will be deleted\n");
	expect(existsSync(path.join(worktree, "new"))).toBe(false);
	if (process.platform !== "win32") expect(statSync(path.join(worktree, "script.sh")).mode & 0o111).not.toBe(0);
	expect((await store.snapshot()).tree).toBe(before.tree);

	// Restoring the "after" snapshot (what /rewind undo does) brings the later state back.
	await store.restore(after.commit, before.commit);
	expect(read(worktree, "edit.txt")).toBe("changed by the agent\n");
	expect(read(worktree, "new/dir/created.txt")).toBe("created later\n");
	expect(existsSync(path.join(worktree, "gone"))).toBe(false);
	return store;
}

describe("RewindStore in a folder that is not a git repository", () => {
	it("snapshots and restores exact content without creating a .git folder", async () => {
		const worktree = tempDir("pi-rewind-plain-");
		const store = await exerciseRestore(worktree);
		expect(existsSync(path.join(worktree, ".git"))).toBe(false);
		expect(await store.snapshotCount()).toBeGreaterThanOrEqual(2);
	});

	it("dedupes unchanged snapshots and keeps every snapshot reachable from one ref", async () => {
		const worktree = tempDir("pi-rewind-dedupe-");
		write(worktree, "a.txt", "1");
		const store = await openStore(worktree);
		const first = await store.snapshot();
		expect((await store.snapshot()).commit).toBe(first.commit);
		write(worktree, "a.txt", "2");
		const second = await store.snapshot();
		expect(second.commit).not.toBe(first.commit);
		const reachable = execFileSync("git", ["--git-dir", store.storeDir, "rev-list", KEEP_REF], { encoding: "utf8" });
		expect(reachable.trim().split("\n").sort()).toEqual([first.commit, second.commit].sort());
	});

	it("leaves default excludes, .gitignore'd files, large files and nested repos alone", async () => {
		const worktree = tempDir("pi-rewind-excludes-");
		write(worktree, ".gitignore", "*.log\n");
		write(worktree, "src/a.ts", "a");
		const store = await openStore(worktree, { maxFileBytes: 100 });
		const before = await store.snapshot();

		write(worktree, "node_modules/pkg/index.js", "dep");
		write(worktree, "debug.log", "log");
		write(worktree, "big.bin", "x".repeat(200));
		mkdirSync(path.join(worktree, "nested"));
		projectGit(path.join(worktree, "nested"), "init", "-q");
		write(worktree, "nested/inner.txt", "inner");
		const after = await store.snapshot();
		expect(after.skippedLargeFiles).toEqual(["big.bin"]);
		expect(after.tree).toBe(before.tree);

		write(worktree, "src/a.ts", "changed");
		const changed = await store.snapshot();
		await store.restore(before.commit, changed.commit);
		expect(read(worktree, "src/a.ts")).toBe("a");
		for (const file of ["node_modules/pkg/index.js", "debug.log", "big.bin", "nested/inner.txt"]) {
			expect(existsSync(path.join(worktree, file)), file).toBe(true);
		}
	});

	it("drops a file from snapshots once it grows over the size cap", async () => {
		const worktree = tempDir("pi-rewind-grow-");
		write(worktree, "data.bin", "small");
		const store = await openStore(worktree, { maxFileBytes: 100 });
		const small = await store.snapshot();
		write(worktree, "data.bin", "x".repeat(200));
		const large = await store.snapshot();
		expect(large.skippedLargeFiles).toEqual(["data.bin"]);
		expect((await store.diff(small.commit, large.commit)).map((c) => [c.path, c.status])).toEqual([["data.bin", "D"]]);
	});

	it("restores symlinks as symlinks", async () => {
		if (process.platform === "win32") return;
		const worktree = tempDir("pi-rewind-link-");
		write(worktree, "target.txt", "t");
		symlinkSync("target.txt", path.join(worktree, "link"));
		const store = await openStore(worktree);
		const before = await store.snapshot();
		rmSync(path.join(worktree, "link"));
		write(worktree, "link", "now a file");
		const after = await store.snapshot();
		await store.restore(before.commit, after.commit);
		expect(readlinkSync(path.join(worktree, "link"))).toBe("target.txt");
	});

	it("throws TooManyFilesError above the file limit", async () => {
		const worktree = tempDir("pi-rewind-many-");
		for (let i = 0; i < 5; i++) write(worktree, `f${i}.txt`, String(i));
		const store = await openStore(worktree, { maxFiles: 3 });
		await expect(store.snapshot()).rejects.toBeInstanceOf(TooManyFilesError);
	});
});

describe("RewindStore in a git repository", () => {
	it("restores files and never touches the project's .git or index", async () => {
		const worktree = tempDir("pi-rewind-git-");
		projectGit(worktree, "init", "-q");
		write(worktree, "tracked.txt", "committed\n");
		projectGit(worktree, "add", "tracked.txt");
		projectGit(worktree, "commit", "-q", "-m", "init");
		write(worktree, "staged.txt", "staged\n");
		projectGit(worktree, "add", "staged.txt");
		const indexHash = hashFile(path.join(worktree, ".git", "index"));
		const refsBefore = projectGit(worktree, "for-each-ref");
		const headBefore = projectGit(worktree, "rev-parse", "HEAD");

		await exerciseRestore(worktree);

		expect(hashFile(path.join(worktree, ".git", "index"))).toBe(indexHash);
		expect(projectGit(worktree, "for-each-ref")).toBe(refsBefore);
		expect(projectGit(worktree, "rev-parse", "HEAD")).toBe(headBefore);
		expect(projectGit(worktree, "diff", "--cached", "--name-only").trim()).toBe("staged.txt");
		expect(read(worktree, "tracked.txt")).toBe("committed\n");
	});

	it("snapshots only the session folder when it is a subfolder of a repository", async () => {
		const repo = tempDir("pi-rewind-sub-");
		projectGit(repo, "init", "-q");
		write(repo, "outside.txt", "outside");
		write(repo, "pkg/inside.txt", "inside");
		const store = await openStore(path.join(repo, "pkg"));
		const snapshot = await store.snapshot();
		const files = execFileSync("git", ["--git-dir", store.storeDir, "ls-tree", "-r", "--name-only", snapshot.tree], {
			encoding: "utf8",
		});
		expect(files.trim().split("\n")).toEqual(["inside.txt"]);
	});
});
