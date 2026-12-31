import { compileUntil, firstMatch, LineSplitter, OutputTail, type PendingWait, type WakeReason, type WakeReport } from "./monitor.ts";

export const DEFAULT_TIMEOUT_SECONDS = 30 * 60;
export const MAX_TIMEOUT_SECONDS = 6 * 60 * 60;
const EXIT_OUTPUT_GRACE_MS = 300;
const FINISHED_KEPT = 20;

export interface MonitorParams {
	command: string;
	until?: string;
	stopOnMatch?: boolean;
	timeout?: number;
	expectedSeconds?: number;
}

export interface ShellContext {
	cwd: string;
	shellPath?: string;
	shellCommandPrefix?: string;
}

export type ShellEvent =
	| { type: "output"; stream: "stdout" | "stderr"; chunk: string }
	| { type: "exit"; code: number | null; signal: string | null }
	| { type: "error"; message: string }
	| { type: "close" };

interface MonitorRuntimeDeps {
	now(): number;
	/** Schedules a callback for later and returns its cancellation function. */
	schedule(delayMs: number, callback: () => void): () => void;
	/** Emits events after returning a function that kills the process tree. */
	startShell(command: string, context: ShellContext, emit: (event: ShellEvent) => void): () => void;
	onWake(report: WakeReport): void;
	onPendingCount(count: number): void;
}

interface StartedMonitor {
	id: string;
	timeoutSeconds: number;
	untilSource?: string;
	stopOnMatch: boolean;
}

export interface MonitorSummary {
	id: string;
	command: string;
	startedAt: number;
	timeoutSeconds: number;
	untilSource?: string;
	fired?: { reason: WakeReason; at: number };
	exited: boolean;
}

interface Monitor extends PendingWait {
	id: string;
	command: string;
	until?: RegExp;
	stopOnMatch: boolean;
	kill: () => void;
	output: { stdout: LineSplitter; stderr: LineSplitter };
	tail: OutputTail;
	end?: Extract<WakeReason, { kind: "exit" | "error" }>;
	fired?: { reason: WakeReason; at: number };
	cancelTimeout?: () => void;
	cancelGrace?: () => void;
}

function cancelTimers(monitor: Monitor): void {
	monitor.cancelTimeout?.();
	monitor.cancelTimeout = undefined;
	monitor.cancelGrace?.();
	monitor.cancelGrace = undefined;
}

function takeOutput(monitor: Monitor, lines: string[]): string | undefined {
	for (const line of lines) monitor.tail.push(line);
	return firstMatch(lines, monitor.until);
}

export function createMonitorRuntime(deps: MonitorRuntimeDeps) {
	const monitors = new Map<string, Monitor>();
	let nextId = 1;
	let active = true;

	function pending(): PendingWait[] {
		return [...monitors.values()]
			.filter((monitor) => !monitor.fired)
			.map(({ startedAt, timeoutSeconds, expectedSeconds }) => ({ startedAt, timeoutSeconds, expectedSeconds }));
	}

	function updatePendingCount(): void {
		let count = 0;
		for (const monitor of monitors.values()) if (!monitor.fired) count++;
		deps.onPendingCount(count);
	}

	function pruneFinished(): void {
		const finished = [...monitors.values()].filter((monitor) => monitor.fired && monitor.end);
		for (const monitor of finished.slice(0, Math.max(0, finished.length - FINISHED_KEPT))) monitors.delete(monitor.id);
	}

	function fire(monitor: Monitor, reason: WakeReason): void {
		if (monitor.fired || !monitors.has(monitor.id)) return;
		const at = deps.now();
		monitor.fired = { reason, at };
		cancelTimers(monitor);
		const kill = !monitor.end && (reason.kind === "timeout" || (reason.kind === "match" && monitor.stopOnMatch));
		if (kill) monitor.kill();
		pruneFinished();
		deps.onWake({
			id: monitor.id,
			command: monitor.command,
			reason: { ...reason },
			elapsedMs: at - monitor.startedAt,
			process: monitor.end ? "ended" : kill ? "stopped" : "running",
			tail: [...monitor.tail.lines()],
			totalLines: monitor.tail.count,
		});
		updatePendingCount();
	}

	function finish(monitor: Monitor): void {
		if (!monitor.end || monitor.fired || !monitors.has(monitor.id)) return;
		const match = takeOutput(monitor, [...monitor.output.stdout.flush(), ...monitor.output.stderr.flush()]);
		fire(monitor, match === undefined ? monitor.end : { kind: "match", line: match });
	}

	function onShellEvent(monitor: Monitor, event: ShellEvent): void {
		if (!monitors.has(monitor.id)) return;
		switch (event.type) {
			case "output": {
				if (monitor.fired) return;
				const match = takeOutput(monitor, monitor.output[event.stream].push(event.chunk));
				if (match !== undefined) fire(monitor, { kind: "match", line: match });
				break;
			}
			case "error":
			case "exit":
				monitor.end = event.type === "exit"
					? { kind: "exit", code: event.code, signal: event.signal }
					: { kind: "error", message: event.message };
				if (monitor.fired) {
					pruneFinished();
				} else if (event.type === "error") {
					finish(monitor);
				} else {
					// Exit beat the deadline. Drain the pipes, but bound the wait for inherited pipes.
					monitor.cancelTimeout?.();
					monitor.cancelTimeout = undefined;
					monitor.cancelGrace = deps.schedule(EXIT_OUTPUT_GRACE_MS, () => finish(monitor));
				}
				break;
			case "close":
				finish(monitor);
				break;
		}
	}

	function start(params: MonitorParams, context: ShellContext): StartedMonitor | string {
		if (!active) return "Cannot start a monitor after shutdown.";
		const until = params.until === undefined ? undefined : compileUntil(params.until);
		if (typeof until === "string") return until;
		const timeoutSeconds = Math.min(params.timeout ?? DEFAULT_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS);
		const kill = deps.startShell(params.command, context, (event) => onShellEvent(monitor, event));
		const monitor: Monitor = {
			id: `m${nextId++}`,
			command: params.command,
			startedAt: deps.now(),
			timeoutSeconds,
			expectedSeconds: params.expectedSeconds,
			until,
			stopOnMatch: params.stopOnMatch ?? false,
			kill,
			output: { stdout: new LineSplitter(), stderr: new LineSplitter() },
			tail: new OutputTail(),
		};
		monitors.set(monitor.id, monitor);
		monitor.cancelTimeout = deps.schedule(timeoutSeconds * 1000, () => fire(monitor, { kind: "timeout" }));
		updatePendingCount();
		return { id: monitor.id, timeoutSeconds, untilSource: until?.source, stopOnMatch: monitor.stopOnMatch };
	}

	function list(): MonitorSummary[] {
		return [...monitors.values()].map((monitor) => ({
			id: monitor.id,
			command: monitor.command,
			startedAt: monitor.startedAt,
			timeoutSeconds: monitor.timeoutSeconds,
			untilSource: monitor.until?.source,
			fired: monitor.fired && { at: monitor.fired.at, reason: { ...monitor.fired.reason } },
			exited: monitor.end !== undefined,
		}));
	}

	function remove(monitor: Monitor): void {
		monitors.delete(monitor.id);
		cancelTimers(monitor);
		if (!monitor.end) monitor.kill();
	}

	function stop(id: string): string[] {
		const monitor = monitors.get(id);
		const targets = id === "all" ? [...monitors.values()] : monitor ? [monitor] : [];
		for (const target of targets) remove(target);
		if (targets.length) updatePendingCount();
		return targets.map((target) => target.id);
	}

	function shutdown(): void {
		active = false;
		for (const monitor of monitors.values()) remove(monitor);
	}

	return { start, stop, list, pending, shutdown };
}
