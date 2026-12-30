import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { bindingPath, createRexInspectorPlugin, ownerTag } from "../src/plugin.ts";

function fakeRex() {
	const calls = [];
	const blocks = new Map();
	let next = 1;
	const rex = async (args) => {
		calls.push(args);
		if (args[0] === "split") {
			const id = `block:${next++}`;
			blocks.set(id, args[args.indexOf("--label") + 1]);
			return { ok: true, code: 0, stdout: JSON.stringify({ block_ids: [id] }), stderr: "" };
		}
		if (args[0] === "block" && (args[1] === "inspect" || args[1] === "close")) {
			const id = args[2];
			if (!blocks.has(id)) return { ok: false, code: 3, stdout: "", stderr: `block target "${id}" not found` };
			if (args[1] === "close") {
				blocks.delete(id);
				return { ok: true, code: 0, stdout: "", stderr: "" };
			}
			return { ok: true, code: 0, stdout: JSON.stringify({ block: { label: blocks.get(id) } }), stderr: "" };
		}
		return { ok: true, code: 0, stdout: "", stderr: "" };
	};
	return { rex, calls, blocks };
}

function setup(index) {
	const asyncDir = fs.mkdtempSync(path.join(os.tmpdir(), "rex-inspector-"));
	const target = { runId: "run-1", asyncDir, status: { cwd: asyncDir, state: "running" }, ...(index === undefined ? {} : { index }) };
	const context = { cwd: asyncDir, env: { REX_BLOCK: "block:me" }, target };
	const launch = { executable: "/usr/bin/node", argv: ["runner.mjs", "--run-id", "run-1"], displayCommand: "node runner.mjs" };
	return { asyncDir, target, context, launch };
}

const text = (r) => r.content[0].text;

test("available only inside Rex", () => {
	const plugin = createRexInspectorPlugin({ rex: fakeRex().rex });
	assert.equal(plugin.available({ env: { REX_BLOCK: "block:x" } }), true);
	assert.equal(plugin.available({ env: {} }), false);
});

test("open splits beside REX_BLOCK, labels the pane and saves a binding", async () => {
	const { rex, calls, blocks } = fakeRex();
	const plugin = createRexInspectorPlugin({ rex });
	const { context, launch, asyncDir } = setup(0);
	const res = await plugin.open(context, launch, {});
	assert.equal(res.isError, undefined, text(res));
	const split = calls.find((c) => c[0] === "split");
	assert.deepEqual(split.slice(split.indexOf("--") + 1), ["/usr/bin/node", "runner.mjs", "--run-id", "run-1"]);
	assert.equal(split[split.indexOf("-b") + 1], "block:me");
	assert.ok(split.includes("--focus=false"));
	assert.equal(blocks.get("block:1"), ownerTag("run-1", 0));
	assert.equal(JSON.parse(fs.readFileSync(bindingPath(asyncDir, 0), "utf8")).blockId, "block:1");
	assert.equal(plugin.owns(context), true);
});

test("a second open reuses the live pane", async () => {
	const { rex, calls } = fakeRex();
	const plugin = createRexInspectorPlugin({ rex });
	const { context, launch } = setup();
	await plugin.open(context, launch, {});
	const res = await plugin.open(context, launch, { focus: true });
	assert.match(text(res), /already open/);
	assert.equal(calls.filter((c) => c[0] === "split").length, 1);
	assert.deepEqual(calls.at(-1), ["focus", "block:1"]);
});

test("open replaces a binding whose pane is gone", async () => {
	const { rex, blocks, calls } = fakeRex();
	const plugin = createRexInspectorPlugin({ rex });
	const { context, launch } = setup();
	await plugin.open(context, launch, {});
	blocks.clear();
	await plugin.open(context, launch, {});
	assert.equal(calls.filter((c) => c[0] === "split").length, 2);
	assert.match(text(await plugin.status(context)), /block:2 is open/);
});

test("close closes our pane and removes the binding", async () => {
	const { rex, blocks } = fakeRex();
	const plugin = createRexInspectorPlugin({ rex });
	const { context, launch } = setup();
	await plugin.open(context, launch, {});
	assert.match(text(await plugin.close(context)), /Closed Rex inspector pane block:1/);
	assert.equal(blocks.size, 0);
	assert.equal(plugin.owns(context), false);
});

test("close never closes a pane that lost our label", async () => {
	const { rex, blocks } = fakeRex();
	const plugin = createRexInspectorPlugin({ rex });
	const { context, launch } = setup();
	await plugin.open(context, launch, {});
	blocks.set("block:1", "someone else");
	assert.match(text(await plugin.close(context)), /left the pane open/);
	assert.equal(blocks.has("block:1"), true);
	assert.equal(plugin.owns(context), false);
});

test("status reports a gone pane", async () => {
	const { rex, blocks } = fakeRex();
	const plugin = createRexInspectorPlugin({ rex });
	const { context, launch } = setup();
	await plugin.open(context, launch, {});
	blocks.clear();
	assert.match(text(await plugin.status(context)), /no longer exists/);
});

test("a binding for another child is not ours", async () => {
	const { rex } = fakeRex();
	const plugin = createRexInspectorPlugin({ rex });
	const a = setup(0);
	await plugin.open(a.context, a.launch, {});
	const other = { ...a.context, target: { ...a.target, index: 1 } };
	assert.equal(plugin.owns(other), false);
});
