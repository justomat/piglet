import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Component, TUI } from "@earendil-works/pi-tui";
import { ReportView } from "@geraldi/pi-shared/report-view";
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

/** Scrollable bordered `/context` view; Esc, Enter, Space or q closes it. */
export class ContextOverlayComponent implements Component {
	private readonly view: ReportView;

	constructor(options: ContextOverlayOptions) {
		const { tui, theme, report, cwd, home, onDone } = options;
		this.view = new ReportView({
			tui,
			theme,
			title: "/context",
			onClose: onDone,
			minWidth: 34,
			footerHint: "Esc close · ↑↓/PgUp/PgDn scroll",
			spaceAction: "close",
			body: (innerWidth) =>
				renderContextReport(report, {
					width: innerWidth,
					paint: (color, text) => theme.fg(color, text),
					cwd,
					...(home ? { home } : {}),
				}),
		});
	}

	public invalidate(): void {
		this.view.invalidate();
	}

	public handleInput(data: string): void {
		this.view.handleInput(data);
	}

	public render(width: number): string[] {
		return this.view.render(width);
	}
}
