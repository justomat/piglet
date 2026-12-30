/**
 * Detects bash calls that only wait: a long `sleep N`, or a `while`/`until` loop whose body only sleeps.
 * Detection is conservative. A command is checked only where it can be split without a shell parser, so
 * commands that merely mention sleep (in quotes, arguments, substitutions or pipelines) never match.
 */

const UNIT_SECONDS: Record<string, number> = { "": 1, s: 1, m: 60, h: 3600, d: 86_400 };

/** Seconds of one sleep(1) operand such as `30`, `1.5`, `10s`, `5m`, `2h`, `1d` or `infinity`; undefined if not a literal. */
export function parseSleepSeconds(operand: string): number | undefined {
	if (operand === "infinity" || operand === "inf") return Number.POSITIVE_INFINITY;
	const match = /^(\d+(?:\.\d*)?|\.\d+)([smhd]?)$/.exec(operand);
	if (!match) return undefined;
	return Number(match[1]) * (UNIT_SECONDS[match[2] ?? ""] ?? 1);
}

/** Seconds a `sleep ...` statement waits (GNU sleep adds its operands); undefined unless every operand is a literal. */
export function sleepStatementSeconds(statement: string): number | undefined {
	const words = statement.trim().split(/\s+/);
	if (words[0] !== "sleep" || words.length < 2) return undefined;
	let total = 0;
	for (const word of words.slice(1)) {
		const seconds = parseSleepSeconds(word);
		if (seconds === undefined) return undefined;
		total += seconds;
	}
	return total;
}

export interface Statement {
	text: string;
	/** Ends with a single `&`, so the shell does not wait for it. */
	background: boolean;
}

/** Characters after which the rest of a command cannot be split without a real shell parser. */
const UNSAFE = new Set(["'", '"', "`", "$", "(", ")", "{", "}", "<", "\\", "#"]);

/**
 * Top-level statements at the start of `command`, split at `;`, `&&`, `||`, `&` and newlines. Scanning stops at
 * the first quote, substitution, subshell, group, heredoc, escape or comment, and the unfinished statement is dropped.
 */
export function leadingStatements(command: string): Statement[] {
	const statements: Statement[] = [];
	let current = "";
	const end = (background: boolean) => {
		if (current.trim()) statements.push({ text: current.trim(), background });
		current = "";
	};
	for (let i = 0; i < command.length; i++) {
		const char = command[i] ?? "";
		const next = command[i + 1];
		if (UNSAFE.has(char)) return statements;
		if (char === ";" || char === "\n") {
			end(false);
		} else if ((char === "&" && next === "&") || (char === "|" && next === "|")) {
			end(false);
			i++;
		} else if (char === "&" && next !== ">" && command[i - 1] !== ">") {
			end(true);
		} else {
			current += char;
		}
	}
	end(false);
	return statements;
}

/** Total seconds of the foreground `sleep N` statements at the top level of `command`. */
export function topLevelSleepSeconds(command: string): number {
	let total = 0;
	for (const statement of leadingStatements(command)) {
		if (statement.background) continue;
		total += sleepStatementSeconds(statement.text) ?? 0;
	}
	return total;
}

const LOOP_FILLER = /^(?::|true|echo(?:\s.*)?|printf(?:\s.*)?)$/;

/** Whether the whole command is one `while`/`until` loop whose body only sleeps (and maybe prints). */
export function isSleepLoop(command: string): boolean {
	const text = command.trim();
	if (!/^(?:while|until)\s/.test(text)) return false;
	const end = /[\s;]done\s*;?$/.exec(text);
	const start = /[;\n]\s*do\s/.exec(text);
	if (!end || !start || start.index + start[0].length > end.index) return false;
	const body = text
		.slice(start.index + start[0].length, end.index)
		.split(/[;\n]/)
		.map((statement) => statement.trim())
		.filter(Boolean);
	const isSleep = (statement: string) => /^sleep\s+\S+$/.test(statement);
	return body.some(isSleep) && body.every((statement) => isSleep(statement) || LOOP_FILLER.test(statement));
}

/**
 * The reason to block a bash call, or undefined to let it run. A bash `timeout` of at most `limitSeconds` always
 * lets the call run. Otherwise it blocks a top-level sleep longer than `limitSeconds` and a command that is only
 * a sleep loop.
 */
export function blockingSleepReason(command: string, timeoutSeconds: number | undefined, limitSeconds: number): string | undefined {
	if (timeoutSeconds !== undefined && timeoutSeconds <= limitSeconds) return undefined;
	const seconds = topLevelSleepSeconds(command);
	if (seconds > limitSeconds) {
		const wait = Number.isFinite(seconds) ? `${seconds}s` : "forever";
		return (
			`pi-monitor blocked this bash call: it sleeps ${wait}, longer than the ${limitSeconds}s limit. ` +
			"A blocking wait holds the turn and lets the prompt cache expire. " +
			"Use the monitor tool instead with a command that exits, or prints a line, when the work is done " +
			'(for example monitor({ command: "gh run watch 123 --exit-status" }) or ' +
			'monitor({ command: "tail -n 0 -F app.log", until: "Deployed|ERROR", stopOnMatch: true })), then end your turn. ' +
			"A message wakes you when it fires. To wait a fixed time, use monitor({ command: \"sleep N\" })."
		);
	}
	if (isSleepLoop(command)) {
		return (
			"pi-monitor blocked this bash call: it is a polling loop that only sleeps and has no bash timeout of " +
			`${limitSeconds}s or less, so it can block for a long time. ` +
			"Run the same loop with the monitor tool instead and end your turn; a message wakes you when the loop exits. " +
			`For a short wait, run it with a bash timeout of at most ${limitSeconds}s.`
		);
	}
	return undefined;
}
