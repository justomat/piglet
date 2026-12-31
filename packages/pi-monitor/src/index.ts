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

import { type ExtensionAPI, type ExtensionContext, isToolCallEventType } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { DEFAULT_CONFIG, loadConfig, type MonitorConfig } from "./config.ts";
import { monitorNodeIO } from "./monitor-node.ts";
import {
	createMonitorRuntime,
	DEFAULT_TIMEOUT_SECONDS,
	MAX_TIMEOUT_SECONDS,
	type MonitorParams,
	type MonitorSummary,
} from "./monitor-runtime.ts";
import { describeReason, formatDuration, formatWakeMessage, warmingAction } from "./monitor.ts";
import { blockingSleepReason } from "./sleep-guard.ts";

export const MESSAGE_TYPE = "pi-monitor";
const STATUS_KEY = "pi-monitor";
export { DEFAULT_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS };

const text = (value: string) => [{ type: "text" as const, text: value }];

function describeMonitor(monitor: MonitorSummary, now: number): string {
	const age = formatDuration(now - monitor.startedAt);
	const state = monitor.fired
		? `fired ${formatDuration(now - monitor.fired.at)} ago (${describeReason(monitor.fired.reason)})${monitor.exited ? "" : ", process still running"}`
		: `waiting ${age} of ${formatDuration(monitor.timeoutSeconds * 1000)}`;
	const until = monitor.untilSource ? ` until /${monitor.untilSource}/` : "";
	return `${monitor.id}: ${state}${until}\n  $ ${monitor.command}`;
}

export default function piMonitor(pi: ExtensionAPI): void {
	let config: MonitorConfig = DEFAULT_CONFIG;
	let ctxRef: ExtensionContext | undefined;
	const runtime = createMonitorRuntime({
		...monitorNodeIO,
		onWake: (report) => {
			pi.sendMessage(
				{
					customType: MESSAGE_TYPE,
					content: formatWakeMessage(report),
					display: true,
					details: { id: report.id, reason: report.reason, process: report.process },
				},
				{ triggerTurn: true, deliverAs: "followUp" },
			);
		},
		onPendingCount: (count) => {
			if (ctxRef?.hasUI) ctxRef.ui.setStatus(STATUS_KEY, count ? `⏱ ${count} monitor${count === 1 ? "" : "s"}` : undefined);
		},
	});

	pi.on("session_start", (_event, ctx) => {
		ctxRef = ctx;
		const loaded = loadConfig();
		config = loaded.config;
		for (const warning of loaded.warnings) if (ctx.hasUI) ctx.ui.notify(warning, "warning");
	});

	pi.on("session_shutdown", () => {
		ctxRef = undefined;
		runtime.shutdown();
	});

	pi.on("tool_call", (event) => {
		if (!isToolCallEventType("bash", event)) return undefined;
		const timeout = typeof event.input.timeout === "number" ? event.input.timeout : undefined;
		const reason = blockingSleepReason(event.input.command, timeout, config.sleepLimitSeconds);
		return reason ? { block: true, reason } : undefined;
	});

	pi.on("cache_warming_decision", (event, ctx) => {
		const action = warmingAction({
			pending: runtime.pending(),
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
			const { shellPath, shellCommandPrefix } = pi.getSettings();
			const monitor = runtime.start(params, { cwd: ctx.cwd, shellPath, shellCommandPrefix });
			if (typeof monitor === "string") {
				return { content: text(monitor), details: undefined, isError: true };
			}
			const until = monitor.untilSource ? `, or a line matches /${monitor.untilSource}/${monitor.stopOnMatch ? " (then stop it)" : ""}` : "";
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
			const all = runtime.list();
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
			const stopped = runtime.stop(params.id);
			if (!stopped.length) return { content: text(`No monitor ${params.id}.`), details: undefined, isError: true };
			return { content: text(`Stopped ${stopped.join(", ")}.`), details: undefined };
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
