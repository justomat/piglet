import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ThinkingLevel } from "./resolve.ts";

export interface CustomModelConfig {
	/** Provider the model is listed under. Must start with `~`; one is added if missing. Default `~virtual`. */
	provider?: string;
	id: string;
	name?: string;
	/** Target specs, tried in order. See `resolveTarget`. */
	targets: string[];
	/** `first`: first target that resolves. `fallback`: also moves to the next target on retry. */
	strategy?: "first" | "fallback";
	/** Force this thinking level on every request instead of the selected one. */
	thinkingLevel?: ThinkingLevel;
	/** Levels offered for selection. Default: the union of the targets' levels. */
	thinkingLevels?: ThinkingLevel[];
}

export interface VirtualModelConfig {
	latest: {
		enabled: boolean;
		providers: string[];
		exclude: string[];
		minMembers: number;
		/** Provider globs in priority order. A preferred provider that has the family wins. */
		preferProviders: string[];
		/** Provider globs used only when no other provider can serve the family, or after a failure. */
		fallbackProviders: string[];
		/** How long a provider is skipped after a limit or availability error. */
		cooldownMinutes: number;
		/** Show a notice when a `-latest` model starts routing to a different model. */
		notifyOnChange: boolean;
	};
	/** `~latest/<family>` -> target spec (`provider/model-id` or a glob). */
	pins: Record<string, string>;
	models: CustomModelConfig[];
	/** Write `modelResponseAliases` for virtual models into the pi-subagents config. */
	subagentAliases: boolean;
}

export const DEFAULT_CONFIG: VirtualModelConfig = {
	latest: { enabled: true, providers: ["*"], exclude: [], minMembers: 1, preferProviders: [], fallbackProviders: [], cooldownMinutes: 15, notifyOnChange: true },
	pins: {},
	models: [],
	subagentAliases: true,
};

export const DEFAULT_PROVIDER = "~virtual";

/** Virtual providers start with `~` so they are easy to tell apart from physical ones. */
export function virtualProvider(name: string): string {
	return name.startsWith("~") ? name : `~${name}`;
}

export function agentDir(): string {
	return process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
}

export const CONFIG_FILE = "virtual-models.json";
export const CACHE_FILE = "pi-virtual-model.cache.json";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function strings(value: unknown, fallback: string[]): string[] {
	return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : fallback;
}

export function parseConfig(raw: unknown, warn: (message: string) => void = () => {}): VirtualModelConfig {
	if (!isRecord(raw)) return structuredClone(DEFAULT_CONFIG);
	const latest = isRecord(raw.latest) ? raw.latest : {};
	const pins: Record<string, string> = {};
	if (isRecord(raw.pins)) {
		for (const [key, value] of Object.entries(raw.pins)) {
			if (typeof value === "string") pins[key] = value;
			else warn(`pin ${key} ignored: value must be a string`);
		}
	}
	const models: CustomModelConfig[] = [];
	for (const entry of Array.isArray(raw.models) ? raw.models : []) {
		if (!isRecord(entry) || typeof entry.id !== "string" || !Array.isArray(entry.targets) || entry.targets.length === 0) {
			warn("custom model ignored: it needs an `id` and a non-empty `targets` list");
			continue;
		}
		models.push({
			provider: virtualProvider(typeof entry.provider === "string" ? entry.provider : DEFAULT_PROVIDER),
			id: entry.id,
			name: typeof entry.name === "string" ? entry.name : undefined,
			targets: strings(entry.targets, []),
			strategy: entry.strategy === "fallback" ? "fallback" : "first",
			thinkingLevel: typeof entry.thinkingLevel === "string" ? (entry.thinkingLevel as ThinkingLevel) : undefined,
			thinkingLevels: Array.isArray(entry.thinkingLevels) ? (strings(entry.thinkingLevels, []) as ThinkingLevel[]) : undefined,
		});
	}
	const d = DEFAULT_CONFIG.latest;
	return {
		latest: {
			enabled: typeof latest.enabled === "boolean" ? latest.enabled : d.enabled,
			providers: strings(latest.providers, d.providers),
			exclude: strings(latest.exclude, d.exclude),
			minMembers: typeof latest.minMembers === "number" ? latest.minMembers : d.minMembers,
			preferProviders: strings(latest.preferProviders, d.preferProviders),
			fallbackProviders: strings(latest.fallbackProviders, d.fallbackProviders),
			cooldownMinutes: typeof latest.cooldownMinutes === "number" ? latest.cooldownMinutes : d.cooldownMinutes,
			notifyOnChange: typeof latest.notifyOnChange === "boolean" ? latest.notifyOnChange : d.notifyOnChange,
		},
		pins,
		models,
		subagentAliases: typeof raw.subagentAliases === "boolean" ? raw.subagentAliases : DEFAULT_CONFIG.subagentAliases,
	};
}

export function readJson(path: string, warn: (message: string) => void): unknown {
	if (!existsSync(path)) return undefined;
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		warn(`cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`);
		return undefined;
	}
}

export function writeJson(path: string, value: unknown): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}
