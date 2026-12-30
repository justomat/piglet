/**
 * pi-monitor: background monitors that wake the agent, instead of blocking `sleep` and polling bash calls.
 *
 * - `monitor` starts a shell command in the background and returns at once. When the process exits, a line
 *   matches `until`, or `timeout` passes, a follow-up message with the output tail wakes the agent.
 * - `monitor_list` and `monitor_stop` show and stop monitors.
 * - A `tool_call` guard blocks bash calls that only sleep for a long time.
 * - While a monitor is pending and the session is idle, prompt-cache warming is kept on.
 * - Every monitor process is killed when the session shuts down.
 */

import { type ChildProcess, spawn } from "node:child_process";
import {
	type ExtensionAPI,
	type ExtensionContext,
	getShellConfig,
	isToolCallEventType,
	SHELL_COMMAND_ENV_VAR,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { DEFAULT_CONFIG, loadConfig, type MonitorConfig } from "./config.ts";
import {
	compileUntil,
	describeReason,
	firstMatch,
	formatDuration,
	formatWakeMessage,
	LineSplitter,
	OutputTail,
	type WakeReason,
	warmingAction,
} from "./monitor.ts";
import { blockingSleepReason } from "./sleep-guard.ts";

export const MESSAGE_TYPE = "pi-monitor";
const STATUS_KEY = "pi-monitor";

export const DEFAULT_TIMEOUT_SECONDS = 30 * 60;
export const MAX_TIMEOUT_SECONDS = 6 * 60 * 60;
/** After the process exits, wait this long for the last output before firing. */
const EXIT_OUTPUT_GRACE_MS = 300;
/** Fired monitors kept for `monitor_list`. */
const FINISHED_KEPT = 20;

interface Monitor {
	id: string;
	command: string;
	startedAt: number;
	timeoutSeconds: number;
	expectedSeconds?: number;
	until?: RegExp;
	stopOnMatch: boolean;
	child: ChildProcess;
	tail: OutputTail;
	/** Set once the wake message is sent. */
	fired?: { reason: WakeReason; at: number };
	/** Set once the process is gone. */
	exited: boolean;
	timer?: NodeJS.Timeout;
}

/** Kills the process group of a detached shell, or the process tree on Windows. */
function killTree(pid: number): void {
	if (process.platform === "win32") {
		const killer = spawn("taskkill", ["/F", "/T", "/PID", String(pid)], { stdio: "ignore", windowsHide: true });
		killer.once("error", () => {});
		return;
	}
	try {
		process.kill(-pid, "SIGKILL");
	} catch {
		try {
			process.kill(pid, "SIGKILL");
		} catch {
			// Already gone.
		}
	}
}

function startShell(command: string, cwd: string, shellPath: string | undefined): ChildProcess {
	const shell = getShellConfig(shellPath);
	const transport = shell.commandTransport ?? "argv";
	const child = spawn(shell.shell, transport === "argv" ? [...shell.args, command] : shell.args, {
		cwd,
		detached: process.platform !== "win32",
		env: transport === "env" ? { ...process.env, [SHELL_COMMAND_ENV_VAR]: command } : process.env,
		stdio: [transport === "stdin" ? "pipe" : "ignore", "pipe", "pipe"],
		windowsHide: true,
	});
	if (transport === "stdin") {
		child.stdin?.on("error", () => {});
		child.stdin?.end(command);
	}
	return child;
}

const text = (value: string) => [{ type: "text" as const, text: value }];

function describeMonitor(monitor: Monitor, now: number): string {
	const age = formatDuration(now - monitor.startedAt);
	const state = monitor.fired
		? `fired ${formatDuration(now - monitor.fired.at)} ago (${describeReason(monitor.fired.reason)})${monitor.exited ? "" : ", process still running"}`
		: `waiting ${age} of ${formatDuration(monitor.timeoutSeconds * 1000)}`;
	const until = monitor.until ? ` until /${monitor.until.source}/` : "";
	return `${monitor.id}: ${state}${until}\n  $ ${monitor.command}`;
}

export default function piMonitor(pi: ExtensionAPI): void {
	const monitors = new Map<string, Monitor>();
	let nextId = 1;
	let config: MonitorConfig = DEFAULT_CONFIG;
	let ctxRef: ExtensionContext | undefined;
	let active = true;

	const pending = () => [...monitors.values()].filter((monitor) => !monitor.fired);

	const updateStatus = () => {
		if (!active || !ctxRef?.hasUI) return;
		const count = pending().length;
		ctxRef.ui.setStatus(STATUS_KEY, count ? `⏱ ${count} monitor${count === 1 ? "" : "s"}` : undefined);
	};

	const pruneFinished = () => {
		const finished = [...monitors.values()].filter((monitor) => monitor.fired && monitor.exited);
		for (const monitor of finished.slice(0, Math.max(0, finished.length - FINISHED_KEPT))) monitors.delete(monitor.id);
	};

	const stopProcess = (monitor: Monitor) => {
		if (!monitor.exited && monitor.child.pid) killTree(monitor.child.pid);
	};

	const fire = (monitor: Monitor, reason: WakeReason) => {
		// A monitor removed by monitor_stop or shutdown still gets its exit event; it must not wake the agent.
		if (monitor.fired || !active || monitors.get(monitor.id) !== monitor) return;
		monitor.fired = { reason, at: Date.now() };
		clearTimeout(monitor.timer);
		const kill = reason.kind === "timeout" || (reason.kind === "match" && monitor.stopOnMatch);
		if (kill) stopProcess(monitor);
		const processState = monitor.exited ? "ended" : kill ? "stopped" : "running";
		pi.sendMessage(
			{
				customType: MESSAGE_TYPE,
				content: formatWakeMessage({
					id: monitor.id,
					command: monitor.command,
					reason,
					elapsedMs: monitor.fired.at - monitor.startedAt,
					process: processState,
					tail: monitor.tail.lines(),
					totalLines: monitor.tail.count,
				}),
				display: true,
				details: { id: monitor.id, reason, process: processState },
			},
			{ triggerTurn: true, deliverAs: "followUp" },
		);
		pruneFinished();
		updateStatus();
	};

	const start = (params: MonitorParams, cwd: string): Monitor | string => {
		let until: RegExp | undefined;
		if (params.until !== undefined) {
			const compiled = compileUntil(params.until);
			if (typeof compiled === "string") return compiled;
			until = compiled;
		}
		const timeoutSeconds = Math.min(params.timeout ?? DEFAULT_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS);
		const settings = pi.getSettings();
		// Same as the built-in bash tool: the shellCommandPrefix setting runs before the command.
		const script = settings.shellCommandPrefix ? `${settings.shellCommandPrefix}\n${params.command}` : params.command;
		const child = startShell(script, cwd, settings.shellPath);
		const monitor: Monitor = {
			id: `m${nextId++}`,
			command: params.command,
			startedAt: Date.now(),
			timeoutSeconds,
			...(params.expectedSeconds !== undefined ? { expectedSeconds: params.expectedSeconds } : {}),
			...(until ? { until } : {}),
			stopOnMatch: params.stopOnMatch ?? false,
			child,
			tail: new OutputTail(),
			exited: false,
		};
		monitors.set(monitor.id, monitor);

		const stdout = new LineSplitter();
		const stderr = new LineSplitter();
		const take = (lines: string[]) => {
			for (const line of lines) monitor.tail.push(line);
			const matched = monitor.fired ? undefined : firstMatch(lines, monitor.until);
			if (matched !== undefined) fire(monitor, { kind: "match", line: matched });
		};
		child.stdout?.setEncoding("utf8").on("data", (chunk: string) => take(stdout.push(chunk)));
		child.stderr?.setEncoding("utf8").on("data", (chunk: string) => take(stderr.push(chunk)));

		let exitReason: WakeReason | undefined;
		const finish = () => {
			if (!exitReason) return;
			take([...stdout.flush(), ...stderr.flush()]);
			fire(monitor, exitReason);
			updateStatus();
		};
		child.once("error", (error) => {
			monitor.exited = true;
			exitReason = { kind: "error", message: error.message };
			finish();
		});
		child.once("exit", (code, signal) => {
			monitor.exited = true;
			exitReason = { kind: "exit", code, signal };
			// Output can still arrive after exit; `close` fires when it ends, unless a background child holds the pipes.
			setTimeout(finish, EXIT_OUTPUT_GRACE_MS).unref();
		});
		child.once("close", finish);

		monitor.timer = setTimeout(() => fire(monitor, { kind: "timeout" }), timeoutSeconds * 1000);
		monitor.timer.unref();
		updateStatus();
		return monitor;
	};

	const shutdown = () => {
		active = false;
		for (const monitor of monitors.values()) {
			clearTimeout(monitor.timer);
			stopProcess(monitor);
		}
		monitors.clear();
		ctxRef = undefined;
	};

	pi.on("session_start", (_event, ctx) => {
		ctxRef = ctx;
		const loaded = loadConfig();
		config = loaded.config;
		for (const warning of loaded.warnings) if (ctx.hasUI) ctx.ui.notify(warning, "warning");
	});

	pi.on("session_shutdown", () => shutdown());

	pi.on("tool_call", (event) => {
		if (!isToolCallEventType("bash", event)) return undefined;
		const timeout = typeof event.input.timeout === "number" ? event.input.timeout : undefined;
		const reason = blockingSleepReason(event.input.command, timeout, config.sleepLimitSeconds);
		return reason ? { block: true, reason } : undefined;
	});

	pi.on("cache_warming_decision", (event, ctx) => {
		const action = warmingAction({
			pending: pending(),
			idle: ctx.isIdle(),
			now: Date.now(),
			warmCost: event.warmCost,
			missCost: event.missCost,
		});
		return action ? { action } : undefined;
	});

	pi.registerTool({
		name: "monitor",
		label: "Monitor",
		description:
			"Start a shell command in the background (in the working directory) and return at once with a monitor id. " +
			"A follow-up message wakes you when the command exits, when a stdout or stderr line matches `until`, or when `timeout` passes " +
			"(the process is then killed). The message gives the reason, the elapsed time and the last output lines. " +
			"Use it to wait for CI runs, deploys, builds, servers, log lines or a fixed delay instead of a blocking bash call with sleep or a polling loop. " +
			"After starting a monitor, end your turn unless you have other work; do not poll it.",
		promptSnippet: "Wait for a long-running command, log line or delay in the background and get woken when it fires",
		promptGuidelines: [
			"Use monitor instead of bash for any wait longer than a few minutes: `sleep N`, polling loops, `gh run watch`, waiting for a deploy or log line.",
			"Give monitor a command that exits when the work is done (it can be a polling loop), or a stream such as `tail -n 0 -F file` with an `until` regex; set stopOnMatch for streams.",
			"After starting a monitor, end your turn or do other work; a monitor message wakes you. Do not sleep or poll to wait for it.",
			"Use monitor_stop to kill a monitor you no longer need, and monitor_list to see running monitors.",
		],
		parameters: monitorSchema,
		async execute(_toolCallId, params: MonitorParams, _signal, _onUpdate, ctx) {
			ctxRef = ctx;
			const monitor = start(params, ctx.cwd);
			if (typeof monitor === "string") {
				return { content: text(monitor), details: undefined, isError: true };
			}
			const until = monitor.until ? `, or a line matches /${monitor.until.source}/${monitor.stopOnMatch ? " (then stop it)" : ""}` : "";
			return {
				content: text(
					`Started monitor ${monitor.id}. It fires when the process exits${until}, or after ${formatDuration(monitor.timeoutSeconds * 1000)}. ` +
						"A message will wake you; end your turn now unless you have other work.",
				),
				details: { id: monitor.id },
			};
		},
	});

	pi.registerTool({
		name: "monitor_list",
		label: "Monitor list",
		description: "List background monitors started with monitor: id, state, wait condition and command.",
		parameters: Type.Object({}),
		async execute() {
			const now = Date.now();
			const all = [...monitors.values()];
			const body = all.length ? all.map((monitor) => describeMonitor(monitor, now)).join("\n") : "No monitors.";
			return { content: text(body), details: undefined };
		},
	});

	pi.registerTool({
		name: "monitor_stop",
		label: "Monitor stop",
		description: "Stop a background monitor: kill its process and cancel its wake message. Use id \"all\" to stop every monitor.",
		parameters: Type.Object({ id: Type.String({ description: 'Monitor id such as "m1", or "all".' }) }),
		async execute(_toolCallId, params: { id: string }) {
			const targets = params.id === "all" ? [...monitors.values()] : [monitors.get(params.id)].filter((m) => m !== undefined);
			if (!targets.length) return { content: text(`No monitor ${params.id}.`), details: undefined, isError: true };
			for (const monitor of targets) {
				clearTimeout(monitor.timer);
				stopProcess(monitor);
				monitors.delete(monitor.id);
			}
			updateStatus();
			return { content: text(`Stopped ${targets.map((monitor) => monitor.id).join(", ")}.`), details: undefined };
		},
	});
}

const monitorSchema = Type.Object({
	command: Type.String({ description: "Shell command to run in the background, in the working directory." }),
	until: Type.Optional(
		Type.String({ description: "JavaScript regex tested on each stdout and stderr line; the first match fires the monitor. Without it, only exit or timeout fire." }),
	),
	stopOnMatch: Type.Optional(Type.Boolean({ description: "Kill the process when `until` matches. Default false." })),
	timeout: Type.Optional(
		Type.Number({
			exclusiveMinimum: 0,
			maximum: MAX_TIMEOUT_SECONDS,
			description: `Seconds before the monitor fires anyway and kills the process. Default ${DEFAULT_TIMEOUT_SECONDS}, max ${MAX_TIMEOUT_SECONDS}.`,
		}),
	),
	expectedSeconds: Type.Optional(
		Type.Number({
			minimum: 0,
			description: "Your estimate of how long until the monitor fires. Over about 55 minutes, the prompt cache is not kept warm while waiting.",
		}),
	),
});

interface MonitorParams {
	command: string;
	until?: string;
	stopOnMatch?: boolean;
	timeout?: number;
	expectedSeconds?: number;
}
