// Bridge from the in-session tiers (observational memory) to the cross-session tiers (sleep).
//
// Observational memory writes its notes as Pi session entries through `pi.appendEntry`. The
// bridge taps that call, picks the notes worth keeping across sessions, and sends them to
// sleep's T0 buffer in one background Python call. The dream pass later turns the buffer into
// provisional (T1) memory, and only the human's `promote` makes anything permanent (T2).
//
// Nothing here throws into the agent loop and nothing is awaited by a Pi event handler.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

export const OBSERVATIONS_RECORDED = "om.observations.recorded";
export const REFLECTIONS_RECORDED = "om.reflections.recorded";

/** Which notes go to sleep. */
export type BridgeMode = "off" | "reflections" | "important" | "all";

const RELEVANCE_RANK = { low: 0, medium: 1, high: 2, critical: 3 } as const;

export interface CaptureItem {
	text: string;
	kind: "fact";
	evidence: string[];
	tags: string[];
}

export function bridgeMode(value = process.env.PI_MEMORY_BRIDGE): BridgeMode {
	const v = String(value || "").trim().toLowerCase();
	return v === "off" || v === "reflections" || v === "all" ? v : "important";
}

function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null;
}

/** Turn one observational-memory ledger append into sleep capture items. */
export function itemsFor(customType: string, data: unknown, mode: BridgeMode): CaptureItem[] {
	if (mode === "off" || !isRecord(data)) return [];
	if (customType === REFLECTIONS_RECORDED && Array.isArray(data.reflections)) {
		return data.reflections.filter(isRecord).flatMap((r) =>
			typeof r.content === "string" && r.content.trim()
				? [{ text: r.content.trim(), kind: "fact" as const, evidence: [`om:${String(r.id ?? "")}`], tags: ["om", "reflection"] }]
				: [],
		);
	}
	if (customType === OBSERVATIONS_RECORDED && Array.isArray(data.observations) && mode !== "reflections") {
		const floor = mode === "all" ? 0 : RELEVANCE_RANK.high;
		return data.observations.filter(isRecord).flatMap((o) => {
			const rank = RELEVANCE_RANK[o.relevance as keyof typeof RELEVANCE_RANK] ?? 0;
			if (rank < floor || typeof o.content !== "string" || !o.content.trim()) return [];
			return [{
				text: o.content.trim(),
				kind: "fact" as const,
				evidence: [`om:${String(o.id ?? "")}`],
				tags: ["om", "observation", String(o.relevance ?? "low")],
			}];
		});
	}
	return [];
}

/**
 * Return a view of `pi` whose `appendEntry` also reports each append to `onAppend`.
 * Every other member is passed through unchanged, bound to the real API object.
 */
export function tapAppendEntry(pi: ExtensionAPI, onAppend: (customType: string, data: unknown) => void): ExtensionAPI {
	return new Proxy(pi, {
		get(target, prop) {
			const value = Reflect.get(target, prop, target) as unknown;
			if (prop === "appendEntry" && typeof value === "function") {
				return (customType: string, data?: unknown) => {
					const result = (value as (t: string, d?: unknown) => unknown).call(target, customType, data);
					try {
						onAppend(customType, data);
					} catch {
						// the bridge must never break a memory write
					}
					return result;
				};
			}
			return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
		},
	});
}

export interface SleepBridge {
	wrap(pi: ExtensionAPI): ExtensionAPI;
	/** Resolves when queued captures have been handed to Python (for tests and shutdown). */
	idle(): Promise<void>;
}

type Sender = (payload: { session: string; cwd: string; items: CaptureItem[] }) => Promise<void>;

/** Send one batch to `python3 -m sleepkit.omcapture`. Never rejects. */
export const pythonSender: Sender = (payload) =>
	new Promise((resolve) => {
		const repo = process.env.SLEEP_REPO || "";
		if (!repo || !existsSync(path.join(repo, "sleepkit", "omcapture.py"))) return resolve();
		try {
			const child = spawn(process.env.SLEEP_PYTHON || "python3", ["-m", "sleepkit.omcapture"], {
				cwd: repo,
				env: { ...process.env, PYTHONPATH: repo },
				stdio: ["pipe", "ignore", "ignore"],
			});
			const timer = setTimeout(() => child.kill("SIGKILL"), 15000);
			timer.unref?.();
			const done = () => {
				clearTimeout(timer);
				resolve();
			};
			child.on("error", done);
			child.on("close", done);
			child.stdin.on("error", () => {});
			child.stdin.end(JSON.stringify(payload));
		} catch {
			resolve();
		}
	});

export function createSleepBridge(pi: ExtensionAPI, send: Sender = pythonSender): SleepBridge {
	let session = "";
	let cwd = "";
	let chain: Promise<void> = Promise.resolve();

	const remember = (_event: unknown, ctx: ExtensionContext) => {
		try {
			cwd = ctx?.cwd || cwd;
			session = ctx?.sessionManager?.getSessionId?.() || session;
		} catch {
			// older hosts may not expose these
		}
	};
	pi.on("session_start", remember);
	pi.on("turn_end", remember);
	pi.on("agent_settled", remember);

	const disabled = () => process.env.SLEEP_DISABLE === "1" || process.env.SLEEP_LLM_INVOKED === "1";

	const onAppend = (customType: string, data: unknown) => {
		if (disabled()) return;
		const items = itemsFor(customType, data, bridgeMode());
		if (items.length === 0) return;
		const payload = { session, cwd, items };
		chain = chain.then(() => send(payload)).catch(() => {});
	};

	return {
		wrap: (target) => tapAppendEntry(target, onAppend),
		idle: () => chain,
	};
}
