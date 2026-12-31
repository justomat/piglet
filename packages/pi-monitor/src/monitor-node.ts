import { spawn } from "node:child_process";
import { getShellConfig, SHELL_COMMAND_ENV_VAR } from "@earendil-works/pi-coding-agent";
import type { ShellContext, ShellEvent } from "./monitor-runtime.ts";

/** Kills the process group of a detached shell, or the process tree on Windows. */
function killTree(pid: number): void {
	if (process.platform === "win32") {
		const killer = spawn("taskkill", ["/F", "/T", "/PID", String(pid)], { stdio: "ignore", windowsHide: true });
		killer.once("error", () => {});
		return;
	}
	try {
		process.kill(-pid, "SIGKILL");
	} catch {
		try {
			process.kill(pid, "SIGKILL");
		} catch {
			// Already gone.
		}
	}
}

function startShell(command: string, context: ShellContext, emit: (event: ShellEvent) => void): () => void {
	const { cwd, shellPath, shellCommandPrefix } = context;
	// Like Pi's bash tool, run the configured prefix before the command.
	const script = shellCommandPrefix ? `${shellCommandPrefix}\n${command}` : command;
	const shell = getShellConfig(shellPath);
	const transport = shell.commandTransport ?? "argv";
	const child = spawn(shell.shell, transport === "argv" ? [...shell.args, script] : shell.args, {
		cwd,
		detached: process.platform !== "win32",
		env: transport === "env" ? { ...process.env, [SHELL_COMMAND_ENV_VAR]: script } : process.env,
		stdio: [transport === "stdin" ? "pipe" : "ignore", "pipe", "pipe"],
		windowsHide: true,
	});
	if (transport === "stdin") {
		child.stdin?.on("error", () => {});
		child.stdin?.end(script);
	}
	child.stdout?.setEncoding("utf8").on("data", (chunk: string) => emit({ type: "output", stream: "stdout", chunk }));
	child.stderr?.setEncoding("utf8").on("data", (chunk: string) => emit({ type: "output", stream: "stderr", chunk }));
	child.once("error", (error) => emit({ type: "error", message: error.message }));
	child.once("exit", (code, signal) => emit({ type: "exit", code, signal }));
	child.once("close", () => emit({ type: "close" }));
	return () => {
		if (child.pid) killTree(child.pid);
	};
}

export const monitorNodeIO = {
	now: Date.now,
	schedule(delayMs: number, callback: () => void): () => void {
		const timer = setTimeout(callback, delayMs).unref();
		return () => clearTimeout(timer);
	},
	startShell,
};
