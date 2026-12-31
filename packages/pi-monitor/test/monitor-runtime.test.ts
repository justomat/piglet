import assert from "node:assert/strict";
import test from "node:test";
import type { WakeReport } from "../src/monitor.ts";
import { createMonitorRuntime, type ShellEvent } from "../src/monitor-runtime.ts";

function harness() {
	let now = 0;
	const scheduled = new Map<() => void, number>();
	const processes: { emit: (event: ShellEvent) => void; kills: number }[] = [];
	const wakes: WakeReport[] = [];
	const counts: number[] = [];
	const runtime = createMonitorRuntime({
		now: () => now,
		schedule: (delayMs, callback) => {
			scheduled.set(callback, now + delayMs);
			return () => {
				scheduled.delete(callback);
			};
		},
		startShell: (_command, _context, emit) => {
			const child = { emit, kills: 0 };
			processes.push(child);
			return () => {
				child.kills++;
			};
		},
		onWake: (wake) => wakes.push(wake),
		onPendingCount: (count) => counts.push(count),
	});
	const advance = (ms: number) => {
		const end = now + ms;
		for (;;) {
			const next = [...scheduled].sort(([, a], [, b]) => a - b)[0];
			if (!next || next[1] > end) break;
			const [callback, at] = next;
			now = at;
			scheduled.delete(callback);
			callback();
		}
		now = end;
	};
	const start = (params: Partial<Parameters<typeof runtime.start>[0]> = {}) => {
		const result = runtime.start({ command: "work", ...params }, { cwd: "/work" });
		assert.equal(typeof result, "object");
		const child = processes.at(-1);
		assert.ok(child);
		return child;
	};
	return { runtime, start, advance, wakes, counts, scheduled };
}

const exit = { type: "exit", code: 0, signal: null } as const;
const close = { type: "close" } as const;

test("an exit before the deadline lets a final partial line match during output grace", () => {
	const h = harness();
	const child = h.start({ until: "READY", stopOnMatch: true, timeout: 1 });
	child.emit({ type: "output", stream: "stdout", chunk: "starting\n" });
	h.advance(900);
	child.emit(exit);
	h.advance(200);
	assert.deepEqual(h.wakes, []);
	assert.equal(h.runtime.pending().length, 1);
	child.emit({ type: "output", stream: "stderr", chunk: "READY" });
	child.emit(close);
	h.advance(1_000);
	assert.deepEqual(h.wakes, [{
		id: "m1",
		command: "work",
		reason: { kind: "match", line: "READY" },
		elapsedMs: 1_100,
		process: "ended",
		tail: ["starting", "READY"],
		totalLines: 2,
	}]);
	assert.equal(child.kills, 0);
	assert.deepEqual(h.counts, [1, 0]);
	assert.equal(h.scheduled.size, 0);
});

test("a match while running clears the deadline and wakes only once", () => {
	const h = harness();
	const child = h.start({ until: "READY", timeout: 1, expectedSeconds: 2 });
	assert.deepEqual(h.runtime.pending(), [{ startedAt: 0, timeoutSeconds: 1, expectedSeconds: 2 }]);
	child.emit({ type: "output", stream: "stdout", chunk: "READY\nREADY again\n" });
	h.advance(1_500);
	assert.deepEqual(h.wakes.map(({ reason, process }) => ({ reason, process })), [
		{ reason: { kind: "match", line: "READY" }, process: "running" },
	]);
	assert.equal(h.runtime.pending().length, 0);
	assert.equal(h.runtime.list()[0]?.exited, false);
	assert.equal(child.kills, 0);
	child.emit(exit);
	child.emit(close);
	assert.equal(h.runtime.list()[0]?.exited, true);
	assert.equal(h.wakes.length, 1);
});

test("a deadline that wins stops the process and ignores a later match and exit", () => {
	const h = harness();
	const child = h.start({ until: "READY", timeout: 1 });
	child.emit({ type: "output", stream: "stdout", chunk: "waiting\n" });
	h.advance(1_000);
	child.emit({ type: "output", stream: "stderr", chunk: "READY\n" });
	child.emit(exit);
	child.emit(close);
	h.advance(1_000);
	assert.deepEqual(h.wakes, [{
		id: "m1",
		command: "work",
		reason: { kind: "timeout" },
		elapsedMs: 1_000,
		process: "stopped",
		tail: ["waiting"],
		totalLines: 1,
	}]);
	assert.equal(child.kills, 1);
	assert.deepEqual(h.counts, [1, 0]);
	assert.equal(h.scheduled.size, 0);
});

test("an exit still wakes after bounded output grace when the pipes stay open", () => {
	const h = harness();
	const child = h.start();
	child.emit({ type: "output", stream: "stdout", chunk: "no newline" });
	child.emit({ type: "exit", code: 7, signal: null });
	h.advance(299);
	assert.deepEqual(h.wakes, []);
	h.advance(1);
	child.emit(close);
	assert.deepEqual(h.wakes, [{
		id: "m1",
		command: "work",
		reason: { kind: "exit", code: 7, signal: null },
		elapsedMs: 300,
		process: "ended",
		tail: ["no newline"],
		totalLines: 1,
	}]);
});

test("a shell launch error wakes immediately without leaving a deadline", () => {
	const h = harness();
	const child = h.start();
	child.emit({ type: "error", message: "spawn failed" });
	child.emit(close);
	assert.deepEqual(h.wakes.map(({ reason, process }) => ({ reason, process })), [
		{ reason: { kind: "error", message: "spawn failed" }, process: "ended" },
	]);
	assert.equal(h.scheduled.size, 0);
	assert.equal(child.kills, 0);
});

test("stopping one monitor during output grace suppresses its wake but leaves others pending", () => {
	const h = harness();
	const stopped = h.start({ until: "READY", timeout: 1 });
	h.start({ timeout: 2 });
	stopped.emit(exit);
	assert.deepEqual(h.runtime.stop("m1"), ["m1"]);
	stopped.emit({ type: "output", stream: "stdout", chunk: "READY\n" });
	stopped.emit(close);
	h.advance(1_000);
	assert.deepEqual(h.wakes, []);
	assert.deepEqual(h.runtime.stop("m1"), []);
	assert.deepEqual(h.runtime.list().map(({ id }) => id), ["m2"]);
	assert.deepEqual(h.counts, [1, 2, 1]);
	assert.equal(stopped.kills, 0);
	assert.equal(h.scheduled.size, 1);
});

test("history is bounded when processes exit after a match, without dropping running monitors", () => {
	const h = harness();
	const children = Array.from({ length: 22 }, () => {
		const child = h.start({ until: "READY" });
		child.emit({ type: "output", stream: "stdout", chunk: "READY\n" });
		return child;
	});
	assert.equal(h.runtime.list().length, 22);
	for (const child of children.slice(1)) child.emit(exit);

	const listed = h.runtime.list();
	assert.equal(listed.filter(({ exited }) => exited).length, 20);
	assert.deepEqual(listed.filter(({ exited }) => !exited).map(({ id }) => id), ["m1"]);
	assert.equal(h.wakes.length, 22);
});

for (const mode of ["stop all", "shutdown"] as const) {
	test(`${mode} kills live processes and suppresses deadline, match and exit wakes`, () => {
		const h = harness();
		const fired = h.start({ until: "READY", timeout: 1 });
		fired.emit({ type: "output", stream: "stdout", chunk: "READY\n" });
		const running = h.start({ until: "READY", timeout: 1 });
		const draining = h.start({ timeout: 1 });
		draining.emit(exit);

		if (mode === "stop all") {
			assert.deepEqual(h.runtime.stop("all"), ["m1", "m2", "m3"]);
		} else {
			h.runtime.shutdown();
			assert.match(String(h.runtime.start({ command: "work" }, { cwd: "/work" })), /after shutdown/);
		}
		assert.deepEqual(h.runtime.list(), []);
		assert.deepEqual(h.runtime.pending(), []);
		assert.equal(h.scheduled.size, 0);
		assert.equal(fired.kills, 1);
		assert.equal(running.kills, 1);
		assert.equal(draining.kills, 0);

		running.emit({ type: "output", stream: "stdout", chunk: "READY\n" });
		running.emit(exit);
		running.emit(close);
		draining.emit(close);
		fired.emit(exit);
		h.advance(2_000);
		assert.deepEqual(h.wakes.map(({ id }) => id), ["m1"]);
	});
}
