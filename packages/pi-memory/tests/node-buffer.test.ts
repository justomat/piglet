import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { appendBuffer, archiveSnapshot, readBuffer } from "../src/sleep/store/index.js";
import { capture } from "../src/sleep/capture.js";

it("never treats malformed bytes as a valid replacement character", async () => {
	const env = { SLEEP_HOME: mkdtempSync(path.join(tmpdir(), "piglet-bad-utf8-")) };
	try {
		const dir = path.join(env.SLEEP_HOME, "buffer");
		mkdirSync(dir);
		const file = path.join(dir, "demo.jsonl");
		const damaged = Buffer.concat([Buffer.from('{"kind":"fact","text":"'), Buffer.from([255]), Buffer.from('"}\n')]);
		appendFileSync(file, damaged);
		const row = { kind: "fact", text: "�" };
		await appendBuffer(row, "demo", env);
		const snapshot = await readBuffer(env);
		expect(snapshot["demo.jsonl"]).toEqual([row]);
		await archiveSnapshot(snapshot, env);
		expect(readFileSync(file)).toEqual(damaged);
	} finally {
		rmSync(env.SLEEP_HOME, { recursive: true, force: true });
	}
});

it("archives only the processed rows and keeps unread bytes and later captures", async () => {
	const env = { SLEEP_HOME: mkdtempSync(path.join(tmpdir(), "piglet-node-buffer-")) };
	const input = { kind: "fact", source: "agent", session: "shared", text: "First record" } as const;
	try {
		await Promise.all([capture(input, env), capture(input, env)]);
		const snapshot = await readBuffer(env);
		expect(snapshot["shared.jsonl"]).toHaveLength(1);
		const file = path.join(env.SLEEP_HOME, "buffer", "shared.jsonl");
		const unreadable = Buffer.from([0xfe, 0xff, 10]);
		appendFileSync(file, unreadable);
		await capture({ ...input, text: "Later record" }, env);
		const outcome = await archiveSnapshot(snapshot, env);
		expect(outcome.archived_records).toBe(1);
		expect(readFileSync(outcome.moved[0], "utf8")).toContain("First record");
		expect(readFileSync(file).subarray(0, unreadable.length)).toEqual(unreadable);
		expect((await readBuffer(env))["shared.jsonl"].map(record => record.text)).toEqual(["Later record"]);
	} finally {
		rmSync(env.SLEEP_HOME, { recursive: true, force: true });
	}
});
