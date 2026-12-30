import { error, type Finding, ok, warn } from "../types.ts";

export interface CommandFacts {
	name: string;
	/** sourceInfo.source: package source or path of the extension that registered it. */
	origin: string;
}

/** Pi keeps every same-named command and suffixes them `:1`, `:2` in load order. */
export function checkDuplicateCommands(commands: readonly CommandFacts[]): Finding[] {
	const groups = new Map<string, CommandFacts[]>();
	for (const command of commands) {
		const match = /^(.+):(\d+)$/.exec(command.name);
		if (!match) continue;
		const base = match[1]!;
		groups.set(base, [...(groups.get(base) ?? []), command]);
	}
	const findings: Finding[] = [];
	for (const [base, group] of groups) {
		if (group.length < 2) continue;
		const origins = [...new Set(group.map((command) => command.origin))];
		const sameOrigin = origins.length === 1;
		findings.push(
			warn(
				`/${base} is registered ${group.length} times (${group.map((command) => `/${command.name} from ${command.origin}`).join(", ")})`,
				sameOrigin
					? "The same source registers it twice; check for a package installed twice"
					: "If one extension is installed twice, remove one copy; otherwise call /" + base + ":1 or /" + base + ":2",
			),
		);
	}
	if (findings.length === 0) findings.push(ok(`${commands.length} commands, no duplicate names`));
	return findings;
}

export interface ToolFacts {
	name: string;
	/** sourceInfo.source: "builtin" or the extension's package source or path. */
	source: string;
}

export function checkToolCollisions(tools: readonly ToolFacts[], builtinToolNames: ReadonlySet<string>): Finding[] {
	const findings: Finding[] = [];
	const byName = new Map<string, ToolFacts[]>();
	for (const tool of tools) byName.set(tool.name, [...(byName.get(tool.name) ?? []), tool]);
	for (const [name, group] of byName) {
		if (group.length < 2) continue;
		findings.push(error(`tool "${name}" is registered ${group.length} times (${group.map((tool) => tool.source).join(", ")})`, "Disable one of the extensions with `pi config`; only one definition can win"));
	}
	const overrides = tools.filter((tool) => builtinToolNames.has(tool.name) && tool.source !== "builtin");
	if (overrides.length > 0) {
		findings.push(ok(`built-in tools replaced by extensions: ${overrides.map((tool) => `${tool.name} (${tool.source})`).join(", ")}`));
	}
	if (!findings.some((finding) => finding.status !== "ok")) {
		findings.unshift(ok(`${tools.length} tools, no name collisions`));
	}
	return findings;
}
