import { error, type Finding, ok, warn } from "../types.ts";

export type McpServerScope = "user" | "project" | "extension";

export interface McpServerFacts {
	name: string;
	scope: McpServerScope;
	enabled: boolean;
	transport: "stdio" | "http" | "invalid";
	/** Why the entry is invalid. */
	problem?: string;
	command?: string;
	/** Undefined when the command was not looked up (http servers). */
	commandFound?: boolean;
	exposure?: string;
}

export interface McpFacts {
	servers: readonly McpServerFacts[];
	/** mcp.json files that exist but do not parse. */
	fileErrors: readonly { path: string; reason: string }[];
	/** Names of all registered tools; MCP tools are `mcp__<server>__<tool>`. */
	toolNames: readonly string[];
	/** Settings turn off the built-in MCP extension ("-builtin:mcp"). */
	builtinDisabled: boolean;
	/** sourceInfo.source of the /mcp command: "builtin", an extension that replaces it, or undefined when MCP is not loaded. */
	mcpCommandSource?: string;
}

type RawEntry = Record<string, unknown>;

/** Validates one `mcpServers` entry the way Pi documents it. */
export function describeMcpEntry(name: string, raw: unknown, scope: McpServerScope): McpServerFacts {
	const base = { name, scope };
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { ...base, enabled: false, transport: "invalid", problem: "entry is not an object" };
	}
	const entry = raw as RawEntry;
	const enabled = entry.enabled !== false;
	const exposure = typeof entry.exposure === "string" ? entry.exposure : undefined;
	if (!/^[A-Za-z0-9_-]+$/.test(name)) {
		return { ...base, enabled, transport: "invalid", problem: "name may contain only letters, digits, _ and -", exposure };
	}
	const type = entry.type;
	if (type === "sse") {
		return { ...base, enabled, transport: "invalid", problem: 'type "sse" is not supported; use the streamable HTTP endpoint (often /mcp)', exposure };
	}
	if (type !== undefined && type !== "stdio" && type !== "http" && type !== "streamable-http") {
		return { ...base, enabled, transport: "invalid", problem: `unknown type "${String(type)}"`, exposure };
	}
	if (typeof entry.command === "string" && entry.command.trim()) {
		return { ...base, enabled, transport: "stdio", command: entry.command, exposure };
	}
	if (typeof entry.url === "string" && entry.url.trim()) {
		return { ...base, enabled, transport: "http", exposure };
	}
	return { ...base, enabled, transport: "invalid", problem: "needs a command or a url", exposure };
}

/** Server names differing only in `-` and `_` are the same server. */
export function mcpServerKey(name: string): string {
	return name.replace(/-/g, "_");
}

function isOverrideOnly(raw: unknown): boolean {
	if (!raw || typeof raw !== "object") return false;
	const entry = raw as RawEntry;
	return entry.command === undefined && entry.url === undefined && entry.type === undefined;
}

/**
 * Merges user and project `mcpServers` objects: a project entry replaces the user entry with the
 * same name, unless it has no command/url/type, in which case it only overrides `enabled`/exposure.
 */
export function mergeMcpServers(user: Record<string, unknown>, project: Record<string, unknown> | undefined): McpServerFacts[] {
	const merged = new Map<string, McpServerFacts>();
	for (const [name, raw] of Object.entries(user)) merged.set(mcpServerKey(name), describeMcpEntry(name, raw, "user"));
	for (const [name, raw] of Object.entries(project ?? {})) {
		const key = mcpServerKey(name);
		const existing = merged.get(key);
		if (existing && isOverrideOnly(raw)) {
			const entry = raw as RawEntry;
			merged.set(key, {
				...existing,
				enabled: entry.enabled === undefined ? existing.enabled : entry.enabled !== false,
				exposure: typeof entry.exposure === "string" ? entry.exposure : existing.exposure,
			});
		} else {
			merged.set(key, describeMcpEntry(name, raw, "project"));
		}
	}
	return [...merged.values()];
}

export function mcpToolPrefix(serverName: string): string {
	return `mcp__${serverName.replace(/[^A-Za-z0-9_]/g, "_")}__`;
}

export function checkMcpServers(facts: McpFacts): Finding[] {
	if (facts.mcpCommandSource && facts.mcpCommandSource !== "builtin") {
		return [ok(`/mcp comes from ${facts.mcpCommandSource}; built-in MCP support (mcp.json) is replaced`)];
	}
	const findings: Finding[] = facts.fileErrors.map((file) => error(`${file.path} is not valid JSON: ${file.reason}`, "Fix the JSON syntax; Pi skips every server in this file"));
	const fileServers = facts.servers.filter((server) => server.scope !== "extension");
	if (!facts.mcpCommandSource) {
		if (fileServers.length === 0) {
			findings.push(ok(facts.builtinDisabled ? "built-in MCP is disabled" : "MCP support is not loaded"));
		} else if (facts.builtinDisabled) {
			findings.push(warn(`built-in MCP is disabled but ${fileServers.length} server(s) are configured`, 'Remove "-builtin:mcp" from "extensions" in settings, or delete the unused servers'));
		} else {
			findings.push(warn(`MCP support is not loaded (no /mcp command); ${fileServers.length} configured server(s) will not connect`, "Start Pi without --no-extensions/--no-mcp, or enable mcp under Built-in in `pi config`"));
		}
		return findings;
	}
	if (facts.servers.length === 0) {
		findings.push(ok("no MCP servers configured"));
		return findings;
	}

	for (const server of facts.servers) {
		const label = `${server.name} (${server.transport === "invalid" ? "invalid" : server.transport}, ${server.scope})`;
		if (server.transport === "invalid") {
			findings.push(error(`${label}: ${server.problem}`, "Fix the entry in mcp.json, then run `pi mcp list`"));
			continue;
		}
		if (!server.enabled) {
			findings.push(ok(`${label}: disabled`));
			continue;
		}
		if (server.commandFound === false) {
			findings.push(error(`${label}: command "${server.command}" not found`, "Install it or use an absolute path in mcp.json"));
			continue;
		}
		const prefix = mcpToolPrefix(server.name);
		const toolCount = facts.toolNames.filter((name) => name.startsWith(prefix)).length;
		if (toolCount > 0) {
			findings.push(ok(`${label}: connected, ${toolCount} tool${toolCount === 1 ? "" : "s"}${server.exposure ? `, exposure ${server.exposure}` : ""}`));
		} else {
			findings.push(warn(`${label}: no tools registered (still connecting, failed, or needs sign-in)`, `Run /mcp to see the error, or \`pi mcp list\`${server.transport === "http" ? `; sign in with /mcp login ${server.name}` : ""}`));
		}
	}
	return findings;
}
