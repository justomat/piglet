import { copyFile, readFile, realpath } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {
	getAgentDir,
	type ExtensionAPI,
	type ExtensionCommandContext,
	type ExtensionContext,
	type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { isGitAvailable } from "./rewind-git.ts";
import {
	applyLedgerRecord,
	createLedger,
	findSnapshotForBranch,
	LEDGER_ENTRY_TYPE,
	ledgerRecordsFromEntries,
	type Ledger,
	type LedgerRecord,
} from "./rewind-ledger.ts";
import { storeKeyForWorktree, unsupportedWorktreeReason } from "./rewind-paths.ts";
import { formatRestorePlan, planRestore, type PlannedRestoreChange, type TreeChange } from "./rewind-plan.ts";
import { MAX_SNAPSHOT_FILES, RewindStore, TooManyFilesError, type Snapshot } from "./rewind-store.ts";

export const TREE_RESTORE = "Restore files + go to entry";
export const TREE_KEEP_FILES = "Go to entry, keep files";
export const FORK_FILES_ONLY = "Restore files only (stay in this session)";
export const UNDO_RESTORE = "Restore files";
export const CANCEL = "Cancel";

/** A first snapshot slower than this turns snapshots off for the session. */
const SLOW_FIRST_SNAPSHOT_MS = 10_000;
const MAX_PARENT_SESSIONS = 64;

interface PreparedRestore {
	target: string;
	current: string;
	plan: PlannedRestoreChange[];
}

interface TurnState {
	/** Snapshot of the files before this turn; prompts added during the turn are bound to it. */
	before: string | undefined;
	leafAtStart: string | null;
}

export default function rewindExtension(pi: ExtensionAPI): void {
	let store: RewindStore | undefined;
	let disabledReason: string | undefined;
	let ledger: Ledger = createLedger();
	let unsavedBindings: Array<[string, string]> = [];
	/** head/undo changed by a restore and not yet written to the session. */
	let ledgerDirty = false;
	let turn: TurnState | undefined;
	let lastTurnSnapshot: string | undefined;
	let firstSnapshotDone = false;
	const warned = new Set<string>();

	function warnOnce(ctx: ExtensionContext, key: string, message: string): void {
		if (warned.has(key)) return;
		warned.add(key);
		ctx.ui.notify(message, "warning");
	}

	function disable(ctx: ExtensionContext, reason: string): void {
		store = undefined;
		disabledReason = reason;
		warnOnce(ctx, "disabled", `pi-rewind: file snapshots are off for this session: ${reason}.`);
	}

	function bind(entryId: string, commit: string): void {
		ledger.snapshotByEntryId.set(entryId, commit);
		unsavedBindings.push([entryId, commit]);
	}

	function saveLedger(): void {
		const record: LedgerRecord = { v: 1, at: Date.now(), bindings: unsavedBindings };
		if (ledger.head) record.head = ledger.head;
		if (ledger.undo) record.undo = ledger.undo;
		pi.appendEntry(LEDGER_ENTRY_TYPE, record);
		ledger.at = record.at;
		unsavedBindings = [];
		ledgerDirty = false;
	}

	/** Snapshot at a turn boundary. Never throws: a failed snapshot must not break the turn. */
	async function takeTurnSnapshot(ctx: ExtensionContext): Promise<Snapshot | undefined> {
		const active = store;
		if (!active) return undefined;
		const started = Date.now();
		try {
			const snapshot = await active.snapshot();
			const newLarge = snapshot.skippedLargeFiles.filter((file) => !warned.has(`large:${file}`));
			if (newLarge.length > 0) {
				for (const file of newLarge) warned.add(`large:${file}`);
				ctx.ui.notify(`pi-rewind: not snapshotting files over 20 MB: ${newLarge.join(", ")}`, "warning");
			}
			if (!firstSnapshotDone) {
				firstSnapshotDone = true;
				const seconds = (Date.now() - started) / 1000;
				if (seconds * 1000 > SLOW_FIRST_SNAPSHOT_MS) {
					disable(ctx, `the first snapshot of ${active.worktree} took ${seconds.toFixed(1)}s`);
				}
			}
			ledger.head = snapshot.commit;
			return snapshot;
		} catch (error) {
			if (error instanceof TooManyFilesError) {
				disable(ctx, `${active.worktree} has ${error.fileCount} files (limit ${MAX_SNAPSHOT_FILES})`);
			} else {
				warnOnce(ctx, "snapshot-error", `pi-rewind: snapshot failed: ${errorMessage(error)}`);
			}
			return undefined;
		}
	}

	/** Bind the prompts (user or custom messages) appended since the turn started to the pre-turn snapshot. */
	function bindPromptsOfTurn(ctx: ExtensionContext, state: TurnState): void {
		if (!state.before) return;
		for (const entry of entriesAddedSince(ctx, state.leafAtStart)) {
			if (isPromptEntry(entry)) bind(entry.id, state.before);
		}
	}

	async function openStore(ctx: ExtensionContext, previousSessionFile: string | undefined): Promise<void> {
		if (!(await gitAvailable())) {
			disable(ctx, "git was not found on PATH");
			return;
		}
		const worktree = await realpath(ctx.cwd);
		const unsupported = unsupportedWorktreeReason(worktree, await realpath(homedir()).catch(() => homedir()));
		if (unsupported) {
			disable(ctx, unsupported);
			return;
		}
		const storeDir = path.join(getAgentDir(), "rewind", storeKeyForWorktree(worktree));
		const indexDir = path.join(storeDir, "session-index");
		const indexFile = path.join(indexDir, `${ctx.sessionManager.getSessionId()}.index`);
		if (!existsSync(indexFile) && previousSessionFile) {
			// A forked or resumed session starts from the previous session's index: no full rehash.
			const previousId = await readSessionId(previousSessionFile);
			const previousIndex = previousId && path.join(indexDir, `${previousId}.index`);
			if (previousIndex && existsSync(previousIndex)) await copyFile(previousIndex, indexFile).catch(() => undefined);
		}
		const opened = await RewindStore.open({ storeDir, worktree, indexFile });
		ledger = await loadLedger(ctx);
		if (ledger.head) await opened.rememberSnapshot(ledger.head).catch(() => undefined);
		store = opened;
	}

	/** Find the snapshot for a branch and list what restoring it would change. Undefined = nothing to do. */
	async function prepareRestore(
		active: RewindStore,
		branch: readonly SessionEntry[],
	): Promise<PreparedRestore | undefined> {
		const found = findSnapshotForBranch(ledger, branch);
		if (!found) return undefined;
		return prepareRestoreTo(active, found.commit);
	}

	async function prepareRestoreTo(active: RewindStore, target: string): Promise<PreparedRestore | undefined> {
		const current = await active.snapshot();
		if (current.tree === (await active.treeOf(target))) return undefined;
		const toTarget = await active.diff(current.commit, target);
		let sinceLastSnapshot: TreeChange[] = [];
		if (ledger.head && ledger.head !== current.commit) {
			sinceLastSnapshot = await active.diff(ledger.head, current.commit).catch(() => []);
		}
		const plan = planRestore(toTarget, sinceLastSnapshot);
		return plan.length > 0 ? { target, current: current.commit, plan } : undefined;
	}

	/** Restore and record the undo point. Returns false (after telling the user) when the restore failed. */
	async function applyRestore(ctx: ExtensionContext, active: RewindStore, prepared: PreparedRestore): Promise<boolean> {
		ledger.undo = prepared.current;
		ledgerDirty = true;
		try {
			const result = await active.restore(prepared.target, prepared.current);
			await active.rememberSnapshot(prepared.target);
			const after = await active.snapshot();
			ledger.head = after.commit;
			if (after.commit !== prepared.target) {
				ctx.ui.notify("pi-rewind: restored, but some files still differ from the snapshot.", "warning");
			} else {
				ctx.ui.notify(
					`pi-rewind: restored ${result.written + result.deleted} ${result.written + result.deleted === 1 ? "file" : "files"}. /rewind undo reverts it.`,
					"info",
				);
			}
			return true;
		} catch (error) {
			ctx.ui.notify(
				`pi-rewind: restore failed: ${errorMessage(error)}. Files from before the restore are in the undo snapshot (/rewind undo).`,
				"error",
			);
			return false;
		}
	}

	pi.on("session_start", async (event, ctx) => {
		store = undefined;
		disabledReason = undefined;
		ledger = createLedger();
		unsavedBindings = [];
		ledgerDirty = false;
		turn = undefined;
		lastTurnSnapshot = undefined;
		firstSnapshotDone = false;
		warned.clear();
		try {
			await openStore(ctx, event.previousSessionFile);
		} catch (error) {
			disable(ctx, `could not open the snapshot store: ${errorMessage(error)}`);
		}
	});

	pi.on("turn_start", async (event, ctx) => {
		if (!store) return;
		if (event.turnIndex === 0) {
			lastTurnSnapshot = (await takeTurnSnapshot(ctx))?.commit;
		}
		turn = { before: lastTurnSnapshot, leafAtStart: ctx.sessionManager.getLeafId() };
	});

	pi.on("turn_end", async (event, ctx) => {
		const state = turn;
		turn = undefined;
		if (!store || !state) return;
		bindPromptsOfTurn(ctx, state);
		const snapshot = await takeTurnSnapshot(ctx);
		if (!snapshot) return;
		lastTurnSnapshot = snapshot.commit;
		bind(event.messageEntryId, snapshot.commit);
	});

	pi.on("agent_end", async (_event, ctx) => {
		if (turn) {
			bindPromptsOfTurn(ctx, turn);
			turn = undefined;
		}
		if (unsavedBindings.length > 0 || ledgerDirty) saveLedger();
	});

	pi.on("session_before_tree", async (event, ctx) => {
		const active = store;
		if (!active || !ctx.hasUI) return;
		let prepared: PreparedRestore | undefined;
		try {
			prepared = await prepareRestore(active, ctx.sessionManager.getBranch(event.preparation.targetId));
		} catch (error) {
			warnOnce(ctx, "prepare-error", `pi-rewind: cannot compare files, navigating without restore: ${errorMessage(error)}`);
			return;
		}
		if (!prepared) return;
		const choice = await ctx.ui.select(formatRestorePlan("Restore files to this point?", prepared.plan), [
			TREE_RESTORE,
			TREE_KEEP_FILES,
			CANCEL,
		]);
		if (choice === TREE_KEEP_FILES) return;
		if (choice !== TREE_RESTORE) return { cancel: true };
		if (!(await applyRestore(ctx, active, prepared))) return { cancel: true };
		// The ledger entry is written in session_tree, on the branch the user lands on.
		return;
	});

	pi.on("session_tree", async () => {
		if (ledgerDirty) saveLedger();
	});

	pi.on("session_before_fork", async (event, ctx) => {
		const active = store;
		if (!active || !ctx.hasUI) return;
		let prepared: PreparedRestore | undefined;
		try {
			prepared = await prepareRestore(active, ctx.sessionManager.getBranch(event.entryId));
		} catch (error) {
			warnOnce(ctx, "prepare-error", `pi-rewind: cannot compare files, continuing without restore: ${errorMessage(error)}`);
			return;
		}
		if (!prepared) return;
		const verb = event.position === "at" ? "clone" : "fork";
		const restoreAndFork = `Restore files + ${verb}`;
		const keepFiles = `${verb === "clone" ? "Clone" : "Fork"}, keep files`;
		const choice = await ctx.ui.select(formatRestorePlan("Restore files to this point?", prepared.plan), [
			restoreAndFork,
			keepFiles,
			FORK_FILES_ONLY,
			CANCEL,
		]);
		if (choice === keepFiles) return;
		if (choice !== restoreAndFork && choice !== FORK_FILES_ONLY) return { cancel: true };
		const restored = await applyRestore(ctx, active, prepared);
		// Write now: the forked session reads this session's ledger from disk when it starts.
		saveLedger();
		if (!restored || choice === FORK_FILES_ONLY) return { cancel: true };
		return;
	});

	pi.registerCommand("rewind", {
		description: "File snapshots: /rewind shows status, /rewind undo reverts the last file restore",
		handler: async (args, ctx) => {
			const subcommand = args.trim();
			if (subcommand === "" || subcommand === "status") {
				await showStatus(ctx);
			} else if (subcommand === "undo") {
				await undoLastRestore(ctx);
			} else {
				ctx.ui.notify("Usage: /rewind [status|undo]", "warning");
			}
		},
	});

	async function showStatus(ctx: ExtensionCommandContext): Promise<void> {
		const active = store;
		if (!active) {
			ctx.ui.notify(`pi-rewind: off (${disabledReason ?? "not started"})`, "info");
			return;
		}
		const lines = [`pi-rewind store: ${active.storeDir}`, `Folder: ${active.worktree}`];
		const inSession = new Set(ledger.snapshotByEntryId.values()).size;
		lines.push(`Snapshots: ${inSession} linked to this session, ${await active.snapshotCount()} in the store`);
		if (ledger.head) {
			const at = await active.commitTime(ledger.head).catch(() => undefined);
			lines.push(`Last snapshot: ${ledger.head.slice(0, 10)}${at ? ` at ${at.toLocaleString()}` : ""}`);
		} else {
			lines.push("Last snapshot: none yet");
		}
		lines.push(ledger.undo ? `Undo: available (${ledger.undo.slice(0, 10)})` : "Undo: nothing to undo");
		ctx.ui.notify(lines.join("\n"), "info");
	}

	async function undoLastRestore(ctx: ExtensionCommandContext): Promise<void> {
		const active = store;
		if (!active) {
			ctx.ui.notify(`pi-rewind: off (${disabledReason ?? "not started"})`, "warning");
			return;
		}
		const undo = ledger.undo;
		if (!undo) {
			ctx.ui.notify("pi-rewind: nothing to undo.", "info");
			return;
		}
		if (!ctx.hasUI) {
			ctx.ui.notify("pi-rewind: /rewind undo needs the interactive UI to confirm.", "warning");
			return;
		}
		if (!ctx.isIdle()) {
			ctx.ui.notify("pi-rewind: wait until the agent finishes, then run /rewind undo.", "warning");
			return;
		}
		let prepared: PreparedRestore | undefined;
		try {
			prepared = await prepareRestoreTo(active, undo);
		} catch (error) {
			ctx.ui.notify(`pi-rewind: cannot compare files: ${errorMessage(error)}`, "error");
			return;
		}
		if (!prepared) {
			ctx.ui.notify("pi-rewind: files already match the undo snapshot.", "info");
			return;
		}
		const choice = await ctx.ui.select(formatRestorePlan("Undo the last file restore?", prepared.plan), [
			UNDO_RESTORE,
			CANCEL,
		]);
		if (choice !== UNDO_RESTORE) return;
		await applyRestore(ctx, active, prepared);
		saveLedger();
	}
}

let gitCheck: Promise<boolean> | undefined;
function gitAvailable(): Promise<boolean> {
	gitCheck ??= isGitAvailable();
	return gitCheck;
}

function isPromptEntry(entry: SessionEntry): boolean {
	return (entry.type === "message" && entry.message.role === "user") || entry.type === "custom_message";
}

/** Entries on the current branch after `leafId` (all of them when `leafId` is null). */
function entriesAddedSince(ctx: ExtensionContext, leafId: string | null): SessionEntry[] {
	const branch = ctx.sessionManager.getBranch();
	if (leafId === null) return branch;
	const index = branch.findIndex((entry) => entry.id === leafId);
	return index === -1 ? [] : branch.slice(index + 1);
}

/** Ledger from this session plus the sessions it was forked from (oldest first). */
async function loadLedger(ctx: ExtensionContext): Promise<Ledger> {
	const ledger = createLedger();
	const ancestors: LedgerRecord[][] = [];
	const seen = new Set<string>();
	let parent = ctx.sessionManager.getHeader()?.parentSession;
	while (parent && !seen.has(parent) && seen.size < MAX_PARENT_SESSIONS) {
		seen.add(parent);
		const parsed = await readSessionFile(parent);
		if (!parsed) break;
		ancestors.unshift(ledgerRecordsFromEntries(parsed.entries));
		parent = parsed.parentSession;
	}
	for (const records of ancestors) for (const record of records) applyLedgerRecord(ledger, record);
	for (const record of ledgerRecordsFromEntries(ctx.sessionManager.getEntries())) applyLedgerRecord(ledger, record);
	return ledger;
}

interface ParsedSessionFile {
	id: string | undefined;
	parentSession: string | undefined;
	entries: Array<{ type: string; customType?: string; data?: unknown }>;
}

async function readSessionFile(file: string): Promise<ParsedSessionFile | undefined> {
	let text: string;
	try {
		text = await readFile(file, "utf8");
	} catch {
		return undefined;
	}
	const result: ParsedSessionFile = { id: undefined, parentSession: undefined, entries: [] };
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		let value: unknown;
		try {
			value = JSON.parse(line);
		} catch {
			continue;
		}
		if (!value || typeof value !== "object") continue;
		const entry = value as { type?: unknown; id?: unknown; parentSession?: unknown };
		if (entry.type === "session") {
			if (typeof entry.id === "string") result.id = entry.id;
			if (typeof entry.parentSession === "string") result.parentSession = entry.parentSession;
		} else if (typeof entry.type === "string") {
			result.entries.push(value as ParsedSessionFile["entries"][number]);
		}
	}
	return result;
}

async function readSessionId(file: string): Promise<string | undefined> {
	return (await readSessionFile(file))?.id;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
