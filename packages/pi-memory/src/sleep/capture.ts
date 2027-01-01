import type { Environment } from "./records.js";
import { isPipelinePayload, quarantineReason, redact, relayReason } from "./safety.js";
import { appendBuffer, localTimestamp, newId, storeLayout, validSession, writeQuarantine } from "./store/index.js";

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
	const id = newId("b");
	const row = {
		id, ts: localTimestamp(), kind: input.kind, source, session, cwd: input.cwd || process.cwd(),
		tags: input.tags?.join("|") || "", evidence: input.evidence?.join("|") || "", redacted: String(redacted), text,
		...(relay ? { relayed: relay } : {}),
	};
	if (reason) {
		await writeQuarantine(storeLayout(env), id, { ...row, reason });
		return { ok: false, reason: "quarantined: " + reason };
	}
	await appendBuffer(row, session, env);
	return { ok: true, id };
}
