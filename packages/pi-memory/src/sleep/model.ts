import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { sleepHome, type Environment } from "./records.js";

export type PiModelOptions = {
	systemPromptFile: string;
	userPrompt: string;
	cwd: string;
	model?: string;
	timeoutSeconds?: number;
	outputFormat?: "json";
	budgetUsd?: number;
	addDirs?: readonly string[];
	allowedTools?: string | readonly string[];
};

type ModelResult = { exit: number; stdout: string; stderr: string; json?: unknown };
const maxOutput = 8 * 1024 * 1024;
const jsEntry = /\.[cm]?js$/i;

async function executable(env: Environment, transport: "pi" | "claude"): Promise<string | undefined> {
	const binary = process.platform === "win32" ? `${transport}.exe` : transport;
	const home = (process.platform === "win32" ? env.USERPROFILE : env.HOME) || homedir();
	const explicit = transport === "pi" ? env.PI_BIN : env.CLAUDE_BIN;
	const extras = transport === "pi" ? [path.join(home, ".pi", "agent", "bin", binary), path.join(home, ".local", "share", "mise", "shims", binary)] : [path.join(home, ".local", "bin", binary), "/usr/local/bin/claude", "/opt/homebrew/bin/claude"];
	const candidates = explicit && transport === "claude" ? [explicit] : [explicit, ...((env.PATH || "").split(path.delimiter).filter(Boolean).map(dir => path.join(dir, binary))), ...extras];
	for (const candidate of candidates) {
		if (!candidate || (process.platform === "win32" && !/\.exe$/i.test(candidate) && !jsEntry.test(candidate))) continue;
		const file = path.resolve(candidate);
		try {
			if (!(await stat(file)).isFile()) continue;
			await access(file, jsEntry.test(file) ? constants.R_OK : constants.X_OK);
			return file;
		} catch { /* Check the next executable. */ }
	}
}

async function authEnvironment(env: Environment): Promise<Environment> {
	const merged = { ...env };
	const file = path.join(sleepHome(env), "env");
	const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return ""; throw error; });
	for (const [index, raw] of text.split(/\r?\n/).entries()) {
		const line = raw.trim().replace(/^export\s+/, "");
		if (!line || line.startsWith("#")) continue;
		const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
		if (!match) throw new Error(`Invalid environment setting on line ${index + 1} of ${file}`);
		const value = match[2].trim().replace(/^(['"])(.*)\1$/, "$2");
		if (merged[match[1]] === undefined) merged[match[1]] = value;
	}
	return merged;
}

function parseJson(text: string): unknown {
	try { return JSON.parse(text); } catch { /* Some CLIs emit newline-delimited events. */ }
	const values: unknown[] = [];
	for (const line of text.split(/\r?\n/)) try { values.push(JSON.parse(line)); } catch { /* Ignore diagnostic lines. */ }
	return values.length === 1 ? values[0] : values.length ? values : undefined;
}

export async function runPiModel(options: PiModelOptions, env: Environment = process.env): Promise<ModelResult> {
	let effective: Environment;
	try { effective = await authEnvironment(env); }
	catch (error) { return { exit: 2, stdout: "", stderr: error instanceof Error ? error.message : String(error) }; }
	const transport = (effective.SLEEP_LLM_TRANSPORT || effective.SLEEP_HOST_TRANSPORT || (effective.CLAUDE_BIN ? "claude" : "pi")).trim().toLowerCase();
	if (transport !== "pi" && transport !== "claude") return { exit: 2, stdout: "", stderr: `The Node Sleep runtime does not support the ${transport} transport. Set SLEEP_LLM_TRANSPORT=pi or claude.` };
	const bin = await executable(effective, transport);
	if (!bin) return { exit: 127, stdout: "", stderr: `${transport === "pi" ? "Pi" : "Claude"} executable not found. Set ${transport === "pi" ? "PI_BIN" : "CLAUDE_BIN"} to a native executable or JavaScript entry point.` };
	const prompt = path.resolve(options.systemPromptFile);
	if (!(await stat(prompt).catch(() => null))?.isFile()) return { exit: 2, stdout: "", stderr: "Sleep system prompt not found." };
	const args = transport === "pi"
		? ["-p", "--no-session", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-context-files", "--no-mcp", "--system-prompt", prompt, "--tools", "read,grep,find,ls"]
		: ["--bare", "--print", "--model", options.model || effective.SLEEP_MODEL || effective.ANTHROPIC_MODEL || "anthropic/claude-haiku-4-5", "--max-budget-usd", (options.budgetUsd ?? 1).toFixed(2), "--no-session-persistence", "--append-system-prompt-file", prompt];
	if (transport === "pi" && options.model) args.push("--model", options.model);
	if (options.outputFormat === "json") args.push(transport === "pi" ? "--mode" : "--output-format", "json");
	if (transport === "claude") {
		for (const dir of options.addDirs ?? []) args.push("--add-dir", dir);
		const allowed = options.allowedTools;
		args.push("--allowed-tools", typeof allowed === "string" ? allowed : allowed?.join(",") || "Read,Glob,Grep");
	}
	const childEnv: Record<string, string | undefined> = { ...effective, SLEEP_LLM_INVOKED: "1", ...(transport === "claude" ? { CLAUDE_SELF_IMPROVE_ACTIVE: "1" } : {}) };
	if (transport === "claude") {
		delete childEnv.CLAUDE_CODE_ENTRYPOINT;
		delete childEnv.CLAUDECODE;
	}
	return new Promise(resolve => {
		const child = spawn(jsEntry.test(bin) ? process.execPath : bin, jsEntry.test(bin) ? [bin, ...args] : args, {
			cwd: options.cwd, env: childEnv, windowsHide: true, stdio: "pipe",
		});
		const stdout: Buffer[] = [], stderr: Buffer[] = [];
		let bytes = 0, failure = "";
		const stop = (reason: string) => { if (!failure) { failure = reason; child.kill("SIGKILL"); } };
		const timeout = setTimeout(() => stop(`${transport} model call timed out.`), (options.timeoutSeconds ?? 900) * 1000);
		const collect = (chunks: Buffer[]) => (chunk: Buffer) => { bytes += chunk.length; if (bytes > maxOutput) stop(`${transport} model output exceeded the limit.`); else chunks.push(chunk); };
		child.stdout.on("data", collect(stdout));
		child.stderr.on("data", collect(stderr));
		child.stdin.on("error", () => {});
		child.stdin.end(options.userPrompt);
		child.on("error", error => { failure ||= error.message; });
		child.on("close", (code, signal) => {
			clearTimeout(timeout);
			const out = Buffer.concat(stdout).toString();
			const err = Buffer.concat(stderr).toString();
			const exit = failure ? 124 : code ?? 1;
			resolve({ exit: exit === 0 && !out.trim() ? 1 : exit, stdout: failure ? "" : out, stderr: failure || err || (signal ? `${transport} exited on signal ${signal}.` : out.trim() ? "" : `${transport} returned no answer.`), ...(options.outputFormat === "json" ? { json: parseJson(out) } : {}) });
		});
	});
}
