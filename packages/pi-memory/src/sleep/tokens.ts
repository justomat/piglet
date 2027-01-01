// Tokenizers and overlap scores shared by the store, doctor, injection, search and recall.

/** Lowercase ASCII word tokens (`[a-z0-9_]+`), the unit for duplicate detection and injection ranking. */
export const asciiTokens = (text: string): Set<string> => new Set(text.toLowerCase().match(/[a-z0-9_]+/g) ?? []);

/** Lowercase character bigrams, for near-paraphrase detection. */
export function charBigrams(text: string): Set<string> {
	const chars = Array.from(text.toLowerCase());
	return new Set(chars.slice(1).map((char, i) => chars[i] + char));
}

/** Shared items over all items; 0 when nothing is shared. */
export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
	let shared = 0;
	for (const item of a) if (b.has(item)) shared++;
	return shared ? shared / (a.size + b.size - shared) : 0;
}

/** How many of `query` appear in `tokens`. */
export const overlapCount = (query: readonly string[], tokens: ReadonlySet<string>): number => query.filter(word => tokens.has(word)).length;

/** Python's `str.casefold` for the letters where it differs from `toLowerCase`. */
export const foldCase = (text: string): string => text.toLowerCase().replaceAll("ß", "ss").replaceAll("ς", "σ");

/** Unicode letter-or-digit words of at least `minLength` characters, lowercased (or case-folded), minus `stop`. */
export function unicodeWords(text: string, { minLength, stop, fold = false }: { minLength: number; stop: ReadonlySet<string>; fold?: boolean }): string[] {
	const words = (fold ? foldCase(text) : text.toLowerCase()).match(new RegExp(`[\\p{L}\\p{N}]{${minLength},}`, "gu")) ?? [];
	return words.filter(word => !stop.has(word));
}
