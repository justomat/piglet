import { describe, expect, it } from "vitest";
import { checkMcpServers, describeMcpEntry, type McpFacts, mcpToolPrefix, mergeMcpServers } from "../src/checks/mcp.ts";

function facts(overrides: Partial<McpFacts>): McpFacts {
	return { servers: [], fileErrors: [], toolNames: [], builtinDisabled: false, mcpCommandSource: "builtin", ...overrides };
}

describe("describeMcpEntry", () => {
	it("detects stdio and http servers", () => {
		expect(describeMcpEntry("fs", { command: "npx", args: [] }, "user")).toMatchObject({ transport: "stdio", command: "npx", enabled: true });
		expect(describeMcpEntry("docs", { url: "https://x/mcp", enabled: false }, "user")).toMatchObject({ transport: "http", enabled: false });
	});

	it("rejects sse, bad names, unknown types, and entries without command or url", () => {
		expect(describeMcpEntry("a", { type: "sse", url: "https://x/sse" }, "user").problem).toContain("sse");
		expect(describeMcpEntry("bad name", { command: "x" }, "user").problem).toContain("letters");
		expect(describeMcpEntry("a", { type: "ws", url: "x" }, "user").problem).toContain('unknown type "ws"');
		expect(describeMcpEntry("a", {}, "user").problem).toBe("needs a command or a url");
	});
});

describe("mergeMcpServers", () => {
	it("lets a project override-only entry change enabled but keep the user config", () => {
		const merged = mergeMcpServers({ tools: { command: "uvx", args: ["t"] } }, { tools: { enabled: false } });
		expect(merged).toEqual([expect.objectContaining({ name: "tools", scope: "user", transport: "stdio", enabled: false })]);
	});

	it("replaces a user entry with a full project entry, treating - and _ as the same name", () => {
		const merged = mergeMcpServers({ "my-tools": { command: "a" } }, { my_tools: { url: "https://p/mcp" } });
		expect(merged).toEqual([expect.objectContaining({ name: "my_tools", scope: "project", transport: "http" })]);
	});
});

describe("checkMcpServers", () => {
	it("reports connected servers with their tool count", () => {
		const server = describeMcpEntry("dream_memory", { command: "python3", exposure: "direct" }, "user");
		const findings = checkMcpServers(facts({ servers: [{ ...server, commandFound: true }], toolNames: ["read", `${mcpToolPrefix("dream_memory")}recall`] }));
		expect(findings).toEqual([{ status: "ok", message: "dream_memory (stdio, user): connected, 1 tool, exposure direct" }]);
	});

	it("maps dashes in server names to the tool prefix", () => {
		expect(mcpToolPrefix("space-mcp")).toBe("mcp__space_mcp__");
	});

	it("warns about enabled servers without tools and errors for missing commands and invalid entries", () => {
		const findings = checkMcpServers(
			facts({
				servers: [
					describeMcpEntry("docs", { url: "https://x/mcp" }, "user"),
					{ ...describeMcpEntry("local", { command: "nope" }, "project"), commandFound: false },
					describeMcpEntry("old", { type: "sse", url: "x" }, "user"),
					describeMcpEntry("off", { command: "x", enabled: false }, "user"),
				],
			}),
		);
		expect(findings.map((finding) => finding.status)).toEqual(["warn", "error", "error", "ok"]);
		expect(findings[0]?.fix).toContain("/mcp login docs");
		expect(findings[1]?.message).toContain('command "nope" not found');
		expect(findings[3]?.message).toContain("disabled");
	});

	it("reports mcp.json parse errors", () => {
		const findings = checkMcpServers(facts({ fileErrors: [{ path: "/a/mcp.json", reason: "Unexpected token" }] }));
		expect(findings[0]).toMatchObject({ status: "error", message: expect.stringContaining("/a/mcp.json is not valid JSON") });
	});

	it("explains when MCP support is replaced, disabled, or not loaded", () => {
		const servers = [describeMcpEntry("docs", { url: "https://x/mcp" }, "user")];
		expect(checkMcpServers(facts({ servers, mcpCommandSource: "npm:pi-mcp-adapter" }))[0]?.message).toContain("replaced");
		expect(checkMcpServers(facts({ servers, mcpCommandSource: undefined, builtinDisabled: true }))[0]).toMatchObject({ status: "warn", fix: expect.stringContaining("-builtin:mcp") });
		expect(checkMcpServers(facts({ servers, mcpCommandSource: undefined }))[0]?.message).toContain("MCP support is not loaded");
		expect(checkMcpServers(facts({}))[0]).toEqual({ status: "ok", message: "no MCP servers configured" });
	});
});
