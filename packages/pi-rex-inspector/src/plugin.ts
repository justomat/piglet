/**
 * A pi-subagents inspector plugin for the Rex terminal. It opens the inspector runner in a Rex
 * split beside the Pi pane, and saves a binding so `status` and `close` can find that pane again.
 */

import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

export interface RexResult {
	ok: boolean;
	code: number;
	stdout: string;
	stderr: string;
}

export type RexRunner = (args: string[], options?: { signal?: AbortSignal; timeoutMs?: number }) => Promise<RexResult>;

/** The subset of pi-subagents' inspector types this plugin uses. */
export interface InspectorTarget {
	runId: string;
	asyncDir: string;
	index?: number;
	status: { cwd?: string; state: string };
}
export interface InspectorContext {
	cwd: string;
	signal?: AbortSignal;
	env: Record<string, string | undefined>;
	now?: () => Date;
	target: InspectorTarget;
}
export interface InspectorLaunch {
	executable: string;
	argv: string[];
	displayCommand: string;
}
export interface InspectorResult {
	content: { type: "text"; text: string }[];
	details: { mode: "management"; results: [] };
	isError?: true;
}

export interface RexBinding {
	schemaVersion: 1;
	kind: "rex-inspector";
	runId: string;
	asyncDir: string;
	childIndex?: number;
	blockId: string;
	openedAt: string;
	command: string;
}

export const PLUGIN_NAME = "rex";
/** Rex returns exit code 3 when a block target does not exist. */
const NOT_FOUND = 3;

export function createRexRunner(bin = process.env.REX_BIN ?? "rex"): RexRunner {
	return (args, options = {}) =>
		new Promise((resolve) => {
			execFile(bin, args, { signal: options.signal, timeout: options.timeoutMs ?? 10_000 }, (error, stdout, stderr) => {
				const code = error ? (typeof error.code === "number" ? error.code : -1) : 0;
				resolve({ ok: !error, code, stdout: String(stdout).trim(), stderr: String(stderr).trim() });
			});
		});
}

function result(text: string, isError = false): InspectorResult {
	return { content: [{ type: "text", text }], details: { mode: "management", results: [] }, ...(isError ? { isError: true as const } : {}) };
}

function childLabel(target: InspectorTarget): string {
	return target.index === undefined ? "" : ` child ${target.index}`;
}

/** The block label marks the pane as ours, so a reused or renamed pane is never closed by mistake. */
export function ownerTag(runId: string, index?: number): string {
	return `pi-subagents:${runId}:${index ?? "-"}`;
}

export function bindingPath(asyncDir: string, index?: number): string {
	return path.join(asyncDir, "inspectors", `rex${index === undefined ? "" : `-${index}`}.json`);
}

function parseBinding(value: unknown): RexBinding | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const b = value as Partial<RexBinding>;
	if (b.schemaVersion !== 1 || b.kind !== "rex-inspector") return undefined;
	if (typeof b.runId !== "string" || typeof b.asyncDir !== "string" || typeof b.blockId !== "string") return undefined;
	if (b.childIndex !== undefined && (!Number.isInteger(b.childIndex) || b.childIndex < 0)) return undefined;
	return b as RexBinding;
}

export function readBinding(target: InspectorTarget): RexBinding | undefined {
	try {
		const binding = parseBinding(JSON.parse(fs.readFileSync(bindingPath(target.asyncDir, target.index), "utf8")));
		if (!binding || binding.runId !== target.runId || binding.childIndex !== target.index) return undefined;
		if (fs.realpathSync(binding.asyncDir) !== fs.realpathSync(target.asyncDir)) return undefined;
		return binding;
	} catch {
		return undefined;
	}
}

function writeBinding(binding: RexBinding): void {
	const file = bindingPath(binding.asyncDir, binding.childIndex);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
	fs.writeFileSync(temp, `${JSON.stringify(binding, null, 2)}\n`);
	fs.renameSync(temp, file);
}

function removeBinding(target: InspectorTarget): void {
	fs.rmSync(bindingPath(target.asyncDir, target.index), { force: true });
}

type Probe = { state: "alive" } | { state: "gone" } | { state: "stale" } | { state: "error"; message: string };

async function probe(rex: RexRunner, binding: RexBinding, signal?: AbortSignal): Promise<Probe> {
	const inspected = await rex(["block", "inspect", binding.blockId, "--json"], { signal, timeoutMs: 5_000 });
	if (!inspected.ok) {
		if (inspected.code === NOT_FOUND || /not found/i.test(inspected.stderr)) return { state: "gone" };
		return { state: "error", message: inspected.stderr || `rex exited with code ${inspected.code}` };
	}
	try {
		const label = (JSON.parse(inspected.stdout) as { block?: { label?: string } }).block?.label;
		return label === ownerTag(binding.runId, binding.childIndex) ? { state: "alive" } : { state: "stale" };
	} catch {
		return { state: "error", message: "rex block inspect returned invalid JSON" };
	}
}

function errorText(message: string): string {
	return `Rex inspector error: ${message}`;
}

export function createRexInspectorPlugin(deps: { rex?: RexRunner } = {}) {
	const rex = deps.rex ?? createRexRunner();
	return {
		name: PLUGIN_NAME,
		available: (context: InspectorContext) => Boolean(context.env.REX_BLOCK?.trim()),
		owns: (context: InspectorContext) => readBinding(context.target) !== undefined,

		async open(context: InspectorContext, launch: InspectorLaunch, params: { focus?: boolean }): Promise<InspectorResult> {
			const { target, signal } = context;
			const existing = readBinding(target);
			if (existing) {
				const state = await probe(rex, existing, signal);
				if (state.state === "error") return result(errorText(state.message), true);
				if (state.state === "alive") {
					if (params.focus === true) {
						const focused = await rex(["focus", existing.blockId], { signal, timeoutMs: 5_000 });
						if (!focused.ok) return result(errorText(focused.stderr), true);
					}
					return result(`Rex inspector pane ${existing.blockId} is already open for async run ${target.runId}${childLabel(target)}.`);
				}
			}

			const anchor = context.env.REX_BLOCK?.trim() ?? "";
			const split = await rex(
				[
					"split", "-b", anchor, "--split=right",
					`--focus=${params.focus === true}`,
					"--label", ownerTag(target.runId, target.index),
					"--cwd", target.status.cwd ?? context.cwd,
					"--shell=none", "--json",
					"--", launch.executable, ...launch.argv,
				],
				{ signal, timeoutMs: 15_000 },
			);
			if (!split.ok) return result(errorText(split.stderr || `rex split exited with code ${split.code}`), true);
			let blockId: string | undefined;
			try {
				blockId = (JSON.parse(split.stdout) as { block_ids?: string[] }).block_ids?.[0];
			} catch {
				// Handled below.
			}
			if (!blockId) return result(errorText(`rex split returned no block id ('${split.stdout}').`), true);

			// Cleanup runs without the signal, so an abort cannot leave a pane that nothing tracks.
			if (signal?.aborted) {
				await rex(["block", "close", blockId], { timeoutMs: 5_000 });
				return result(errorText("open was cancelled."), true);
			}
			const binding: RexBinding = {
				schemaVersion: 1,
				kind: "rex-inspector",
				runId: target.runId,
				asyncDir: target.asyncDir,
				...(target.index === undefined ? {} : { childIndex: target.index }),
				blockId,
				openedAt: (context.now?.() ?? new Date()).toISOString(),
				command: launch.displayCommand,
			};
			try {
				writeBinding(binding);
			} catch (error) {
				await rex(["block", "close", blockId], { timeoutMs: 5_000 });
				throw error;
			}
			return result(
				`Opened Rex inspector pane ${blockId} for async run ${target.runId}${childLabel(target)}. Closing the pane does not stop the run.\nControls inside the pane: steer <message>, stop, status. Ctrl-C closes the pane.`,
			);
		},

		async status(context: InspectorContext): Promise<InspectorResult> {
			const { target } = context;
			const binding = readBinding(target);
			if (!binding) return result(`No Rex inspector binding exists for async run ${target.runId}${childLabel(target)}.`);
			const state = await probe(rex, binding, context.signal);
			const where = `Binding: ${bindingPath(target.asyncDir, target.index)}`;
			switch (state.state) {
				case "error":
					return result(errorText(state.message), true);
				case "gone":
					return result(`Rex inspector pane ${binding.blockId} (run ${target.runId}${childLabel(target)}) no longer exists.\n${where}\nRun state: ${target.status.state}`);
				case "stale":
					return result(`Rex pane ${binding.blockId} (run ${target.runId}${childLabel(target)}) exists but no longer carries this run's label.\n${where}\nRun state: ${target.status.state}`);
				default:
					return result(`Rex inspector pane ${binding.blockId} is open for async run ${target.runId}${childLabel(target)}.\nRun state: ${target.status.state}\n${where}`);
			}
		},

		async close(context: InspectorContext): Promise<InspectorResult> {
			const { target } = context;
			const binding = readBinding(target);
			if (!binding) return result(`No Rex inspector binding exists for async run ${target.runId}${childLabel(target)}.`);
			const state = await probe(rex, binding, context.signal);
			if (state.state === "error") return result(errorText(state.message), true);
			if (state.state === "stale") {
				removeBinding(target);
				return result(`Rex pane ${binding.blockId} no longer carries this run's label. Removed the binding and left the pane open.`);
			}
			if (state.state === "alive") {
				const closed = await rex(["block", "close", binding.blockId], { signal: context.signal, timeoutMs: 10_000 });
				if (!closed.ok && closed.code !== NOT_FOUND) return result(errorText(closed.stderr), true);
			}
			removeBinding(target);
			return result(`Closed Rex inspector pane ${binding.blockId} for async run ${target.runId}${childLabel(target)}. The subagent run was not stopped.`);
		},
	};
}
