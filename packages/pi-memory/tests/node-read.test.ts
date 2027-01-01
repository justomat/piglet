import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { searchStore } from "../src/sleep/search.js";
import { renderT2 } from "../src/sleep/t2.js";

it("reads an existing Sleep store without changing search results or approved context", async () => {
	const home = mkdtempSync(path.join(tmpdir(), "piglet-node-sleep-"));
	const repo = path.resolve(__dirname, "../sleep");
	const env = { ...process.env, SLEEP_HOME: home, SLEEP_MEMORY_DIR: path.join(home, "memory"), PI_MEMORY_T2_MAX_CHARS: "16000" };
	const project = path.join(home, "project");
	try {
		const put = (dir: string, file: string, text: string) => {
			mkdirSync(path.join(home, dir), { recursive: true });
			writeFileSync(path.join(home, dir, file + ".md"), text);
		};
		put("memory", "deploy", `---\nid: c1\nkind: preference\nstatus: promoted\nts: 2026-12-12\nsource: user\ncwd: ${project}\ntags: infra|vpn\n---\nDeploy with the VPN.\n`);
		put("memory", "manual", "VPN help written by hand.\n");
		put("memory", "gone", "---\nstatus: retracted\n---\nNever show this.\n");
		put("memory", "MEMORY", "Index, not a record.\n");
		put("candidates", "c2", `---\nstatus: provisional\ncwd: ${project}\ntags: vpn\nevent_at: 2026-12-20\n---\nCheck the VPN before deploying.\n`);
		put("candidates", "c3", `---\nstatus: refused\ncwd: ${project}\ntags: vpn\n---\nSkip the VPN.\n`);
		put("archive/candidates", "c1", `---\nstatus: promoted\ncwd: ${project}\ntags: vpn\n---\nAn older copy of the approved memory.\n`);
		const workingDirectory = path.join(project, "sub");
		const hits = await searchStore({ query: "VPN", tag: "#VPN", project: workingDirectory }, env, repo);
		expect(hits.map(({ id }) => id).sort()).toEqual(["c1", "c2"]);
		const archived = await searchStore({ query: "VPN", project: workingDirectory, includeArchived: true }, env, repo);
		expect(archived.map(({ id }) => id).sort()).toEqual(["c1", "c2", "c3"]);
		const block = await renderT2(env, repo);
		expect(block).toMatchObject({ dir: env.SLEEP_MEMORY_DIR, total: 2, shown: 2 });
		expect(block.text).toContain("- [deploy] 2026-12-12 Deploy with the VPN.");
		if (process.env.PI_MEMORY_PYTHON_PARITY === "1") {
			const python = (args: string[]) => JSON.parse(execFileSync("python3", ["-B", "-m", ...args], { cwd: repo, env, encoding: "utf8" }));
			expect(hits).toEqual(python(["sleepkit.search", "--json", "--tag", "#VPN", "--project", workingDirectory, "VPN"]));
			expect(archived).toEqual(python(["sleepkit.search", "--json", "--archive", "--project", workingDirectory, "VPN"]));
			expect(block).toEqual(python(["sleepkit.t2context"]));
		}
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
