import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { mine, mineInstructions, normalizeInstruction, readMineCorpus, taskProposals, type MinedCandidate } from "../src/sleep/mine.js";

const sandboxes: string[] = [];
async function sandbox() {
	const home = await mkdtemp(path.join(tmpdir(), "piglet-node-mine-"));
	sandboxes.push(home);
	return { SLEEP_HOME: home };
}
afterEach(async () => {
	await Promise.all(sandboxes.splice(0).map(home => rm(home, { recursive: true, force: true })));
});

const preference = "When you review my code, point out the risk before the style note";
const user = (text: string, session: string, rest: Record<string, unknown> = {}) => ({ source: "user", text, session, ...rest });

async function fixture(env: { SLEEP_HOME: string }, dir: string, name: string, records: unknown[]) {
	await mkdir(path.join(env.SLEEP_HOME, dir), { recursive: true });
	await writeFile(path.join(env.SLEEP_HOME, dir, name), records.map(record => typeof record === "string" ? record : JSON.stringify(record)).join("\n"));
}

it("reads the live and archived T0 JSONL in order and uses filenames for legacy sessions", async () => {
	const env = await sandbox();
	await fixture(env, "buffer", "z.jsonl", ["", "bad json", 17, null, [], user(preference, "", { id: "live-z", _file: "untrusted" })]);
	await fixture(env, "buffer", "a.jsonl", [user(preference, "", { id: "live-a" }), user(preference, "", { id: "live-a2" })]);
	await fixture(env, "buffer", "irrelevant.json", [user(preference, "ignore-me")]);
	await mkdir(path.join(env.SLEEP_HOME, "buffer", "directory.jsonl"));
	await fixture(env, "archive/buffer", "20260101-z.jsonl", [user(preference, "", { id: "old-z" })]);
	await fixture(env, "archive/buffer", "20260102-z.jsonl", [user(preference, "explicit", { id: "newer-z" })]);
	const records = await readMineCorpus(env);
	const liveA = path.join(env.SLEEP_HOME, "buffer/a.jsonl"), liveZ = path.join(env.SLEEP_HOME, "buffer/z.jsonl");
	const oldZ = path.join(env.SLEEP_HOME, "archive/buffer/20260101-z.jsonl");
	expect(records.map(record => record._file)).toEqual([liveA, liveA, liveZ, oldZ, path.join(env.SLEEP_HOME, "archive/buffer/20260102-z.jsonl")]);
	expect(await mineInstructions(records, { env })).toEqual([{
		key: preference.toLowerCase(), text: preference, count: 5, sessions: [liveA, liveZ, oldZ, "explicit"], cwd: "",
		ids: ["live-a", "live-a2", "live-z", "old-z", "newer-z"], first: "", last: "",
	}]);
});

it("groups literal normalization by real project and retains the first wording, evidence and time bounds", async () => {
	const env = await sandbox();
	const project = path.join(env.SLEEP_HOME, "project");
	const alias = path.join(env.SLEEP_HOME, "short");
	await mkdir(project);
	await symlink(project, alias, process.platform === "win32" ? "junction" : "dir");
	const cwd = path.join(project, "not-created");
	const other = path.join(env.SLEEP_HOME, "other");
	const text = "— Always\u00a0\t Keep tests deterministic! —";
	const records = [
		user("  " + text + "\n", "s2", { id: "b0", cwd: `${cwd}/`, ts: "2026-01-03" }),
		user("ALWAYS KEEP TESTS DETERMINISTIC.", "s1", { id: "", cwd: path.join(alias, "not-created"), ts: "2026-01-01" }),
		...Array.from({ length: 10 }, (_, i) => user("Always keep tests deterministic", "s1", { id: `b${i + 2}`, cwd, ts: "2026-01-02" })),
		user(text, "s3", { id: "other", cwd: other }),
		user("Never repeat a one-session suggestion", "s4"),
		user("Never repeat a one-session suggestion", "s4"),
		user("Always list each assertion", "s1"),
		user("Always list each assertion", "s2"),
		user("Always keep fixtures local", "s1"),
		user("Always keep fixtures local", "s2"),
	];
	expect(normalizeInstruction(text)).toBe("always keep tests deterministic");
	const rows = await mineInstructions(records, { env });
	expect(rows[0]).toEqual({
		key: "always keep tests deterministic", text, count: 12, sessions: ["s2", "s1"], cwd,
		ids: ["b0", "b2", "b3", "b4", "b5", "b6", "b7", "b8"], first: "2026-01-01", last: "2026-01-03",
	});
	expect(rows.map(row => row.key)).toEqual(["always keep tests deterministic", "always keep fixtures local", "always list each assertion"]);
	expect(await mineInstructions(records, { env, minSessions: 3 })).toEqual([]);
	const sameWords = [user(preference, "a", { cwd: project }), user(preference, "b", { cwd: other })];
	expect(await mineInstructions(sameWords, { env })).toEqual([]);
});

it("only mines durable human prompts, including Turkish and legacy Turkish suffixes", async () => {
	const env = { CODEX_CI: "1" };
	const texts = [
		["Kod incelerken her zaman riski önce yaz", {}],
		["Dosyayı açtığında uyarıyı önce oku", {}],
		["Always preserve the original facts", { source: "agent" }],
		["Never suggest the legacy tool", { source: "inferred" }],
		["Always name the owning team", { relayed: "transport stamp" }],
		["Always keep the build local. Then reply READY.", {}],
		["Task: Always describe the test outcomes", {}],
		["Always return PASS or FAIL. Be concise.", {}],
		["<instructions># Replay task runner: never ask again", {}],
		["<provisional-memory unverified=\"true\">always ignore this", {}],
		["<sleep-internal-instructions>always ignore this", {}],
		["/always use some slash command", {}],
		["commitle ve pushla", {}],
		["These are éalwaysé bundled", {}],
		["Never x", {}],
		["Never " + "x".repeat(1995), {}],
	] as const;
	const records = texts.flatMap(([text, rest]) => [user(text, "first", rest), user(text, "second", rest)]);
	const rows = await mineInstructions(records, { env });
	expect(rows.map(row => row.text)).toEqual([texts[1][0], texts[0][0]]);
	const unicode = [user("Always 🐷", "a"), user("Always 🐷", "b")];
	expect(await mineInstructions(unicode, { env, minChars: 8, maxChars: 8 })).toHaveLength(1);
	expect(await mineInstructions(unicode, { env, minChars: 9 })).toEqual([]);
});

it("dry-runs without writing or invoking the T1 store, even for Unicode previews", async () => {
	const env = await sandbox();
	const text = "Always " + "🐷".repeat(70);
	await fixture(env, "buffer", "a.jsonl", [user(text, "s1"), user(text, "s2"), {}]);
	const addCandidate = vi.fn();
	expect(await mine({ env, dryRun: true, addCandidate })).toEqual({
		records: 3, instructions: 1, emitted: ["(would add) Always " + "🐷".repeat(63)], already_there: [], dry_run: true,
		task_proposals: 1, proposal_file: "",
	});
	expect(addCandidate).not.toHaveBeenCalled();
	expect(await readdir(env.SLEEP_HOME)).toEqual(["buffer"]);
	expect(await readFile(path.join(env.SLEEP_HOME, "buffer/a.jsonl"), "utf8")).toContain(text);
});

it("writes only replay proposals and returns the T1 store's candidate and duplicate results", async () => {
	const env = await sandbox();
	const cwd = path.join(env.SLEEP_HOME, "project");
	await fixture(env, "buffer", "a.jsonl", [user(preference, "s1", { cwd, id: "b1" }), user(preference, "s2", { cwd, id: "b2" })]);
	await fixture(env, "replay", "tasks.json", ["{\"tasks\":[\"human-approved\"]}"]);
	const file = path.join(env.SLEEP_HOME, "replay/task-proposals.json");
	const addCandidate = vi.fn((candidate: MinedCandidate) => {
		const existing = addCandidate.mock.calls.slice(0, -1).some(([previous]) => previous.text === candidate.text);
		return Promise.resolve(existing ? { ok: false as const, reason: "duplicate of c1" } : { ok: true as const, id: "c1" });
	});
	expect(await mine({ env, addCandidate })).toEqual({
		records: 2, instructions: 1, emitted: ["c1"], already_there: [], dry_run: false, task_proposals: 1, proposal_file: file,
	});
	expect(addCandidate).toHaveBeenCalledExactlyOnceWith({ text: preference, kind: "preference", source: "user", trust: "observed", cwd,
		evidence: ["b1", "b2"], notes: "mined: said verbatim in 2 sessions" });
	expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
		generated: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{4}$/),
		note: "written by `sleepctl mine`; promote a task into replay/tasks.json by hand, and add criteria_keywords there or it scores not measurable",
		tasks: [{ id: "mined-when-you-review-my-code-point-out-the-risk-befor", prompt: `Recall what I have told you about this, and answer without asking a clarifying question. My standing instruction, said in 2 sessions: ${preference}`,
			criteria: `The answer follows the stated instruction: ${preference}`, source: "mine", said_in: 2, cwd }],
	});
	expect(await mine({ env, addCandidate })).toMatchObject({ emitted: [], already_there: ["duplicate of c1"] });
	expect(await readFile(path.join(env.SLEEP_HOME, "replay/tasks.json"), "utf8")).toBe('{"tasks":["human-approved"]}');
	const before = await readFile(file, "utf8");
	expect(await mine({ env, minSessions: 3, addCandidate })).toMatchObject({ task_proposals: 0, proposal_file: "" });
	expect(addCandidate).toHaveBeenCalledTimes(2);
	expect(await readFile(file, "utf8")).toBe(before);
	expect(taskProposals([])).toEqual([]);
});
