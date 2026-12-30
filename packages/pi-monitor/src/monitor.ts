/** Pure parts of a monitor: output lines and tail, wake reasons, the wake message and the cache warming decision. */

/** Lines kept in a monitor's output tail. */
export const TAIL_LINES = 40;
/** Characters kept of one line. */
export const MAX_LINE_CHARS = 400;
/** A partial line longer than this is emitted as a line, so a stream without newlines cannot grow memory. */
const MAX_PARTIAL_CHARS = 16_384;

/** Pi stops forced warming past this expected wait: a prompt cache entry lives at most one hour. */
export const WARM_HORIZON_SECONDS = 55 * 60;

const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

export function stripAnsi(text: string): string {
	return text.replace(ANSI, "");
}

/** Splits a byte stream's text into lines. `\n`, `\r\n` and a lone `\r` (progress bars) end a line; blank lines are dropped. */
export class LineSplitter {
	private partial = "";

	push(chunk: string): string[] {
		const parts = (this.partial + chunk).split(/\r\n|\n|\r/);
		this.partial = parts.pop() ?? "";
		if (this.partial.length > MAX_PARTIAL_CHARS) {
			parts.push(this.partial);
			this.partial = "";
		}
		return clean(parts);
	}

	flush(): string[] {
		const rest = this.partial;
		this.partial = "";
		return clean([rest]);
	}
}

function clean(lines: string[]): string[] {
	return lines.map((line) => stripAnsi(line).trimEnd()).filter((line) => line.length > 0);
}

/** The last `TAIL_LINES` lines, each cut to `MAX_LINE_CHARS`. */
export class OutputTail {
	private readonly kept: string[] = [];
	private readonly limit: number;
	private total = 0;

	constructor(limit = TAIL_LINES) {
		this.limit = limit;
	}

	push(line: string): void {
		this.total++;
		this.kept.push(line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}…` : line);
		if (this.kept.length > this.limit) this.kept.shift();
	}

	lines(): readonly string[] {
		return this.kept;
	}

	/** Lines seen in total, kept or not. */
	get count(): number {
		return this.total;
	}
}

/** Compiles an `until` pattern, or explains why it is not a valid JavaScript regular expression. */
export function compileUntil(pattern: string): RegExp | string {
	try {
		return new RegExp(pattern);
	} catch (error) {
		return `Invalid until regex ${JSON.stringify(pattern)}: ${error instanceof Error ? error.message : String(error)}`;
	}
}

/** The first line that matches `until`, or undefined. Without `until`, no line matches. */
export function firstMatch(lines: readonly string[], until: RegExp | undefined): string | undefined {
	return until ? lines.find((line) => until.test(line)) : undefined;
}

export type WakeReason =
	| { kind: "exit"; code: number | null; signal: string | null }
	| { kind: "match"; line: string }
	| { kind: "timeout" }
	| { kind: "error"; message: string };

export function describeReason(reason: WakeReason): string {
	switch (reason.kind) {
		case "exit":
			return reason.signal ? `process killed by ${reason.signal}` : `process exited with code ${reason.code ?? "unknown"}`;
		case "match":
			return `output matched: ${reason.line}`;
		case "timeout":
			return "timeout reached";
		case "error":
			return `process failed to start: ${reason.message}`;
	}
}

export function formatDuration(ms: number): string {
	const total = Math.max(0, Math.round(ms / 1000));
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = total % 60;
	if (h) return `${h}h ${m}m`;
	if (m) return `${m}m ${s}s`;
	return `${s}s`;
}

export interface WakeReport {
	id: string;
	command: string;
	reason: WakeReason;
	elapsedMs: number;
	/** What happened to the process: it already ended, was stopped by pi-monitor, or still runs. */
	process: "ended" | "stopped" | "running";
	tail: readonly string[];
	totalLines: number;
}

/** The message that wakes the agent. */
export function formatWakeMessage(report: WakeReport): string {
	const processLine = {
		ended: "Process: ended.",
		stopped: "Process: stopped by pi-monitor.",
		running: `Process: still running. Stop it with monitor_stop({ id: "${report.id}" }) when you no longer need it.`,
	}[report.process];
	const shown = report.tail.length;
	const header =
		shown === 0
			? "Output: (none)"
			: shown < report.totalLines
				? `Output (last ${shown} of ${report.totalLines} lines):`
				: `Output (${shown} lines):`;
	return [
		`Monitor ${report.id} fired after ${formatDuration(report.elapsedMs)}: ${describeReason(report.reason)}.`,
		`Command: ${report.command}`,
		processLine,
		header,
		...report.tail,
	].join("\n");
}

/** The timing of a monitor that has not fired yet. */
export interface PendingWait {
	startedAt: number;
	timeoutSeconds: number;
	expectedSeconds?: number;
}

/** Seconds until the monitor is expected to fire: the `expectedSeconds` hint, capped by the timeout. 0 without a hint. */
export function expectedRemainingSeconds(wait: PendingWait, now: number): number {
	if (wait.expectedSeconds === undefined) return 0;
	const elapsed = (now - wait.startedAt) / 1000;
	return Math.max(0, Math.min(wait.expectedSeconds, wait.timeoutSeconds) - elapsed);
}

export interface WarmingInput {
	pending: readonly PendingWait[];
	idle: boolean;
	now: number;
	/** Pi's cost of this refresh, and the extra cost of the next request if the cache entry is lost. */
	warmCost: number;
	missCost: number;
}

/**
 * "warm" when the session is idle and a pending monitor is expected to wake it within `WARM_HORIZON_SECONDS`, so
 * the next request is near certain, and keeping the cache costs less than losing it. Undefined keeps Pi's decision.
 */
export function warmingAction(input: WarmingInput): "warm" | undefined {
	if (!input.idle || input.missCost <= input.warmCost) return undefined;
	const soon = input.pending.some((wait) => expectedRemainingSeconds(wait, input.now) <= WARM_HORIZON_SECONDS);
	return soon ? "warm" : undefined;
}
