// Pure parsing of what the human types at the Sleep extension: the `/sleep` command arguments and
// the `#` quick note. No I/O here; the extension decides what to run.

export type QuickNoteKind = "fact" | "preference" | "procedure" | "warning";
export type QuickNote = { kind: QuickNoteKind; text: string };

// Kind prefixes a quick note may carry, mapped to store kinds.
const QUICK_NOTE_KINDS: Record<string, QuickNoteKind> = {
	fact: "fact",
	pref: "preference",
	preference: "preference",
	proc: "procedure",
	procedure: "procedure",
	warn: "warning",
	warning: "warning",
};

/**
 * The `#` quick note, Claude Code style. Returns { kind, text } or null (null = a normal prompt).
 *
 * The rule, chosen so a prompt that only mentions a `#` is never swallowed:
 *   - one line only (trailing whitespace ignored), and the very first character is `#`;
 *   - `# <text>`: `#`, whitespace, then text -> kind preference (same default as /sleep capture);
 *   - `#<kind> <text>` or `#<kind>: <text>`, kind one of QUICK_NOTE_KINDS (any case);
 *   - anything else is a prompt: `#`, `##`, `#!`, `#123 ...` (issue refs), `#tag ...`, an empty note,
 *     leading whitespace, or more than one line (pasted markdown).
 */
export function parseQuickNote(input: unknown): QuickNote | null {
	if (typeof input !== "string") return null;
	const line = input.trimEnd();
	if (!line.startsWith("#") || /[\r\n]/.test(line)) return null;
	const prefixed = /^#([A-Za-z]+)(?::\s*|\s+)(\S.*)$/.exec(line);
	if (prefixed) {
		const kind = QUICK_NOTE_KINDS[prefixed[1].toLowerCase()];
		return kind ? { kind, text: prefixed[2].trim() } : null;
	}
	const plain = /^#\s+(\S.*)$/.exec(line);
	return plain ? { kind: "preference", text: plain[1].trim() } : null;
}

/** sleepctl arguments for one quick note. */
export function quickNoteArgs(quick: QuickNote, session: string, cwd: string): string[] {
	const args = ["capture", "--text=" + quick.text, "--source", "user", "--kind", quick.kind];
	if (session) args.push("--session", session);
	if (cwd) args.push("--cwd", cwd);
	return args;
}

/**
 * A `/sleep` command mapped to sleepctl. `detached` commands run in the background and write `log`;
 * the rest are awaited. `argc` is the argument count: the trace logs it instead of the values.
 */
export type SleepCommand =
	| { verb: string; argc: number; invocation: string[]; detached: false }
	| { verb: string; argc: number; invocation: string[]; detached: true; log: "hook.log" | "replay.log" }
	| { verb: string; argc: number; unknown: true };

export function parseSleepCommand(args: unknown): SleepCommand {
	const parts = String(args || "").trim().split(/\s+/).filter(Boolean);
	const verb = parts[0] || "status";
	const rest = parts.slice(1);
	const argc = rest.length;
	const flag = (name: string) => rest.some((a) => a.replace(/^-+/, "").toLowerCase() === name);
	const awaited = (invocation: string[]): SleepCommand => ({ verb, argc, invocation, detached: false });
	const background = (invocation: string[], log: "hook.log" | "replay.log" = "hook.log"): SleepCommand =>
		({ verb, argc, invocation, detached: true, log });
	switch (verb) {
		case "status": return awaited(["status", "-v"]);
		case "capture": return awaited(["capture", "--text=" + rest.join(" "), "--source", "user", "--kind", "preference"]);
		case "sleep": return background(["sleep", ...(flag("force") ? ["--force"] : [])]);
		case "mine": return awaited(["mine", ...(flag("dry-run") ? ["--dry-run"] : [])]);
		case "nightly": {
			const invocation = ["nightly", ...(flag("dry-run") ? ["--dry-run"] : []), ...(flag("force") ? ["--force"] : [])];
			return flag("dry-run") ? awaited(invocation) : background(invocation);
		}
		case "review": return awaited(["status", "-v"]);
		case "show": return awaited(["show", rest[0] || ""]);
		case "promote": return awaited(["promote", rest[0] || ""]);
		case "refuse": return awaited(["refuse", rest[0] || ""]);
		case "prune": return awaited(["prune"]);
		case "doctor": return awaited(["doctor"]);
		case "replay": return flag("run") ? background(["replay", "--run"], "replay.log") : awaited(["replay"]);
		default: return { verb, argc, unknown: true };
	}
}
