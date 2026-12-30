import { describe, expect, it } from "vitest";
import { checkBinaries, checkContext, checkTrust, parsePythonVersion } from "../src/checks/environment.ts";

describe("checkBinaries", () => {
	it("reports found and missing binaries", () => {
		const findings = checkBinaries([
			{ name: "git", path: "/usr/bin/git", version: "git version 2.45.0" },
			{ name: "rg" },
			{ name: "fd", path: "/home/u/.pi/agent/bin/fd", version: "fd 10.2.0", piManaged: true },
		]);
		expect(findings[0]).toEqual({ status: "ok", message: "git version 2.45.0 (/usr/bin/git)" });
		expect(findings[1]).toMatchObject({ status: "warn", message: expect.stringContaining("rg not found"), fix: expect.stringContaining("download") });
		expect(findings[2]?.message).toContain("Pi's copy");
	});

	it("warns when python3 is older than 3.10", () => {
		expect(checkBinaries([{ name: "python3", path: "/usr/bin/python3", version: "Python 3.9.6" }])[0]).toMatchObject({ status: "warn", message: expect.stringContaining("older than 3.10") });
		expect(checkBinaries([{ name: "python3", path: "/usr/bin/python3", version: "Python 3.12.1" }])[0]?.status).toBe("ok");
	});

	it("parses python versions", () => {
		expect(parsePythonVersion("Python 3.15.3")).toBe("3.15.3");
		expect(parsePythonVersion("garbage")).toBeUndefined();
	});
});

describe("checkContext", () => {
	it("warns about large context files and a heavy system prompt", () => {
		const findings = checkContext({
			contextFiles: [
				{ path: "/repo/AGENTS.md", chars: 50_000 },
				{ path: "/home/AGENTS.md", chars: 2_000 },
			],
			systemPromptChars: 200_000,
			contextWindow: 200_000,
		});
		expect(findings.map((finding) => finding.status)).toEqual(["warn", "ok", "warn"]);
		expect(findings[0]?.message).toContain("~12.5k tokens");
		expect(findings[2]?.message).toContain("25% of 200.0k window");
	});

	it("uses a fixed budget when the context window is unknown", () => {
		expect(checkContext({ contextFiles: [], systemPromptChars: 40_000 })).toEqual([
			{ status: "ok", message: "no AGENTS.md/CLAUDE.md context files loaded" },
			{ status: "ok", message: "system prompt ~10.0k tokens" },
		]);
	});
});

describe("checkTrust", () => {
	it("only warns when untrusted project resources exist", () => {
		expect(checkTrust({ cwd: "/p", trusted: false, needsTrust: true })[0]).toMatchObject({ status: "warn", fix: "Run /trust if you trust this project" });
		expect(checkTrust({ cwd: "/p", trusted: false, needsTrust: false })[0]?.status).toBe("ok");
		expect(checkTrust({ cwd: "/p", trusted: true, needsTrust: true })[0]?.status).toBe("ok");
	});
});
