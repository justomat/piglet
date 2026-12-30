/** Pure formatting for the quiet footer's stats line. No Pi imports, so tests can run it directly. */

export interface FooterStats {
	/** Input plus output tokens for the whole session. */
	tokens: number;
	/** Cache hit rate of the latest response, 0-100. Undefined when the provider reports no cache use. */
	cacheHitRate?: number;
	/** Total session cost in dollars. */
	cost: number;
	/** Context use, 0-100. Null right after compaction, before the next response. */
	contextPercent: number | null;
	contextWindow: number;
	autoCompaction: boolean;
}

export interface FooterModel {
	/** Selected model id, such as `claude-opus` for a virtual model. */
	selected: string;
	/** Model that answered the latest request, when the selected model is virtual. */
	routed?: string;
	/** Thinking level to show. Undefined for models without reasoning. */
	thinking?: string;
}

export type Tone = "dim" | "warning" | "error";
export interface Part {
	text: string;
	tone: Tone;
}

const SEPARATOR = " · ";

/** Like Pi's footer, without a trailing `.0`: `1M`, not `1.0M`. */
export function formatTokens(count: number): string {
	const short = (value: number, unit: string) => `${value.toFixed(1).replace(/\.0$/, "")}${unit}`;
	if (count < 1000) return `${count}`;
	if (count < 10_000) return short(count / 1000, "k");
	if (count < 1_000_000) return `${Math.round(count / 1000)}k`;
	if (count < 10_000_000) return short(count / 1_000_000, "M");
	return `${Math.round(count / 1_000_000)}M`;
}

/** `15% of 1M`. One decimal below 10% so early growth stays visible. */
function contextPart(stats: FooterStats): Part {
	const window = formatTokens(stats.contextWindow);
	if (stats.contextPercent === null) return { text: `? of ${window}`, tone: "dim" };
	const p = stats.contextPercent;
	const shown = p < 10 ? p.toFixed(1).replace(/\.0$/, "") : Math.round(p).toString();
	const tone: Tone = p > 90 ? "error" : p > 70 ? "warning" : "dim";
	return { text: `${shown}% of ${window}`, tone };
}

/**
 * Stats parts in display order. Each part carries its drop priority: higher numbers are dropped
 * first when the line is too narrow. Context and auto-compaction are never dropped.
 */
export function statsParts(stats: FooterStats): Array<Part & { drop: number }> {
	const parts: Array<Part & { drop: number }> = [];
	if (stats.tokens > 0) parts.push({ text: `${formatTokens(stats.tokens)} tokens`, tone: "dim", drop: 3 });
	if (stats.cacheHitRate !== undefined) {
		parts.push({ text: `${stats.cacheHitRate.toFixed(1)}% cached`, tone: stats.cacheHitRate < 80 ? "warning" : "dim", drop: 2 });
	}
	if (stats.cost > 0) parts.push({ text: `$${stats.cost.toFixed(2)}`, tone: "dim", drop: 1 });
	parts.push({ ...contextPart(stats), drop: 0 });
	if (!stats.autoCompaction) parts.push({ text: "auto-compact off", tone: "warning", drop: 0 });
	return parts;
}

/** `claude-opus → claude-opus-5-5 · medium`, or `gpt-6.2-sol · medium` without routing. */
export function formatModel(model: FooterModel): string {
	const name = model.routed ? `${model.selected} → ${model.routed}` : model.selected;
	return model.thinking ? `${name}${SEPARATOR}${model.thinking}` : name;
}

/** Visible width of the joined parts. Every character in these strings is one column wide. */
export function partsWidth(parts: readonly Part[]): number {
	return parts.reduce((sum, part, i) => sum + part.text.length + (i ? SEPARATOR.length : 0), 0);
}

export { SEPARATOR };
