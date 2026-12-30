/**
 * pi-quiet-footer: replaces Pi's footer with a quieter one.
 *
 *   ~/src/project (main) · session name
 *   223k tokens · 99.6% cached · $3.41 · 15% of 1M        claude-opus → claude-opus-5-5 · medium
 *   <statuses from other extensions>
 *
 * The first and last lines match Pi's footer. The stats line drops cache read and write totals,
 * merges input and output tokens, and shows a virtual model's thinking level only once, after the
 * model that answered.
 */

import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { type FooterModel, type FooterStats, formatModel, partsWidth, SEPARATOR, statsParts } from "./format.ts";

/** Pi's API name for virtual models (`VIRTUAL_MODEL_API` in pi-coding-agent). */
const VIRTUAL_MODEL_API = "pi-virtual";
const MIN_GAP = 2;

interface Totals {
	tokens: number;
	cost: number;
	cacheHitRate?: number;
}

function sanitize(text: string): string {
	return text.replace(/[\r\n\t]/g, " ").replace(/ +/g, " ").trim();
}

function cwdLabel(cwd: string): string {
	const home = homedir();
	return cwd === home ? "~" : cwd.startsWith(`${home}/`) ? `~${cwd.slice(home.length)}` : cwd;
}

/** Totals over every entry, as Pi's footer counts them: responses, tool and summary usage included. */
function sessionTotals(ctx: ExtensionContext): Totals {
	let tokens = 0;
	let cost = 0;
	let cacheHitRate: number | undefined;
	let cacheUsed = false;
	const add = (usage: Usage | undefined) => {
		if (!usage) return;
		tokens += usage.input + usage.output;
		cost += usage.cost?.total ?? 0;
		if (usage.cacheRead || usage.cacheWrite) cacheUsed = true;
	};
	for (const entry of ctx.sessionManager.getEntries()) {
		if (entry.type === "usage") add(entry.usage);
		else if (entry.type === "message" && entry.message.role === "assistant") {
			const usage = entry.message.usage;
			add(usage);
			const prompt = usage.input + usage.cacheRead + usage.cacheWrite;
			cacheHitRate = prompt > 0 ? (usage.cacheRead / prompt) * 100 : undefined;
		} else if (entry.type === "message" && entry.message.role === "toolResult") add(entry.message.usage);
		else if ((entry.type === "branch_summary" || entry.type === "compaction") && entry.usage) add(entry.usage);
	}
	return { tokens, cost, cacheHitRate: cacheUsed ? cacheHitRate : undefined };
}

/** Latest successful response on the current branch: its model is the one a virtual model routed to. */
function latestResponse(ctx: ExtensionContext): AssistantMessage | undefined {
	const branch = ctx.sessionManager.getBranch();
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i];
		if (entry.type !== "message" || entry.message.role !== "assistant") continue;
		const message = entry.message;
		if (message.stopReason !== "error" && message.stopReason !== "aborted") return message;
	}
	return undefined;
}

function footerModel(pi: ExtensionAPI, ctx: ExtensionContext): FooterModel {
	const model = ctx.model;
	if (!model) return { selected: "no model" };
	const level = pi.getThinkingLevel();
	const selectedThinking = model.reasoning ? (level === "off" ? "thinking off" : level) : undefined;
	if (model.api !== VIRTUAL_MODEL_API) return { selected: model.id, thinking: selectedThinking };
	const routed = latestResponse(ctx);
	if (!routed) return { selected: model.id, thinking: selectedThinking };
	return { selected: model.id, routed: routed.model, thinking: routed.thinkingLevel };
}

/** Reads `compaction.enabled` from global and project settings; the project file wins. */
function autoCompactionReader(cwd: string): () => boolean {
	const agentDir = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
	const files = [join(agentDir, "settings.json"), join(cwd, ".pi", "settings.json")];
	const cache = new Map<string, { mtime: number; enabled?: boolean }>();
	const read = (file: string): boolean | undefined => {
		let mtime: number;
		try {
			mtime = statSync(file).mtimeMs;
		} catch {
			return undefined;
		}
		const cached = cache.get(file);
		if (cached?.mtime === mtime) return cached.enabled;
		let enabled: boolean | undefined;
		try {
			const value: unknown = JSON.parse(readFileSync(file, "utf8"))?.compaction?.enabled;
			enabled = typeof value === "boolean" ? value : undefined;
		} catch {
			enabled = undefined;
		}
		cache.set(file, { mtime, enabled });
		return enabled;
	};
	return () => files.reduce<boolean>((enabled, file) => read(file) ?? enabled, true);
}

export default function quietFooter(pi: ExtensionAPI): void {
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		const autoCompaction = autoCompactionReader(ctx.cwd);
		let cached: { key: string; totals: Totals } | undefined;
		const totals = (): Totals => {
			// Every appended entry moves the leaf, so session and leaf identify the totals.
			const sm = ctx.sessionManager;
			const key = `${sm.getSessionId()}:${sm.getLeafId()}`;
			if (cached?.key !== key) cached = { key, totals: sessionTotals(ctx) };
			return cached.totals;
		};

		ctx.ui.setFooter((tui, theme, footerData) => {
			const unsubscribe = footerData.onBranchChange(() => tui.requestRender());
			const dim = (text: string) => theme.fg("dim", text);
			return {
				dispose: unsubscribe,
				invalidate() {},
				render(width: number): string[] {
					let location = cwdLabel(ctx.sessionManager.getCwd());
					const branch = footerData.getGitBranch();
					if (branch) location += ` (${branch})`;
					const name = ctx.sessionManager.getSessionName();
					if (name) location += `${SEPARATOR}${name}`;

					const { tokens, cost, cacheHitRate } = totals();
					const usage = ctx.getContextUsage();
					const stats: FooterStats = {
						tokens,
						cost,
						cacheHitRate,
						contextPercent: usage ? usage.percent : 0,
						contextWindow: usage?.contextWindow ?? ctx.model?.contextWindow ?? 0,
						autoCompaction: autoCompaction(),
					};
					const right = formatModel(footerModel(pi, ctx));

					// Drop the least useful stats until the line fits; context always stays.
					let parts = statsParts(stats);
					while (partsWidth(parts) + MIN_GAP + visibleWidth(right) > width) {
						const highest = Math.max(...parts.map((part) => part.drop));
						if (highest === 0) break;
						parts = parts.filter((part) => part.drop !== highest);
					}
					const left = parts.map((part) => theme.fg(part.tone, part.text)).join(dim(SEPARATOR));
					const leftWidth = partsWidth(parts);
					const room = width - leftWidth - MIN_GAP;
					const shownRight = room > 0 ? truncateToWidth(right, room, "") : "";
					const gap = " ".repeat(Math.max(0, width - leftWidth - visibleWidth(shownRight)));
					const lines = [
						truncateToWidth(dim(location), width, dim("...")),
						truncateToWidth(left + dim(gap + shownRight), width, ""),
					];

					const statuses = [...footerData.getExtensionStatuses().entries()]
						.sort(([a], [b]) => a.localeCompare(b))
						.map(([, text]) => sanitize(text));
					if (statuses.length > 0) lines.push(truncateToWidth(statuses.join(" "), width, dim("...")));
					return lines;
				},
			};
		});
	});
}
