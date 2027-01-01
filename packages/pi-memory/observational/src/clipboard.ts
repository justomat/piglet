import {
	getPlatformClipboardCommands,
	runClipboardCommandAsync,
} from "@geraldi/pi-shared/clipboard";

export interface ClipboardCommand {
	command: string;
	args: string[];
}

export type ClipboardCommandRunner = (command: ClipboardCommand, text: string) => Promise<boolean>;

export function getClipboardCommands(platform: NodeJS.Platform = process.platform): ClipboardCommand[] {
	return getPlatformClipboardCommands(platform, { windowsCommand: "clip", includeTermux: true });
}

export async function copyTextToClipboard(
	text: string,
	runner: ClipboardCommandRunner = runClipboardCommand,
	commands: ClipboardCommand[] = getClipboardCommands(),
): Promise<boolean> {
	for (const command of commands) {
		if (await runner(command, text)) return true;
	}
	return false;
}

/** Keeps memory's boolean, no-OSC52 contract; the shared runner adds the 2000 ms timeout. */
export function runClipboardCommand(command: ClipboardCommand, text: string): Promise<boolean> {
	return runClipboardCommandAsync(command, text);
}
