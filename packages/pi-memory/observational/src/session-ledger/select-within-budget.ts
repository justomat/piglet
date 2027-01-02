export function estimateTokens(text: string): number {
	return Math.ceil(text.length / 4);
}

/** Select from either end, returning the records that fit in original order. */
export function selectWithinBudget<T>(
	records: T[],
	line: (record: T) => string,
	budget: number,
	from: "newest" | "oldest" = "newest",
): { kept: T[]; tokens: number } {
	const kept: T[] = [];
	let tokens = 0;
	const newestFirst = from === "newest";
	const step = newestFirst ? -1 : 1;
	for (let i = newestFirst ? records.length - 1 : 0; i >= 0 && i < records.length; i += step) {
		const record = records[i];
		const cost = estimateTokens(line(record)) + 1;
		// A shorter record may still fit after an oversized one.
		if (tokens + cost > budget) continue;
		tokens += cost;
		kept.push(record);
	}
	if (newestFirst) kept.reverse();
	return { kept, tokens };
}
