// Find executables the same way on Windows, macOS and Linux.
import { existsSync, statSync } from "node:fs";
import path from "node:path";

/** First match for `name` on PATH, honoring PATHEXT on Windows. "" when absent. */
export function which(name: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
	const win = platform === "win32";
	const sep = win ? ";" : ":";
	const exts = win ? ["", ...(env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)] : [""];
	for (const dir of (env.PATH || env.Path || "").split(sep)) {
		if (!dir) continue;
		for (const ext of exts) {
			const candidate = path.join(dir, name + ext.toLowerCase());
			const alt = path.join(dir, name + ext);
			for (const c of new Set([candidate, alt])) {
				try {
					if (existsSync(c) && statSync(c).isFile()) return c;
				} catch {
					// unreadable entry
				}
			}
		}
	}
	return "";
}

/** The `pi` launcher (pi.cmd on Windows), or "" when it is not on PATH. */
export function resolvePi(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
	return env.PI_BIN || which("pi", env, platform);
}
