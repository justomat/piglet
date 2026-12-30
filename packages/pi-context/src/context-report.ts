import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { DEFAULT_COMPACTION_SETTINGS, estimateTokens } from "@earendil-works/pi-coding-agent";

/** Rough token count for raw text, the same chars/4 heuristic Pi uses in `estimateTokens`. */
export function estimateTextTokens(text: string): number {
	return Math.ceil(text.length / 4);
}

export type ContextCategoryId =
	| "systemPrompt"
	| "contextFiles"
	| "skills"
	| "tools"
	| "userMessages"
	| "assistantMessages"
	| "toolResults"
	| "customMessages"
	| "summaries";

export interface ContextCategory {
	id: ContextCategoryId;
	label: string;
	tokens: number;
	/** Number of items behind the estimate: files, skills, tools or messages. */
	count: number;
}

export interface ContextFileUsage {
	path: string;
	tokens: number;
}

export interface SkillUsage {
	name: string;
	path: string;
	tokens: number;
}

export interface ToolDefinitionUsage {
	name: string;
	tokens: number;
}

export interface ToolResultUsage {
	toolName: string;
	/** Short summary of the call arguments, for example the path or command. */
	label: string;
	tokens: number;
	isError: boolean;
}

export interface CompactionInfo {
	enabled: boolean;
	reserveTokens: number;
	/** Auto-compaction runs once context tokens exceed this value. */
	thresholdTokens: number | undefined;
}

export interface ContextReport {
	model: { provider: string; id: string; name: string } | undefined;
	contextWindow: number | undefined;
	/** Tokens reported by `ctx.getContextUsage()`: last provider usage plus estimates for later messages. */
	reportedTokens: number | null;
	reportedPercent: number | null;
	compaction: CompactionInfo;
	categories: ContextCategory[];
	/** Sum of all category estimates. */
	estimatedTokens: number;
	/** `reportedTokens - estimatedTokens`; positive when Pi reports more than the categories explain. */
	unattributedTokens: number | null;
	/** Tokens the bar shows as used: the larger of reported and estimated. */
	usedTokens: number;
	/** Context window minus used tokens minus the auto-compaction buffer. */
	freeTokens: number | undefined;
	/** Part of the auto-compaction reserve that is still empty. */
	compactionBufferTokens: number;
	contextFiles: ContextFileUsage[];
	skills: SkillUsage[];
	/** All active tool definitions, largest first. */
	tools: ToolDefinitionUsage[];
	/** Largest tool results on the active branch, largest first. */
	toolResults: ToolResultUsage[];
}

/** The settings fields `/context` reads, a subset of Pi's `Settings`. */
export interface CompactionSettingsInput {
	compaction?: {
		enabled?: boolean;
		reserveTokens?: number;
		modelOverrides?: Record<string, { reserveTokens?: number } | undefined>;
	};
}

export interface ToolDefinitionInput {
	name: string;
	description: string;
	parameters: unknown;
}

export interface ContextReportInput {
	model: { provider: string; id: string; name: string } | undefined;
	usage: { tokens: number | null; contextWindow: number; percent: number | null } | undefined;
	settings: CompactionSettingsInput;
	systemPrompt: string;
	contextFiles: ReadonlyArray<{ path: string; content: string }>;
	skills: ReadonlyArray<{ name: string; description: string; filePath: string; disableModelInvocation?: boolean }>;
	/** Tool definitions declared to the model (active and not hidden). */
	tools: readonly ToolDefinitionInput[];
	/** Messages in the current context window, compaction applied (`buildSessionProjection().messages`). */
	messages: readonly AgentMessage[];
	/** How many tool results to keep in `toolResults`. */
	topToolResults?: number;
}

const DEFAULT_TOP_TOOL_RESULTS = 10;

const CATEGORY_LABELS: Record<ContextCategoryId, string> = {
	systemPrompt: "System prompt",
	contextFiles: "Context files",
	skills: "Skills",
	tools: "Tool definitions",
	userMessages: "User messages",
	assistantMessages: "Assistant messages",
	toolResults: "Tool results",
	customMessages: "Custom messages",
	summaries: "Summaries",
};

function escapeXml(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

/** Resolve auto-compaction settings the way Pi's settings manager does: model override, setting, default. */
export function resolveCompaction(
	settings: CompactionSettingsInput,
	model: { provider: string; id: string } | undefined,
	contextWindow: number | undefined,
): CompactionInfo {
	const compaction = settings.compaction;
	const enabled = compaction?.enabled ?? DEFAULT_COMPACTION_SETTINGS.enabled;
	const override = model ? compaction?.modelOverrides?.[`${model.provider}/${model.id}`]?.reserveTokens : undefined;
	const reserveTokens = override ?? compaction?.reserveTokens ?? DEFAULT_COMPACTION_SETTINGS.reserveTokens;
	const thresholdTokens = enabled && contextWindow ? Math.max(0, contextWindow - reserveTokens) : undefined;
	return { enabled, reserveTokens, thresholdTokens };
}

/** Context files Pi wraps in `<project_instructions>`; counted only when their text is in the prompt. */
export function measureContextFiles(
	systemPrompt: string,
	contextFiles: ContextReportInput["contextFiles"],
): ContextFileUsage[] {
	return contextFiles
		.filter((file) => systemPrompt.includes(file.content))
		.map((file) => ({
			path: file.path,
			tokens: estimateTextTokens(
				`<project_instructions path="${file.path}">\n${file.content}\n</project_instructions>\n\n`,
			),
		}));
}

/** Skills Pi lists in `<available_skills>`; counted only when the skill entry is in the prompt. */
export function measureSkills(systemPrompt: string, skills: ContextReportInput["skills"]): SkillUsage[] {
	return skills
		.filter((skill) => !skill.disableModelInvocation)
		.filter((skill) => systemPrompt.includes(`<name>${escapeXml(skill.name)}</name>`))
		.map((skill) => ({
			name: skill.name,
			path: skill.filePath,
			tokens: estimateTextTokens(
				[
					"  <skill>",
					`    <name>${escapeXml(skill.name)}</name>`,
					`    <description>${escapeXml(skill.description)}</description>`,
					`    <location>${escapeXml(skill.filePath)}</location>`,
					"  </skill>",
					"",
				].join("\n"),
			),
		}));
}

/** A tool declaration as the model sees it: name, description and JSON schema. */
export function measureToolDefinitions(tools: readonly ToolDefinitionInput[]): ToolDefinitionUsage[] {
	return tools
		.map((tool) => ({
			name: tool.name,
			tokens: estimateTextTokens(
				JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters }),
			),
		}))
		.sort((a, b) => b.tokens - a.tokens);
}

const LABEL_ARGUMENT_KEYS = ["path", "file_path", "command", "pattern", "url", "query", "prompt"];
const MAX_LABEL_LENGTH = 60;

/** Short, single-line summary of tool call arguments for the largest-results list. */
export function summarizeToolArguments(args: unknown): string {
	if (!args || typeof args !== "object") return "";
	const record = args as Record<string, unknown>;
	const key = LABEL_ARGUMENT_KEYS.find((name) => typeof record[name] === "string");
	const value = key ? record[key] : Object.values(record).find((entry) => typeof entry === "string");
	if (typeof value !== "string") return "";
	const line = value.replace(/\s+/g, " ").trim();
	return line.length > MAX_LABEL_LENGTH ? `${line.slice(0, MAX_LABEL_LENGTH - 1)}…` : line;
}

type MessageCategoryId = Extract<
	ContextCategoryId,
	"userMessages" | "assistantMessages" | "toolResults" | "customMessages" | "summaries"
>;

/** Which category a context message counts toward. System messages are measured separately. */
export function messageCategory(message: AgentMessage): MessageCategoryId | undefined {
	switch (message.role) {
		case "system":
			return undefined;
		case "user":
		case "bashExecution":
			return "userMessages";
		case "assistant":
			return "assistantMessages";
		case "toolResult":
			return "toolResults";
		case "compactionSummary":
		case "branchSummary":
			return "summaries";
		default:
			return "customMessages";
	}
}

export function buildContextReport(input: ContextReportInput): ContextReport {
	const contextWindow = input.usage?.contextWindow ?? undefined;
	const compaction = resolveCompaction(input.settings, input.model, contextWindow);

	const systemPromptTokens = estimateTextTokens(input.systemPrompt);
	const contextFiles = measureContextFiles(input.systemPrompt, input.contextFiles);
	const skills = measureSkills(input.systemPrompt, input.skills);
	const tools = measureToolDefinitions(input.tools);
	const contextFileTokens = sum(contextFiles.map((file) => file.tokens));
	const skillTokens = sum(skills.map((skill) => skill.tokens));

	const messageTotals: Record<MessageCategoryId, { tokens: number; count: number }> = {
		userMessages: { tokens: 0, count: 0 },
		assistantMessages: { tokens: 0, count: 0 },
		toolResults: { tokens: 0, count: 0 },
		customMessages: { tokens: 0, count: 0 },
		summaries: { tokens: 0, count: 0 },
	};
	const toolCallArguments = new Map<string, unknown>();
	const toolResults: ToolResultUsage[] = [];
	for (const message of input.messages) {
		const category = messageCategory(message);
		if (!category) continue;
		const tokens = estimateTokens(message);
		messageTotals[category].tokens += tokens;
		messageTotals[category].count += 1;
		if (message.role === "assistant") {
			for (const block of message.content) {
				if (block.type === "toolCall") toolCallArguments.set(block.id, block.arguments);
			}
		} else if (message.role === "toolResult") {
			toolResults.push({
				toolName: message.toolName,
				label: summarizeToolArguments(toolCallArguments.get(message.toolCallId)),
				tokens,
				isError: message.isError,
			});
		}
	}
	toolResults.sort((a, b) => b.tokens - a.tokens);

	const category = (id: ContextCategoryId, tokens: number, count: number): ContextCategory => ({
		id,
		label: CATEGORY_LABELS[id],
		tokens,
		count,
	});
	const categories: ContextCategory[] = [
		category("systemPrompt", Math.max(0, systemPromptTokens - contextFileTokens - skillTokens), 1),
		category("contextFiles", contextFileTokens, contextFiles.length),
		category("skills", skillTokens, skills.length),
		category("tools", sum(tools.map((tool) => tool.tokens)), tools.length),
		...(Object.keys(messageTotals) as MessageCategoryId[]).map((id) =>
			category(id, messageTotals[id].tokens, messageTotals[id].count),
		),
	];

	const estimatedTokens = sum(categories.map((entry) => entry.tokens));
	const reportedTokens = input.usage?.tokens ?? null;
	const usedTokens = Math.max(reportedTokens ?? 0, estimatedTokens);
	const compactionBufferTokens =
		contextWindow && compaction.enabled ? clamp(contextWindow - usedTokens, 0, compaction.reserveTokens) : 0;
	const freeTokens = contextWindow ? Math.max(0, contextWindow - usedTokens - compactionBufferTokens) : undefined;

	return {
		model: input.model,
		contextWindow,
		reportedTokens,
		reportedPercent: input.usage?.percent ?? null,
		compaction,
		categories,
		estimatedTokens,
		unattributedTokens: reportedTokens === null ? null : reportedTokens - estimatedTokens,
		usedTokens,
		freeTokens,
		compactionBufferTokens,
		contextFiles,
		skills: [...skills].sort((a, b) => b.tokens - a.tokens),
		tools,
		toolResults: toolResults.slice(0, input.topToolResults ?? DEFAULT_TOP_TOOL_RESULTS),
	};
}

function sum(values: readonly number[]): number {
	return values.reduce((total, value) => total + value, 0);
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}
