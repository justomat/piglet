// Sleep extension for Pi/OmO (Layer 2b): event policy only. The work is done by a SleepRuntime.
//
// Three jobs, all mechanical:
//   1. capture: move the human's own words, and tool events that carry a path, into the T0 buffer
//   2. publish: put the provisional memory in front of the model on every request, and re-read it
//      after a compaction dropped it
//   3. wake: trigger consolidation through the policy gate (a model call is never blocking)
//
// Why this is an extension and not a hook: the engine (OmO/senpi 5.1.51) does not run Claude-style
// command hooks. Measured: seven candidate doors driven by five fresh sessions -> zero fires. So we
// carry the payload ourselves, from the engine's own events, in the Claude hook shape.
//
// Two rules decide the shape of everything below:
//   provenance: an input event the human did not type is not the human's own words. The transport
//     forwards the engine's source marker and the runtime decides the trust.
//   policy: no gate, budget or threshold value is repeated here. The transport passes no knobs at
//     all, so sleepctl defaults stay the single source of truth; only a human typing /sleep may add
//     one (for example "force", which is a request for a model call, never something we infer).
//
// Nothing is ever written to stdout and no handler throws: this runs inside the agent loop. T2 is
// never written from here; durable memory changes only through the human's promote command.
//
// One input is intercepted instead of copied: a `#` quick note (see parseQuickNote) goes to T0 as a
// user note, the same write as `/sleep capture`, and no model turn runs for it.
import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import path from "node:path";
import type {
	ContextEvent,
	ContextEventResult,
	ExtensionAPI,
	ExtensionContext,
	ExtensionHandler,
	SessionCompactEvent,
} from "@earendil-works/pi-coding-agent";
import { sleepHome } from "./records.js";
import type { SleepRuntime } from "./runtime.js";
import { parseQuickNote, parseSleepCommand, quickNoteArgs, type QuickNote } from "./user-input.js";

const TRACE_LIMIT = 256 * 1024;
const PROVISIONAL_TYPE = "sleep-provisional-memory";
const DISABLED = () => process.env.SLEEP_DISABLE === "1" || process.env.SLEEP_LLM_INVOKED === "1";

// OmO/senpi extend two Pi events and read a third `on` argument; Pi ignores all three.
type ContextEventCompat = ContextEvent & { source?: string };
type SessionCompactEventCompat = SessionCompactEvent & { accepted?: boolean; rejectionCause?: unknown };

/** The Pi extension API plus the OmO/senpi `context` registration that declares the handler read-only. */
export type SleepExtensionAPI = ExtensionAPI & {
	on(
		event: "context",
		handler: ExtensionHandler<ContextEventCompat, ContextEventResult>,
		options: { mutatesMessages: boolean },
	): () => void;
};

/** Same shape as paths.now() in the store: local time + UTC offset (guards against timezone confusion). */
function ts(): string {
	const d = new Date();
	const pad = (n: number) => String(n).padStart(2, "0");
	const off = -d.getTimezoneOffset();
	const abs = Math.abs(off);
	return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "T"
		+ pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds())
		+ (off >= 0 ? "+" : "-") + pad(Math.floor(abs / 60)) + pad(abs % 60);
}

/** Load / capture / injection trace. Without it, "extension not loaded" and "loaded but did nothing" are indistinguishable. */
function note(kind: string, detail: unknown = ""): void {
	try {
		const logs = path.join(sleepHome(), "logs");
		mkdirSync(logs, { recursive: true });
		const file = path.join(logs, "extension.log");
		let size = 0;
		try { size = statSync(file).size; } catch { /* first write */ }
		if (size > TRACE_LIMIT) renameSync(file, file + ".1");
		appendFileSync(file, ts() + "\t" + kind + "\t" + String(detail).slice(0, 200) + "\n");
	} catch { /* tracing must never break the session */ }
}

function sessionId(ctx: ExtensionContext | undefined): string {
	try { return ctx?.sessionManager?.getSessionId?.() || ""; } catch { return ""; }
}

const PATH_KEYS = ["file_path", "path", "notebook_path", "filePath"];

/** The path field of a tool call, as { key, path }: the key is kept so the runtime sees the same shape it would from a hook. */
function pathField(input: unknown): { key: string; path: string } {
	if (!input || typeof input !== "object") return { key: "", path: "" };
	for (const key of PATH_KEYS) {
		const v = (input as Record<string, unknown>)[key];
		if (typeof v === "string" && v.trim()) return { key, path: v.trim() };
	}
	return { key: "", path: "" };
}

function provisionalMessage(content: string): ContextEvent["messages"][number] {
	return {
		role: "custom",
		customType: PROVISIONAL_TYPE,
		content,
		display: false,
		details: { unverified: true },
		timestamp: Date.now(),
	};
}

/** The knobs stay in sleepctl. Only what a human explicitly set in the environment is passed. */
function wakeArgs(): string[] {
	const extra: string[] = [];
	if (process.env.SLEEP_MIN_RECORDS) extra.push("--min-records", String(process.env.SLEEP_MIN_RECORDS));
	if (process.env.SLEEP_MIN_INTERVAL) extra.push("--min-interval", String(process.env.SLEEP_MIN_INTERVAL));
	return ["sleep", ...extra];
}

/**
 * The only process environment the extension writes. Anything the session starts afterwards reads
 * these: the packaged skill runs `node "$SLEEPCTL"` from a shell, and the T2 context and
 * memory_search tools read SLEEP_REPO. A SLEEP_REPO set by the human wins; SLEEPCTL always names
 * this runtime's entry point.
 */
function exportSleepEnvironment(runtime: SleepRuntime): void {
	process.env.SLEEP_REPO ||= runtime.repo;
	process.env.SLEEPCTL = runtime.cliPath;
}

export default function sleep(pi: SleepExtensionAPI, runtime: SleepRuntime): void {
	exportSleepEnvironment(runtime);
	// tool_execution_end carries no arguments, so the path is mapped from the start event. Only the
	// path is kept: start args of a write/edit call hold a whole file body, and holding up to 2048 of
	// those for the life of a session is a leak of exactly the content we are trying not to duplicate.
	const started = new Map<string, { toolName: string; pathKey: string; path: string }>();

	// The provisional block for this session. It is re-added to every request rather than persisted
	// once: a message written into the transcript outlives compaction, resume, /reload and /fork, so
	// injecting on those events can leave two copies in front of the model. Reading the store per
	// request makes a duplicate impossible and makes stale memory impossible the same way.
	let block = "";

	// The live request text is passed as --query so the store can rank provisional records by
	// overlap: with a capped --max, ordering decides what a model sees, and the newest line is
	// not always the relevant one. Empty query = newest-first, the safe default.
	async function loadBlock(ctx: ExtensionContext | undefined, query = ""): Promise<string> {
		if (DISABLED()) return "";
		const cwd = ctx?.cwd || "";
		const args = ["inject", "--project", cwd];
		const q = String(query || "").trim().slice(0, 2000);
		if (q) args.push("--query", q);
		const res = await runtime.invoke(args);
		const text = (res.stdout || "").trim();
		block = text.includes("<provisional-memory") ? text : "";
		note("publish", block
			? `cached ${block.length} chars for project=${cwd || "?"} query=${q ? "yes" : "no"}`
			: `nothing to publish project=${cwd || "?"} ok=${res.ok} ${res.reason || ""}`.slice(0, 180));
		return block;
	}

	pi.on("session_start", async (event, ctx) => {
		note("session_start", `reason=${event?.reason || "?"} cwd=${ctx?.cwd || "?"} repo=${runtime.repo} sleepctl=${runtime.cliPath}`);
		await loadBlock(ctx);
	});

	// A `#` quick note: one explicit write to T0, then "handled" so no model turn runs. Awaited, unlike
	// the prompt copy below: the person asked for this write and the notify reports its id.
	async function saveQuickNote(quick: QuickNote, ctx: ExtensionContext | undefined): Promise<{ action: "handled" }> {
		const out = await runtime.invoke(quickNoteArgs(quick, sessionId(ctx), ctx?.cwd || ""));
		const text = (out.stdout || out.stderr || out.reason || "no output").trim();
		const id = /^OK\s+(\S+)/m.exec(text)?.[1] || "";
		// The kind and the size, never the words: this log is not redacted.
		note("quicknote", `kind=${quick.kind} chars=${quick.text.length} ok=${out.ok} id=${id || "-"}`);
		try {
			if (out.ok && id) ctx?.ui?.notify?.(`memory: saved ${quick.kind} note ${id}`, "info");
			else ctx?.ui?.notify?.(`memory: note not saved: ${text.split("\n")[0].slice(0, 200)}`, "error");
		} catch { /* a missing UI must not turn a saved note into a model turn */ }
		return { action: "handled" };
	}

	// The human's own words -> T0 source=user (the counterpart of UserPromptSubmit on the Claude side).
	// This handler copies, it never intercepts: returning nothing means "continue". The capture is not
	// awaited: the buffer feeds a later consolidation, and making a person wait for it before their
	// turn starts is a tax with no return. The one exception is a `#` quick note, handled here and not
	// copied, so the note is not also captured as a prompt.
	pi.on("input", (event, ctx) => {
		if (DISABLED()) return;
		const src: string = typeof event?.source === "string" ? event.source : "";
		if (src === "extension") return; // a message an extension placed is not the human's own words
		const hasImages = Array.isArray(event?.images) && event.images.length > 0;
		const quick = hasImages ? null : parseQuickNote(event?.text);
		if (quick) return saveQuickNote(quick, ctx);
		const text = typeof event?.text === "string" ? event.text.trim() : "";
		if (!text) return;
		void runtime.hook({
			mode: "capture",
			payload: {
				hook_event_name: "UserPromptSubmit",
				prompt: text.slice(0, 8000),
				session_id: sessionId(ctx),
				cwd: ctx?.cwd || "",
				pi_source: src, // rpc text wears the user's voice; the runtime decides what it is worth
			},
		});
		note("capture", `userprompt chars=${text.length} src=${src || "?"}`);
		// Re-rank the provisional block against what this request is about, so the next
		// request (the one that answers it) sees the most relevant memory first.
		void loadBlock(ctx, text);
	});

	pi.on("tool_execution_start", async (event) => {
		if (DISABLED()) return;
		const key = String(event?.toolCallId ?? "");
		if (!key) return;
		const field = pathField(event?.args);
		started.set(key, {
			toolName: String(event?.toolName || ""),
			pathKey: field.key,
			path: field.path,
		});
		if (started.size > 2048) {
			const oldest = started.keys().next().value;
			if (oldest !== undefined) started.delete(oldest);
		}
	});

	// Counterpart of PostToolUse: only calls that succeeded and carry a path. Not awaited, same reason.
	pi.on("tool_execution_end", async (event, ctx) => {
		if (DISABLED()) return;
		const key = String(event?.toolCallId ?? "");
		const begin = started.get(key);
		started.delete(key);
		if (event?.isError) return; // reading a nonexistent file does not mean "touched the file"
		if (!begin?.path) return;   // calls without a path (bash/eval) have nothing to record
		void runtime.hook({
			mode: "capture-tool",
			payload: {
				hook_event_name: "PostToolUse",
				tool_name: begin.toolName || String(event?.toolName || ""),
				tool_input: { [begin.pathKey || "file_path"]: begin.path },
				session_id: sessionId(ctx),
				cwd: ctx?.cwd || "",
			},
		});
		note("capture", `posttool tool=${begin.toolName || event?.toolName} path=${begin.path.slice(0, 200)}`);
	});

	// A compaction summarizes away the transcript, provisional memory included. The accepted/rejected
	// contract matters: a rejected compaction dropped nothing, so re-publishing would only add a copy.
	pi.on("session_compact", (event: SessionCompactEventCompat, ctx) => {
		if (event && event.accepted === false) {
			note("session_compact", `rejected cause=${String(event.rejectionCause || "?").slice(0, 80)}`);
			return;
		}
		note("session_compact", `reason=${event?.reason || "?"}`);
		runtime.detach(wakeArgs()); // gated: the transport never forces a model call
		block = "";
		void loadBlock(ctx);
	});

	// Idempotent cleanup.
	pi.on("session_shutdown", async () => {
		started.clear();
		block = "";
		note("session_shutdown");
	});

	// Provisional memory goes in front of the model here, once per request, from the live store.
	// Declared read-only so the engine can share the live transcript instead of cloning it per turn.
	pi.on("context", (event: ContextEventCompat) => {
		if (DISABLED() || !block) return;
		if (event?.source && event.source !== "agent") return; // a projection (summarizer input) is not the live request
		const messages = event?.messages;
		if (!Array.isArray(messages)) return;
		try {
			return { messages: [...messages, provisionalMessage(block)] };
		} catch {
			return; // a shape we cannot build must not break the request
		}
	}, { mutatesMessages: false });

	// Notification only: senpi may still auto-retry, auto-compact or continue with a queued message.
	pi.on("agent_end", async (event) => {
		const n = Array.isArray(event?.messages) ? event.messages.length : null;
		note("agent_end", `messages=${n}`);
	});

	// Counterpart of the Claude Stop hook: nothing will run automatically after this point. The gates
	// and the budget live in sleepctl; a model call must never block a session, so it is detached.
	pi.on("agent_settled", async (_event, ctx) => {
		if (DISABLED()) return;
		let idle = "?";
		try { idle = String(ctx?.isIdle?.()); } catch { /* older engine */ }
		note("agent_settled", `idle=${idle}`);
		runtime.detach(wakeArgs());
	});

	pi.registerCommand("sleep", {
		description: "Memory cycle: /sleep [status|capture|sleep|mine|nightly|review|promote|replay]",
		handler: async (args, ctx) => {
			const command = parseSleepCommand(args);
			if ("unknown" in command) {
				ctx.ui?.notify?.(`unknown /sleep subcommand: ${command.verb}`, "error");
				return;
			}
			const { verb } = command;
			// The verb and the count, never the values: a capture argument is the human's own text and this
			// log is not redacted (safety.redact runs on the way into the store, not on the way out here).
			note("command", `verb=${verb} argc=${command.argc} cwd=${ctx?.cwd || "?"}`);
			if (command.detached) {
				runtime.detach(command.invocation, command.log);
				ctx.ui?.notify?.(`sleep: ${verb} runs detached, the result is written into ~.sleep/logs`, "info");
				return;
			}
			const out = await runtime.invoke(command.invocation);
			const text = (out.stdout || out.stderr || out.reason || "no output").trim();
			note("command_result", `verb=${verb} ok=${out.ok} ${text.split("\n")[0]}`);
			ctx.ui?.notify?.(text.slice(0, 4000), out.ok ? "info" : "error");
		},
	});
}
