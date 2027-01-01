import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { registerT2Context, renderSection, t2Stamp, type T2Block } from "../src/t2.js";

function fakePi() {
	const handlers = new Map<string, (e: unknown, ctx: unknown) => unknown>();
	return {
		pi: { on: (event: string, fn: (e: unknown, ctx: unknown) => unknown) => handlers.set(event, fn) } as never,
		fire: (event: string, e: unknown = {}) => handlers.get(event)?.(e, {}),
	};
}

function memoryDir() {
	const dir = path.join(mkdtempSync(path.join(tmpdir(), "pi-memory-t2-")), "memory");
	mkdirSync(dir);
	writeFileSync(path.join(dir, "MEMORY.md"), "index\n");
	return dir;
}

describe("registerT2Context", () => {
	it("appends the T2 section and keeps it stable while T2 is unchanged", async () => {
		const dir = memoryDir();
		let loads = 0;
		const block: T2Block = { dir, total: 2, shown: 2, text: "- [a] fact one\n- [b] fact two" };
		const { pi, fire } = fakePi();
		registerT2Context(pi, async () => {
			loads++;
			return block;
		});
		await fire("session_start");
		const first = (await fire("before_agent_start", { systemPrompt: "BASE" })) as { systemPrompt: string };
		const second = (await fire("before_agent_start", { systemPrompt: "BASE" })) as { systemPrompt: string };
		expect(first.systemPrompt.startsWith("BASE\n\n## Long-term memory")).toBe(true);
		expect(first.systemPrompt).toContain("- [b] fact two");
		expect(second.systemPrompt).toBe(first.systemPrompt);
		expect(loads).toBe(1);
	});

	it("reloads after the T2 directory changes", async () => {
		const dir = memoryDir();
		let loads = 0;
		const { pi, fire } = fakePi();
		registerT2Context(pi, async () => ({ dir, total: 1, shown: 1, text: `- [x] load ${++loads}` }));
		await fire("session_start");
		const before = t2Stamp(dir);
		await new Promise((r) => setTimeout(r, 20));
		writeFileSync(path.join(dir, "new.md"), "x");
		expect(t2Stamp(dir)).not.toBe(before);
		const out = (await fire("before_agent_start", { systemPrompt: "" })) as { systemPrompt: string };
		expect(out.systemPrompt).toContain("load 2");
	});

	it("adds nothing when T2 is empty, unavailable or turned off", async () => {
		const { pi, fire } = fakePi();
		registerT2Context(pi, async () => null);
		await fire("session_start");
		expect(await fire("before_agent_start", { systemPrompt: "BASE" })).toBeUndefined();

		const dir = memoryDir();
		const off = fakePi();
		registerT2Context(off.pi, async () => ({ dir, total: 1, shown: 1, text: "- [a] x" }));
		process.env.PI_MEMORY_T2 = "off";
		try {
			expect(await off.fire("before_agent_start", { systemPrompt: "BASE" })).toBeUndefined();
		} finally {
			delete process.env.PI_MEMORY_T2;
		}
	});

	it("tells the agent how to capture", () => {
		const text = renderSection({ dir: "/m", total: 3, shown: 1, text: "- [a] x" });
		expect(text).toContain("1 of 3 approved records");
		expect(text).toContain("/sleep capture <text>");
	});
});
