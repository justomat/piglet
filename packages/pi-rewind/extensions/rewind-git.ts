import { spawn } from "node:child_process";

export interface GitRunOptions {
	/** Process working directory. Pathspecs are resolved relative to it. */
	cwd: string;
	env: NodeJS.ProcessEnv;
	/** Written to stdin, then stdin is closed. */
	input?: string;
}

export interface GitRunResult {
	stdout: string;
	stderr: string;
	code: number;
}

export class GitCommandError extends Error {
	readonly code: number;
	readonly stderr: string;

	constructor(args: readonly string[], result: GitRunResult) {
		const detail = result.stderr.trim() || result.stdout.trim() || `exit code ${result.code}`;
		super(`git ${args[0] ?? ""} failed: ${detail}`);
		this.name = "GitCommandError";
		this.code = result.code;
		this.stderr = result.stderr;
	}
}

/** Run git without a shell. Resolves with the exit code; never rejects for a non-zero exit. */
export function runGitRaw(args: readonly string[], options: GitRunOptions): Promise<GitRunResult> {
	return new Promise((resolve, reject) => {
		const child = spawn("git", args, {
			cwd: options.cwd,
			env: options.env,
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
		});
		const stdout: Buffer[] = [];
		const stderr: Buffer[] = [];
		child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
		child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
		child.on("error", reject);
		child.on("close", (code) => {
			resolve({
				stdout: Buffer.concat(stdout).toString("utf8"),
				stderr: Buffer.concat(stderr).toString("utf8"),
				code: code ?? 1,
			});
		});
		child.stdin.on("error", () => {
			// git may exit before reading stdin; the exit code reports the real failure.
		});
		child.stdin.end(options.input ?? "");
	});
}

/** Run git and return stdout; throws GitCommandError on a non-zero exit. */
export async function runGit(args: readonly string[], options: GitRunOptions): Promise<string> {
	const result = await runGitRaw(args, options);
	if (result.code !== 0) throw new GitCommandError(args, result);
	return result.stdout;
}

/** Split NUL-terminated git output (`-z`) into its fields. */
export function splitNul(output: string): string[] {
	const parts = output.split("\0");
	if (parts.at(-1) === "") parts.pop();
	return parts;
}

export async function isGitAvailable(): Promise<boolean> {
	try {
		const result = await runGitRaw(["--version"], { cwd: process.cwd(), env: process.env });
		return result.code === 0;
	} catch {
		return false;
	}
}
