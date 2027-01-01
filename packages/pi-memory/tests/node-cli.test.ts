import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { cli } from "../src/sleep/cli.js";
import { readReplayState } from "../src/sleep/replay.js";
import { listCandidates, writeState } from "../src/sleep/store/index.js";

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

it("captures and gates the dream pass using only a temporary Node store", async () => {
	const home = await mkdtemp(path.join(tmpdir(), "sleep-node-cli-"));
	dirs.push(home);
	const env = { SLEEP_HOME: home };
	const captured = await cli(["capture", "--text", "remember blue skies", "--source", "user", "--session", "one"], { env, cwd: home });
	expect(captured.status).toBe(0);
	expect(captured.stdout).toMatch(/^OK b/);
	const sleep = await cli(["sleep", "--dry-run"], { env, cwd: home });
	expect(JSON.parse(sleep.stdout)).toMatchObject({ action: "skipped", buffer_records: 1 });
	expect(await readFile(path.join(home, "buffer", "one.jsonl"), "utf8")).toContain("remember blue skies");
});

it("does not silently switch an explicitly configured model transport", async () => {
	const home = await mkdtemp(path.join(tmpdir(), "sleep-node-transport-"));
	dirs.push(home);
	const env: NodeJS.ProcessEnv = { ...process.env, SLEEP_HOME: home };
	delete env.SLEEP_LLM_TRANSPORT;
	await writeFile(path.join(home, "env"), "SLEEP_LLM_TRANSPORT=http\n");
	for (const text of ["one", "two", "three"]) await cli(["capture", "--text", text, "--cwd", home, "--session", "transport"], { env, cwd: home });
	const result = await cli(["sleep", "--force"], { env, cwd: home });
	expect(result.status).toBe(3);
	expect(result.stdout).toContain("does not support the http transport");
	expect(await readFile(path.join(home, "buffer", "transport.jsonl"), "utf8")).toContain("one");
});

it("runs Claude with its budget, isolated environment and system prompt", async () => {
	const home = await mkdtemp(path.join(tmpdir(), "sleep-node-claude-"));
	dirs.push(home);
	const model = path.join(home, "fake-claude.mjs");
	const trace = path.join(home, "trace.json");
	await writeFile(model, `import {writeFileSync} from "node:fs"; let input=""; process.stdin.on("data",c=>input+=c); process.stdin.on("end",()=>{writeFileSync(process.env.TRACE,JSON.stringify({args:process.argv.slice(2),input,nested:process.env.SLEEP_LLM_INVOKED,entry:process.env.CLAUDE_CODE_ENTRYPOINT,claudeCode:process.env.CLAUDECODE,auth:process.env.ANTHROPIC_AUTH_TOKEN})); console.log("===PROPOSAL===\\nkind: fact\\n\\nThe project uses a test fixture for model integration checks.");});`);
	await writeFile(path.join(home, "env"), "ANTHROPIC_AUTH_TOKEN=fixture-token\nANTHROPIC_MODEL=fixture-model\n");
	const env = { ...process.env, SLEEP_HOME: home, SLEEP_LLM_TRANSPORT: "claude", CLAUDE_BIN: model, CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDECODE: "1", TRACE: trace };
	for (const text of ["one observation", "two observation", "three observation"]) await cli(["capture", "--text", text, "--cwd", home, "--session", "claude"], { env, cwd: home });
	const result = await cli(["sleep", "--force", "--budget", "0.42"], { env, cwd: home });
	expect(result.status, result.stdout).toBe(0);
	const observed = JSON.parse(await readFile(trace, "utf8"));
	expect(observed.args).toEqual(expect.arrayContaining(["--bare", "--print", "--model", "fixture-model", "--max-budget-usd", "0.42", "--no-session-persistence", "--append-system-prompt-file", "--allowed-tools", "Read"]));
	expect(observed).toMatchObject({ nested: "1", auth: "fixture-token" });
	expect(observed.entry).toBeUndefined();
	expect(observed.claudeCode).toBeUndefined();
	expect(observed.input).toContain("one observation");
});

it("reads Claude JSON answers and metrics during replay", async () => {
	const home = await mkdtemp(path.join(tmpdir(), "sleep-node-claude-replay-"));
	dirs.push(home);
	const model = path.join(home, "fake-claude.mjs");
	const tasks = path.join(home, "tasks.json");
	await writeFile(model, `process.stdin.resume(); process.stdin.on("end", () => console.log(JSON.stringify({result:"The result is blue.",num_turns:1,total_cost_usd:0.01})));`);
	await writeFile(tasks, JSON.stringify({ tasks: [{ id: "one", prompt: "test", criteria_keywords: ["blue"] }] }));
	const env = { ...process.env, SLEEP_HOME: home, SLEEP_LLM_TRANSPORT: "claude", CLAUDE_BIN: model };
	const result = await cli(["replay", "--tasks", tasks, "--run"], { env, cwd: home });
	expect(result.status, result.stdout).toBe(0);
	expect(JSON.parse(result.stdout)).toMatchObject({ ran: true, report: { complete_pairs: 1, answered: 2, rows: [{ off: { answer: "The result is blue.", total_cost_usd: 0.01 } }] } });
});

it("runs a dream through a fake Pi process and archives only after intake", async () => {
	const home = await mkdtemp(path.join(tmpdir(), "sleep-node-dream-"));
	dirs.push(home);
	const model = path.join(home, "fake-pi.mjs");
	await writeFile(model, `process.stdin.resume(); process.stdin.on("end", () => console.log("===PROPOSAL===\\nkind: fact\\nsource: agent\\ntrust: observed\\n\\nThe application uses a temporary directory for its integration test fixtures."));`);
	const env = { ...process.env, SLEEP_HOME: home, PI_BIN: model };
	for (const text of ["first observation", "second observation", "third observation"]) {
		expect((await cli(["capture", "--text", text, "--source", "user", "--session", "one", "--cwd", home], { env, cwd: home })).status).toBe(0);
	}
	const result = await cli(["sleep", "--force"], { env, cwd: home });
	expect(result.status, result.stdout).toBe(0);
	expect(JSON.parse(result.stdout)).toMatchObject({ action: "ran", consumed: true, accepted: 1 });
	expect((await listCandidates("provisional", env, home)).map(row => row.body)).toEqual(["The application uses a temporary directory for its integration test fixtures."]);
	expect((await readdir(path.join(home, "archive", "buffer"))).length).toBeGreaterThan(0);
});

it("reads Pi JSON events and records a successful replay", async () => {
	const home = await mkdtemp(path.join(tmpdir(), "sleep-node-replay-ok-"));
	dirs.push(home);
	const model = path.join(home, "fake-pi.mjs");
	const tasks = path.join(home, "tasks.json");
	await writeFile(model, `process.stdin.resume(); process.stdin.on("end", () => console.log(JSON.stringify({type:"message_end",message:{role:"assistant",content:[{type:"text",text:"The result is blue."}]}})));`);
	await writeFile(tasks, JSON.stringify({ tasks: [{ id: "one", prompt: "test", criteria_keywords: ["blue"] }] }));
	const env = { ...process.env, SLEEP_HOME: home, PI_BIN: model };
	const result = await cli(["replay", "--tasks", tasks, "--run"], { env, cwd: home });
	expect(result.status, result.stdout).toBe(0);
	expect(JSON.parse(result.stdout)).toMatchObject({ ran: true, report: { complete_pairs: 1, answered: 2 } });
	expect((await readReplayState(env)).last_replay).toBeTruthy();
});

it("reports a failed replay without advancing its schedule", async () => {
	const home = await mkdtemp(path.join(tmpdir(), "sleep-node-replay-fail-"));
	dirs.push(home);
	const model = path.join(home, "fake-pi.mjs");
	const tasks = path.join(home, "tasks.json");
	await writeFile(model, "process.stderr.write('model unavailable'); process.exit(1);");
	await writeFile(tasks, JSON.stringify({ tasks: [{ id: "one", prompt: "test", criteria_keywords: ["result"] }] }));
	const env = { ...process.env, SLEEP_HOME: home, PI_BIN: model };
	const result = await cli(["replay", "--tasks", tasks, "--run"], { env, cwd: home });
	expect(result.status, result.stdout).toBe(3);
	expect(JSON.parse(result.stdout)).toMatchObject({ failed: true, reason: expect.stringContaining("no complete replay pair") });
	expect(await readReplayState(env)).toMatchObject({ last_replay: null });
});

it("loads persisted replay quality in the existing state shape", async () => {
	const home = await mkdtemp(path.join(tmpdir(), "sleep-node-state-"));
	dirs.push(home);
	const env = { SLEEP_HOME: home };
	const replay_quality = { ran: "2026-01-01T00:00:00+0000", tally: {}, helpful: 0, harmed: 0, tie: 1, complete_pairs: 1, samples: 2, answered: 2, treatment_delivered: true };
	await writeState(env, { replay_quality, last_replay: replay_quality.ran });
	expect(await readReplayState(env)).toEqual({ replay_quality, last_replay: replay_quality.ran });
});
