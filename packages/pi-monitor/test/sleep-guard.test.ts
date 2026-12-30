import assert from "node:assert/strict";
import test from "node:test";
import {
	blockingSleepReason,
	isSleepLoop,
	leadingStatements,
	parseSleepSeconds,
	sleepStatementSeconds,
	topLevelSleepSeconds,
} from "../src/sleep-guard.ts";

const LIMIT = 270;
const blocked = (command: string, timeout?: number) => blockingSleepReason(command, timeout, LIMIT) !== undefined;

test("parseSleepSeconds reads sleep(1) operands with units", () => {
	assert.equal(parseSleepSeconds("30"), 30);
	assert.equal(parseSleepSeconds("1.5"), 1.5);
	assert.equal(parseSleepSeconds(".5"), 0.5);
	assert.equal(parseSleepSeconds("10s"), 10);
	assert.equal(parseSleepSeconds("5m"), 300);
	assert.equal(parseSleepSeconds("2h"), 7200);
	assert.equal(parseSleepSeconds("1d"), 86_400);
	assert.equal(parseSleepSeconds("infinity"), Number.POSITIVE_INFINITY);
	assert.equal(parseSleepSeconds("$N"), undefined);
	assert.equal(parseSleepSeconds("5x"), undefined);
	assert.equal(parseSleepSeconds("--help"), undefined);
});

test("sleepStatementSeconds adds operands and needs only literals", () => {
	assert.equal(sleepStatementSeconds("sleep 1m 30"), 90);
	assert.equal(sleepStatementSeconds("sleep"), undefined);
	assert.equal(sleepStatementSeconds("sleep 5 $X"), undefined);
	assert.equal(sleepStatementSeconds("echo sleep 500"), undefined);
	assert.equal(sleepStatementSeconds("sleepy 500"), undefined);
});

test("leadingStatements splits at separators and stops at anything it cannot parse", () => {
	assert.deepEqual(leadingStatements("a; b && c || d\ne"), ["a", "b", "c", "d", "e"].map((text) => ({ text, background: false })));
	assert.deepEqual(leadingStatements("sleep 600 & wait"), [
		{ text: "sleep 600", background: true },
		{ text: "wait", background: false },
	]);
	assert.deepEqual(leadingStatements("make 2>&1; sleep 9"), [
		{ text: "make 2>&1", background: false },
		{ text: "sleep 9", background: false },
	]);
	assert.deepEqual(leadingStatements("sleep 1; echo 'sleep 900'; sleep 2"), [{ text: "sleep 1", background: false }]);
	assert.deepEqual(leadingStatements("(sleep 900)"), []);
});

test("topLevelSleepSeconds adds only foreground top-level sleeps", () => {
	assert.equal(topLevelSleepSeconds("sleep 200; sleep 100"), 300);
	assert.equal(topLevelSleepSeconds("sleep 600 &"), 0);
	assert.equal(topLevelSleepSeconds("npm test && sleep 5m && curl x"), 300);
	assert.equal(topLevelSleepSeconds("sleep 1 | cat"), 0);
});

test("blocks a plain long sleep", () => {
	assert.ok(blocked("sleep 300"));
	assert.ok(blocked("sleep 5m"));
	assert.ok(blocked("  sleep 600  "));
	assert.ok(blocked("sleep 200 && sleep 100"));
	assert.ok(blocked("gh pr create; sleep 10m; gh pr checks"));
	assert.ok(blocked("sleep infinity"));
	assert.match(blockingSleepReason("sleep 300", undefined, LIMIT) ?? "", /monitor/);
});

test("does not block short sleeps or the threshold itself", () => {
	assert.ok(!blocked("sleep 270"));
	assert.ok(!blocked("sleep 30"));
	assert.ok(!blocked("sleep 4m"));
});

test("does not block commands that only mention sleep", () => {
	for (const command of [
		"echo sleep 900",
		"grep -r 'sleep 900' src",
		'git commit -m "sleep 900"',
		"ps aux | grep sleep",
		"timeout 10 sleep 900",
		"sleep 900 &",
		"nohup sleep 900 > /dev/null &",
		"(sleep 900; echo hi) &",
		"x=$(sleep 900)",
		"cat <<EOF\nsleep 900\nEOF",
		"# sleep 900",
		"sleep $DELAY",
		"python -c 'import time; time.sleep(900)'",
		"man sleep",
	]) {
		assert.ok(!blocked(command), command);
	}
});

test("a bash timeout at or under the limit lets any wait run", () => {
	assert.ok(!blocked("sleep 900", 60));
	assert.ok(!blocked("while true; do sleep 5; done", 120));
	assert.ok(blocked("sleep 900", 1000));
});

test("isSleepLoop matches loops whose body only sleeps", () => {
	assert.ok(isSleepLoop("while true; do sleep 5; done"));
	assert.ok(isSleepLoop("while ! curl -sf localhost:3000; do sleep 2; done"));
	assert.ok(isSleepLoop("until gh run view 1 --json status | grep -q completed; do echo waiting; sleep 30; done"));
	assert.ok(isSleepLoop("while [ ! -f done.txt ]\ndo\n  sleep 10\ndone"));
	assert.ok(isSleepLoop("while pgrep make; do sleep 1; done;"));
});

test("isSleepLoop leaves real work alone", () => {
	assert.ok(!isSleepLoop("while read f; do rm \"$f\"; done < list"));
	assert.ok(!isSleepLoop("while true; do curl x; sleep 5; done"));
	assert.ok(!isSleepLoop("while true; do sleep 5; done; echo after"));
	assert.ok(!isSleepLoop("for i in 1 2 3; do sleep 1; done"));
	assert.ok(!isSleepLoop("echo while x; do sleep 1; done"));
	assert.ok(!isSleepLoop("while true; do echo hi; done"));
});

test("blocks a sleep loop without a short bash timeout", () => {
	assert.ok(blocked("while ! curl -sf localhost:3000; do sleep 2; done"));
	assert.match(blockingSleepReason("while true; do sleep 1; done", undefined, LIMIT) ?? "", /polling loop/);
});

test("the limit is configurable", () => {
	assert.ok(blockingSleepReason("sleep 90", undefined, 60) !== undefined);
	assert.ok(blockingSleepReason("sleep 900", undefined, 1000) === undefined);
});
