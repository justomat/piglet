import { describe, expect, it } from "vitest";
import { checkSkills, isExcludedSkill, type SkillFacts } from "../src/checks/skills.ts";

function facts(overrides: Partial<SkillFacts>): SkillFacts {
	return { loaded: [], candidates: [], diagnostics: [], exclusions: [], ...overrides };
}

describe("checkSkills", () => {
	it("is ok when nothing is wrong", () => {
		expect(checkSkills(facts({ loaded: [{ name: "tdd", filePath: "/s/tdd/SKILL.md" }] }))).toEqual([
			{ status: "ok", message: "1 skills loaded, no duplicates or invalid frontmatter" },
		]);
	});

	it("reports shadowed skills and names the loaded copy", () => {
		const findings = checkSkills(
			facts({
				loaded: [{ name: "tdd", filePath: "/user/skills/tdd/SKILL.md" }],
				candidates: [
					{ name: "tdd", filePath: "/agents/skills/tdd/SKILL.md", realPath: "/agents/skills/tdd/SKILL.md" },
					{ name: "tdd", filePath: "/user/skills/tdd/SKILL.md", realPath: "/user/skills/tdd/SKILL.md" },
				],
			}),
		);
		expect(findings).toHaveLength(1);
		expect(findings[0]?.message).toBe('skill "tdd" exists 2 times; using /user/skills/tdd/SKILL.md, shadowed: /agents/skills/tdd/SKILL.md');
		expect(findings[0]?.fix).toContain('"-/agents/skills/tdd"');
	});

	it("does not count one file reached through a symlink as a duplicate", () => {
		const findings = checkSkills(
			facts({
				candidates: [
					{ name: "zen", filePath: "/a/zen/SKILL.md", realPath: "/real/zen/SKILL.md" },
					{ name: "zen", filePath: "/b/zen/SKILL.md", realPath: "/real/zen/SKILL.md" },
				],
			}),
		);
		expect(findings[0]?.status).toBe("ok");
	});

	it("ignores excluded copies and warns about exclusions that no longer exist", () => {
		const findings = checkSkills(
			facts({
				candidates: [
					{ name: "cmux", filePath: "/agents/skills/cmux/SKILL.md", realPath: "/agents/skills/cmux/SKILL.md" },
					{ name: "cmux", filePath: "/user/skills/cmux/SKILL.md", realPath: "/user/skills/cmux/SKILL.md" },
				],
				exclusions: [
					{ entry: "-/agents/skills/cmux", scope: "user", resolvedPath: "/agents/skills/cmux", exists: true },
					{ entry: "-/old/skill", scope: "user", resolvedPath: "/old/skill", exists: false },
				],
			}),
		);
		expect(findings).toEqual([
			{ status: "warn", message: "excluded skill path no longer exists: /old/skill", fix: 'Remove "-/old/skill" from "skills" in user settings' },
		]);
	});

	it("reports invalid frontmatter diagnostics", () => {
		const findings = checkSkills(facts({ diagnostics: [{ message: "description is required", path: "/s/bad/SKILL.md" }] }));
		expect(findings[0]).toMatchObject({ status: "warn", message: "/s/bad/SKILL.md: description is required" });
	});
});

describe("isExcludedSkill", () => {
	it("matches the excluded directory and files inside it only", () => {
		const exclusions = [{ entry: "-/a/x", scope: "user" as const, resolvedPath: "/a/x", exists: true }];
		expect(isExcludedSkill("/a/x/SKILL.md", exclusions)).toBe(true);
		expect(isExcludedSkill("/a/xy/SKILL.md", exclusions)).toBe(false);
	});
});
