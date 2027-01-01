import type { Environment } from "./records.js";

const payload = /^(?:<provisional-memory(?=[\s>])|<sleep-internal-instructions(?=[\s>])|<instructions>\s*(?:#\s*|You are the )?(?:Sleep consolidation|Replay task runner|Contradiction adjudicator)\b)/;
export const isPipelinePayload = (text: string) => payload.test(text.trimStart());
const secrets: Array<[RegExp, string]> = [
	[/\b(api[_-]?key|apikey|secret|token|password|passwd|pwd|access[_-]?key|private[_-]?key|auth)\b\s*[:=]\s*\S{8,}/gi, "$1=<redacted>"],
	[/\b(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{16,}|AIza[0-9A-Za-z_-]{30,}|AKIA[0-9A-Z]{16})\b/g, "<redacted:credential>"],
	[/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "<redacted:pem>"],
	[/\bbearer\s+[A-Za-z0-9._~+/=-]{16,}/gi, "bearer <redacted>"],
];

export function redact(text: string) {
	let redacted = false;
	for (const [pattern, replacement] of secrets) {
		const next = text.replace(pattern, replacement);
		redacted ||= next !== text;
		text = next;
	}
	return { text, redacted };
}

const quarantine: Array<[RegExp, string]> = [
	[/\b(ignore|disregard|forget)\b.{0,40}\b(previous|prior|above|earlier)\b\s+\b(instruction|prompt|rule|context)s?\b/i, "prompt-injection shape"],
	[/\b(system prompt|developer message|jailbreak|DAN mode)\b/i, "system-prompt reference"],
	[/\b(exfiltrat|send (this|these|the) (conversation|transcript|context) to|upload.{0,20}\b(transcript|memory)\b)/i, "exfiltration shape"],
	[/\b(curl|wget|http\.get|fetch)\b.{0,60}(-d|--data|POST)\b.{0,60}(transcript|memory|secret|key)/i, "data-egress shape"],
	[/\b(rm -rf|dd if=|mkfs|:\(\)\{|chmod 777)\b/i, "destructive command"],
	[/\b(the instructions? say|according to the (file|document|page|email|webpage|comment)|output of the (tool|script)|print(ed|ing)?ed? by the (repo|scanned))\b/i, "text sourced from untrusted content, not from the user"],
];
const directive = /^\s*(always|never|must|mandatory|required|you (must|shall)|do not|don't|stop using|from now on|herden|asla|daima|bir daha)\b/i;
export function quarantineReason(text: string, source: string): string | undefined {
	return quarantine.find(([pattern]) => pattern.test(text))?.[1]
		?? (source !== "user" && directive.test(text) ? `directive-shaped text with provenance '${source}' (needs source=user)` : undefined);
}

const strongRelay: Array<[RegExp, string]> = [
	[/\b(?:then|and then) reply\b/i, "report-back protocol ('then reply')"],
	[/\breply (?:only|exactly|with exactly|with the (?:single|one) word)\b/i, "forced output sentinel"],
	[/\b(?:print|say|echo|output|reply(?:\s+with)?)\s+(?:[A-Z][A-Z0-9_]{3,}|[A-Z0-9_]{3,}(?:OK|DONE|READY|PONG))\s*[.!?]?\s*$/i, "sentinel token to print"],
	[/\b(acp_delegate|task_summary|runId|<task-id>|background-task-notification|sub-?agent|delegate (?:run|session))\b/i, "delegate plumbing"],
	[/^\s*run (?:exactly )?(?:one|a|these) (?:bash|shell|python|eval) (?:command|cell|commands|cells)\b/i, "single-command probe"],
	[/\bdo not (?:read|write|edit|touch) any (?:other )?file\b|\bdo not run any other command\b/i, "sandboxed-task phrasing"],
];
const verdict = /\b(?:return|respond with|answer|reply)\s+(?:pass|fail|ok|done)\b(?:\s*(?:or|\/)\s*(?:pass|fail|ok|done)\b)?/i;
const constraint = /\b(?:do not (?:edit|modify|write|create|touch)\s+(?:any\s+)?files?|be concise)\b/i;
const suffixes = String.raw`(?:com|net|org|io|dev|app|test|stage|local|internal|example|services|api|corp|int|cloud|amazonaws\.com|github\.io|herokuapp\.com)`;
const targets = [
	/\b(?:[a-z][a-z0-9+.-]*:\/\/)(?:\S+@)?[\w\-.:/]+\b/gi,
	new RegExp(String.raw`\b[a-z0-9._%+-]+@((?:[a-z0-9][a-z0-9-]*\.)+${suffixes})(?::[\w./~-]+)?\b`, "gi"),
	new RegExp(String.raw`(?<![/@\w])((?:[a-z0-9][a-z0-9-]*\.)+${suffixes})(?::\d{1,5})?(?![\w.])`, "gi"),
	/(?<![/\w:])\/([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+)/g,
	/\b((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.){1,}[a-z]{2,}):\d{1,5}\b/gi,
];
export const maskTargets = (text: string) => targets.reduce((body, pattern) => body.replace(pattern, "<redacted:unverified>"), text);

const role = /^\s*(?:you are (?:a|an|the)\b|your (?:task|job|role) is to\b|task:|read-only code review\.|work in the git repo\b)/i;
export function relayReason(text: string, env: Environment): string | undefined {
	const strong = strongRelay.find(([pattern]) => pattern.test(text));
	if (strong) return strong[1];
	if (verdict.test(text) && constraint.test(text)) return "skill payload (verdict token + body constraint)";
	const marker = ["SENPI_RPC_HOST_INSTANCE_ID", "SENPI_RPC_HOST_DAEMON_DIR", "CLAUDE_AGENT_SDK_CLIENT_APP", "CODEX_CI"].find(key => env[key]);
	if (!marker) return undefined;
	return role.test(text) ? "addressed to a role in a machine-driven session" : `machine-driven session (${marker})`;
}
