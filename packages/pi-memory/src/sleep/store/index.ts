// The Sleep store under $SLEEP_HOME. Other modules reach the on-disk layout only through
// this interface:
//   T0  buffer/<session>.jsonl            captures, archived to archive/buffer/
//   T1  candidates/<id>.md                provisional records; history in archive/candidates/
//   T2  the memory directory              approved records and their MEMORY.md index
//   .quarantine/, pending/, state.json    bookkeeping
// Writers share one lock primitive, one atomic write and one timestamp format.
export { atomicWrite, compareCodePoints, localTimestamp, newId, parseRecord, type MarkdownRecord, type RecordMeta } from "./files.js";
export { memoryDir, storeLayout, type StoreLayout } from "./layout.js";
export {
	appendBuffer, archiveSnapshot, bufferHistoryFiles, isObject, parseBuffer, pruneBuffer, readBuffer, validSession,
	type BufferArchiveResult, type BufferRecord, type BufferSnapshot,
} from "./buffer.js";
export {
	addCandidate, demote, getCandidate, keep, listArchivedCandidates, listCandidates, promote, recordInjection, refuse, supersede,
	type CandidateInput, type CandidateRecord, type CandidateResult, type DemotionOptions, type PromotionOptions, type ReviewResult,
} from "./candidates.js";
export { listTier, memoryFileNames, type RecordTier, type TierOptions, type TierRecord } from "./tiers.js";
export { archivePending, listQuarantine, readPending, readState, tryDreamLock, writeQuarantine, writeState } from "./state.js";
