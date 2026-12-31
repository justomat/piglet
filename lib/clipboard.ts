import { spawn, spawnSync } from "node:child_process";

// Clipboard platform, OSC 52 and runner policy shared by the BTW overlay, the BTW
// standalone split viewer and pi-memory's `/om:view`.
//
// Pi's own `copyToClipboard` is not reused: it is async, adds a native backend and
// a WSL path, gates OSC 52 on remote/headless sessions and throws on failure. The
// callers keep their own contracts, so only the command list, the OSC 52 writer and
// the process runners are shared; each caller's differences stay explicit below.

export interface ClipboardCommand {
	command: string;
	args: string[];
}

export interface PlatformClipboardCommandOptions {
	/** Windows writer: BTW uses `clip.exe`, pi-memory uses `clip`. */
	windowsCommand?: string;
	/** Append `termux-clipboard-set`; only pi-memory's fallback order has it. */
	includeTermux?: boolean;
}

export function getPlatformClipboardCommands(
	platform: NodeJS.Platform,
	options: PlatformClipboardCommandOptions = {},
): ClipboardCommand[] {
	const { windowsCommand = "clip.exe", includeTermux = false } = options;
	if (platform === "darwin") {
		return [{ command: "pbcopy", args: [] }];
	}
	if (platform === "win32") {
		return [{ command: windowsCommand, args: [] }];
	}
	const commands: ClipboardCommand[] = [
		{ command: "wl-copy", args: [] },
		{ command: "xclip", args: ["-selection", "clipboard"] },
		{ command: "xsel", args: ["--clipboard", "--input"] },
	];
	if (includeTermux) {
		commands.push({ command: "termux-clipboard-set", args: [] });
	}
	return commands;
}

/** BTW emits OSC 52 whenever stdout is a TTY, after trying the platform commands. */
export function writeOsc52ToStdout(text: string, isTty: boolean = Boolean(process.stdout.isTTY)): boolean {
	if (!isTty) {
		return false;
	}
	try {
		const encoded = Buffer.from(text, "utf8").toString("base64");
		process.stdout.write(`\x1b]52;c;${encoded}\x07`);
		return true;
	} catch {
		return false;
	}
}

const SYNC_TIMEOUT_MS = 1500;

/** pi-memory's `/om:view` copy waits 2000 ms per command. */
const ASYNC_TIMEOUT_MS = 2_000;

export function runClipboardCommandSync(
	command: ClipboardCommand,
	text: string,
	timeoutMs: number = SYNC_TIMEOUT_MS,
): boolean {
	try {
		const result = spawnSync(command.command, command.args, {
			input: text,
			encoding: "utf8",
			timeout: timeoutMs,
			stdio: ["pipe", "ignore", "ignore"],
		});
		return !result.error && result.status === 0;
	} catch {
		return false;
	}
}

export function runClipboardCommandAsync(
	command: ClipboardCommand,
	text: string,
	timeoutMs: number = ASYNC_TIMEOUT_MS,
): Promise<boolean> {
	return new Promise((resolve) => {
		let settled = false;
		let timeout: ReturnType<typeof setTimeout> | undefined;

		const finish = (ok: boolean): void => {
			if (settled) return;
			settled = true;
			if (timeout) clearTimeout(timeout);
			resolve(ok);
		};

		const child = spawn(command.command, command.args, {
			stdio: ["pipe", "ignore", "ignore"],
		});

		timeout = setTimeout(() => {
			child.kill();
			finish(false);
		}, timeoutMs);

		child.on("error", () => finish(false));
		child.on("close", (code) => finish(code === 0));
		child.stdin.on("error", () => undefined);
		child.stdin.end(text, "utf8");
	});
}

export interface SyncClipboardOptions {
	/** Platform commands to try in order; defaults to BTW's order on this platform. */
	commands?: ClipboardCommand[];
	/** Per-command timeout in milliseconds. */
	timeoutMs?: number;
	/** Emit OSC 52 when stdout is a TTY, after the platform commands. */
	osc52?: boolean;
}

/**
 * BTW's copy contract: synchronous, 1500 ms per platform command, then OSC 52 when
 * stdout is a TTY. Both BTW callers — the overlay and the split viewer — call this.
 */
export function copyTextToClipboardSync(text: string, options: SyncClipboardOptions = {}): boolean {
	const commands = options.commands ?? getPlatformClipboardCommands(process.platform);
	const timeoutMs = options.timeoutMs ?? SYNC_TIMEOUT_MS;
	const osc52 = options.osc52 ?? true;

	let copied = false;
	for (const command of commands) {
		if (runClipboardCommandSync(command, text, timeoutMs)) {
			copied = true;
			break;
		}
	}
	if (osc52 && writeOsc52ToStdout(text)) {
		copied = true;
	}
	return copied;
}
