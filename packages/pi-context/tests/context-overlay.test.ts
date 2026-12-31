import type { Theme } from "@earendil-works/pi-coding-agent";
import { type TUI, visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import { ContextOverlayComponent } from "../src/context-overlay.ts";
import { buildContextReport } from "../src/context-report.ts";

const fakeTheme = {
	fg: (_color: string, text: string) => text,
	bold: (text: string) => text,
} as unknown as Theme;

const report = buildContextReport({
	model: { provider: "anthropic", id: "claude-x", name: "Claude X" },
	usage: { tokens: 20_000, contextWindow: 200_000, percent: 10 },
	settings: {},
	systemPrompt: "x".repeat(4000),
	contextFiles: [],
	skills: [],
	tools: Array.from({ length: 30 }, (_, index) => ({ name: `tool${index}`, description: "d", parameters: {} })),
	messages: [],
});

function overlay(rows: number) {
	const requestRender = vi.fn();
	const onDone = vi.fn();
	const tui = { terminal: { rows, columns: 100 }, requestRender } as unknown as TUI;
	const component = new ContextOverlayComponent({ tui, theme: fakeTheme, report, cwd: "/repo", onDone });
	return { component, onDone, requestRender };
}

describe("ContextOverlayComponent", () => {
	it("renders a bordered view within the width", () => {
		const { component } = overlay(40);
		const lines = component.render(80);
		expect(lines[0]).toContain("/context");
		expect(lines.join("\n")).toContain("Esc close");
		for (const line of lines) expect(visibleWidth(line)).toBe(80);
	});

	it("scrolls long content and closes on Escape", () => {
		const { component, onDone } = overlay(16);
		const first = component.render(80);
		component.handleInput("j");
		const second = component.render(80);
		expect(second[1]).not.toBe(first[1]);
		component.handleInput("\x1b");
		expect(onDone).toHaveBeenCalledTimes(1);
	});

	it("closes on Space", () => {
		const { component, onDone } = overlay(16);
		component.handleInput(" ");
		expect(onDone).toHaveBeenCalledTimes(1);
	});
});
