import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export interface MonitorConfig {
	/** A bash call that sleeps longer than this, or only runs a sleep loop, is blocked. */
	sleepLimitSeconds: number;
}

export const DEFAULT_CONFIG: MonitorConfig = { sleepLimitSeconds: 270 };

export const configPath = (agentDir = getAgentDir()): string => join(agentDir, "configs", "pi-monitor.json");

/** Reads the config file. A missing file gives the defaults; an unreadable file or bad value gives a warning. */
export function loadConfig(path = configPath()): { config: MonitorConfig; warnings: string[] } {
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { config: { ...DEFAULT_CONFIG }, warnings: [] };
		return {
			config: { ...DEFAULT_CONFIG },
			warnings: [`pi-monitor: invalid config at ${path}: ${error instanceof Error ? error.message : String(error)}`],
		};
	}
	const limit = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>).sleepLimitSeconds : undefined;
	if (limit === undefined) return { config: { ...DEFAULT_CONFIG }, warnings: [] };
	if (typeof limit === "number" && Number.isFinite(limit) && limit > 0) return { config: { sleepLimitSeconds: limit }, warnings: [] };
	return {
		config: { ...DEFAULT_CONFIG },
		warnings: [`pi-monitor: sleepLimitSeconds in ${path} must be a positive number; using ${DEFAULT_CONFIG.sleepLimitSeconds}`],
	};
}
