import { error, type Finding, ok, warn } from "../types.ts";

/** Compares dotted numeric versions ("1.12.0", "v22.19.0"); pre-release tags are ignored. */
export function compareVersions(a: string, b: string): number {
	const parse = (v: string) =>
		v
			.trim()
			.replace(/^v/, "")
			.split(/[-+]/)[0]!
			.split(".")
			.map((part) => Number.parseInt(part, 10) || 0);
	const left = parse(a);
	const right = parse(b);
	for (let i = 0; i < Math.max(left.length, right.length); i++) {
		const diff = (left[i] ?? 0) - (right[i] ?? 0);
		if (diff !== 0) return diff < 0 ? -1 : 1;
	}
	return 0;
}

export type LatestVersion =
	| { kind: "found"; version: string }
	| { kind: "offline" }
	| { kind: "failed"; reason: string };

export function checkPiVersion(installed: string, latest: LatestVersion, packageName: string): Finding[] {
	switch (latest.kind) {
		case "offline":
			return [ok(`${installed} (latest check skipped: PI_OFFLINE is set)`)];
		case "failed":
			return [ok(`${installed} (could not check npm: ${latest.reason})`)];
		case "found":
			if (compareVersions(installed, latest.version) < 0) {
				return [warn(`${installed} installed, ${latest.version} is available`, `Run \`pi update\` (or install ${packageName}@latest)`)];
			}
			return [ok(`${installed} (latest)`)];
	}
}

/**
 * Evaluates the simple engine ranges Pi publishes (">=x.y.z", optionally joined with "||").
 * Returns undefined for ranges it cannot evaluate.
 */
export function satisfiesEngineRange(version: string, range: string): boolean | undefined {
	const alternatives = range.split("||").map((part) => part.trim()).filter(Boolean);
	if (alternatives.length === 0) return undefined;
	let anyKnown = false;
	for (const alternative of alternatives) {
		const match = /^>=\s*v?(\d+(?:\.\d+){0,2})$/.exec(alternative);
		if (!match) continue;
		anyKnown = true;
		if (compareVersions(version, match[1]!) >= 0) return true;
	}
	return anyKnown ? false : undefined;
}

export interface RuntimeFacts {
	nodeVersion: string;
	bunVersion?: string;
	enginesNode?: string;
}

export function checkNodeVersion(facts: RuntimeFacts): Finding[] {
	if (facts.bunVersion) {
		return [ok(`Bun ${facts.bunVersion} (Node-compatible ${facts.nodeVersion})`)];
	}
	if (!facts.enginesNode) {
		return [ok(`Node ${facts.nodeVersion} (Pi declares no engine range)`)];
	}
	const satisfied = satisfiesEngineRange(facts.nodeVersion, facts.enginesNode);
	if (satisfied === undefined) {
		return [ok(`Node ${facts.nodeVersion} (Pi needs ${facts.enginesNode}; range not evaluated)`)];
	}
	if (!satisfied) {
		return [error(`Node ${facts.nodeVersion} does not satisfy ${facts.enginesNode}`, `Install Node ${facts.enginesNode} (for example \`mise use -g node@lts\`)`)];
	}
	return [ok(`Node ${facts.nodeVersion} (needs ${facts.enginesNode})`)];
}
