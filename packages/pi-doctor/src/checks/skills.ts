import path from "node:path";
import { type Finding, ok, warn } from "../types.ts";
import type { SettingsScope } from "./settings.ts";

export interface SkillCandidate {
	name: string;
	filePath: string;
	/** Symlink-resolved path, so one file reached twice is not a duplicate. */
	realPath: string;
}

export interface SkillDiagnostic {
	message: string;
	path?: string;
}

/** A `-path` entry from a settings `skills` list. */
export interface SkillExclusion {
	entry: string;
	scope: SettingsScope;
	resolvedPath: string;
	exists: boolean;
}

export interface SkillFacts {
	/** Skills Pi loaded for this session (name → SKILL.md path). */
	loaded: readonly { name: string; filePath: string }[];
	/** Every skill found by scanning the skill locations, before Pi resolves collisions. */
	candidates: readonly SkillCandidate[];
	diagnostics: readonly SkillDiagnostic[];
	exclusions: readonly SkillExclusion[];
}

function isWithin(parent: string, child: string): boolean {
	const relative = path.relative(parent, child);
	return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

export function isExcludedSkill(filePath: string, exclusions: readonly SkillExclusion[]): boolean {
	return exclusions.some((exclusion) => isWithin(exclusion.resolvedPath, filePath));
}

export function checkSkills(facts: SkillFacts): Finding[] {
	const findings: Finding[] = [];

	for (const exclusion of facts.exclusions) {
		if (exclusion.exists) continue;
		findings.push(warn(`excluded skill path no longer exists: ${exclusion.resolvedPath}`, `Remove "${exclusion.entry}" from "skills" in ${exclusion.scope} settings`));
	}

	for (const diagnostic of facts.diagnostics) {
		findings.push(warn(`${diagnostic.path ?? "skill"}: ${diagnostic.message}`, "Fix the SKILL.md frontmatter (name: lowercase-hyphenated, description: required, at most 1024 chars)"));
	}

	const loadedByName = new Map(facts.loaded.map((skill) => [skill.name, skill.filePath]));
	const byName = new Map<string, Map<string, SkillCandidate>>();
	for (const candidate of facts.candidates) {
		if (isExcludedSkill(candidate.filePath, facts.exclusions)) continue;
		const copies = byName.get(candidate.name) ?? new Map<string, SkillCandidate>();
		if (!copies.has(candidate.realPath)) copies.set(candidate.realPath, candidate);
		byName.set(candidate.name, copies);
	}
	for (const [name, copies] of byName) {
		if (copies.size < 2) continue;
		const winner = loadedByName.get(name);
		const paths = [...copies.values()].map((copy) => copy.filePath);
		const shadowed = winner ? paths.filter((p) => p !== winner) : paths.slice(1);
		const used = winner ?? paths[0]!;
		findings.push(
			warn(
				`skill "${name}" exists ${copies.size} times; using ${used}, shadowed: ${shadowed.join(", ")}`,
				`Delete or rename the copy you don't want, or add "-${path.dirname(shadowed[0]!)}" to "skills" in settings`,
			),
		);
	}

	if (!findings.some((finding) => finding.status !== "ok")) {
		findings.unshift(ok(`${facts.loaded.length} skills loaded, no duplicates or invalid frontmatter`));
	}
	return findings;
}
