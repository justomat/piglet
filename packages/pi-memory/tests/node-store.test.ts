import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	addCandidate, appendBuffer, archivePending, atomicWrite, bufferHistoryFiles, getCandidate, listArchivedCandidates, listCandidates,
	listQuarantine, listTier, localTimestamp, memoryFileNames, promote, pruneBuffer, readBuffer, readPending, readState,
	storeLayout, tryDreamLock, writeQuarantine, writeState,
} from "../src/sleep/store/index.js";

let home: string, memory: string, env: { SLEEP_HOME: string; SLEEP_MEMORY_DIR: string };

beforeEach(async () => {
	home = await mkdtemp(path.join(tmpdir(), "piglet-node-store-"));
	memory = path.join(home, "memory");
	env = { SLEEP_HOME: home, SLEEP_MEMORY_DIR: memory };
});

afterEach(async () => {
	await rm(home, { recursive: true, force: true });
});

async function put(dir: string, name: string, text: string) {
	await mkdir(path.join(home, dir), { recursive: true });
	await writeFile(path.join(home, dir, name), text);
}

describe("storeLayout", () => {
	it("keeps the on-disk names existing Sleep homes use", () => {
		const layout = storeLayout({ SLEEP_HOME: "relative-home" }, home);
		const at = (...parts: string[]) => path.join(home, "relative-home", ...parts);
		expect(layout).toEqual({
			home: at(), buffer: at("buffer"), archiveBuffer: at("archive", "buffer"), candidates: at("candidates"),
			archiveCandidates: at("archive", "candidates"), archiveMemory: at("archive", "memory"), quarantine: at(".quarantine"),
			pending: at("pending"), state: at("state.json"), candidateLock: at(".candidate-write.node-lock"), dreamLock: at(".sleep.lock"),
		});
	});
});

describe("store primitives", () => {
	it("stamps local time with a numeric zone", () => {
		expect(localTimestamp(new Date())).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{4}$/);
	});

	it("never replaces an existing file with an exclusive atomic write and leaves no temporary file", async () => {
		const file = path.join(home, "record.md");
		await atomicWrite(file, "first");
		await atomicWrite(file, "second");
		await expect(atomicWrite(file, "third", true)).rejects.toMatchObject({ code: "EEXIST" });
		expect(await readFile(file, "utf8")).toBe("second");
		expect(await readdir(home)).toEqual(["record.md"]);
	});
});

describe("T0 buffer", () => {
	it("appends each text and kind once per session and lists live before archived files", async () => {
		const row = { id: "b1", kind: "fact", text: "One observation" };
		await appendBuffer(row, "s1", env);
		await appendBuffer({ ...row, id: "b2" }, "s1", env);
		await appendBuffer({ ...row, id: "b3", kind: "warning" }, "", env);
		expect(await readBuffer(env)).toEqual({ "anon.jsonl": [{ ...row, id: "b3", kind: "warning" }], "s1.jsonl": [row] });
		expect(await readdir(path.join(home, "buffer"))).toEqual(["anon.jsonl", "s1.jsonl"]);

		const pruned = await pruneBuffer(env, "s1");
		expect(pruned.archived_records).toBe(1);
		expect(await readBuffer(env, "s1")).toEqual({});
		expect((await bufferHistoryFiles(env)).map(file => path.relative(home, file))).toEqual([
			path.join("buffer", "anon.jsonl"), path.relative(home, pruned.moved[0]),
		]);
		expect(path.dirname(pruned.moved[0])).toBe(path.join(home, "archive", "buffer"));
	});

	it("skips lines that are not strict UTF-8 JSON objects", async () => {
		await mkdir(path.join(home, "buffer"), { recursive: true });
		await writeFile(path.join(home, "buffer", "s.jsonl"), Buffer.concat([
			Buffer.from('{"text":"kept"}\n[1]\nnot json\n'), Buffer.from([0x7b, 0x22, 0x74, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d, 10]), Buffer.from('{"text":"last"}'),
		]));
		expect(await readBuffer(env)).toEqual({ "s.jsonl": [{ text: "kept" }, { text: "last" }] });
	});
});

describe("T1 and T2 listings", () => {
	beforeEach(async () => {
		await put("candidates", "c1.md", "---\nid: c1\nstatus: provisional\n---\nAddressable provisional record.\n");
		await put("candidates", "c2.md", "---\nid: c2\nstatus: refused\n---\nAddressable refused record.\n");
		await put("candidates", "loose.md", "---\nstatus: provisional\n---\nNo id, so no verb can address it.\n");
		await put("candidates", "c3.md", "---\nid: c3\nstatus: provisional\n---\n");
		await put("archive/candidates", "c0.md", "---\nid: c0\nstatus: promoted\n---\n");
		await put("archive/candidates", "anon.md", "---\nstatus: superseded\n---\nArchived without an id.\n");
		await put("memory", "deploy.md", "---\nid: c0\nstatus: promoted\n---\nApproved record.\n");
		await put("memory", "gone.md", "---\nstatus: retracted\n---\nRetracted record.\n");
		await put("memory", "MEMORY.md", "- **deploy**: index line\n");
	});

	it("lists addressable candidates for review verbs, with a status filter", async () => {
		expect((await listCandidates(undefined, env, home)).map(row => row.id)).toEqual(["c1", "c2"]);
		expect((await listCandidates("refused", env, home)).map(row => row.id)).toEqual(["c2"]);
		expect((await listArchivedCandidates(env, home)).map(row => row.id)).toEqual(["c0"]);
		expect((await getCandidate("c2", env, home))?.file).toBe(path.join(home, "candidates", "c2.md"));
		expect(await getCandidate("loose", env, home)).toBeUndefined();
	});

	it("lists readable records per tier for readers, falling back to the file name for the id", async () => {
		expect((await listTier("t1", env, home)).map(row => [row.id, row.tier])).toEqual([["c1", "t1"], ["c2", "t1"], ["loose", "t1"]]);
		expect((await listTier("t1", env, home, { status: "provisional" })).map(row => row.id)).toEqual(["c1", "loose"]);
		expect((await listTier("archived", env, home)).map(row => row.id)).toEqual(["anon"]);
		expect((await listTier("t2", env, home)).map(row => [row.id, row.ref])).toEqual([["c0", "deploy"]]);
		expect(await memoryFileNames(memory)).toEqual(["MEMORY.md", "deploy.md", "gone.md"]);
	});

	it("promotes through the store: T2 file, index line and archived T1 copy", async () => {
		const added = await addCandidate({ text: "Deploys go through the staging gate first.", source: "user" }, env, home);
		if (!added.ok) throw new Error(added.reason);
		expect(await promote(added.id, {}, env, home)).toMatchObject({ ok: true });
		expect((await listArchivedCandidates(env, home)).map(row => row.id)).toContain(added.id);
		expect((await listCandidates(undefined, env, home)).map(row => row.id)).not.toContain(added.id);
		const approved = (await listTier("t2", env, home)).find(row => row.id === added.id);
		expect(approved?.meta.get("status")).toBe("promoted");
		expect(await readFile(path.join(memory, "MEMORY.md"), "utf8")).toContain(`**${approved?.ref}**`);
		expect(await readdir(home)).not.toContain(".candidate-write.node-lock");
	});
});

describe("bookkeeping", () => {
	it("merges state.json patches under its lock", async () => {
		await Promise.all([writeState(env, { a: 1 }), writeState(env, { b: 2 })]);
		expect(await readState(env)).toMatchObject({ a: 1, b: 2, updated: expect.any(String) });
		expect(await readdir(home)).toEqual(["state.json"]);
	});

	it("parks quarantine entries once and lists them by id", async () => {
		const layout = storeLayout(env, home);
		await writeQuarantine(layout, "q2", { id: "q2" });
		await writeQuarantine(layout, "q1", { id: "q1" });
		await expect(writeQuarantine(layout, "q1", { id: "other" })).rejects.toMatchObject({ code: "EEXIST" });
		expect(await listQuarantine(env, home)).toEqual(["q1", "q2"]);
		expect(JSON.parse(await readFile(path.join(home, ".quarantine", "q1.json"), "utf8"))).toEqual({ id: "q1" });
	});

	it("reads pending proposals and archives them beside the buffer archive", async () => {
		await put("pending", "a.txt", "first");
		await put("pending", "b.md", "second");
		await put("pending", "c.json", "ignored");
		expect(await readPending(env)).toEqual({ "a.txt": "first", "b.md": "second" });
		await archivePending(["a.txt", "../b.md"], env);
		expect(await readdir(path.join(home, "archive", "buffer"))).toEqual(["pending-a.txt"]);
		expect(Object.keys(await readPending(env))).toEqual(["b.md"]);
	});

	it("holds the dream lock until released and takes over a stale one", async () => {
		const release = await tryDreamLock(env);
		expect(release).toBeTypeOf("function");
		expect(await tryDreamLock(env)).toBeUndefined();
		await release!();
		await expect(stat(path.join(home, ".sleep.lock"))).rejects.toMatchObject({ code: "ENOENT" });

		await writeFile(path.join(home, ".sleep.lock"), "12345");
		const old = new Date(Date.now() - 2 * 3600000);
		await utimes(path.join(home, ".sleep.lock"), old, old);
		const takeover = await tryDreamLock(env);
		expect(takeover).toBeTypeOf("function");
		expect(await readFile(path.join(home, ".sleep.lock"), "utf8")).toBe(String(process.pid));
		await takeover!();
	});
});
