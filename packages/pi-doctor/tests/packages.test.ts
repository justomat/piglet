import { describe, expect, it } from "vitest";
import {
	bundledPackageNames,
	type ConfiguredPackageFacts,
	checkPackages,
	type InstallRoots,
	packageInstallPath,
	parsePackageSource,
} from "../src/checks/packages.ts";

const roots: InstallRoots = { homeDir: "/home/u", agentDir: "/home/u/.pi/agent", projectConfigDir: "/work/app/.pi" };

function pkg(source: string, overrides: Partial<ConfiguredPackageFacts> = {}): ConfiguredPackageFacts {
	const parsed = parsePackageSource(source);
	const scope = overrides.scope ?? "user";
	return { source, scope, parsed, installPath: packageInstallPath(parsed, scope, roots), exists: true, bundledPackageNames: [], ...overrides };
}

describe("parsePackageSource", () => {
	it("parses npm specs with scope and version", () => {
		expect(parsePackageSource("npm:@narumitw/pi-firecrawl@0.52.0")).toEqual({ type: "npm", name: "@narumitw/pi-firecrawl", spec: "@narumitw/pi-firecrawl@0.52.0" });
		expect(parsePackageSource("npm:pi-subagents")).toMatchObject({ type: "npm", name: "pi-subagents" });
	});

	it("parses git sources in several forms", () => {
		expect(parsePackageSource("git:github.com/example/pi-tools@v1")).toEqual({ type: "git", host: "github.com", repoPath: "example/pi-tools" });
		expect(parsePackageSource("https://github.com/example/pi-tools.git")).toEqual({ type: "git", host: "github.com", repoPath: "example/pi-tools" });
		expect(parsePackageSource("git:git@github.com:example/pi-tools")).toEqual({ type: "git", host: "github.com", repoPath: "example/pi-tools" });
	});

	it("treats everything else as a local path", () => {
		expect(parsePackageSource("../../src/pi-ais")).toEqual({ type: "local", path: "../../src/pi-ais" });
		expect(parsePackageSource("~/pkgs/tool")).toEqual({ type: "local", path: "~/pkgs/tool" });
	});
});

describe("packageInstallPath", () => {
	it("uses the managed npm and git roots per scope", () => {
		expect(packageInstallPath(parsePackageSource("npm:@geraldi/pi-btw"), "user", roots)).toBe("/home/u/.pi/agent/npm/node_modules/@geraldi/pi-btw");
		expect(packageInstallPath(parsePackageSource("npm:x"), "project", roots)).toBe("/work/app/.pi/npm/node_modules/x");
		expect(packageInstallPath(parsePackageSource("git:github.com/a/b"), "user", roots)).toBe("/home/u/.pi/agent/git/github.com/a/b");
	});

	it("resolves local paths from the settings directory and expands ~", () => {
		expect(packageInstallPath(parsePackageSource("../../src/pi-ais"), "user", roots)).toBe("/home/u/src/pi-ais");
		expect(packageInstallPath(parsePackageSource("~/tools/p"), "project", roots)).toBe("/home/u/tools/p");
	});
});

describe("checkPackages", () => {
	it("is ok when every package is present", () => {
		expect(checkPackages([pkg("npm:a"), pkg("npm:b")])).toEqual([{ status: "ok", message: "2 packages configured, all present" }]);
	});

	it("reports missing npm packages and missing local paths", () => {
		const findings = checkPackages([pkg("npm:gone", { exists: false }), pkg("./nowhere", { exists: false })]);
		expect(findings).toHaveLength(2);
		expect(findings[0]).toMatchObject({ status: "error", message: expect.stringContaining("not installed"), fix: expect.stringContaining("pi update --extensions") });
		expect(findings[1]).toMatchObject({ status: "error", message: expect.stringContaining("local path"), fix: expect.stringContaining("pi remove ./nowhere") });
	});

	it("warns when the same package is listed twice in one scope", () => {
		const findings = checkPackages([pkg("npm:foo"), pkg("npm:foo@1.2.0")]);
		expect(findings).toContainEqual(expect.objectContaining({ status: "warn", message: expect.stringContaining("listed 2 times") }));
	});

	it("does not flag the same package in user and project scope", () => {
		expect(checkPackages([pkg("npm:foo"), pkg("npm:foo", { scope: "project" })])[0]?.status).toBe("ok");
	});

	it("warns when a package is installed alone and inside a collection", () => {
		const findings = checkPackages([
			pkg("npm:@geraldi/piglet", { manifestName: "@geraldi/piglet", bundledPackageNames: ["@geraldi/pi-btw", "@geraldi/pi-memory"] }),
			pkg("npm:@geraldi/pi-btw", { manifestName: "@geraldi/pi-btw" }),
		]);
		expect(findings).toEqual([
			{
				status: "warn",
				message: "@geraldi/pi-btw is installed alone and inside @geraldi/piglet; Pi loads its extension twice",
				fix: "Remove one: `pi remove npm:@geraldi/pi-btw`, or turn it off in the collection with `pi config`",
			},
		]);
	});
});

describe("bundledPackageNames", () => {
	it("maps packages/<dir> resources to sub-package names", () => {
		const manifest = {
			pi: {
				extensions: ["./packages/pi-btw/extensions/btw.ts", "./packages/pi-memory/dist/index.ts"],
				skills: ["./packages/pi-memory/sleep/skills"],
			},
		};
		const names = bundledPackageNames(manifest, (dir) => `@geraldi/${dir}`);
		expect(names).toEqual(["@geraldi/pi-btw", "@geraldi/pi-memory"]);
	});

	it("returns nothing for ordinary packages", () => {
		expect(bundledPackageNames({ pi: { extensions: ["./src/index.ts"] } }, () => "x")).toEqual([]);
		expect(bundledPackageNames(undefined, () => "x")).toEqual([]);
	});
});
