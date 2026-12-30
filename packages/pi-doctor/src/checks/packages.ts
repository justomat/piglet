import path from "node:path";
import { error, type Finding, ok, warn } from "../types.ts";
import type { SettingsScope } from "./settings.ts";

export type ParsedPackageSource =
	| { type: "npm"; name: string; spec: string }
	| { type: "git"; host: string; repoPath: string }
	| { type: "local"; path: string };

const NON_LOCAL_PREFIXES = ["npm:", "git:", "github:", "http:", "https:", "ssh:", "builtin:"];

/** Mirrors Pi's source rules: `npm:` specs, git URLs, otherwise a local path. */
export function parsePackageSource(source: string): ParsedPackageSource {
	const trimmed = source.trim();
	if (trimmed.startsWith("npm:")) {
		const spec = trimmed.slice(4).trim();
		const match = /^(@?[^@]+(?:\/[^@]+)?)(?:@(.+))?$/.exec(spec);
		return { type: "npm", name: match?.[1] ?? spec, spec };
	}
	if (!NON_LOCAL_PREFIXES.some((prefix) => trimmed.startsWith(prefix))) {
		return { type: "local", path: trimmed };
	}
	let url = trimmed.replace(/^git:/, "").replace(/^github:/, "github.com/").trim();
	url = url.replace(/^(https?|ssh|git):\/\//i, "");
	url = url.replace(/^[^@/]+@([^:/]+):/, "$1/"); // git@host:user/repo
	url = url.replace(/^[^@/]+@/, ""); // user@host/...
	url = url.split("#")[0]!;
	const segments = url.split("/").filter(Boolean);
	const host = segments.shift() ?? "";
	let repoPath = segments.join("/");
	const at = repoPath.lastIndexOf("@");
	if (at > 0) repoPath = repoPath.slice(0, at);
	repoPath = repoPath.replace(/\.git$/, "");
	return { type: "git", host, repoPath };
}

export interface InstallRoots {
	homeDir: string;
	agentDir: string;
	/** `<cwd>/.pi` */
	projectConfigDir: string;
}

export function expandHome(input: string, homeDir: string): string {
	if (input === "~") return homeDir;
	if (input.startsWith("~/")) return path.join(homeDir, input.slice(2));
	return input;
}

/** Where Pi installs or reads a package for the given scope. */
export function packageInstallPath(parsed: ParsedPackageSource, scope: SettingsScope, roots: InstallRoots): string {
	const base = scope === "project" ? roots.projectConfigDir : roots.agentDir;
	switch (parsed.type) {
		case "npm":
			return path.join(base, "npm", "node_modules", parsed.name);
		case "git":
			return path.join(base, "git", parsed.host, parsed.repoPath);
		case "local":
			return path.resolve(base, expandHome(parsed.path, roots.homeDir));
	}
}

/** Pi identifies npm packages by name, git packages by repository, local packages by resolved path. */
export function packageIdentity(parsed: ParsedPackageSource, installPath: string): string {
	switch (parsed.type) {
		case "npm":
			return `npm:${parsed.name}`;
		case "git":
			return `git:${parsed.host}/${parsed.repoPath}`;
		case "local":
			return `local:${installPath}`;
	}
}

export interface ConfiguredPackageFacts {
	source: string;
	scope: SettingsScope;
	parsed: ParsedPackageSource;
	installPath: string;
	exists: boolean;
	/** `name` from the installed package.json. */
	manifestName?: string;
	/** Names of packages bundled inside this one (a collection such as @geraldi/piglet). */
	bundledPackageNames: string[];
}

export function checkPackages(packages: readonly ConfiguredPackageFacts[]): Finding[] {
	const findings: Finding[] = [];
	for (const pkg of packages) {
		if (pkg.exists) continue;
		if (pkg.parsed.type === "local") {
			findings.push(error(`${pkg.source} (${pkg.scope}): local path ${pkg.installPath} does not exist`, `Fix the path or run \`pi remove ${pkg.source}${pkg.scope === "project" ? " -l" : ""}\``));
		} else {
			findings.push(error(`${pkg.source} (${pkg.scope}): not installed at ${pkg.installPath}`, "Run `pi update --extensions` or /reload so Pi installs it; check network and npm access"));
		}
	}

	const byIdentity = new Map<string, ConfiguredPackageFacts[]>();
	for (const pkg of packages) {
		const key = `${pkg.scope}\0${packageIdentity(pkg.parsed, pkg.installPath)}`;
		byIdentity.set(key, [...(byIdentity.get(key) ?? []), pkg]);
	}
	for (const group of byIdentity.values()) {
		if (group.length < 2) continue;
		findings.push(warn(`listed ${group.length} times in ${group[0]!.scope} settings: ${group.map((pkg) => pkg.source).join(", ")}`, "Keep one entry; Pi loads only one of them"));
	}

	const installedNames = new Map<string, ConfiguredPackageFacts>();
	for (const pkg of packages) {
		const name = pkg.manifestName ?? (pkg.parsed.type === "npm" ? pkg.parsed.name : undefined);
		if (name) installedNames.set(name, pkg);
	}
	for (const collection of packages) {
		for (const bundled of collection.bundledPackageNames) {
			const single = installedNames.get(bundled);
			if (!single || single === collection) continue;
			const collectionName = collection.manifestName ?? collection.source;
			findings.push(
				warn(
					`${bundled} is installed alone and inside ${collectionName}; Pi loads its extension twice`,
					`Remove one: \`pi remove ${single.source}\`, or turn it off in the collection with \`pi config\``,
				),
			);
		}
	}

	if (findings.length === 0) {
		findings.push(ok(`${packages.length} package${packages.length === 1 ? "" : "s"} configured, all present`));
	}
	return findings;
}

/**
 * Names the sub-packages a collection bundles: resources declared as `packages/<dir>/...` in its
 * `pi` manifest, mapped through `readName(dir)` (the name in `packages/<dir>/package.json`).
 */
export function bundledPackageNames(manifest: unknown, readName: (dir: string) => string | undefined): string[] {
	const pi = manifest && typeof manifest === "object" ? (manifest as { pi?: unknown }).pi : undefined;
	if (!pi || typeof pi !== "object") return [];
	const dirs = new Set<string>();
	for (const entries of Object.values(pi as Record<string, unknown>)) {
		if (!Array.isArray(entries)) continue;
		for (const entry of entries) {
			if (typeof entry !== "string") continue;
			const match = /^(?:\.\/)?packages\/([^/]+)\//.exec(entry);
			if (match) dirs.add(match[1]!);
		}
	}
	const names: string[] = [];
	for (const dir of dirs) {
		const name = readName(dir);
		if (name) names.push(name);
	}
	return names;
}
