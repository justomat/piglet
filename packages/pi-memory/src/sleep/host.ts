import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import path from "node:path";
import { cli } from "./cli.js";
import { capture } from "./capture.js";
import { runtimePath, sleepRoot } from "./paths.js";
import { sleepHome } from "./records.js";

const enabled = () => process.env.SLEEP_DISABLE !== "1" && process.env.SLEEP_LLM_INVOKED !== "1";

type Hook = {
	prompt?: string;
	pi_source?: string;
	session_id?: string;
	cwd?: string;
	tool_name?: string;
	tool_input?: Record<string, string>;
};

export const nodeSleep = {
	async invoke(args: string[]) {
		if (!enabled()) return { ok: false, reason: "sleep disabled (SLEEP_DISABLE=1)" };
		const result = await cli(args, { cwd: sleepRoot, env: { ...process.env, SLEEP_HOST_TRANSPORT: "pi" } });
		return { ok: result.status === 0, stdout: result.stdout };
	},
	async hook(mode: "capture" | "capture-tool", payload: Hook) {
		if (!enabled()) return;
		const session = payload.session_id;
		const cwd = payload.cwd;
		try {
			if (mode === "capture" && payload.prompt) {
				await capture({ text: payload.prompt, kind: "preference", source: payload.pi_source === "interactive" ? "user" : "inferred", session, cwd, tags: ["hook:userprompt"] });
			} else if (mode === "capture-tool") {
				const tool = payload.tool_name || "tool";
				const file = Object.values(payload.tool_input ?? {})[0];
				if (file) await capture({ text: `session touched ${file} via ${tool} (ok)`, source: "agent", kind: "fact", session, cwd, evidence: [file, `${tool} ok`], tags: ["hook:posttool"] });
			}
		} catch {
			// A failed background capture must not block a session.
		}
	},
	detach(args: string[], log = "hook.log") {
		if (!enabled()) return;
		const logs = path.join(sleepHome(), "logs");
		let fd: number | undefined;
		try {
			mkdirSync(logs, { recursive: true });
			fd = openSync(path.join(logs, log), "a", 0o600);
		} catch {
			// A missing log must not prevent the job from running.
		}
		try {
			const child = spawn(process.execPath, [runtimePath("sleepctl"), ...args], {
				cwd: sleepRoot, env: { ...process.env, SLEEP_HOST_TRANSPORT: "pi" }, detached: true, windowsHide: true, stdio: ["ignore", fd ?? "ignore", fd ?? "ignore"],
			});
			child.on("error", () => {});
			child.unref();
		} finally {
			if (fd !== undefined) closeSync(fd);
		}
	},
};
