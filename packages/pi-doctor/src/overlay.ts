import type { Theme } from "@earendil-works/pi-coding-agent";
import { type Component, isKeyRelease, Key, matchesKey, type TUI, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { ReportLine } from "./report.ts";

export interface DoctorOverlayOptions {
	tui: TUI;
	theme: Theme;
	title: string;
	lines: readonly ReportLine[];
	onClose: () => void;
}

const MIN_VIEWPORT_LINES = 4;

function padToWidth(line: string, width: number): string {
	const current = visibleWidth(line);
	return current >= width ? truncateToWidth(line, width, "") : `${line}${" ".repeat(width - current)}`;
}

/** Scrollable read-only report. Esc, q or Enter closes; ↑↓ / j k / PgUp PgDn / g G scroll. */
export class DoctorOverlayComponent implements Component {
	private readonly options: DoctorOverlayOptions;
	private scrollOffset = 0;
	private viewportHeight = MIN_VIEWPORT_LINES;
	private totalLines = 0;

	constructor(options: DoctorOverlayOptions) {
		this.options = options;
	}

	invalidate(): void {}

	private get maxScrollOffset(): number {
		return Math.max(0, this.totalLines - this.viewportHeight);
	}

	private scrollTo(offset: number): void {
		this.scrollOffset = Math.max(0, Math.min(this.maxScrollOffset, offset));
		this.options.tui.requestRender();
	}

	handleInput(data: string): void {
		if (isKeyRelease(data)) return;
		if (matchesKey(data, Key.escape) || matchesKey(data, Key.enter) || matchesKey(data, Key.ctrl("c")) || data === "q") {
			this.options.onClose();
			return;
		}
		if (matchesKey(data, Key.up) || data === "k") this.scrollTo(this.scrollOffset - 1);
		else if (matchesKey(data, Key.down) || data === "j") this.scrollTo(this.scrollOffset + 1);
		else if (matchesKey(data, Key.pageUp)) this.scrollTo(this.scrollOffset - Math.max(1, this.viewportHeight - 1));
		else if (matchesKey(data, Key.pageDown) || matchesKey(data, Key.space)) this.scrollTo(this.scrollOffset + Math.max(1, this.viewportHeight - 1));
		else if (matchesKey(data, Key.home) || data === "g") this.scrollTo(0);
		else if (matchesKey(data, Key.end) || data === "G") this.scrollTo(this.maxScrollOffset);
	}

	/** Wraps `text` to the width left after `prefix`, indenting continuation lines under the text. */
	private hanging(prefix: string, text: string, innerWidth: number): string[] {
		const indent = " ".repeat(visibleWidth(prefix));
		return wrapTextWithAnsi(text, Math.max(8, innerWidth - indent.length)).map((part, i) => `${i === 0 ? prefix : indent}${part}`);
	}

	private renderLine(line: ReportLine, innerWidth: number): string[] {
		const { theme } = this.options;
		const color = line.status === "error" ? "error" : line.status === "warn" ? "warning" : line.status === "info" ? "accent" : "success";
		switch (line.kind) {
			case "summary":
				return wrapTextWithAnsi(theme.bold(line.text), innerWidth);
			case "group":
				return [theme.bold(theme.fg("accent", line.text))];
			case "finding": {
				const [symbol = "", ...rest] = line.text.split(" ");
				return this.hanging(`  ${theme.fg(color, symbol)} `, rest.join(" "), innerWidth);
			}
			case "fix":
				return this.hanging("      ", theme.fg("muted", line.text.trimStart()), innerWidth);
			case "blank":
				return [""];
			case "plain":
				return wrapTextWithAnsi(line.text, innerWidth);
		}
	}

	render(width: number): string[] {
		const { theme, tui, title } = this.options;
		const safeWidth = Math.max(24, width);
		const innerWidth = safeWidth - 4;
		const border = (text: string) => theme.fg("borderAccent", text);

		const body = this.options.lines.flatMap((line) => this.renderLine(line, innerWidth));
		this.totalLines = body.length;

		const maxRows = Math.max(12, Math.floor(tui.terminal.rows * 0.82));
		const chromeRows = 4; // top border, divider, footer, bottom border
		this.viewportHeight = Math.min(Math.max(MIN_VIEWPORT_LINES, maxRows - chromeRows), Math.max(MIN_VIEWPORT_LINES, body.length));
		this.scrollOffset = Math.min(this.scrollOffset, this.maxScrollOffset);

		const visible = body.slice(this.scrollOffset, this.scrollOffset + this.viewportHeight);
		while (visible.length < this.viewportHeight) visible.push("");

		const heading = ` ${theme.bold(theme.fg("accent", title))} `;
		const topLine = border("╭") + truncateToWidth(heading, safeWidth - 3, "…") + border("─".repeat(Math.max(1, safeWidth - 2 - visibleWidth(heading)))) + border("╮");
		const scrollLabel = body.length > this.viewportHeight ? ` ${this.scrollOffset + 1}-${this.scrollOffset + visible.length}/${body.length}` : "";
		const footer = theme.fg("muted", `Esc close · ↑↓ scroll${scrollLabel ? ` ·${scrollLabel}` : ""}`);
		const row = (content: string) => `${border("│")} ${padToWidth(content, innerWidth)} ${border("│")}`;

		return [
			topLine,
			...visible.map(row),
			border("├") + theme.fg("borderMuted", "─".repeat(safeWidth - 2)) + border("┤"),
			row(footer),
			border("╰") + border("─".repeat(safeWidth - 2)) + border("╯"),
		];
	}
}
