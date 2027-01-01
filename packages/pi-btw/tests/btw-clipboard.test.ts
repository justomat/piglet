import { afterEach, describe, expect, it, vi } from "vitest";

import {
	copyTextToClipboardSync,
	getPlatformClipboardCommands,
	runClipboardCommandAsync,
	runClipboardCommandSync,
	writeOsc52ToStdout,
} from "@geraldi/pi-shared/clipboard";
import { copyToClipboard } from "../extensions/btw-clipboard.ts";

const okCommand = { command: process.execPath, args: ["-e", "process.exit(0)"] };
const failCommand = { command: process.execPath, args: ["-e", "process.exit(1)"] };

afterEach(() => {
	vi.restoreAllMocks();
});

describe("shared clipboard policy", () => {
	it("keeps BTW's platform command order and binaries", () => {
		expect(getPlatformClipboardCommands("darwin")).toEqual([{ command: "pbcopy", args: [] }]);
		expect(getPlatformClipboardCommands("win32")).toEqual([{ command: "clip.exe", args: [] }]);
		expect(getPlatformClipboardCommands("linux").map((command) => command.command)).toEqual([
			"wl-copy",
			"xclip",
			"xsel",
		]);
	});

	it("preserves pi-memory's Windows and Termux differences as explicit options", () => {
		expect(getPlatformClipboardCommands("win32", { windowsCommand: "clip" })).toEqual([
			{ command: "clip", args: [] },
		]);
		expect(getPlatformClipboardCommands("linux", { includeTermux: true }).map((command) => command.command)).toEqual(
			["wl-copy", "xclip", "xsel", "termux-clipboard-set"],
		);
	});

	it("treats a zero exit as copied and a missing binary as not copied", () => {
		expect(runClipboardCommandSync(okCommand, "text")).toBe(true);
		expect(runClipboardCommandSync(failCommand, "text")).toBe(false);
		expect(runClipboardCommandSync({ command: "pi-btw-missing-clipboard-binary", args: [] }, "text")).toBe(false);
	});

	it("writes OSC 52 only when stdout is a TTY", () => {
		const write = vi.spyOn(process.stdout, "write").mockImplementation((() => true) as typeof process.stdout.write);

		expect(writeOsc52ToStdout("hi", false)).toBe(false);
		expect(write).not.toHaveBeenCalled();

		expect(writeOsc52ToStdout("hi", true)).toBe(true);
		expect(write).toHaveBeenCalledTimes(1);
		expect(String(write.mock.calls[0]?.[0])).toBe(`\x1b]52;c;${Buffer.from("hi", "utf8").toString("base64")}\x07`);
	});

	it("stops after the first successful command", () => {
		expect(copyTextToClipboardSync("text", { commands: [failCommand, okCommand], osc52: false })).toBe(true);
		expect(copyTextToClipboardSync("text", { commands: [failCommand], osc52: false })).toBe(false);
	});

	it("emits OSC 52 after failing commands when stdout is a TTY", () => {
		vi.spyOn(process.stdout, "write").mockImplementation((() => true) as typeof process.stdout.write);
		const originalIsTty = process.stdout.isTTY;
		Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
		try {
			expect(copyTextToClipboardSync("text", { commands: [failCommand], osc52: true })).toBe(true);
			expect(copyTextToClipboardSync("text", { commands: [okCommand], osc52: false })).toBe(true);
		} finally {
			Object.defineProperty(process.stdout, "isTTY", { value: originalIsTty, configurable: true });
		}
	});

	it("runs commands asynchronously with the same success contract", async () => {
		await expect(runClipboardCommandAsync(okCommand, "text")).resolves.toBe(true);
		await expect(runClipboardCommandAsync(failCommand, "text")).resolves.toBe(false);
	});

	it("times out a hanging clipboard writer", async () => {
		const hanging = { command: process.execPath, args: ["-e", "setTimeout(() => {}, 10_000)"] };
		await expect(runClipboardCommandAsync(hanging, "text", 100)).resolves.toBe(false);
	});

	it("wires BTW's copy to the shared implementation instead of a second runner", () => {
		expect(copyToClipboard).toBe(copyTextToClipboardSync);
	});
});
