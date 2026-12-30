import { error, type Finding, ok, warn } from "../types.ts";

export type SettingsScope = "user" | "project";

export interface SettingsFileFacts {
	scope: SettingsScope;
	path: string;
	/** File text, or undefined when the file does not exist. */
	text: string | undefined;
}

/** Top-level keys from Pi's published settings schema. */
export interface SettingsSchemaKeys {
	known: ReadonlySet<string>;
	/** Deprecated key → schema description (usually "Legacy setting migrated to ..."). */
	deprecated: ReadonlyMap<string, string>;
}

/** Settings the docs mark "Can only be set in agent-directory settings". */
export const USER_ONLY_SETTINGS = ["defaultProjectTrust", "httpProxy", "selfUpdateCommand", "cacheWarming"] as const;

export type ParsedSettings = { ok: true; value: Record<string, unknown> } | { ok: false; reason: string };

export function parseSettingsText(text: string): ParsedSettings {
	try {
		const value: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
		if (!value || typeof value !== "object" || Array.isArray(value)) {
			return { ok: false, reason: "top level is not a JSON object" };
		}
		return { ok: true, value: value as Record<string, unknown> };
	} catch (err) {
		return { ok: false, reason: err instanceof Error ? err.message : String(err) };
	}
}

/** Reads the top-level property names and deprecated flags from settings.schema.json. */
export function readSchemaKeys(schema: unknown): SettingsSchemaKeys | undefined {
	if (!schema || typeof schema !== "object") return undefined;
	const properties = (schema as { properties?: unknown }).properties;
	if (!properties || typeof properties !== "object") return undefined;
	const known = new Set<string>();
	const deprecated = new Map<string, string>();
	for (const [key, value] of Object.entries(properties as Record<string, unknown>)) {
		known.add(key);
		if (value && typeof value === "object" && (value as { deprecated?: unknown }).deprecated === true) {
			const description = (value as { description?: unknown }).description;
			deprecated.set(key, typeof description === "string" ? description : "deprecated");
		}
	}
	return { known, deprecated };
}

export function editDistance(a: string, b: string): number {
	const row = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		let previous = row[0]!;
		row[0] = i;
		for (let j = 1; j <= b.length; j++) {
			const current = row[j]!;
			row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
			previous = current;
		}
	}
	return row[b.length]!;
}

function closestKnownKey(key: string, known: ReadonlySet<string>): string | undefined {
	if (key.length < 4) return undefined;
	let best: { key: string; distance: number } | undefined;
	for (const candidate of known) {
		const distance = editDistance(key.toLowerCase(), candidate.toLowerCase());
		if (distance <= 2 && (!best || distance < best.distance)) best = { key: candidate, distance };
	}
	return best?.key;
}

export function checkSettingsFile(file: SettingsFileFacts, schema: SettingsSchemaKeys | undefined): Finding[] {
	if (file.text === undefined) {
		return [ok(`${file.path} not present`)];
	}
	const parsed = parseSettingsText(file.text);
	if (!parsed.ok) {
		return [error(`${file.path} is not valid JSON: ${parsed.reason}`, "Fix the JSON syntax; Pi ignores the whole file until it parses")];
	}
	const findings: Finding[] = [];
	const keys = Object.keys(parsed.value);
	if (schema) {
		const extensionKeys: string[] = [];
		for (const key of keys) {
			if (schema.deprecated.has(key)) {
				findings.push(warn(`"${key}" is deprecated: ${schema.deprecated.get(key)}`, `Remove "${key}" from ${file.path} and use its replacement`));
				continue;
			}
			if (schema.known.has(key)) continue;
			const suggestion = closestKnownKey(key, schema.known);
			if (suggestion) {
				findings.push(warn(`"${key}" is not a Pi setting; did you mean "${suggestion}"?`, `Rename "${key}" to "${suggestion}" in ${file.path}`));
			} else {
				extensionKeys.push(key);
			}
		}
		if (extensionKeys.length > 0) {
			findings.push(ok(`keys not in Pi's schema (probably extension config): ${extensionKeys.join(", ")}`));
		}
	}
	if (file.scope === "project") {
		for (const key of USER_ONLY_SETTINGS) {
			if (key in parsed.value) {
				findings.push(warn(`"${key}" is ignored in project settings`, `Move "${key}" to the agent-directory settings.json`));
			}
		}
	}
	if (!findings.some((finding) => finding.status !== "ok")) {
		findings.unshift(ok(`${file.path} is valid (${keys.length} keys)`));
	}
	return findings;
}
