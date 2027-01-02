import { compareModelIds, parseModelId, type ParsedModelId } from "./model-id.ts";

/** The subset of a pi-ai `Model` this package reads. */
export interface ModelLike {
	provider: string;
	id: string;
	name?: string;
	api: string;
	reasoning?: boolean;
	thinkingLevelMap?: Partial<Record<string, string | null>>;
	contextWindow?: number;
	maxTokens?: number;
	input?: readonly string[];
}

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

/** API id pi gives virtual catalog entries. */
export const VIRTUAL_API = "pi-virtual";

/** Mirrors pi-ai `getSupportedThinkingLevels`. */
export function supportedThinkingLevels(model: ModelLike): ThinkingLevel[] {
	if (!model.reasoning) return ["off"];
	return THINKING_LEVELS.filter((level) => {
		const mapped = model.thinkingLevelMap?.[level];
		if (mapped === null) return false;
		if (level === "xhigh" || level === "max") return mapped !== undefined;
		return true;
	});
}

export function physicalModels<T extends ModelLike>(models: readonly T[]): T[] {
	return models.filter((model) => model.api !== VIRTUAL_API);
}

export function globToRegExp(glob: string): RegExp {
	const source = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
	return new RegExp(`^${source}$`, "i");
}

export function matchesAny(value: string, globs: readonly string[]): boolean {
	return globs.some((glob) => globToRegExp(glob).test(value));
}

/** Newest model first. IDs without a version or date sort last, by ID. */
export function sortNewestFirst<T extends ModelLike>(models: readonly T[]): T[] {
	const parsed = new Map<T, ParsedModelId | undefined>(models.map((model) => [model, parseModelId(model.id)]));
	return [...models].sort((a, b) => {
		const pa = parsed.get(a);
		const pb = parsed.get(b);
		if (pa && pb) return compareModelIds(pb, pa) || a.provider.localeCompare(b.provider) || a.id.localeCompare(b.id);
		if (pa || pb) return pa ? -1 : 1;
		return b.id.localeCompare(a.id);
	});
}

export function familyOf(model: ModelLike): string | undefined {
	return parseModelId(model.id)?.family;
}

export interface Family<T extends ModelLike = ModelLike> {
	/** Family name, also the virtual model ID: `~latest/claude-opus`. */
	family: string;
	/** Members across all scanned providers, newest first. */
	members: T[];
}

export interface LatestOptions {
	/** Provider globs to scan. Default: every provider with credentials. */
	providers?: readonly string[];
	/** `provider/model` globs to ignore. */
	exclude?: readonly string[];
	/** Smallest family that gets a `~latest` model. */
	minMembers?: number;
}

/** Physical models that `~latest` models may route to. */
export function latestCandidates<T extends ModelLike>(models: readonly T[], options: LatestOptions = {}): T[] {
	const providers = options.providers ?? ["*"];
	const exclude = options.exclude ?? [];
	return physicalModels(models).filter(
		(model) => matchesAny(model.provider, providers) && !matchesAny(`${model.provider}/${model.id}`, exclude),
	);
}

/** Groups models into families across providers. */
export function discoverFamilies<T extends ModelLike>(models: readonly T[], options: LatestOptions = {}): Family<T>[] {
	const minMembers = options.minMembers ?? 1;
	const groups = new Map<string, T[]>();
	for (const model of latestCandidates(models, options)) {
		const family = familyOf(model);
		if (!family) continue;
		const members = groups.get(family);
		if (members) members.push(model);
		else groups.set(family, [model]);
	}
	return [...groups.entries()]
		.filter(([, members]) => members.length >= minMembers)
		.map(([family, members]) => ({ family, members: sortNewestFirst(members) }))
		.sort((a, b) => a.family.localeCompare(b.family));
}

/**
 * Newest member of a family. When a provider in `preferProviders` has the family, only that
 * provider's models count (first match wins). Otherwise the newest version on any provider wins;
 * equal IDs on several providers go to the provider that sorts first.
 */
export function pickNewest<T extends ModelLike>(members: readonly T[], preferProviders: readonly string[] = []): T | undefined {
	for (const glob of preferProviders) {
		const preferred = members.filter((model) => matchesAny(model.provider, [glob]));
		if (preferred.length) return sortNewestFirst(preferred)[0];
	}
	return sortNewestFirst(members)[0];
}

export const LATEST_PROVIDER = "~latest";

/**
 * Resolves a target spec against physical models:
 * - `provider/model-id`: that model
 * - `~latest/<family>`: newest model of the family on any provider
 * - a glob such as `openai-codex/gpt-*-astra` or `*\/claude-opus-*`: newest match
 */
export function resolveTarget<T extends ModelLike>(
	spec: string,
	models: readonly T[],
	preferProviders: readonly string[] = [],
): T | undefined {
	const physical = physicalModels(models);
	if (/[*?]/.test(spec)) {
		const pattern = globToRegExp(spec);
		return pickNewest(physical.filter((model) => pattern.test(`${model.provider}/${model.id}`)), preferProviders);
	}
	const slash = spec.indexOf("/");
	if (slash <= 0) return undefined;
	const provider = spec.slice(0, slash);
	const id = spec.slice(slash + 1);
	if (provider === LATEST_PROVIDER) {
		return pickNewest(physical.filter((model) => familyOf(model) === id), preferProviders);
	}
	return physical.find((model) => model.provider === provider && model.id === id);
}
