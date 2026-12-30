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

/**
 * Python 3 for the sleep runtime. PI_MEMORY_PYTHON wins. Windows installs usually name
 * it `python`; Unix systems `python3`.
 */
export function resolvePython(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
	if (env.PI_MEMORY_PYTHON) return env.PI_MEMORY_PYTHON;
	const names = platform === "win32" ? ["python", "python3"] : ["python3", "python"];
	for (const n of names) {
		const found = which(n, env, platform);
		if (found) return found;
	}
	return names[0];
}

/** The `pi` launcher (pi.cmd on Windows), or "" when it is not on PATH. */
export function resolvePi(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
	return env.PI_BIN || which("pi", env, platform);
}
