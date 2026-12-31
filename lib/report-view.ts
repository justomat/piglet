import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { type Component, isKeyRelease, Key, matchesKey, type TUI, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

/** What Space does in a report view: `/context` closes, `/doctor` pages down. */
export type SpaceAction = "close" | "pageDown";

export interface ReportViewOptions {
	tui: TUI;
	theme: Theme;
	title: string;
	/** Body lines for the given inner width (total width minus the border and padding). */
	body: (innerWidth: number) => readonly string[];
	onClose: () => void;
	/** Smallest total width; the body inner width is this minus 4. */
	minWidth: number;
	/** Footer text shown before the scroll position. */
	footerHint: string;
	spaceAction: SpaceAction;
	/** Color of the divider dashes. */
	dividerColor?: ThemeColor;
}

const MIN_VIEWPORT_LINES = 4;
const CHROME_ROWS = 4; // top border, divider, footer, bottom border

function padToWidth(line: string, width: number): string {
	const clipped = truncateToWidth(line, width, "");
	return clipped + " ".repeat(Math.max(0, width - visibleWidth(clipped)));
}

/** Scrollable bordered report view shared by the `/context` and `/doctor` overlays. */
export class ReportView implements Component {
	private readonly options: ReportViewOptions;
	private scrollOffset = 0;
	private viewportHeight = MIN_VIEWPORT_LINES;
	private bodyLineCount = 0;
	private cachedWidth: number | undefined;
	private cachedBody: readonly string[] | undefined;

	constructor(options: ReportViewOptions) {
		this.options = options;
	}

	invalidate(): void {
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

	handleInput(data: string): void {
		if (isKeyRelease(data)) return;
		const { spaceAction, onClose } = this.options;
		if (spaceAction === "close" && matchesKey(data, Key.space)) {
			onClose();
			return;
		}
		if (matchesKey(data, Key.escape) || matchesKey(data, Key.enter) || matchesKey(data, Key.ctrl("c")) || data === "q") {
			onClose();
			return;
		}
		if (matchesKey(data, Key.up) || data === "k") this.scrollTo(this.scrollOffset - 1);
		else if (matchesKey(data, Key.down) || data === "j") this.scrollTo(this.scrollOffset + 1);
		else if (matchesKey(data, Key.pageUp)) this.scrollTo(this.scrollOffset - Math.max(1, this.viewportHeight - 1));
		else if (matchesKey(data, Key.pageDown) || (spaceAction === "pageDown" && matchesKey(data, Key.space))) this.scrollTo(this.scrollOffset + Math.max(1, this.viewportHeight - 1));
		else if (matchesKey(data, Key.home) || data === "g") this.scrollTo(0);
		else if (matchesKey(data, Key.end) || data === "G") this.scrollTo(this.maxScrollOffset);
	}

	private body(innerWidth: number): readonly string[] {
		if (this.cachedBody && this.cachedWidth === innerWidth) return this.cachedBody;
		this.cachedBody = this.options.body(innerWidth);
		this.cachedWidth = innerWidth;
		return this.cachedBody;
	}

	render(width: number): string[] {
		const { theme, tui, title, minWidth, footerHint, dividerColor = "borderAccent" } = this.options;
		const safeWidth = Math.max(minWidth, width);
		const innerWidth = safeWidth - 4;
		const border = (text: string) => theme.fg("borderAccent", text);

		const body = this.body(innerWidth);
		this.bodyLineCount = body.length;
		const maxRows = Math.max(12, Math.floor(tui.terminal.rows * 0.82));
		this.viewportHeight = Math.min(Math.max(MIN_VIEWPORT_LINES, maxRows - CHROME_ROWS), Math.max(MIN_VIEWPORT_LINES, body.length));
		this.scrollOffset = Math.min(this.scrollOffset, this.maxScrollOffset);

		const heading = ` ${theme.bold(theme.fg("accent", title))} `;
		const shownHeading = truncateToWidth(heading, safeWidth - 3, "…");
		const top = border("╭") + shownHeading + border("─".repeat(Math.max(1, safeWidth - 2 - visibleWidth(shownHeading)))) + border("╮");
		const visible = body.slice(this.scrollOffset, this.scrollOffset + this.viewportHeight);
		while (visible.length < this.viewportHeight) visible.push("");
		const row = (content: string) => `${border("│")} ${padToWidth(content, innerWidth)} ${border("│")}`;

		const scroll = this.maxScrollOffset > 0 ? ` · ${this.scrollOffset + 1}-${Math.min(body.length, this.scrollOffset + this.viewportHeight)}/${body.length}` : "";
		const footer = theme.fg("muted", `${footerHint}${scroll}`);
		return [
			top,
			...visible.map(row),
			border("├") + theme.fg(dividerColor, "─".repeat(safeWidth - 2)) + border("┤"),
			row(footer),
			border("╰") + border("─".repeat(safeWidth - 2)) + border("╯"),
		];
	}
}
