import { describe, expect, it } from "vitest";
import {
	applyLedgerRecord,
	createLedger,
	findSnapshotForBranch,
	LEDGER_ENTRY_TYPE,
	ledgerRecordsFromEntries,
	parseLedgerRecord,
} from "../extensions/rewind-ledger.ts";

const S1 = "1".repeat(40);
const S2 = "2".repeat(40);
const S3 = "3".repeat(40);

describe("findSnapshotForBranch", () => {
	const ledger = createLedger();
	applyLedgerRecord(ledger, { v: 1, at: 1, bindings: [["user1", S1], ["asst1", S2]] });

	it("uses the entry's own snapshot", () => {
		expect(findSnapshotForBranch(ledger, [{ id: "root" }, { id: "user1" }])).toEqual({ entryId: "user1", commit: S1 });
	});

	it("falls back to the nearest ancestor with a snapshot", () => {
		const branch = [{ id: "user1" }, { id: "asst1" }, { id: "tool1" }, { id: "tool2" }];
		expect(findSnapshotForBranch(ledger, branch)).toEqual({ entryId: "asst1", commit: S2 });
	});

	it("returns undefined when no entry on the branch has a snapshot", () => {
		expect(findSnapshotForBranch(ledger, [{ id: "x" }, { id: "y" }])).toBeUndefined();
	});
});

describe("applyLedgerRecord", () => {
	it("merges bindings from every record but keeps the newest head and undo", () => {
		const ledger = createLedger();
		// Parent session records, including a restore written just before a fork.
		applyLedgerRecord(ledger, { v: 1, at: 10, bindings: [["a", S1]], head: S1 });
		applyLedgerRecord(ledger, { v: 1, at: 30, bindings: [], head: S2, undo: S3 });
		// The forked session's copy of an older parent record must not roll head back.
		applyLedgerRecord(ledger, { v: 1, at: 10, bindings: [["b", S1]], head: S1 });
		expect(ledger.head).toBe(S2);
		expect(ledger.undo).toBe(S3);
		expect([...ledger.snapshotByEntryId]).toEqual([
			["a", S1],
			["b", S1],
		]);
	});
});

describe("parseLedgerRecord / ledgerRecordsFromEntries", () => {
	it("drops malformed data and invalid shas", () => {
		expect(parseLedgerRecord(null)).toBeUndefined();
		expect(parseLedgerRecord({ v: 2, at: 1, bindings: [] })).toBeUndefined();
		expect(parseLedgerRecord({ v: 1, at: 1, bindings: [["a", "nope"], ["b", S1], "x"], head: "bad", undo: S2 })).toEqual({
			v: 1,
			at: 1,
			bindings: [["b", S1]],
			undo: S2,
		});
	});

	it("reads only pi-rewind custom entries", () => {
		const records = ledgerRecordsFromEntries([
			{ type: "message" },
			{ type: "custom", customType: "other", data: { v: 1, at: 1, bindings: [] } },
			{ type: "custom", customType: LEDGER_ENTRY_TYPE, data: { v: 1, at: 2, bindings: [["e", S1]] } },
		]);
		expect(records).toEqual([{ v: 1, at: 2, bindings: [["e", S1]] }]);
	});
});
