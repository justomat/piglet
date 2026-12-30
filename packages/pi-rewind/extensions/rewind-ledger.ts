/** customType of the hidden session entries that hold the snapshot ledger. */
export const LEDGER_ENTRY_TYPE = "pi-rewind";

/** Data of one ledger entry, appended with `pi.appendEntry(LEDGER_ENTRY_TYPE, record)`. */
export interface LedgerRecord {
	v: 1;
	/** Unix ms when the record was written; orders `head`/`undo` across forked sessions. */
	at: number;
	/** [session entry id, snapshot commit sha] pairs. */
	bindings: Array<[string, string]>;
	/** Last snapshot Pi took (or restored to) when the record was written. */
	head?: string;
	/** Snapshot taken right before the latest restore, for `/rewind undo`. */
	undo?: string;
}

export interface Ledger {
	snapshotByEntryId: Map<string, string>;
	head: string | undefined;
	undo: string | undefined;
	/** `at` of the newest record applied so far. */
	at: number;
}

export function createLedger(): Ledger {
	return { snapshotByEntryId: new Map(), head: undefined, undo: undefined, at: 0 };
}

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

export function parseLedgerRecord(data: unknown): LedgerRecord | undefined {
	if (!data || typeof data !== "object") return undefined;
	const value = data as Record<string, unknown>;
	if (value.v !== 1 || typeof value.at !== "number" || !Array.isArray(value.bindings)) return undefined;
	const bindings: Array<[string, string]> = [];
	for (const pair of value.bindings) {
		if (Array.isArray(pair) && typeof pair[0] === "string" && typeof pair[1] === "string" && SHA.test(pair[1])) {
			bindings.push([pair[0], pair[1]]);
		}
	}
	const record: LedgerRecord = { v: 1, at: value.at, bindings };
	if (typeof value.head === "string" && SHA.test(value.head)) record.head = value.head;
	if (typeof value.undo === "string" && SHA.test(value.undo)) record.undo = value.undo;
	return record;
}

/**
 * Merge a record into the ledger. Bindings always merge (entry ids are unique across a
 * fork lineage); `head` and `undo` only move forward in time, because a forked session
 * starts with copies of older parent records.
 */
export function applyLedgerRecord(ledger: Ledger, record: LedgerRecord): void {
	for (const [entryId, commit] of record.bindings) ledger.snapshotByEntryId.set(entryId, commit);
	if (record.at < ledger.at) return;
	ledger.at = record.at;
	if (record.head) ledger.head = record.head;
	if (record.undo) ledger.undo = record.undo;
}

interface EntryLike {
	type: string;
	customType?: string;
	data?: unknown;
}

/** Ledger records found in session entries (in file order). */
export function ledgerRecordsFromEntries(entries: readonly EntryLike[]): LedgerRecord[] {
	const records: LedgerRecord[] = [];
	for (const entry of entries) {
		if (entry.type !== "custom" || entry.customType !== LEDGER_ENTRY_TYPE) continue;
		const record = parseLedgerRecord(entry.data);
		if (record) records.push(record);
	}
	return records;
}

/**
 * Snapshot for a session entry: the entry's own binding, else the nearest ancestor's.
 * `branch` runs from the root to the entry (as returned by `sessionManager.getBranch(id)`).
 */
export function findSnapshotForBranch(
	ledger: Ledger,
	branch: readonly { id: string }[],
): { entryId: string; commit: string } | undefined {
	for (let i = branch.length - 1; i >= 0; i--) {
		const id = branch[i]?.id;
		if (id === undefined) continue;
		const commit = ledger.snapshotByEntryId.get(id);
		if (commit) return { entryId: id, commit };
	}
	return undefined;
}
