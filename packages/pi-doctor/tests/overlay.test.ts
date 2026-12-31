import type { Theme } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import { DoctorOverlayComponent } from "../src/overlay.ts";
import type { ReportLine } from "../src/report.ts";

const plainTheme = {
	fg: (_color: string, text: string) => text,
	bold: (text: string) => text,
} as unknown as Theme;

function overlay(lines: ReportLine[], rows = 20) {
	const onClose = vi.fn();
	const tui = { terminal: { rows, columns: 80 }, requestRender: vi.fn() } as unknown as TUI;
	return { component: new DoctorOverlayComponent({ tui, theme: plainTheme, title: "/doctor", lines, onClose }), onClose };
}

const many: ReportLine[] = Array.from({ length: 40 }, (_, i) => ({ kind: "finding", status: "ok", text: `✓ Check: line ${i}` }));

describe("DoctorOverlayComponent", () => {
	it("renders a bordered, scrollable view", () => {
		const { component } = overlay(many);
		const first = component.render(60);
		expect(first[0]).toContain("/doctor");
		expect(first.join("\n")).toContain("line 0");
		expect(first.join("\n")).toContain("Esc close");
		component.handleInput("G");
		expect(component.render(60).join("\n")).toContain("line 39");
	});

	it("closes on Escape", () => {
		const { component, onClose } = overlay(many);
		component.handleInput("\x1b");
		expect(onClose).toHaveBeenCalledOnce();
	});

	it("pages on Space instead of closing", () => {
		const { component, onClose } = overlay(many);
		const first = component.render(60)[1];
		component.handleInput(" ");
		expect(onClose).not.toHaveBeenCalled();
		expect(component.render(60)[1]).not.toBe(first);
	});
});

describe("DoctorOverlayComponent wrapping", () => {
	it("indents wrapped finding text under the message", () => {
		const { component } = overlay([{ kind: "finding", status: "warn", text: `! Project settings: ${"/very/long/path/".repeat(6)}settings.json not present` }]);
		const rows = component.render(50).slice(1, 4);
		expect(rows[0]).toContain("  ! Project settings:");
		expect(rows[1]).toMatch(/^│ {5}\S/);
	});
});
