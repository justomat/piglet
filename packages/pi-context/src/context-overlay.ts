import type { Theme } from "@earendil-works/pi-coding-agent";
import {
	type Component,
	isKeyRelease,
	Key,
	matchesKey,
	type TUI,
	truncateToWidth,
	visibleWidth,
} from "@earendil-works/pi-tui";
import type { ContextReport } from "./context-report.ts";
import { renderContextReport } from "./context-render.ts";

export interface ContextOverlayOptions {
	tui: TUI;
	theme: Theme;
	report: ContextReport;
	cwd: string;
	home?: string;
	onDone: () => void;
}

const MIN_VIEWPORT_LINES = 4;

function padToWidth(line: string, width: number): string {
	const clipped = truncateToWidth(line, width, "");
	return clipped + " ".repeat(Math.max(0, width - visibleWidth(clipped)));
}

/** Scrollable bordered `/context` view; Esc, Enter, Space or q closes it. */
export class ContextOverlayComponent implements Component {
	private readonly options: ContextOverlayOptions;
	private scrollOffset = 0;
	private viewportHeight = MIN_VIEWPORT_LINES;
	private bodyLineCount = 0;
	private cachedWidth: number | undefined;
	private cachedBody: string[] | undefined;

	constructor(options: ContextOverlayOptions) {
		this.options = options;
	}

	public invalidate(): void {
		this.cachedWidth = undefined;
		this.cachedBody = undefined;
	}

	private get maxScrollOffset(): number {
		return Math.max(0, this.bodyLineCount - this.viewportHeight);
	}

	private scrollTo(offset: number): void {
		this.scrollOffset = Math.max(0, Math.min(this.maxScrollOffset, offset));
		this.options.tui.requestRender();
	}

	public handleInput(data: string): void {
		if (isKeyRelease(data)) return;
		if (
			matchesKey(data, Key.escape) ||
			matchesKey(data, Key.enter) ||
			matchesKey(data, Key.space) ||
			matchesKey(data, Key.ctrl("c")) ||
			data === "q"
		) {
			this.options.onDone();
			return;
		}
		if (matchesKey(data, Key.up) || data === "k") this.scrollTo(this.scrollOffset - 1);
		else if (matchesKey(data, Key.down) || data === "j") this.scrollTo(this.scrollOffset + 1);
		else if (matchesKey(data, Key.pageUp)) this.scrollTo(this.scrollOffset - Math.max(1, this.viewportHeight - 1));
		else if (matchesKey(data, Key.pageDown)) this.scrollTo(this.scrollOffset + Math.max(1, this.viewportHeight - 1));
		else if (matchesKey(data, Key.home) || data === "g") this.scrollTo(0);
		else if (matchesKey(data, Key.end) || data === "G") this.scrollTo(this.maxScrollOffset);
	}

	private body(innerWidth: number): string[] {
		if (this.cachedBody && this.cachedWidth === innerWidth) return this.cachedBody;
		const { theme, report, cwd, home } = this.options;
		this.cachedBody = renderContextReport(report, {
			width: innerWidth,
			paint: (color, text) => theme.fg(color, text),
			cwd,
			...(home ? { home } : {}),
		});
		this.cachedWidth = innerWidth;
		return this.cachedBody;
	}

	public render(width: number): string[] {
		const { theme, tui } = this.options;
		const safeWidth = Math.max(34, width);
		const innerWidth = safeWidth - 4;
		const border = (text: string) => theme.fg("borderAccent", text);

		const body = this.body(innerWidth);
		this.bodyLineCount = body.length;
		const maxRows = Math.max(12, Math.floor(tui.terminal.rows * 0.82));
		// Chrome: top border, divider, footer, bottom border.
		this.viewportHeight = Math.min(Math.max(MIN_VIEWPORT_LINES, maxRows - 4), Math.max(MIN_VIEWPORT_LINES, body.length));
		this.scrollOffset = Math.min(this.scrollOffset, this.maxScrollOffset);

		const title = ` ${theme.bold(theme.fg("accent", "/context"))} `;
		const top = border("╭") + title + border("─".repeat(Math.max(1, safeWidth - 2 - visibleWidth(title)))) + border("╮");
		const visible = body.slice(this.scrollOffset, this.scrollOffset + this.viewportHeight);
		while (visible.length < this.viewportHeight) visible.push("");
		const content = visible.map((line) => `${border("│")} ${padToWidth(line, innerWidth)} ${border("│")}`);

		const scroll =
			this.maxScrollOffset > 0
				? ` · ${this.scrollOffset + 1}-${Math.min(body.length, this.scrollOffset + this.viewportHeight)}/${body.length}`
				: "";
		const footer = theme.fg("muted", `Esc close · ↑↓/PgUp/PgDn scroll${scroll}`);
		return [
			top,
			...content,
			border("├") + border("─".repeat(safeWidth - 2)) + border("┤"),
			`${border("│")} ${padToWidth(footer, innerWidth)} ${border("│")}`,
			border("╰") + border("─".repeat(safeWidth - 2)) + border("╯"),
		];
	}
}
