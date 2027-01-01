import { randomBytes } from "node:crypto";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { code, parseBuffer, validSession, withBufferLock } from "./buffer.js";
import { sleepHome, type Environment } from "./records.js";
import { isPipelinePayload, quarantineReason, redact, relayReason } from "./safety.js";

export const kinds = ["fact", "preference", "procedure", "warning"] as const;
export type MemoryKind = typeof kinds[number];
export type CaptureInput = {
	text: string;
	kind: MemoryKind;
	source: "user" | "agent" | "inferred";
	cwd?: string;
	session?: string;
	evidence?: string[];
	tags?: string[];
};

type CaptureResult = { ok: true; id: string } | { ok: false; reason: string };

function now() {
	const date = new Date();
	const offset = -date.getTimezoneOffset();
	const n = Math.abs(offset);
	const zone = `${offset < 0 ? "-" : "+"}${String(Math.floor(n / 60)).padStart(2, "0")}${String(n % 60).padStart(2, "0")}`;
	return new Date(date.getTime() + offset * 60000).toISOString().slice(0, 19) + zone;
}

async function appendOnce(file: string, row: { text: string; kind: MemoryKind }) {
	await withBufferLock(file, async () => {
		const current = await readFile(file, "utf8").catch(error => {
			if (code(error, "ENOENT")) return "";
			throw error;
		});
		if (!current.split("\n").some(line => {
			const other = parseBuffer(line);
			return other?.text === row.text && other.kind === row.kind;
		})) {
			await appendFile(file, (current && !current.endsWith("\n") ? "\n" : "") + JSON.stringify(row) + "\n", { mode: 0o600 });
		}
	});
}

export async function capture(input: CaptureInput, env: Environment = process.env): Promise<CaptureResult> {
	const original = input.text.trim();
	if (!original) return { ok: false, reason: "empty" };
	if (isPipelinePayload(original)) return { ok: false, reason: "internal Sleep payload, not memory" };
	const session = input.session || env.SLEEP_SESSION || "";
	if (!validSession(session)) return { ok: false, reason: "invalid session" };
	const { text, redacted } = redact(original);
	const relay = input.source === "user" ? relayReason(text, env) : undefined;
	const source = relay ? "inferred" : input.source;
	const reason = quarantineReason(text, source);
	const id = `b${Math.floor(Date.now() / 1000)}${randomBytes(2).toString("hex")}`;
	const row = {
		id, ts: now(), kind: input.kind, source, session, cwd: input.cwd || process.cwd(),
		tags: input.tags?.join("|") || "", evidence: input.evidence?.join("|") || "", redacted: String(redacted), text,
		...(relay ? { relayed: relay } : {}),
	};
	const home = sleepHome(env);
	if (reason) {
		const dir = path.join(home, ".quarantine");
		await mkdir(dir, { recursive: true });
		await writeFile(path.join(dir, id + ".json"), JSON.stringify({ ...row, reason }, null, 2), { flag: "wx", mode: 0o600 });
		return { ok: false, reason: "quarantined: " + reason };
	}
	const buffer = path.join(home, "buffer");
	await mkdir(buffer, { recursive: true });
	await appendOnce(path.join(buffer, (session || "anon") + ".jsonl"), row);
	return { ok: true, id };
}
