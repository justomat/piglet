import { compareVersions } from "./version.ts";
import { type Finding, ok, warn } from "../types.ts";

export interface BinaryFacts {
	name: string;
	/** Resolved path, or undefined when not found. */
	path?: string;
	/** First line of `<name> --version`. */
	version?: string;
	/** True when found only in Pi's own bin directory (Pi downloads rg and fd there). */
	piManaged?: boolean;
}

const BINARY_PURPOSE: Record<string, string> = {
	git: "git packages, diffs and most agent workflows",
	rg: "grep tool and fast search",
	fd: "find tool and file search",
	python3: "Python tools such as pi-memory",
};

export const MIN_PYTHON = "3.10";

export function parsePythonVersion(output: string): string | undefined {
	return /Python\s+(\d+\.\d+(?:\.\d+)?)/.exec(output)?.[1];
}

export function checkBinaries(binaries: readonly BinaryFacts[]): Finding[] {
	return binaries.map((binary) => {
		const purpose = BINARY_PURPOSE[binary.name] ?? "common tools";
		if (!binary.path) {
			const fix = binary.name === "rg" || binary.name === "fd" ? `Install ${binary.name} (Pi can also download it into its bin directory on first use)` : `Install ${binary.name} and make sure it is on PATH`;
			return warn(`${binary.name} not found on PATH (used for ${purpose})`, fix);
		}
		if (binary.name === "python3") {
			const version = binary.version ? parsePythonVersion(binary.version) : undefined;
			if (version && compareVersions(version, MIN_PYTHON) < 0) {
				return warn(`python3 ${version} at ${binary.path} is older than ${MIN_PYTHON} (pi-memory needs ${MIN_PYTHON}+)`, `Install Python ${MIN_PYTHON}+ (for example \`mise use -g python@3.12\`)`);
			}
		}
		const label = !binary.version ? binary.name : binary.version.toLowerCase().startsWith(binary.name) ? binary.version : `${binary.name} ${binary.version}`;
		return ok(`${label} (${binary.path}${binary.piManaged ? ", Pi's copy" : ""})`);
	});
}

export interface ContextFileFacts {
	path: string;
	chars: number;
}

export interface ContextFacts {
	contextFiles: readonly ContextFileFacts[];
	systemPromptChars?: number;
	contextWindow?: number;
}

/** Claude Code warns about memory files over 40k characters; use the same bar. */
export const LARGE_CONTEXT_FILE_CHARS = 40_000;
export const SYSTEM_PROMPT_WINDOW_SHARE = 0.15;
export const SYSTEM_PROMPT_FALLBACK_TOKENS = 30_000;

export function estimateTokens(chars: number): number {
	return Math.ceil(chars / 4);
}

function formatTokens(tokens: number): string {
	return tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : String(tokens);
}

export function checkContext(facts: ContextFacts): Finding[] {
	const findings: Finding[] = [];
	for (const file of facts.contextFiles) {
		const tokens = formatTokens(estimateTokens(file.chars));
		if (file.chars > LARGE_CONTEXT_FILE_CHARS) {
			findings.push(warn(`${file.path} is large: ${file.chars} chars (~${tokens} tokens)`, "Trim it or move details into skills that load on demand"));
		} else {
			findings.push(ok(`${file.path}: ${file.chars} chars (~${tokens} tokens)`));
		}
	}
	if (facts.contextFiles.length === 0) findings.push(ok("no AGENTS.md/CLAUDE.md context files loaded"));

	if (facts.systemPromptChars !== undefined) {
		const tokens = estimateTokens(facts.systemPromptChars);
		const limit = facts.contextWindow ? Math.floor(facts.contextWindow * SYSTEM_PROMPT_WINDOW_SHARE) : SYSTEM_PROMPT_FALLBACK_TOKENS;
		const share = facts.contextWindow ? ` (${Math.round((tokens / facts.contextWindow) * 100)}% of ${formatTokens(facts.contextWindow)} window)` : "";
		if (tokens > limit) {
			findings.push(warn(`system prompt is ~${formatTokens(tokens)} tokens${share}`, "Disable unused skills, MCP servers with direct tools, or extensions with `pi config`"));
		} else {
			findings.push(ok(`system prompt ~${formatTokens(tokens)} tokens${share}`));
		}
	}
	return findings;
}

export interface TrustFacts {
	cwd: string;
	trusted: boolean;
	/** The project has .pi settings/resources or .agents/skills that only load when trusted. */
	needsTrust: boolean;
}

export function checkTrust(facts: TrustFacts): Finding[] {
	if (!facts.needsTrust) return [ok(`no project resources in ${facts.cwd} need trust`)];
	if (facts.trusted) return [ok(`${facts.cwd} is trusted; project settings and resources load`)];
	return [warn(`${facts.cwd} is not trusted; its project settings, MCP servers and resources are ignored`, "Run /trust if you trust this project")];
}
