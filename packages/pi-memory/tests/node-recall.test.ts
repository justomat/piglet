import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { recall, serveRecall } from "../src/sleep/recall.js";

it("recalls old and current memory over stdio without returning private lines", async () => {
	const home = mkdtempSync(path.join(tmpdir(), "piglet-node-recall-"));
	const env = { ...process.env, SLEEP_HOME: home, SLEEP_MEMORY_DIR: path.join(home, "canonical"), PATH: "" };
	const pi = path.join(home, "pi");
	try {
		mkdirSync(env.SLEEP_MEMORY_DIR);
		writeFileSync(path.join(env.SLEEP_MEMORY_DIR, "vpn.md"), "---\nid: c1\n---\nVPN is required for deployments.\n");
		mkdirSync(path.join(pi, "memory"), { recursive: true });
		writeFileSync(path.join(pi, "memory", "MEMORY.md"), "# Memory\nVPN is required for deployments.\nVPN access requires onboarding.\nVPN password: FAKE_PRIVATE_EXAMPLE\n");
		writeFileSync(path.join(pi, "memory", "SCRATCHPAD.md"), "VPN setup is pending.\n");
		const hits = await recall("VPN", { env, pi });
		expect(hits).toEqual([
			{ tier: "durable", source: "sleep:vpn", text: "VPN is required for deployments." },
			{ tier: "durable", source: "MEMORY.md:3", text: "VPN access requires onboarding." },
			{ tier: "pending", source: "SCRATCHPAD.md:1", text: "VPN setup is pending." },
		]);
		if (process.env.PI_MEMORY_PYTHON_PARITY === "1") {
			const baseline = execFileSync("python3", ["-B", "-c", "import json,sys; from sleepkit.recall_mcp import recall; print(json.dumps(recall('VPN', pi=sys.argv[1])))", pi], {
				cwd: path.resolve(__dirname, "../sleep"), env: { ...env, PATH: process.env.PATH }, encoding: "utf8",
			});
			expect(hits).toEqual(JSON.parse(baseline));
		}
		const lines = [
			{ id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } },
			{ method: "notifications/initialized" },
			{ id: 2, method: "tools/list" },
			{ id: 3, method: "tools/call", params: { name: "recall", arguments: { query: "VPN" } } },
			{ id: 4, method: "tools/call", params: { name: "recall", arguments: { query: "password: FAKE_PRIVATE_EXAMPLE" } } },
		].map(line => JSON.stringify(line));
		const responses: unknown[] = [];
		await serveRecall(lines, line => responses.push(JSON.parse(line)), { env, pi });
		expect(responses).toMatchObject([
			{ id: 1, result: { protocolVersion: "2024-11-05" } },
			{ id: 2, result: { tools: [{ name: "recall", annotations: { readOnlyHint: true } }] } },
			{ id: 3, result: { content: [{ type: "text", text: JSON.stringify(hits) }] } },
			{ id: 4, error: { code: -32603 } },
		]);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
