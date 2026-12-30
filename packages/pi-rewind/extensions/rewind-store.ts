import { closeSync, existsSync, openSync, readSync, realpathSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import path from "node:path";
import { runGit, runGitRaw, splitNul } from "./rewind-git.ts";
import { isInsideRoot, resolveWorktreePath } from "./rewind-paths.ts";
import { isGitlinkChange, parseRawTreeDiff, type TreeChange } from "./rewind-plan.ts";

/** Written to `<store>/info/exclude` when the store is created. Project .gitignore files apply too. */
export const DEFAULT_EXCLUDES = ["node_modules/", ".venv/", "__pycache__/", ".DS_Store"];
export const MAX_SNAPSHOT_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_SNAPSHOT_FILES = 50_000;
/** One ref keeps every snapshot reachable: each snapshot commit's parent is the previous ref value. */
export const KEEP_REF = "refs/pi-rewind/keep";

const EXCLUDE_MARKER = "# pi-rewind defaults";

/** Config that makes snapshots byte-exact and independent of the user's git settings. */
const GIT_CONFIG_ARGS = [
	"-c",
	"core.autocrlf=false",
	"-c",
	"core.safecrlf=false",
	"-c",
	"core.fsmonitor=false",
	"-c",
	"core.quotepath=false",
	"-c",
	"gc.auto=0",
	"-c",
	"maintenance.auto=false",
];

export interface Snapshot {
	commit: string;
	tree: string;
	/** Files left out because they are larger than the size cap. */
	skippedLargeFiles: string[];
}

export interface RestoreResult {
	written: number;
	deleted: number;
}

export class TooManyFilesError extends Error {
	readonly fileCount: number;

	constructor(fileCount: number, limit: number) {
		super(`${fileCount} files to snapshot (limit ${limit})`);
		this.name = "TooManyFilesError";
		this.fileCount = fileCount;
	}
}

export interface RewindStoreOptions {
	/** Bare git repository that holds the snapshots, outside the worktree. */
	storeDir: string;
	/** Folder to snapshot (the session cwd). */
	worktree: string;
	/** Index reused between snapshots of one session so unchanged files are not rehashed. */
	indexFile: string;
	maxFileBytes?: number;
	maxFiles?: number;
}

/**
 * Snapshots of one folder in a shadow bare repository. Git runs with GIT_DIR=<store>,
 * GIT_WORK_TREE=<folder> and a private GIT_INDEX_FILE, so a project's own .git and index
 * are never read or written.
 */
export class RewindStore {
	readonly storeDir: string;
	readonly worktree: string;
	readonly indexFile: string;
	private readonly maxFileBytes: number;
	private readonly maxFiles: number;
	private readonly treeByCommit = new Map<string, string>();
	private lastSnapshot: { commit: string; tree: string } | undefined;
	private queue: Promise<unknown> = Promise.resolve();

	private constructor(options: RewindStoreOptions) {
		this.storeDir = options.storeDir;
		this.worktree = realpathSync(options.worktree);
		this.indexFile = options.indexFile;
		this.maxFileBytes = options.maxFileBytes ?? MAX_SNAPSHOT_FILE_BYTES;
		this.maxFiles = options.maxFiles ?? MAX_SNAPSHOT_FILES;
	}

	/** Create the store on first use, then open it. */
	static async open(options: RewindStoreOptions): Promise<RewindStore> {
		const store = new RewindStore(options);
		await store.init();
		return store;
	}

	private async init(): Promise<void> {
		if (!existsSync(path.join(this.storeDir, "HEAD"))) {
			await mkdir(this.storeDir, { recursive: true });
			await runGit(["init", "--bare", "-q", this.storeDir], { cwd: this.worktree, env: isolatedGitEnv() });
		}
		const excludeFile = path.join(this.storeDir, "info", "exclude");
		const current = existsSync(excludeFile) ? await readFile(excludeFile, "utf8") : "";
		if (!current.includes(EXCLUDE_MARKER)) {
			await mkdir(path.dirname(excludeFile), { recursive: true });
			const prefix = current && !current.endsWith("\n") ? `${current}\n` : current;
			await writeFile(excludeFile, `${prefix}${EXCLUDE_MARKER} (edit freely)\n${DEFAULT_EXCLUDES.join("\n")}\n`);
		}
		await writeFile(path.join(this.storeDir, "description"), `pi-rewind snapshots of ${this.worktree}\n`);
		await mkdir(path.dirname(this.indexFile), { recursive: true });
	}

	private env(indexFile = this.indexFile): NodeJS.ProcessEnv {
		return {
			...isolatedGitEnv(),
			GIT_DIR: this.storeDir,
			GIT_WORK_TREE: this.worktree,
			GIT_INDEX_FILE: indexFile,
		};
	}

	private git(args: readonly string[], options: { input?: string; indexFile?: string } = {}): Promise<string> {
		return runGit([...GIT_CONFIG_ARGS, ...args], {
			cwd: this.worktree,
			env: this.env(options.indexFile),
			input: options.input,
		});
	}

	/** Serialize store operations: snapshots and restores share the session index. */
	private exclusive<T>(work: () => Promise<T>): Promise<T> {
		const run = this.queue.then(work, work);
		this.queue = run.catch(() => undefined);
		return run;
	}

	/** Use `commit` as the last snapshot, so an unchanged worktree reuses it instead of adding a commit. */
	async rememberSnapshot(commit: string): Promise<void> {
		const tree = await this.treeOf(commit);
		this.lastSnapshot = { commit, tree };
	}

	/** Snapshot the worktree. Dedupes by tree: an unchanged worktree returns the previous commit. */
	snapshot(): Promise<Snapshot> {
		return this.exclusive(() => this.snapshotNow());
	}

	private async snapshotNow(): Promise<Snapshot> {
		// Changed and untracked candidates; `-t` tags untracked paths with "?".
		const listing = splitNul(
			await this.git(["ls-files", "-z", "-t", "--others", "--modified", "--exclude-standard"]),
		);
		const untracked: string[] = [];
		const changed: string[] = [];
		for (const line of listing) {
			const file = line.slice(2);
			if (line.startsWith("? ")) untracked.push(file);
			else changed.push(file);
		}
		const fileCount = readIndexEntryCount(this.indexFile) + untracked.length;
		if (fileCount > this.maxFiles) throw new TooManyFilesError(fileCount, this.maxFiles);

		// `nested/` = a folder with its own .git. Git cannot snapshot its files, so leave it out.
		const nestedRepos = untracked.filter((file) => file.endsWith("/"));
		const skippedLargeFiles: string[] = [];
		for (const file of [...untracked, ...changed]) {
			if (file.endsWith("/")) continue;
			const stats = await lstat(path.join(this.worktree, file)).catch(() => undefined);
			if (stats?.isFile() && stats.size > this.maxFileBytes) skippedLargeFiles.push(file);
		}
		if (skippedLargeFiles.length > 0) {
			// Drop stale index entries so a large file is out of every snapshot, not frozen at an old version.
			await this.git(["update-index", "--force-remove", "-z", "--stdin"], {
				input: skippedLargeFiles.join("\0"),
			});
		}
		const pathspecs = [".", ...[...nestedRepos, ...skippedLargeFiles].map((file) => `:(exclude,literal)${file}`)];
		await this.git(["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"], {
			input: `${pathspecs.join("\0")}\0`,
		});
		const tree = (await this.git(["write-tree"])).trim();
		if (this.lastSnapshot?.tree === tree) {
			return { commit: this.lastSnapshot.commit, tree, skippedLargeFiles };
		}
		const commit = await this.commitAndKeep(tree);
		this.treeByCommit.set(commit, tree);
		this.lastSnapshot = { commit, tree };
		return { commit, tree, skippedLargeFiles };
	}

	/** Commit `tree` on top of the keepalive ref; compare-and-swap so concurrent sessions never lose a snapshot. */
	private async commitAndKeep(tree: string): Promise<string> {
		for (let attempt = 0; attempt < 5; attempt++) {
			const parent = await this.resolveRef(KEEP_REF);
			const parentArgs = parent ? ["-p", parent] : [];
			const commit = (
				await this.git(["commit-tree", tree, ...parentArgs, "-m", `pi-rewind snapshot of ${this.worktree}`])
			).trim();
			const update = await runGitRaw([...GIT_CONFIG_ARGS, "update-ref", KEEP_REF, commit, parent ?? ""], {
				cwd: this.worktree,
				env: this.env(),
			});
			if (update.code === 0) return commit;
		}
		throw new Error(`could not update ${KEEP_REF}`);
	}

	private async resolveRef(ref: string): Promise<string | undefined> {
		const result = await runGitRaw([...GIT_CONFIG_ARGS, "rev-parse", "-q", "--verify", `${ref}^{commit}`], {
			cwd: this.worktree,
			env: this.env(),
		});
		return result.code === 0 ? result.stdout.trim() : undefined;
	}

	async treeOf(commit: string): Promise<string> {
		const known = this.treeByCommit.get(commit);
		if (known) return known;
		const tree = (await this.git(["rev-parse", "--verify", `${commit}^{tree}`])).trim();
		this.treeByCommit.set(commit, tree);
		return tree;
	}

	/** Paths that differ from snapshot `from` to snapshot `to`. */
	async diff(from: string, to: string): Promise<TreeChange[]> {
		const output = await this.git(["diff-tree", "-r", "-z", "--raw", "--no-renames", from, to]);
		return parseRawTreeDiff(splitNul(output));
	}

	/**
	 * Make the worktree match snapshot `target`. `current` must be a snapshot of the worktree
	 * taken right before (it is also the undo point). Only paths that differ are touched;
	 * ignored, excluded and oversized files are left alone. Every path is checked to stay
	 * inside the worktree before anything is changed.
	 */
	restore(target: string, current: string): Promise<RestoreResult> {
		return this.exclusive(() => this.restoreNow(target, current));
	}

	private async restoreNow(target: string, current: string): Promise<RestoreResult> {
		const changes = (await this.diff(current, target)).filter((change) => !isGitlinkChange(change));
		const planned = changes.map((change) => {
			const absolute = resolveWorktreePath(this.worktree, change.path);
			if (!absolute || !this.parentStaysInside(absolute)) {
				throw new Error(`refusing to restore a path outside ${this.worktree}: ${change.path}`);
			}
			return { change, absolute };
		});

		let deleted = 0;
		for (const { change, absolute } of planned) {
			if (change.status !== "D") continue;
			await rm(absolute, { force: true });
			deleted++;
			await this.removeEmptyParents(absolute);
		}

		const toWrite = planned.filter(({ change }) => change.status !== "D").map(({ change }) => change.path);
		if (toWrite.length > 0) {
			const scratch = await mkdtemp(path.join(tmpdir(), "pi-rewind-"));
			const scratchIndex = path.join(scratch, "index");
			try {
				await this.git(["read-tree", target], { indexFile: scratchIndex });
				await this.git(["checkout-index", "-f", "-z", "--stdin"], {
					indexFile: scratchIndex,
					input: `${toWrite.join("\0")}\0`,
				});
			} finally {
				await rm(scratch, { recursive: true, force: true });
			}
		}
		return { written: toWrite.length, deleted };
	}

	/** The nearest existing parent folder, with symlinks resolved, must still be inside the worktree. */
	private parentStaysInside(absolute: string): boolean {
		let dir = path.dirname(absolute);
		while (!existsSync(dir)) {
			const up = path.dirname(dir);
			if (up === dir) return false;
			dir = up;
		}
		return isInsideRoot(this.worktree, realpathSync(dir));
	}

	private async removeEmptyParents(absolute: string): Promise<void> {
		let dir = path.dirname(absolute);
		while (dir !== this.worktree && isInsideRoot(this.worktree, dir)) {
			const entries = await readdir(dir).catch(() => undefined);
			if (!entries || entries.length > 0) return;
			await rmdir(dir).catch(() => undefined);
			dir = path.dirname(dir);
		}
	}

	/** Number of snapshot commits kept in the store (all sessions in this folder). */
	async snapshotCount(): Promise<number> {
		if (!(await this.resolveRef(KEEP_REF))) return 0;
		return Number.parseInt((await this.git(["rev-list", "--count", KEEP_REF])).trim(), 10);
	}

	async commitTime(commit: string): Promise<Date> {
		const seconds = Number.parseInt((await this.git(["show", "-s", "--format=%ct", commit])).trim(), 10);
		return new Date(seconds * 1000);
	}
}

/** process.env without inherited GIT_* variables and without user/system git config. */
function isolatedGitEnv(): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (!key.startsWith("GIT_")) env[key] = value;
	}
	return {
		...env,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: devNull,
		GIT_TERMINAL_PROMPT: "0",
		GIT_AUTHOR_NAME: "pi-rewind",
		GIT_AUTHOR_EMAIL: "pi-rewind@localhost",
		GIT_COMMITTER_NAME: "pi-rewind",
		GIT_COMMITTER_EMAIL: "pi-rewind@localhost",
	};
}

/** Entry count from a git index header ("DIRC", version, count); 0 when there is no index yet. */
function readIndexEntryCount(indexFile: string): number {
	let fd: number | undefined;
	try {
		fd = openSync(indexFile, "r");
		const header = Buffer.alloc(12);
		if (readSync(fd, header, 0, 12, 0) < 12 || header.toString("latin1", 0, 4) !== "DIRC") return 0;
		return header.readUInt32BE(8);
	} catch {
		return 0;
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}
