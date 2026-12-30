import { error, type Finding, ok, warn } from "../types.ts";

export interface ModelEntry {
	provider: string;
	id: string;
	hasAuth: boolean;
}

export interface ModelFacts {
	defaultProvider?: string;
	defaultModel?: string;
	enabledModels?: readonly string[];
	models: readonly ModelEntry[];
	registryError?: string;
}

const THINKING_SUFFIX = /:(off|minimal|low|medium|high|xhigh|max)$/;

function globToRegExp(pattern: string): RegExp {
	const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
	return new RegExp(`^${escaped}$`, "i");
}

/** Matches an `enabledModels` pattern against `provider/id` or a bare `id`, like `--models`. */
export function matchModelPattern(pattern: string, models: readonly ModelEntry[]): ModelEntry[] {
	const bare = pattern.trim().replace(THINKING_SUFFIX, "");
	const regex = globToRegExp(bare);
	return models.filter((model) => regex.test(`${model.provider}/${model.id}`) || regex.test(model.id));
}

function loginHint(provider: string): string {
	return `Run /login ${provider}, or set the provider's API key environment variable`;
}

export function checkModels(facts: ModelFacts): Finding[] {
	const findings: Finding[] = [];
	if (facts.registryError) {
		findings.push(error(`model registry error: ${facts.registryError}`, "Fix models.json (see docs/models.md)"));
	}

	const { defaultProvider, defaultModel } = facts;
	if (defaultProvider && !facts.models.some((model) => model.provider === defaultProvider)) {
		findings.push(error(`defaultProvider "${defaultProvider}" has no models`, "Fix defaultProvider in settings.json, or install the extension that registers it"));
	} else if (defaultModel) {
		const match = facts.models.find((model) => model.id === defaultModel && (!defaultProvider || model.provider === defaultProvider));
		const label = defaultProvider ? `${defaultProvider}/${defaultModel}` : defaultModel;
		if (!match) {
			findings.push(error(`defaultModel "${label}" is not in the model registry`, "Pick a model with /model, or fix defaultModel in settings.json"));
		} else if (!match.hasAuth) {
			findings.push(warn(`defaultModel "${label}" has no credentials`, loginHint(match.provider)));
		} else {
			findings.push(ok(`default model ${match.provider}/${match.id}`));
		}
	}

	for (const pattern of facts.enabledModels ?? []) {
		const matches = matchModelPattern(pattern, facts.models);
		if (matches.length === 0) {
			findings.push(warn(`enabledModels "${pattern}" matches no model`, "Fix or remove the pattern in settings.json (check /scoped-models)"));
		} else if (!matches.some((model) => model.hasAuth)) {
			findings.push(warn(`enabledModels "${pattern}" matches only models without credentials`, loginHint(matches[0]!.provider)));
		}
	}
	if ((facts.enabledModels?.length ?? 0) > 0 && !findings.some((finding) => finding.message.startsWith("enabledModels"))) {
		findings.push(ok(`${facts.enabledModels!.length} enabledModels patterns resolve`));
	}

	if (findings.length === 0) {
		const available = facts.models.filter((model) => model.hasAuth).length;
		findings.push(available > 0 ? ok(`${available} models with credentials`) : warn("no model has credentials", "Run /login or set an API key environment variable"));
	}
	return findings;
}
