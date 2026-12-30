import { homedir } from "node:os";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem } from "@earendil-works/pi-tui";
import { ContextOverlayComponent } from "./context-overlay.ts";
import { buildContextReport, type ContextReport } from "./context-report.ts";
import { plainPaint, renderContextReport } from "./context-render.ts";

const PLAIN_WIDTH = 88;
const OVERLAY_OPTIONS = {
	anchor: "center" as const,
	width: "80%" as const,
	minWidth: 60,
	maxHeight: "86%" as const,
};
const ARGUMENTS: AutocompleteItem[] = [{ value: "json", label: "json", description: "Print the raw numbers as JSON" }];

/** Collect what currently fills the context window from the session, settings and tool registry. */
export function collectContextReport(pi: ExtensionAPI, ctx: ExtensionCommandContext): ContextReport {
	const options = ctx.getSystemPromptOptions();
	const hidden = new Set(options.hiddenTools ?? []);
	const active = new Set(pi.getActiveTools());
	const tools = pi.getAllTools().filter((tool) => active.has(tool.name) && !hidden.has(tool.name));
	const model = ctx.model;
	return buildContextReport({
		model: model ? { provider: model.provider, id: model.id, name: model.name } : undefined,
		usage: ctx.getContextUsage(),
		settings: pi.getSettings(),
		systemPrompt: ctx.getSystemPrompt(),
		contextFiles: options.contextFiles ?? [],
		skills: options.skills ?? [],
		tools,
		messages: ctx.sessionManager.buildSessionProjection().messages,
	});
}

function output(ctx: ExtensionCommandContext, text: string): void {
	if (ctx.hasUI) ctx.ui.notify(text, "info");
	else if (ctx.mode === "print") process.stdout.write(`${text}\n`);
}

export default function contextExtension(pi: ExtensionAPI): void {
	pi.registerCommand("context", {
		description: "Show what fills the current context window (`/context json` for raw numbers)",
		getArgumentCompletions: (prefix) => {
			const matches = ARGUMENTS.filter((item) => item.value.startsWith(prefix.trim()));
			return matches.length > 0 ? matches : null;
		},
		handler: async (args, ctx) => {
			const mode = args.trim().toLowerCase();
			if (mode !== "" && mode !== "json") {
				output(ctx, `Unknown /context argument: ${args.trim()}. Use /context or /context json.`);
				return;
			}
			const report = collectContextReport(pi, ctx);
			if (mode === "json") {
				output(ctx, JSON.stringify(report, null, 2));
				return;
			}
			const home = homedir();
			if (ctx.mode !== "tui") {
				output(ctx, renderContextReport(report, { width: PLAIN_WIDTH, paint: plainPaint, cwd: ctx.cwd, home }).join("\n"));
				return;
			}
			await ctx.ui.custom<void>(
				(tui, theme, _keybindings, done) =>
					new ContextOverlayComponent({ tui, theme, report, cwd: ctx.cwd, home, onDone: () => done() }),
				{ overlay: true, overlayOptions: OVERLAY_OPTIONS },
			);
		},
	});
}
