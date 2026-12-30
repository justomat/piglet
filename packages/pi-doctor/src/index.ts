import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { buildChecks } from "./doctor.ts";
import { DoctorOverlayComponent } from "./overlay.ts";
import { formatJson, formatText, type ReportLine, reportLines, summarize } from "./report.ts";
import { runChecks } from "./runner.ts";

const OVERLAY_OPTIONS = {
	anchor: "center" as const,
	width: "85%" as const,
	minWidth: 60,
	maxHeight: "88%" as const,
};

async function showOverlay(ctx: ExtensionCommandContext, title: string, lines: readonly ReportLine[]): Promise<void> {
	await ctx.ui.custom<void>((tui, theme, _keybindings, done) => new DoctorOverlayComponent({ tui, theme, title, lines, onClose: () => done() }), {
		overlay: true,
		overlayOptions: OVERLAY_OPTIONS,
	});
}

export default function piDoctor(pi: ExtensionAPI): void {
	pi.registerCommand("doctor", {
		description: "Diagnose the Pi install and config (/doctor json for raw output)",
		// No completion once "json" is typed in full, so Enter submits instead of accepting it again.
		getArgumentCompletions: (prefix) => {
			const typed = prefix.trim();
			return typed !== "json" && "json".startsWith(typed) ? [{ value: "json", label: "json" }] : null;
		},
		handler: async (args, ctx) => {
			const asJson = args.trim() === "json";
			if (args.trim() && !asJson) {
				ctx.ui.notify("Usage: /doctor [json]", "info");
				return;
			}
			if (ctx.hasUI) ctx.ui.setStatus("doctor", "doctor: running checks…");
			const results = await runChecks(buildChecks(pi, ctx)).finally(() => {
				if (ctx.hasUI) ctx.ui.setStatus("doctor", undefined);
			});
			const output = asJson ? formatJson(results) : formatText(results);

			if (ctx.mode === "tui") {
				const lines: ReportLine[] = asJson ? output.trimEnd().split("\n").map((text) => ({ kind: "plain", text })) : reportLines(results);
				await showOverlay(ctx, asJson ? "/doctor json" : "/doctor", lines);
				return;
			}
			if (ctx.mode === "rpc") {
				const { errors, warnings } = summarize(results);
				ctx.ui.notify(output, errors > 0 ? "error" : warnings > 0 ? "warning" : "info");
				return;
			}
			// In print and json modes Pi reserves real stdout for agent output and routes this to stderr.
			process.stdout.write(output);
		},
	});
}
