/**
 * Splits a model ID into a family, a version, and an optional snapshot date.
 *
 *   claude-opus-5-5           -> family claude-opus,    version [5,5]
 *   gpt-6.3-astra             -> family gpt-astra,      version [6,3]
 *   deepseek-v4.1-flash-1017  -> family deepseek-flash, version [4,1], date 1017 (MMDD)
 *   claude-haiku-4-5-20251001 -> family claude-haiku,   version [4,5], date 20251001
 *   gpt-4o-2024-08-06         -> family gpt-4o,                        date 20240806
 *   kimi-k3                   -> family kimi,           version [3]
 *   anthropic/claude-opus-5-5 -> family claude-opus
 *   claude/fable-5-2          -> family claude-fable
 *   o4-mini                   -> family o-mini,         version [4]
 */
export interface ParsedModelId {
	family: string;
	version: number[];
	/** Snapshot date. `digits` is 4 (MMDD) or 8 (YYYYMMDD). */
	date?: { value: number; digits: 4 | 8 };
}

const VERSION = /^v?(\d{1,3}(?:\.\d+)*)$/;
const LETTER_VERSION = /^([a-uw-z])(\d{1,3}(?:\.\d+)*)$/;

function isMonthDay(mm: number, dd: number): boolean {
	return mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31;
}

function isMmdd(token: string): boolean {
	return /^\d{4}$/.test(token) && isMonthDay(Number(token.slice(0, 2)), Number(token.slice(2)));
}

function isYyyymmdd(token: string): boolean {
	return /^(19|20)\d{6}$/.test(token) && isMonthDay(Number(token.slice(4, 6)), Number(token.slice(6)));
}

function isYymmdd(token: string): boolean {
	return /^\d{6}$/.test(token) && isMonthDay(Number(token.slice(2, 4)), Number(token.slice(4)));
}

/** Removes a trailing date from `tokens` and returns it. */
function takeDate(tokens: string[]): ParsedModelId["date"] {
	const n = tokens.length;
	// YYYY-MM-DD
	if (n >= 4 && /^(19|20)\d{2}$/.test(tokens[n - 3]) && /^\d{2}$/.test(tokens[n - 2]) && /^\d{2}$/.test(tokens[n - 1])) {
		if (isMonthDay(Number(tokens[n - 2]), Number(tokens[n - 1]))) {
			const value = Number(tokens.splice(n - 3, 3).join(""));
			return { value, digits: 8 };
		}
	}
	const last = tokens[n - 1];
	if (n >= 2 && last !== undefined) {
		if (isYyyymmdd(last)) return { value: Number(tokens.pop()), digits: 8 };
		if (isYymmdd(last)) return { value: 20_000_000 + Number(tokens.pop()), digits: 8 };
		if (isMmdd(last)) return { value: Number(tokens.pop()), digits: 4 };
	}
	return undefined;
}

/**
 * IDs with `/` come in two styles:
 * - vendor namespace, `anthropic/claude-opus-5-5`: the last segment is a full model ID -> claude-opus
 * - brand folder, `claude/fable-5-2`, `gpt/6.3-astra`: the segments join with `-` -> claude-fable
 * The last segment counts as a full ID when it starts with a word and parses to a family of
 * two or more words.
 */
export function parseModelId(id: string): ParsedModelId | undefined {
	if (!id.includes("/")) return parsePlainId(id);
	const last = id.slice(id.lastIndexOf("/") + 1);
	const alone = /^[a-z]{3,}-/i.test(last) ? parsePlainId(last) : undefined;
	if (alone && alone.family.includes("-")) return alone;
	return parsePlainId(id.replaceAll("/", "-"));
}

function parsePlainId(id: string): ParsedModelId | undefined {
	const tokens = id.toLowerCase().split(/[-_]/).filter(Boolean);
	if (tokens.includes("latest")) return undefined;
	const date = takeDate(tokens);

	const family: string[] = [];
	const version: number[] = [];
	let state: "before" | "in" | "after" = "before";
	for (const token of tokens) {
		const plain = state !== "after" ? VERSION.exec(token) : null;
		const lettered = state === "before" ? LETTER_VERSION.exec(token) : null;
		if (plain) {
			version.push(...plain[1].split(".").map(Number));
			state = "in";
		} else if (lettered) {
			// o3, o4-mini keep the letter as the family name; kimi-k3 drops it.
			if (family.length === 0) family.push(lettered[1]);
			version.push(...lettered[2].split(".").map(Number));
			// A lettered version such as k3 or o3 stands alone.
			state = "after";
		} else {
			if (state === "in") state = "after";
			family.push(token);
		}
	}
	// Trailing MM-DD after the version, e.g. gemini-2.5-pro-preview-05-06.
	let parsedDate = date;
	if (!parsedDate && family.length >= 2 && state === "after") {
		const mm = family.at(-2)!;
		const dd = family.at(-1)!;
		if (/^\d{2}$/.test(mm) && /^\d{2}$/.test(dd) && isMonthDay(Number(mm), Number(dd))) {
			family.splice(-2, 2);
			parsedDate = { value: Number(mm + dd), digits: 4 };
		}
	}
	if (family.length === 0) return undefined;
	if (version.length === 0 && !parsedDate) return undefined;
	const parsed: ParsedModelId = { family: family.join("-"), version };
	if (parsedDate) parsed.date = parsedDate;
	return parsed;
}

export function compareVersions(a: readonly number[], b: readonly number[]): number {
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		const diff = (a[i] ?? 0) - (b[i] ?? 0);
		if (diff !== 0) return diff;
	}
	return 0;
}

function compareDates(a: ParsedModelId["date"], b: ParsedModelId["date"]): number {
	if (!a || !b) return 0;
	// 4-digit dates carry no year, so mixed lengths compare month and day only.
	if (a.digits !== b.digits) return (a.value % 10_000) - (b.value % 10_000);
	return a.value - b.value;
}

/**
 * Positive when `a` is newer than `b`. Higher version wins. For equal versions an undated ID
 * wins over a dated snapshot (it is the provider's rolling alias), then the newer date wins.
 */
export function compareModelIds(a: ParsedModelId, b: ParsedModelId): number {
	const byVersion = compareVersions(a.version, b.version);
	if (byVersion !== 0) return byVersion;
	if (!a.date !== !b.date) return a.date ? -1 : 1;
	return compareDates(a.date, b.date);
}
