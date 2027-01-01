import type { Theme } from "@earendil-works/pi-coding-agent";
import { type Component, type TUI, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { ReportView } from "@geraldi/pi-shared/report-view";
import type { ReportLine } from "./report.ts";

export interface DoctorOverlayOptions {
	tui: TUI;
	theme: Theme;
	title: string;
	lines: readonly ReportLine[];
	onClose: () => void;
}

/** Wraps `text` to the width left after `prefix`, indenting continuation lines under the text. */
function hanging(prefix: string, text: string, innerWidth: number): string[] {
	const indent = " ".repeat(visibleWidth(prefix));
	return wrapTextWithAnsi(text, Math.max(8, innerWidth - indent.length)).map((part, i) => `${i === 0 ? prefix : indent}${part}`);
}

function renderLine(line: ReportLine, innerWidth: number, theme: Theme): string[] {
	const color = line.status === "error" ? "error" : line.status === "warn" ? "warning" : line.status === "info" ? "accent" : "success";
	switch (line.kind) {
		case "summary":
			return wrapTextWithAnsi(theme.bold(line.text), innerWidth);
		case "group":
			return [theme.bold(theme.fg("accent", line.text))];
		case "finding": {
			const [symbol = "", ...rest] = line.text.split(" ");
			return hanging(`  ${theme.fg(color, symbol)} `, rest.join(" "), innerWidth);
		}
		case "fix":
			return hanging("      ", theme.fg("muted", line.text.trimStart()), innerWidth);
		case "blank":
			return [""];
		case "plain":
			return wrapTextWithAnsi(line.text, innerWidth);
	}
}

/** Scrollable read-only report. Esc, q or Enter closes; ↑↓ / j k / PgUp PgDn / Space / g G scroll. */
export class DoctorOverlayComponent implements Component {
	private readonly view: ReportView;

	constructor(options: DoctorOverlayOptions) {
		const { tui, theme, title, lines, onClose } = options;
		this.view = new ReportView({
			tui,
			theme,
			title,
			onClose,
			minWidth: 24,
			footerHint: "Esc close · ↑↓ scroll",
			spaceAction: "pageDown",
			dividerColor: "borderMuted",
			body: (innerWidth) => lines.flatMap((line) => renderLine(line, innerWidth, theme)),
		});
	}

	invalidate(): void {
		this.view.invalidate();
	}

	handleInput(data: string): void {
		this.view.handleInput(data);
	}

	render(width: number): string[] {
		return this.view.render(width);
	}
}
