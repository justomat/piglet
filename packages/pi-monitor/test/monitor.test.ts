import assert from "node:assert/strict";
import test from "node:test";
import {
	compileUntil,
	describeReason,
	expectedRemainingSeconds,
	firstMatch,
	formatDuration,
	formatWakeMessage,
	LineSplitter,
	MAX_LINE_CHARS,
	OutputTail,
	stripAnsi,
	WARM_HORIZON_SECONDS,
	warmingAction,
} from "../src/monitor.ts";

test("LineSplitter joins chunks, splits CR and LF, and drops blank lines", () => {
	const splitter = new LineSplitter();
	assert.deepEqual(splitter.push("hel"), []);
	assert.deepEqual(splitter.push("lo\nwor"), ["hello"]);
	assert.deepEqual(splitter.push("ld\r\n\n10%\r20%\r"), ["world", "10%", "20%"]);
	assert.deepEqual(splitter.push("tail"), []);
	assert.deepEqual(splitter.flush(), ["tail"]);
	assert.deepEqual(splitter.flush(), []);
});

test("LineSplitter strips ANSI colors and emits an endless partial line", () => {
	const splitter = new LineSplitter();
	assert.deepEqual(splitter.push("\u001b[32mok\u001b[0m\n"), ["ok"]);
	assert.equal(splitter.push("x".repeat(20_000)).length, 1);
	assert.equal(stripAnsi("\u001b]0;title\u0007done"), "done");
});

test("OutputTail keeps the last lines, cuts long lines and counts all", () => {
	const tail = new OutputTail(3);
	for (const line of ["a", "b", "c", "d", "x".repeat(MAX_LINE_CHARS + 10)]) tail.push(line);
	assert.equal(tail.count, 5);
	assert.deepEqual(tail.lines().slice(0, 2), ["c", "d"]);
	assert.equal(tail.lines()[2]?.length, MAX_LINE_CHARS + 1);
});

test("until matching: first matching line, none without a pattern", () => {
	const until = compileUntil("Deployed|ERROR");
	assert.ok(until instanceof RegExp);
	assert.equal(firstMatch(["building", "ERROR: x", "Deployed"], until), "ERROR: x");
	assert.equal(firstMatch(["building"], until), undefined);
	assert.equal(firstMatch(["Deployed"], undefined), undefined);
	assert.match(String(compileUntil("(")), /Invalid until regex/);
});

test("compiled until patterns hold no state between lines", () => {
	const until = compileUntil("done");
	assert.ok(until instanceof RegExp);
	assert.equal(firstMatch(["done"], until), "done");
	assert.equal(firstMatch(["done"], until), "done");
});

test("describeReason and formatDuration", () => {
	assert.equal(describeReason({ kind: "exit", code: 0, signal: null }), "process exited with code 0");
	assert.equal(describeReason({ kind: "exit", code: null, signal: "SIGTERM" }), "process killed by SIGTERM");
	assert.equal(describeReason({ kind: "match", line: "ready" }), "output matched: ready");
	assert.equal(describeReason({ kind: "timeout" }), "timeout reached");
	assert.equal(formatDuration(3_400), "3s");
	assert.equal(formatDuration(125_000), "2m 5s");
	assert.equal(formatDuration(3_720_000), "1h 2m");
});

test("formatWakeMessage gives id, reason, elapsed time and the tail", () => {
	const message = formatWakeMessage({
		id: "m1",
		command: "sleep 3; echo done",
		reason: { kind: "exit", code: 0, signal: null },
		elapsedMs: 3_100,
		process: "ended",
		tail: ["done"],
		totalLines: 1,
	});
	assert.equal(message, "Monitor m1 fired after 3s: process exited with code 0.\nCommand: sleep 3; echo done\nProcess: ended.\nOutput (1 lines):\ndone");
	const running = formatWakeMessage({
		id: "m2",
		command: "tail -F log",
		reason: { kind: "match", line: "ready" },
		elapsedMs: 0,
		process: "running",
		tail: ["b", "ready"],
		totalLines: 50,
	});
	assert.match(running, /still running.*monitor_stop\(\{ id: "m2" \}\)/);
	assert.match(running, /Output \(last 2 of 50 lines\):/);
	assert.match(formatWakeMessage({ id: "m3", command: "x", reason: { kind: "timeout" }, elapsedMs: 0, process: "stopped", tail: [], totalLines: 0 }), /Output: \(none\)/);
});

test("expectedRemainingSeconds uses the hint, capped by the timeout", () => {
	const startedAt = 1_000_000;
	assert.equal(expectedRemainingSeconds({ startedAt, timeoutSeconds: 600 }, startedAt + 60_000), 0);
	assert.equal(expectedRemainingSeconds({ startedAt, timeoutSeconds: 600, expectedSeconds: 300 }, startedAt + 60_000), 240);
	assert.equal(expectedRemainingSeconds({ startedAt, timeoutSeconds: 600, expectedSeconds: 9_000 }, startedAt), 600);
	assert.equal(expectedRemainingSeconds({ startedAt, timeoutSeconds: 600, expectedSeconds: 10 }, startedAt + 60_000), 0);
});

test("warmingAction warms only while idle with a monitor expected soon", () => {
	const now = 5_000_000;
	const soon = { startedAt: now, timeoutSeconds: 1800 };
	const late = { startedAt: now, timeoutSeconds: 6 * 3600, expectedSeconds: 2 * 3600 };
	const base = { pending: [soon], idle: true, now, warmCost: 0.01, missCost: 0.5 };
	assert.equal(warmingAction(base), "warm");
	assert.equal(warmingAction({ ...base, pending: [] }), undefined);
	assert.equal(warmingAction({ ...base, idle: false }), undefined);
	assert.equal(warmingAction({ ...base, pending: [late] }), undefined);
	assert.equal(warmingAction({ ...base, pending: [late, soon] }), "warm");
	assert.equal(warmingAction({ ...base, warmCost: 0.5, missCost: 0.5 }), undefined);
	// Once enough time passes, a long hint comes within the horizon.
	assert.equal(warmingAction({ ...base, pending: [late], now: now + (7200 - WARM_HORIZON_SECONDS) * 1000 }), "warm");
});
