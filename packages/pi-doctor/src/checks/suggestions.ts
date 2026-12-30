import { type Finding, info, ok } from "../types.ts";
import type { ConfiguredPackageFacts } from "./packages.ts";

export interface SuggestedPackage {
	name: string;
	description: string;
}

/** Third-party packages that work well next to piglet. They are suggested, never installed. */
export const SUGGESTED_PACKAGES: readonly SuggestedPackage[] = [
	{ name: "pi-subagents", description: "delegate work to child agents (pi-rex-inspector needs it)" },
	{ name: "pi-web-access", description: "web search and page, PDF, GitHub and video fetching" },
	{ name: "@quintinshaw/pi-dynamic-workflows", description: "scripted workflows across many subagents" },
	{ name: "@vndv/pi-codegraph", description: "code structure queries (needs the codegraph CLI)" },
	{ name: "@ff-labs/pi-fff", description: "fast fuzzy file and content search" },
	{ name: "@juicesharp/rpiv-ask-user-question", description: "structured questions from the model" },
	{ name: "@juicesharp/rpiv-todo", description: "a live todo list for the model" },
	{ name: "pi-image-context-trimmer", description: "fewer repeated image uploads" },
	{ name: "@cortexkit/pi-openai-auth", description: "several ChatGPT accounts for openai-codex (may be against OpenAI's terms; read its README first)" },
];

/** Suggests each package that is not configured alone, from a local or git source, or inside a collection. */
export function checkSuggestions(packages: readonly ConfiguredPackageFacts[], suggested: readonly SuggestedPackage[] = SUGGESTED_PACKAGES): Finding[] {
	const present = new Set<string>();
	for (const pkg of packages) {
		if (pkg.parsed.type === "npm") present.add(pkg.parsed.name);
		if (pkg.manifestName) present.add(pkg.manifestName);
		for (const name of pkg.bundledPackageNames) present.add(name);
	}
	const missing = suggested.filter(({ name }) => !present.has(name));
	if (missing.length === 0) return [ok("all suggested packages are configured")];
	return missing.map(({ name, description }) => info(`${name}: ${description}`, `Optional: \`pi install npm:${name}\``));
}
