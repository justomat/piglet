import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { ContextCategoryId, ContextReport } from "./context-report.ts";

/** Colors a span of text; the identity function gives plain text. */
export type Paint = (color: ThemeColor, text: string) => string;

export const plainPaint: Paint = (_color, text) => text;

export interface RenderContextReportOptions {
	width: number;
	paint: Paint;
	cwd: string;
	home?: string;
	/** How many of the largest tool definitions to list. */
	topTools?: number;
}

const DEFAULT_TOP_TOOLS = 10;
const MAX_BAR_CELLS = 60;
const USED_CELL = "█";
const FREE_CELL = "░";
const BUFFER_CELL = "▒";

const CATEGORY_COLORS: Record<ContextCategoryId, ThemeColor> = {
	systemPrompt: "accent",
	contextFiles: "syntaxString",
	skills: "mdHeading",
	tools: "toolTitle",
	userMessages: "success",
	assistantMessages: "mdLink",
	toolResults: "syntaxNumber",
	customMessages: "customMessageLabel",
	summaries: "thinkingText",
};
const MESSAGE_CATEGORIES = new Set<ContextCategoryId>([
	"userMessages",
	"assistantMessages",
	"toolResults",
	"customMessages",
	"summaries",
]);
const UNATTRIBUTED_COLOR: ThemeColor = "muted";
const FREE_COLOR: ThemeColor = "dim";
const BUFFER_COLOR: ThemeColor = "warning";

/** Compact token count: 950, 12.3k, 1.2M. */
export function formatTokens(tokens: number): string {
	const sign = tokens < 0 ? "-" : "";
	const value = Math.abs(tokens);
	if (value < 1000) return `${sign}${Math.round(value)}`;
	if (value < 1_000_000) return `${sign}${trimZero((value / 1000).toFixed(1))}k`;
	return `${sign}${trimZero((value / 1_000_000).toFixed(1))}M`;
}

function trimZero(text: string): string {
	return text.endsWith(".0") ? text.slice(0, -2) : text;
}

export function formatPercent(part: number, whole: number | undefined): string {
	if (!whole) return "";
	return `${((part / whole) * 100).toFixed(1)}%`;
}

/**
 * Split `cells` bar cells across `values` by largest remainder. Every positive value gets at least one
 * cell while some other segment can spare one, so small categories stay visible.
 */
export function allocateBarCells(values: readonly number[], cells: number): number[] {
	const total = values.reduce((sum, value) => sum + Math.max(0, value), 0);
	if (total <= 0 || cells <= 0) return values.map(() => 0);
	const exact = values.map((value) => (Math.max(0, value) / total) * cells);
	const result = exact.map(Math.floor);
	let leftover = cells - result.reduce((sum, value) => sum + value, 0);
	const byRemainder = exact.map((value, index) => ({ index, remainder: value - Math.floor(value) }));
	byRemainder.sort((a, b) => b.remainder - a.remainder);
	for (const { index } of byRemainder) {
		if (leftover <= 0) break;
		result[index] = (result[index] ?? 0) + 1;
		leftover -= 1;
	}
	for (let index = 0; index < values.length; index++) {
		if ((values[index] ?? 0) <= 0 || (result[index] ?? 0) > 0) continue;
		let donor = -1;
		for (let candidate = 0; candidate < result.length; candidate++) {
			if ((result[candidate] ?? 0) > 1 && (donor < 0 || (result[candidate] ?? 0) > (result[donor] ?? 0))) {
				donor = candidate;
			}
		}
		if (donor < 0) break;
		result[donor] = (result[donor] ?? 0) - 1;
		result[index] = 1;
	}
	return result;
}

/** Show a path relative to `cwd` when inside it, otherwise with the home directory as `~`. */
export function displayPath(path: string, cwd: string, home?: string): string {
	const base = cwd.endsWith("/") ? cwd : `${cwd}/`;
	if (path.startsWith(base)) return path.slice(base.length);
	if (home) {
		const homeBase = home.endsWith("/") ? home : `${home}/`;
		if (path.startsWith(homeBase)) return `~/${path.slice(homeBase.length)}`;
	}
	return path;
}

interface Segment {
	label: string;
	tokens: number;
	color: ThemeColor;
	cell: string;
	count?: number;
}

function reportSegments(report: ContextReport): Segment[] {
	const segments: Segment[] = report.categories.map((category) => ({
		label: category.label,
		tokens: category.tokens,
		color: CATEGORY_COLORS[category.id],
		cell: USED_CELL,
		count: category.count,
	}));
	if (report.unattributedTokens !== null && report.unattributedTokens > 0) {
		segments.push({ label: "Unattributed", tokens: report.unattributedTokens, color: UNATTRIBUTED_COLOR, cell: USED_CELL });
	}
	if (report.freeTokens !== undefined) {
		segments.push({ label: "Free space", tokens: report.freeTokens, color: FREE_COLOR, cell: FREE_CELL });
	}
	if (report.compaction.enabled && report.contextWindow) {
		segments.push({
			label: "Auto-compact buffer",
			tokens: report.compactionBufferTokens,
			color: BUFFER_COLOR,
			cell: BUFFER_CELL,
		});
	}
	return segments;
}

function renderBar(segments: readonly Segment[], cells: number, paint: Paint): string {
	const allocation = allocateBarCells(
		segments.map((segment) => segment.tokens),
		cells,
	);
	return segments
		.map((segment, index) => {
			const count = allocation[index] ?? 0;
			return count > 0 ? paint(segment.color, segment.cell.repeat(count)) : "";
		})
		.join("");
}

function fit(text: string, width: number): string {
	return truncateToWidth(text, Math.max(1, width), "…");
}

function padEnd(text: string, width: number): string {
	const clipped = truncateToWidth(text, width, "…");
	return clipped + " ".repeat(Math.max(0, width - visibleWidth(clipped)));
}

function padStart(text: string, width: number): string {
	return " ".repeat(Math.max(0, width - visibleWidth(text))) + text;
}

/** One table row: a label column that shrinks to fit, then right-aligned numeric columns. */
function row(width: number, label: string, columns: readonly string[], columnWidth = 9): string {
	const labelWidth = Math.max(8, width - columns.length * columnWidth);
	return truncateToWidth(
		padEnd(label, labelWidth) + columns.map((column) => padStart(column, columnWidth)).join(""),
		width,
		"",
	);
}

function modelLabel(report: ContextReport): string {
	if (!report.model) return "no model";
	const { name, provider, id } = report.model;
	return name === id ? `${provider}/${id}` : `${name} (${provider}/${id})`;
}

function summaryLine(report: ContextReport): string {
	const parts: string[] = [];
	const window = report.contextWindow;
	if (report.reportedTokens !== null && window) {
		const percent = report.reportedPercent ?? (report.reportedTokens / window) * 100;
		parts.push(`${formatTokens(report.reportedTokens)} / ${formatTokens(window)} tokens (${percent.toFixed(1)}%)`);
	} else if (window) {
		parts.push(`~${formatTokens(report.estimatedTokens)} / ${formatTokens(window)} tokens (estimated; Pi reports unknown until the next response)`);
	} else {
		parts.push(`~${formatTokens(report.estimatedTokens)} tokens (context window unknown)`);
	}
	if (report.freeTokens !== undefined) parts.push(`${formatTokens(report.freeTokens)} free`);
	return parts.join(" · ");
}

function compactionLine(report: ContextReport): string {
	const { compaction } = report;
	if (!compaction.enabled) return `Auto-compaction off (reserve ${formatTokens(compaction.reserveTokens)})`;
	if (compaction.thresholdTokens === undefined) {
		return `Auto-compaction on, reserve ${formatTokens(compaction.reserveTokens)}`;
	}
	return `Auto-compaction at ${formatTokens(compaction.thresholdTokens)} (reserve ${formatTokens(compaction.reserveTokens)})`;
}

function reconcileLines(report: ContextReport): string[] {
	const estimate = `Estimated sum ${formatTokens(report.estimatedTokens)}`;
	if (report.reportedTokens === null || report.unattributedTokens === null) {
		return [`${estimate}. Pi has no reported total yet (after compaction it is unknown until the next response).`];
	}
	const messageCount = report.categories
		.filter((category) => MESSAGE_CATEGORIES.has(category.id))
		.reduce((total, category) => total + category.count, 0);
	if (report.reportedTokens === 0 && messageCount === 0) {
		return [`${estimate}. Pi reports 0 before the first request; the estimate is what that request will carry.`];
	}
	const diff = report.unattributedTokens;
	const sign = diff > 0 ? "+" : "";
	return [
		`${estimate} vs Pi reported ${formatTokens(report.reportedTokens)} (${sign}${formatTokens(diff)}).`,
		diff >= 0
			? "Unattributed = reported minus estimated: tokenizer difference and provider overhead."
			: "The chars/4 estimate is above the reported total; category sizes are upper bounds.",
	];
}

/** Text lines for the `/context` view. Pass `plainPaint` for uncolored output. */
export function renderContextReport(report: ContextReport, options: RenderContextReportOptions): string[] {
	const { paint, cwd, home } = options;
	const width = Math.max(30, options.width);
	const topTools = options.topTools ?? DEFAULT_TOP_TOOLS;
	const heading = (text: string) => paint("accent", text);
	const muted = (text: string) => paint("muted", text);
	const lines: string[] = [];

	lines.push(fit(`${heading("Context usage")} ${muted("·")} ${modelLabel(report)}`, width));
	const segments = reportSegments(report);
	lines.push(renderBar(segments, Math.min(MAX_BAR_CELLS, width), paint));
	lines.push(fit(summaryLine(report), width));
	lines.push(fit(muted(compactionLine(report)), width));
	lines.push("");

	const window = report.contextWindow;
	lines.push(muted(row(width, "Category", ["Tokens", "% window", "Items"])));
	for (const segment of segments) {
		const marker = paint(segment.color, segment.cell);
		lines.push(
			row(width, `${marker} ${segment.label}`, [
				formatTokens(segment.tokens),
				formatPercent(segment.tokens, window),
				segment.count === undefined ? "" : String(segment.count),
			]),
		);
	}
	lines.push("");
	for (const line of reconcileLines(report)) lines.push(fit(muted(line), width));
	lines.push(fit(muted("All category numbers are chars/4 estimates, not exact tokenizer counts."), width));

	if (report.contextFiles.length > 0) {
		lines.push("", heading(`Context files (${report.contextFiles.length})`));
		for (const file of report.contextFiles) {
			lines.push(row(width, `  ${displayPath(file.path, cwd, home)}`, [formatTokens(file.tokens)]));
		}
	}
	if (report.skills.length > 0) {
		lines.push("", heading(`Skills (${report.skills.length})`));
		for (const skill of report.skills) lines.push(row(width, `  ${skill.name}`, [formatTokens(skill.tokens)]));
	}
	if (report.tools.length > 0) {
		const shown = report.tools.slice(0, topTools);
		const title =
			shown.length < report.tools.length
				? `Tool definitions (${report.tools.length} active, largest ${shown.length})`
				: `Tool definitions (${report.tools.length} active)`;
		lines.push("", heading(title));
		for (const tool of shown) lines.push(row(width, `  ${tool.name}`, [formatTokens(tool.tokens)]));
	}
	if (report.toolResults.length > 0) {
		lines.push("", heading(`Largest tool results (top ${report.toolResults.length})`));
		for (const result of report.toolResults) {
			const name = result.isError ? paint("error", result.toolName) : result.toolName;
			const label = result.label ? ` ${muted(result.label)}` : "";
			lines.push(row(width, `  ${name}${label}`, [formatTokens(result.tokens)]));
		}
	}
	return lines;
}
