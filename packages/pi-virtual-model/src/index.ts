import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext, ModelRoute, ModelRouteRequest } from "@earendil-works/pi-coding-agent";
import {
	agentDir,
	CACHE_FILE,
	CONFIG_FILE,
	type CustomModelConfig,
	DEFAULT_PROVIDER,
	parseConfig,
	readJson,
	type VirtualModelConfig,
	writeJson,
} from "./config.ts";
import { SUBAGENT_CONFIG, writeSubagentAliases } from "./subagent-aliases.ts";
import {
	discoverFamilies,
	familyOf,
	matchesAny,
	LATEST_PROVIDER,
	latestCandidates,
	type ModelLike,
	physicalModels,
	pickNewest,
	resolveTarget,
	supportedThinkingLevels,
	THINKING_LEVELS,
	type ThinkingLevel,
} from "./resolve.ts";

/** Registration metadata, cached so `~latest` models exist before the first session starts. */
export interface Registration {
	provider: string;
	id: string;
	name: string;
	thinkingLevels: ThinkingLevel[];
	contextWindow?: number;
	maxTokens?: number;
	input?: ("text" | "image")[];
}

type Request = ModelRouteRequest<unknown>;
type Route = ModelRoute<unknown>;
type Model = Route["model"];

/** Errors that mean "this provider cannot serve right now": limits, quotas, throttling, overload. */
export const FAILOVER_ERROR =
	/usage.?limit|limit.?(?:reached|exceeded)|quota|insufficient_quota|billing|rate.?limit|too many requests|(?<![a-z0-9])(?:429|503|529)(?![a-z0-9])|overloaded|capacity|unavailable/i;

/** Errors that mean "this model does not exist for this account": block the model, not the provider. */
export const MISSING_MODEL_ERROR =
	/not_found_error|model_not_found|(?:model|engine)\b[^\n]{0,60}(?:not found|does not exist|not available|not supported|unsupported)|unknown model|no such model/i;

/** How long a missing model is skipped. */
const MISSING_MODEL_MS = 24 * 60 * 60_000;

function warn(message: string): void {
	console.warn(`[pi-virtual-model] ${message}`);
}

function key(model: { provider: string; id: string }): string {
	return `${model.provider}/${model.id}`;
}

function limitsOf(model: ModelLike): Pick<Registration, "contextWindow" | "maxTokens" | "input"> {
	const input = model.input?.filter((type): type is "text" | "image" => type === "text" || type === "image");
	return { contextWindow: model.contextWindow, maxTokens: model.maxTokens, input: input?.length ? input : undefined };
}

function unionLevels(models: readonly ModelLike[]): ThinkingLevel[] {
	const levels = new Set(models.flatMap(supportedThinkingLevels));
	return THINKING_LEVELS.filter((level) => levels.has(level));
}

function available(ctx: ExtensionContext): Model[] {
	return physicalModels(ctx.modelRegistry.getAvailable());
}

/** The model to stay on for tool follow-ups and retries, so prompt caches stay valid. */
function stickyModel(request: Request): { model: Model; thinkingLevel?: ThinkingLevel } | undefined {
	if (request.reason !== "continuation" && request.reason !== "retry") return undefined;
	return request.failed ?? request.previous;
}

export function createVirtualModels(
	pi: ExtensionAPI,
	config: VirtualModelConfig,
	cachePath: string,
	now: () => number = Date.now,
	subagentConfigPath?: string,
) {
	const registered = new Map<string, Registration>();
	/** Provider -> time until which it is skipped after a limit or availability error. */
	const cooldowns = new Map<string, number>();
	const cooling = (provider: string) => (cooldowns.get(provider) ?? 0) > now();
	/** `provider/model` -> time until which it is skipped after a "model not found" error. */
	const missing = new Map<string, number>();
	const blocked = (model: Model) => cooling(model.provider) || (missing.get(key(model)) ?? 0) > now();
	const isFallback = (model: Model) => matchesAny(model.provider, config.latest.fallbackProviders);
	const families = new Set<string>();
	const lastRoute = new Map<string, string>();
	const latestOptions = {
		providers: config.latest.providers,
		exclude: config.latest.exclude,
		minMembers: config.latest.minMembers,
	};
	const prefer = config.latest.preferProviders;

	function noteRoute(virtual: string, target: Model, request: Request, ctx: ExtensionContext): void {
		if (request.reason === "direct") return;
		const previous = lastRoute.get(virtual);
		const next = key(target);
		lastRoute.set(virtual, next);
		if (config.latest.notifyOnChange && previous && previous !== next && ctx.hasUI) {
			ctx.ui.notify(`${virtual} now routes to ${next} (was ${previous})`, "info");
		}
	}

	/**
	 * Newest model of a family. Providers on cooldown are skipped, and fallback providers are used
	 * only when no other provider can serve. If every provider is on cooldown, the best model is
	 * tried anyway.
	 */
	function resolveFamily(family: string, models: readonly Model[]): Model | undefined {
		const virtual = `${LATEST_PROVIDER}/${family}`;
		const pin = config.pins[virtual];
		if (pin) {
			const pinned = resolveTarget(pin, models, prefer);
			if (pinned && !blocked(pinned)) return pinned;
			if (!pinned) warn(`pin for ${virtual} (${pin}) does not resolve; using the newest model`);
		}
		const members = latestCandidates(models, latestOptions).filter((model) => familyOf(model) === family);
		const usable = members.filter((model) => !blocked(model));
		return (
			pickNewest(usable.filter((model) => !isFallback(model)), prefer) ??
			pickNewest(usable, prefer) ??
			pickNewest(members.filter((model) => !isFallback(model)), prefer) ??
			pickNewest(members, prefer)
		);
	}

	function resolveCustom(custom: CustomModelConfig, models: readonly Model[]): (Model | undefined)[] {
		return custom.targets.map((spec) =>
			spec.startsWith(`${LATEST_PROVIDER}/`) ? resolveFamily(spec.slice(LATEST_PROVIDER.length + 1), models) : resolveTarget(spec, models, prefer),
		);
	}

	function routeFamily(family: string, request: Request, ctx: ExtensionContext): Route {
		const models = available(ctx);
		const sticky = stickyModel(request);
		if (
			sticky &&
			!blocked(sticky.model) &&
			familyOf(sticky.model) === family &&
			latestCandidates([sticky.model], latestOptions).length
		) {
			return { model: sticky.model, thinkingLevel: sticky.thinkingLevel ?? request.thinkingLevel };
		}
		const target = resolveFamily(family, models);
		if (!target) throw new Error(`No ${family} model with credentials`);
		noteRoute(`${LATEST_PROVIDER}/${family}`, target, request, ctx);
		return { model: target, thinkingLevel: request.thinkingLevel };
	}

	function routeCustom(custom: CustomModelConfig, request: Request, ctx: ExtensionContext): Route {
		const level = (fallback?: ThinkingLevel) => custom.thinkingLevel ?? fallback ?? request.thinkingLevel;
		const resolved = resolveCustom(custom, available(ctx));
		const sticky = stickyModel(request);
		let start = 0;
		if (sticky) {
			const index = resolved.findIndex((model) => model && key(model) === key(sticky.model));
			if (index >= 0) {
				const moveOn = request.reason === "retry" && request.failed && (custom.strategy === "fallback" || blocked(sticky.model));
				if (!moveOn) return { model: sticky.model, thinkingLevel: level(sticky.thinkingLevel) };
				start = index + 1;
			}
		}
		const failedKey = request.failed ? key(request.failed.model) : undefined;
		const usable = (model: Model | undefined): model is Model => !!model && key(model) !== failedKey && !blocked(model);
		const target = resolved.slice(start).find(usable) ?? resolved.find(usable) ?? resolved.find(Boolean);
		if (!target) throw new Error(`No target of ${custom.id} has credentials: ${custom.targets.join(", ")}`);
		noteRoute(`${custom.provider ?? DEFAULT_PROVIDER}/${custom.id}`, target, request, ctx);
		return { model: target, thinkingLevel: level() };
	}

	/** Where the selected virtual model would route now, skipping blocked providers and models. */
	function alternative(selected: string, failed: string, models: readonly Model[]): Model | undefined {
		const ok = (model: Model | undefined): model is Model => !!model && key(model) !== failed && !blocked(model);
		if (families.has(selected)) {
			const target = resolveFamily(selected.slice(LATEST_PROVIDER.length + 1), models);
			return ok(target) ? target : undefined;
		}
		const custom = config.models.find((model) => `${model.provider ?? DEFAULT_PROVIDER}/${model.id}` === selected);
		return custom ? resolveCustom(custom, models).find(ok) : undefined;
	}

	/**
	 * Failover. When a request made through a virtual model fails with a limit or availability
	 * error, the provider goes on cooldown. pi does not retry subscription limits, so if another
	 * provider can serve, the error text is rewritten as a rate limit; pi then retries and the
	 * router sends the retry elsewhere. The original text is kept in `piVirtualModelError`.
	 */
	function onMessageEnd(message: unknown, ctx: ExtensionContext): { message: never } | undefined {
		const msg = message as { role?: string; stopReason?: string; errorMessage?: string; provider?: string; model?: string };
		if (msg.role !== "assistant" || msg.stopReason !== "error" || !msg.provider) return undefined;
		const selected = ctx.model ? key(ctx.model) : undefined;
		if (!selected || !registered.has(selected)) return undefined;
		const original = msg.errorMessage ?? "";
		const failed = `${msg.provider}/${msg.model}`;
		let skipped: string;
		if (MISSING_MODEL_ERROR.test(original)) {
			missing.set(failed, now() + MISSING_MODEL_MS);
			saveCache();
			skipped = `skips ${failed} for 24 h`;
		} else if (FAILOVER_ERROR.test(original)) {
			cooldowns.set(msg.provider, now() + config.latest.cooldownMinutes * 60_000);
			skipped = `skips ${msg.provider} for ${config.latest.cooldownMinutes} min`;
		} else {
			return undefined;
		}
		const alt = alternative(selected, failed, available(ctx));
		if (!alt) return undefined;
		if (ctx.hasUI) {
			ctx.ui.notify(`${failed} is unavailable; ${selected} retries on ${key(alt)} and ${skipped}`, "warning");
		}
		return {
			message: {
				...(message as object),
				// Wording matches pi's retryable-error pattern ("provider is temporarily unavailable").
				errorMessage: `The provider is temporarily unavailable for ${failed}; pi-virtual-model retries on ${key(alt)}.`,
				piVirtualModelError: original,
			} as never,
		};
	}

	function register(registration: Registration, route: (request: Request, ctx: ExtensionContext) => Route): void {
		const id = key(registration);
		const current = registered.get(id);
		if (current && JSON.stringify(current) === JSON.stringify(registration)) return;
		registered.set(id, registration);
		pi.registerVirtualModel({ ...registration, route });
	}

	function registerFamily(registration: Registration): void {
		families.add(key(registration));
		register(registration, (request, ctx) => routeFamily(registration.id, request, ctx));
	}

	function registerCustom(custom: CustomModelConfig, models: readonly Model[] = []): void {
		const targets = resolveCustom(custom, models).filter((model) => model !== undefined);
		const first = targets[0];
		register(
			{
				provider: custom.provider ?? DEFAULT_PROVIDER,
				id: custom.id,
				name: custom.name ?? custom.id,
				thinkingLevels: custom.thinkingLevels ?? (targets.length ? unionLevels(targets) : [...THINKING_LEVELS]),
				...(first ? limitsOf(first) : {}),
			},
			(request, ctx) => routeCustom(custom, request, ctx),
		);
	}

	/** Registers a `~latest/<family>` model for every family on providers with credentials. */
	function sync(ctx: ExtensionContext): void {
		const models = available(ctx);
		const seen = new Set<string>();
		const aliases: Record<string, string[]> = {};
		if (config.latest.enabled) {
			for (const family of discoverFamilies(models, latestOptions)) {
				aliases[`${LATEST_PROVIDER}/${family.family}`] = family.members.map((model) => model.id);
				const target = resolveFamily(family.family, models) ?? family.members[0];
				registerFamily({
					provider: LATEST_PROVIDER,
					id: family.family,
					name: family.family,
					thinkingLevels: supportedThinkingLevels(target),
					...limitsOf(target),
				});
				seen.add(`${LATEST_PROVIDER}/${family.family}`);
			}
		}
		for (const stale of [...families].filter((id) => !seen.has(id))) {
			const registration = registered.get(stale)!;
			pi.unregisterVirtualModel(registration.provider, registration.id);
			registered.delete(stale);
			families.delete(stale);
		}
		for (const custom of config.models) {
			registerCustom(custom, models);
			aliases[`${custom.provider ?? DEFAULT_PROVIDER}/${custom.id}`] = resolveCustom(custom, models).flatMap((model) => (model ? [model.id] : []));
		}
		saveCache();
		if (config.subagentAliases && subagentConfigPath) {
			try {
				writeSubagentAliases(subagentConfigPath, aliases, warn);
			} catch (error) {
				warn(`cannot write ${subagentConfigPath}: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
	}

	function saveCache(): void {
		const t = now();
		const missingModels = Object.fromEntries([...missing].filter(([, until]) => until > t));
		try {
			writeJson(cachePath, { version: 2, families: [...families].map((id) => registered.get(id)), missingModels });
		} catch (error) {
			warn(`cannot write ${cachePath}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/** Registers models from the last session so startup `--model` and `enabledModels` can find them. */
	function restore(): void {
		const cached = readJson(cachePath, warn) as
			| { version?: number; families?: Registration[]; missingModels?: Record<string, number> }
			| undefined;
		for (const [model, until] of Object.entries(cached?.missingModels ?? {})) {
			if (typeof until === "number" && until > now()) missing.set(model, until);
		}
		if (config.latest.enabled && cached?.version === 2) {
			for (const registration of cached.families ?? []) {
				if (registration?.provider === LATEST_PROVIDER && registration.id) registerFamily(registration);
			}
		}
		for (const custom of config.models) registerCustom(custom);
	}

	function describe(ctx: ExtensionContext): string {
		const models = available(ctx);
		const lines = [...registered.values()].map((registration) => {
			const id = key(registration);
			let target: Model | undefined;
			if (families.has(id)) {
				target = resolveFamily(registration.id, models);
			} else {
				const custom = config.models.find((model) => `${model.provider ?? DEFAULT_PROVIDER}/${model.id}` === id);
				target = custom ? resolveCustom(custom, models).find(Boolean) : undefined;
			}
			return `${id} -> ${target ? key(target) : "(no model with credentials)"}`;
		});
		return lines.length ? lines.sort().join("\n") : "No virtual models registered.";
	}

	return { restore, sync, describe, onMessageEnd, registered, cooldowns, missing };
}

export default function piVirtualModel(pi: ExtensionAPI): void {
	const dir = agentDir();
	const config = parseConfig(readJson(join(dir, CONFIG_FILE), warn), warn);
	const virtualModels = createVirtualModels(pi, config, join(dir, CACHE_FILE), Date.now, join(dir, SUBAGENT_CONFIG));
	virtualModels.restore();

	pi.on("session_start", (_event, ctx) => {
		virtualModels.sync(ctx);
	});

	pi.on("message_end", (event, ctx) => virtualModels.onMessageEnd(event.message, ctx));

	pi.registerCommand("virtual-models", {
		description: "List virtual models and their current targets. `refresh` reloads the model catalog first.",
		getArgumentCompletions: (prefix) =>
			"refresh".startsWith(prefix) ? [{ value: "refresh", label: "refresh", description: "Refresh catalogs" }] : null,
		handler: async (args, ctx) => {
			if (args.trim() === "refresh") await ctx.modelRegistry.refresh();
			virtualModels.sync(ctx);
			ctx.ui.notify(virtualModels.describe(ctx), "info");
		},
	});
}
