import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import piMonitor from "../src/index.ts";

interface Sent {
	message: { customType: string; content: string; details?: unknown };
	options?: { triggerTurn?: boolean; deliverAs?: string };
}

type Handler = (event: unknown, ctx: unknown) => unknown;
type Execute = (id: string, params: unknown, signal: undefined, onUpdate: undefined, ctx: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>;

function harness(settings: { shellCommandPrefix?: string } = {}) {
	const handlers = new Map<string, Handler>();
	const tools = new Map<string, Execute>();
	const sent: Sent[] = [];
	let wake: (() => void) | undefined;
	const pi = {
		on: (event: string, handler: Handler) => handlers.set(event, handler),
		registerTool: (tool: { name: string; execute: Execute }) => tools.set(tool.name, tool.execute),
		sendMessage: (message: Sent["message"], options: Sent["options"]) => {
			sent.push({ message, options });
			wake?.();
		},
		getSettings: () => settings,
	};
	piMonitor(pi as never);
	let idle = true;
	const ctx = { cwd: process.cwd(), hasUI: false, isIdle: () => idle };
	const call = async (name: string, params: unknown) => {
		const result = await tools.get(name)?.("call", params, undefined, undefined, ctx);
		assert.ok(result, `tool ${name}`);
		return { text: result.content.map((part) => part.text).join(""), isError: result.isError === true };
	};
	const nextMessage = (count: number) =>
		new Promise<Sent>((resolve) => {
			const check = () => {
				const message = sent[count - 1];
				if (message) resolve(message);
			};
			wake = check;
			check();
		});
	const emit = (event: string, payload: unknown) => handlers.get(event)?.(payload, ctx);
	const setIdle = (value: boolean) => {
		idle = value;
	};
	return { call, nextMessage, emit, setIdle, sent };
}

const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

test("monitor passes Pi's command prefix to the shell and wakes with exit code and output", async () => {
	const h = harness({ shellCommandPrefix: "export MONITOR_RESULT=done" });
	const started = await h.call("monitor", { command: 'printf %s "$MONITOR_RESULT"' });
	assert.match(started.text, /Started monitor m1/);
	assert.match((await h.call("monitor_list", {})).text, /m1: waiting/);
	const { message, options } = await h.nextMessage(1);
	assert.deepEqual(options, { triggerTurn: true, deliverAs: "followUp" });
	assert.equal(message.customType, "pi-monitor");
	assert.match(message.content, /^Monitor m1 fired after .*: process exited with code 0\./);
	assert.match(message.content, /Process: ended\.\nOutput \(1 lines\):\ndone$/);
	h.emit("session_shutdown", {});
});

test("until fires on a matching stderr line and stopOnMatch kills the process", async () => {
	const h = harness();
	await h.call("monitor", { command: "echo starting; echo READY >&2; sleep 30", until: "READY", stopOnMatch: true });
	const { message } = await h.nextMessage(1);
	assert.match(message.content, /output matched: READY/);
	assert.match(message.content, /Process: stopped by pi-monitor\./);
	h.emit("session_shutdown", {});
});

test("timeout fires and kills the process", async () => {
	const h = harness();
	await h.call("monitor", { command: "echo waiting; sleep 30", timeout: 0.5 });
	const { message } = await h.nextMessage(1);
	assert.match(message.content, /timeout reached/);
	assert.match(message.content, /waiting/);
	h.emit("session_shutdown", {});
});

test("an invalid until regex is a tool error", async () => {
	const h = harness();
	const result = await h.call("monitor", { command: "true", until: "(" });
	assert.ok(result.isError);
	assert.match(result.text, /Invalid until regex/);
});

test("monitor_stop and session_shutdown kill live shell processes without another wake", async (t) => {
	const h = harness();
	t.after(() => { h.emit("session_shutdown", {}); });
	const startLiveShell = async (count: number, command: string) => {
		await h.call("monitor", { command, until: "^\\d+$" });
		const { message } = await h.nextMessage(count);
		const pid = Number(/\n(\d+)$/m.exec(message.content)?.[1]);
		assert.ok(alive(pid));
		return pid;
	};
	const stopped = await startLiveShell(1, "sleep 30 & echo $$; sleep 30");
	assert.match((await h.call("monitor_stop", { id: "m1" })).text, /Stopped m1/);
	assert.ok((await h.call("monitor_stop", { id: "m9" })).isError);
	await h.call("monitor", { command: "sleep 30" });
	const shutdown = await startLiveShell(2, "echo $$; sleep 30");
	h.emit("session_shutdown", {});

	const deadline = Date.now() + 2_000;
	while ((alive(stopped) || alive(shutdown)) && Date.now() < deadline) await delay(10);
	assert.ok(!alive(stopped), "monitor_stop killed the shell");
	assert.ok(!alive(shutdown), "shutdown killed the shell");
	assert.equal(h.sent.length, 2);
});

test("tool_call blocks a long bash sleep only", () => {
	const h = harness();
	const block = h.emit("tool_call", { type: "tool_call", toolName: "bash", toolCallId: "1", input: { command: "sleep 600" } });
	assert.deepEqual(Object.keys(block as object), ["block", "reason"]);
	assert.ok(h.emit("tool_call", { type: "tool_call", toolName: "bash", toolCallId: "4", input: { command: "sleep 600", timeout: null } }));
	assert.equal(h.emit("tool_call", { type: "tool_call", toolName: "bash", toolCallId: "2", input: { command: "sleep 5" } }), undefined);
	assert.equal(h.emit("tool_call", { type: "tool_call", toolName: "read", toolCallId: "3", input: { path: "x" } }), undefined);
});

test("cache_warming_decision warms only while a monitor is pending and the session is idle", async () => {
	const h = harness();
	const decision = { type: "cache_warming_decision", warmCost: 0.01, missCost: 0.5, continuationProbability: 0.15, action: "stop" };
	assert.equal(h.emit("cache_warming_decision", decision), undefined);
	await h.call("monitor", { command: "sleep 30" });
	assert.deepEqual(h.emit("cache_warming_decision", decision), { action: "warm" });
	h.setIdle(false);
	assert.equal(h.emit("cache_warming_decision", decision), undefined);
	h.setIdle(true);
	await h.call("monitor_stop", { id: "all" });
	assert.equal(h.emit("cache_warming_decision", decision), undefined);
	await h.call("monitor", { command: "sleep 30", expectedSeconds: 7200, timeout: 21600 });
	assert.equal(h.emit("cache_warming_decision", decision), undefined);
	h.emit("session_shutdown", {});
});
