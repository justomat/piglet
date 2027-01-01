import type { Theme } from "@earendil-works/pi-coding-agent";
import { type TUI, visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import { ReportView } from "@geraldi/pi-shared/report-view";

const plainTheme = {
	fg: (_color: string, text: string) => text,
	bold: (text: string) => text,
} as unknown as Theme;

const body = Array.from({ length: 40 }, (_, index) => `line ${index}`);

function view(options: { rows?: number; spaceAction: "close" | "pageDown" }) {
	const requestRender = vi.fn();
	const onClose = vi.fn();
	const terminal = { rows: options.rows ?? 20, columns: 80 };
	const tui = { terminal, requestRender } as unknown as TUI;
	const component = new ReportView({
		tui,
		theme: plainTheme,
		title: "/report",
		body: () => body,
		onClose,
		minWidth: 24,
		footerHint: "Esc close · ↑↓ scroll",
		spaceAction: options.spaceAction,
	});
	return { component, onClose, requestRender, terminal };
}

describe("ReportView", () => {
	it("renders a bordered view that fits the width", () => {
		const { component } = view({ spaceAction: "pageDown" });
		const lines = component.render(60);
		expect(lines[0]).toContain("/report");
		expect(lines.join("\n")).toContain("Esc close");
		for (const line of lines) expect(visibleWidth(line)).toBe(60);
	});

	it("closes on Space when spaceAction is close", () => {
		const { component, onClose } = view({ spaceAction: "close" });
		component.handleInput(" ");
		expect(onClose).toHaveBeenCalledOnce();
	});

	it("pages on Space when spaceAction is pageDown", () => {
		const { component, onClose } = view({ spaceAction: "pageDown" });
		const first = component.render(60)[1];
		component.handleInput(" ");
		expect(onClose).not.toHaveBeenCalled();
		expect(component.render(60)[1]).not.toBe(first);
	});

	it("stays anchored at the end when the terminal grows", () => {
		const { component, terminal } = view({ rows: 20, spaceAction: "pageDown" });
		component.render(60);
		component.handleInput("G");
		expect(component.render(60).slice(1, -3).join("\n")).toContain("line 39");
		terminal.rows = 40;
		expect(component.render(60).slice(1, -3).join("\n")).toContain("line 39");
	});

	it("reclamps the scroll offset when the terminal shrinks", () => {
		const { component, terminal } = view({ rows: 20, spaceAction: "pageDown" });
		component.render(60);
		component.handleInput("G");
		component.render(60);
		terminal.rows = 6;
		const lines = component.render(60);
		expect(lines.length).toBe(4 + 8); // chrome plus the constrained viewport
		expect(lines.join("\n")).toContain("line 28");
	});
});
