import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { describe, expect, it } from "vitest";
import {
	buildContextReport,
	type ContextReportInput,
	estimateTextTokens,
	measureContextFiles,
	measureSkills,
	measureToolDefinitions,
	messageCategory,
	resolveCompaction,
	summarizeToolArguments,
} from "../src/context-report.ts";

const user = (text: string) => ({ role: "user", content: text, timestamp: 0 }) as AgentMessage;
const assistantCall = (id: string, name: string, args: Record<string, unknown>, text = "") =>
	({
		role: "assistant",
		content: [
			...(text ? [{ type: "text", text }] : []),
			{ type: "toolCall", id, name, arguments: args },
		],
		timestamp: 0,
	}) as unknown as AgentMessage;
const toolResult = (id: string, toolName: string, text: string, isError = false) =>
	({ role: "toolResult", toolCallId: id, toolName, content: [{ type: "text", text }], isError, timestamp: 0 }) as AgentMessage;

function input(overrides: Partial<ContextReportInput> = {}): ContextReportInput {
	return {
		model: { provider: "anthropic", id: "claude-x", name: "Claude X" },
		usage: { tokens: 1000, contextWindow: 100_000, percent: 1 },
		settings: {},
		systemPrompt: "x".repeat(400),
		contextFiles: [],
		skills: [],
		tools: [],
		messages: [],
		...overrides,
	};
}

describe("estimateTextTokens", () => {
	it("rounds chars/4 up", () => {
		expect(estimateTextTokens("")).toBe(0);
		expect(estimateTextTokens("abcde")).toBe(2);
	});
});

describe("resolveCompaction", () => {
	it("uses Pi defaults when settings are empty", () => {
		expect(resolveCompaction({}, undefined, 200_000)).toEqual({
			enabled: true,
			reserveTokens: 16384,
			thresholdTokens: 200_000 - 16384,
		});
	});

	it("prefers the model override over the ordinary setting", () => {
		const settings = {
			compaction: { reserveTokens: 10_000, modelOverrides: { "anthropic/claude-x": { reserveTokens: 30_000 } } },
		};
		expect(resolveCompaction(settings, { provider: "anthropic", id: "claude-x" }, 100_000).reserveTokens).toBe(30_000);
		expect(resolveCompaction(settings, { provider: "openai", id: "gpt" }, 100_000).reserveTokens).toBe(10_000);
	});

	it("has no threshold when disabled or the window is unknown", () => {
		expect(resolveCompaction({ compaction: { enabled: false } }, undefined, 100_000).thresholdTokens).toBeUndefined();
		expect(resolveCompaction({}, undefined, undefined).thresholdTokens).toBeUndefined();
	});
});

describe("measureContextFiles / measureSkills", () => {
	it("counts only context files whose content is in the prompt", () => {
		const files = measureContextFiles("prefix AGENTS body suffix", [
			{ path: "/repo/AGENTS.md", content: "AGENTS body" },
			{ path: "/repo/CLAUDE.md", content: "not loaded" },
		]);
		expect(files.map((file) => file.path)).toEqual(["/repo/AGENTS.md"]);
		expect(files[0]?.tokens).toBeGreaterThan(estimateTextTokens("AGENTS body"));
	});

	it("counts listed skills and skips hidden or missing ones", () => {
		const prompt = "<name>a&amp;b</name> <name>visible</name> <name>hidden</name>";
		const skills = measureSkills(prompt, [
			{ name: "a&b", description: "escaped", filePath: "/s/a/SKILL.md" },
			{ name: "visible", description: "d", filePath: "/s/v/SKILL.md" },
			{ name: "hidden", description: "d", filePath: "/s/h/SKILL.md", disableModelInvocation: true },
			{ name: "absent", description: "d", filePath: "/s/x/SKILL.md" },
		]);
		expect(skills.map((skill) => skill.name)).toEqual(["a&b", "visible"]);
	});
});

describe("measureToolDefinitions", () => {
	it("measures name, description and schema, largest first", () => {
		const tools = measureToolDefinitions([
			{ name: "small", description: "s", parameters: {} },
			{ name: "big", description: "b".repeat(400), parameters: { type: "object" } },
		]);
		expect(tools.map((tool) => tool.name)).toEqual(["big", "small"]);
		expect(tools[0]?.tokens).toBe(
			estimateTextTokens(JSON.stringify({ name: "big", description: "b".repeat(400), parameters: { type: "object" } })),
		);
	});
});

describe("summarizeToolArguments", () => {
	it("prefers well-known keys and truncates long values", () => {
		expect(summarizeToolArguments({ limit: 5, path: "src/a.ts" })).toBe("src/a.ts");
		expect(summarizeToolArguments({ command: "ls\n  -la" })).toBe("ls -la");
		expect(summarizeToolArguments({ other: "x".repeat(100) })).toHaveLength(60);
		expect(summarizeToolArguments(undefined)).toBe("");
	});
});

describe("messageCategory", () => {
	it("maps roles to categories and skips system messages", () => {
		expect(messageCategory({ role: "system" } as AgentMessage)).toBeUndefined();
		expect(messageCategory({ role: "bashExecution" } as AgentMessage)).toBe("userMessages");
		expect(messageCategory({ role: "compactionSummary" } as AgentMessage)).toBe("summaries");
		expect(messageCategory({ role: "branchSummary" } as AgentMessage)).toBe("summaries");
		expect(messageCategory({ role: "custom" } as AgentMessage)).toBe("customMessages");
	});
});

describe("buildContextReport", () => {
	it("splits the system prompt into base, context files and skills", () => {
		const agents = "A".repeat(800);
		const prompt = `base ${agents} <name>skill-one</name> end`;
		const report = buildContextReport(
			input({
				systemPrompt: prompt,
				contextFiles: [{ path: "/repo/AGENTS.md", content: agents }],
				skills: [{ name: "skill-one", description: "does one thing", filePath: "/skills/one/SKILL.md" }],
			}),
		);
		const byId = Object.fromEntries(report.categories.map((category) => [category.id, category]));
		expect(byId.contextFiles?.tokens).toBe(report.contextFiles[0]?.tokens);
		expect(byId.skills?.tokens).toBe(report.skills[0]?.tokens);
		expect(byId.systemPrompt?.tokens).toBe(
			Math.max(0, estimateTextTokens(prompt) - (byId.contextFiles?.tokens ?? 0) - (byId.skills?.tokens ?? 0)),
		);
	});

	it("sums messages by category and ranks tool results with call labels", () => {
		const report = buildContextReport(
			input({
				usage: { tokens: 5000, contextWindow: 100_000, percent: 5 },
				messages: [
					{ role: "system", content: "ignored", timestamp: 0 } as AgentMessage,
					user("hello there"),
					assistantCall("c1", "read", { path: "src/big.ts" }, "reading"),
					toolResult("c1", "read", "r".repeat(4000)),
					assistantCall("c2", "bash", { command: "npm test" }),
					toolResult("c2", "bash", "b".repeat(400), true),
					{ role: "custom", customType: "note", content: "custom text", display: true, timestamp: 0 } as AgentMessage,
					{ role: "compactionSummary", summary: "s".repeat(80), tokensBefore: 1, timestamp: 0 } as AgentMessage,
				],
			}),
		);
		const byId = Object.fromEntries(report.categories.map((category) => [category.id, category]));
		expect(byId.userMessages).toMatchObject({ tokens: 3, count: 1 });
		expect(byId.assistantMessages?.count).toBe(2);
		expect(byId.toolResults).toMatchObject({ tokens: 1100, count: 2 });
		expect(byId.customMessages).toMatchObject({ tokens: 3, count: 1 });
		expect(byId.summaries).toMatchObject({ tokens: 20, count: 1 });
		expect(report.toolResults).toEqual([
			{ toolName: "read", label: "src/big.ts", tokens: 1000, isError: false },
			{ toolName: "bash", label: "npm test", tokens: 100, isError: true },
		]);
	});

	it("keeps only the requested number of tool results", () => {
		const messages = [1, 2, 3].flatMap((n) => [
			assistantCall(`c${n}`, "read", { path: `f${n}` }),
			toolResult(`c${n}`, "read", "x".repeat(n * 40)),
		]);
		const report = buildContextReport(input({ messages, topToolResults: 2 }));
		expect(report.toolResults.map((result) => result.label)).toEqual(["f3", "f2"]);
	});

	it("reconciles the estimate with the reported usage and splits free space", () => {
		const report = buildContextReport(
			input({ usage: { tokens: 50_000, contextWindow: 100_000, percent: 50 }, systemPrompt: "x".repeat(4000) }),
		);
		expect(report.estimatedTokens).toBe(1000);
		expect(report.unattributedTokens).toBe(49_000);
		expect(report.usedTokens).toBe(50_000);
		expect(report.compactionBufferTokens).toBe(16384);
		expect(report.freeTokens).toBe(100_000 - 50_000 - 16384);
	});

	it("shrinks the compaction buffer when usage passes the threshold", () => {
		const report = buildContextReport(input({ usage: { tokens: 95_000, contextWindow: 100_000, percent: 95 } }));
		expect(report.compactionBufferTokens).toBe(5000);
		expect(report.freeTokens).toBe(0);
	});

	it("falls back to the estimate when Pi reports unknown tokens", () => {
		const report = buildContextReport(
			input({ usage: { tokens: null, contextWindow: 100_000, percent: null }, systemPrompt: "x".repeat(4000) }),
		);
		expect(report.reportedTokens).toBeNull();
		expect(report.unattributedTokens).toBeNull();
		expect(report.usedTokens).toBe(1000);
	});

	it("handles a missing model and usage", () => {
		const report = buildContextReport(input({ model: undefined, usage: undefined }));
		expect(report.contextWindow).toBeUndefined();
		expect(report.freeTokens).toBeUndefined();
		expect(report.compaction.thresholdTokens).toBeUndefined();
		expect(report.usedTokens).toBe(100);
	});
});
