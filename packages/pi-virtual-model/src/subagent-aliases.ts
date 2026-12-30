import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** pi-subagents config file, relative to the Pi agent directory. */
export const SUBAGENT_CONFIG = join("extensions", "subagent", "config.json");

/**
 * Writes `modelResponseAliases` for every virtual model into the pi-subagents config.
 *
 * pi-subagents checks that a child ran the model it was launched with. A child placed in a
 * Rex or Herdr pane reports the physical model id (`claude-opus-5-5`), not the virtual one
 * (`~latest/claude-opus`), so the check fails unless the config lists the physical ids.
 *
 * Only keys of virtual providers (starting with `~`) are owned here: they are replaced as a
 * set, so removed models disappear. Other keys and settings are kept. Nothing is written when
 * pi-subagents has no config directory, or when the content is unchanged.
 * Returns true when the file was written.
 */
export function writeSubagentAliases(
	path: string,
	aliases: Record<string, string[]>,
	warn: (message: string) => void = () => {},
): boolean {
	if (!existsSync(dirname(path))) return false;
	let config: Record<string, unknown> = {};
	if (existsSync(path)) {
		try {
			const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
			if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("not a JSON object");
			config = raw as Record<string, unknown>;
		} catch (error) {
			warn(`not updating ${path}: ${error instanceof Error ? error.message : String(error)}`);
			return false;
		}
	}
	const current = config.modelResponseAliases;
	const kept =
		typeof current === "object" && current !== null && !Array.isArray(current)
			? Object.entries(current).filter(([key]) => !key.startsWith("~"))
			: [];
	const generated = Object.entries(aliases)
		.filter(([key, ids]) => key.startsWith("~") && ids.length > 0)
		.map(([key, ids]) => [key, [...new Set(ids)].sort()] as const)
		.sort(([a], [b]) => a.localeCompare(b));
	const next = Object.fromEntries([...kept, ...generated]);
	const updated: Record<string, unknown> = { ...config, modelResponseAliases: next };
	if (Object.keys(next).length === 0) delete updated.modelResponseAliases;
	if (JSON.stringify(updated) === JSON.stringify(config)) return false;
	writeFileSync(path, `${JSON.stringify(updated, null, 2)}\n`);
	return true;
}
