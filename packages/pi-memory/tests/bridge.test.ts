import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	bridgeMode,
	createSleepBridge,
	itemsFor,
	OBSERVATIONS_RECORDED,
	REFLECTIONS_RECORDED,
	tapAppendEntry,
} from "../src/bridge.js";

const observations = {
	coversUpToId: "e9",
	observations: [
		{ id: "aaaaaaaaaaaa", content: "Low detail", relevance: "low" },
		{ id: "bbbbbbbbbbbb", content: "User chose pnpm for this repo", relevance: "high" },
		{ id: "cccccccccccc", content: "Prod deploy needs VPN", relevance: "critical" },
	],
};
const reflections = {
	coversUpToId: "e9",
	reflections: [{ id: "dddddddddddd", content: "The project ships as @geraldi/pi-memory", supportingObservationIds: [] }],
};

function fakePi() {
	const handlers = new Map<string, Array<(e: unknown, ctx: unknown) => void>>();
	const appended: Array<[string, unknown]> = [];
	const pi = {
		name: "fake",
		on(event: string, fn: (e: unknown, ctx: unknown) => void) {
			handlers.set(event, [...(handlers.get(event) ?? []), fn]);
		},
		appendEntry(this: { name: string }, customType: string, data: unknown) {
			appended.push([customType, data]);
			return this.name;
		},
	};
	const fire = (event: string, ctx: unknown) => handlers.get(event)?.forEach((fn) => fn({}, ctx));
	return { pi: pi as never, appended, fire };
}

describe("bridgeMode", () => {
	it("defaults to important and accepts known modes", () => {
		expect(bridgeMode(undefined)).toBe("important");
		expect(bridgeMode("bogus")).toBe("important");
		expect(bridgeMode("OFF")).toBe("off");
		expect(bridgeMode("all")).toBe("all");
		expect(bridgeMode("reflections")).toBe("reflections");
	});
});

describe("itemsFor", () => {
	it("keeps high and critical observations in important mode", () => {
		const items = itemsFor(OBSERVATIONS_RECORDED, observations, "important");
		expect(items.map((i) => i.text)).toEqual(["User chose pnpm for this repo", "Prod deploy needs VPN"]);
		expect(items[0]).toMatchObject({ kind: "fact", evidence: ["om:bbbbbbbbbbbb"], tags: ["om", "observation", "high"] });
	});

	it("keeps every observation in all mode and none in reflections mode", () => {
		expect(itemsFor(OBSERVATIONS_RECORDED, observations, "all")).toHaveLength(3);
		expect(itemsFor(OBSERVATIONS_RECORDED, observations, "reflections")).toHaveLength(0);
	});

	it("keeps every reflection unless off", () => {
		expect(itemsFor(REFLECTIONS_RECORDED, reflections, "reflections")[0]).toMatchObject({
			text: "The project ships as @geraldi/pi-memory",
			tags: ["om", "reflection"],
		});
		expect(itemsFor(REFLECTIONS_RECORDED, reflections, "off")).toEqual([]);
	});

	it("ignores drops, other entries and malformed data", () => {
		expect(itemsFor("om.observations.dropped", { observationIds: ["x"] }, "all")).toEqual([]);
		expect(itemsFor(OBSERVATIONS_RECORDED, null, "all")).toEqual([]);
		expect(itemsFor(OBSERVATIONS_RECORDED, { observations: [{ content: "" }, 3] }, "all")).toEqual([]);
	});
});

describe("tapAppendEntry", () => {
	it("calls the real appendEntry with its own this, then reports", () => {
		const { pi, appended } = fakePi();
		const seen: string[] = [];
		const tapped = tapAppendEntry(pi, (t) => seen.push(t));
		expect((tapped as unknown as { appendEntry: (t: string, d: unknown) => string }).appendEntry("x", 1)).toBe("fake");
		expect(appended).toEqual([["x", 1]]);
		expect(seen).toEqual(["x"]);
	});

	it("does not let a failing listener break the write", () => {
		const { pi, appended } = fakePi();
		const tapped = tapAppendEntry(pi, () => {
			throw new Error("boom");
		}) as unknown as { appendEntry: (t: string, d: unknown) => void };
		expect(() => tapped.appendEntry("x", 1)).not.toThrow();
		expect(appended).toHaveLength(1);
	});
});

describe("createSleepBridge", () => {
	it("sends selected notes with the latest session and cwd", async () => {
		const { pi, fire } = fakePi();
		const sent: unknown[] = [];
		const bridge = createSleepBridge(pi, async (p) => {
			sent.push(p);
		});
		fire("turn_end", { cwd: "/work/repo", sessionManager: { getSessionId: () => "s-1" } });
		const tapped = bridge.wrap(pi) as unknown as { appendEntry: (t: string, d: unknown) => void };
		tapped.appendEntry(OBSERVATIONS_RECORDED, observations);
		tapped.appendEntry(REFLECTIONS_RECORDED, reflections);
		tapped.appendEntry("om.observations.dropped", { observationIds: ["aaaaaaaaaaaa"] });
		await bridge.idle();
		expect(sent).toHaveLength(2);
		expect(sent[0]).toMatchObject({ session: "s-1", cwd: "/work/repo" });
	});

	it("sends nothing from a nested dream call", async () => {
		const { pi } = fakePi();
		const sent: unknown[] = [];
		const bridge = createSleepBridge(pi, async (p) => {
			sent.push(p);
		});
		process.env.SLEEP_LLM_INVOKED = "1";
		try {
			(bridge.wrap(pi) as unknown as { appendEntry: (t: string, d: unknown) => void }).appendEntry(REFLECTIONS_RECORDED, reflections);
		} finally {
			delete process.env.SLEEP_LLM_INVOKED;
		}
		await bridge.idle();
		expect(sent).toEqual([]);
	});
});

describe("native bridge capture", () => {
	it("writes agent-sourced T0 records into the buffer", async () => {
		const home = mkdtempSync(path.join(tmpdir(), "pi-memory-sleep-"));
		const old = process.env.SLEEP_HOME;
		process.env.SLEEP_HOME = home;
		try {
			const { pi, fire } = fakePi();
			const bridge = createSleepBridge(pi);
			fire("turn_end", { cwd: "/work/repo", sessionManager: { getSessionId: () => "s-1" } });
			const tapped = bridge.wrap(pi) as unknown as { appendEntry: (t: string, d: unknown) => void };
			tapped.appendEntry(REFLECTIONS_RECORDED, reflections);
			await bridge.idle();
			const buffer = path.join(home, "buffer");
			const text = readdirSync(buffer).map((f) => readFileSync(path.join(buffer, f), "utf8")).join("\n");
			expect(text).toContain("The project ships as @geraldi/pi-memory");
			expect(text).toContain("agent");
			expect(text).toContain("om:dddddddddddd");
		} finally {
			if (old === undefined) delete process.env.SLEEP_HOME;
			else process.env.SLEEP_HOME = old;
		}
	});
});
