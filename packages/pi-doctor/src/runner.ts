import { type CheckResult, type Finding, warn, worstStatus } from "./types.ts";

export interface CheckDefinition {
	id: string;
	group: string;
	title: string;
	run: () => Finding[] | Promise<Finding[]>;
	/** Overrides the default per-check timeout. */
	timeoutMs?: number;
}

export const DEFAULT_CHECK_TIMEOUT_MS = 5_000;

class CheckTimeoutError extends Error {}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new CheckTimeoutError(`timed out after ${ms} ms`)), ms);
	});
	return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Runs every check in parallel; a check that throws or times out becomes a warning, never a crash. */
export async function runChecks(checks: readonly CheckDefinition[], defaultTimeoutMs = DEFAULT_CHECK_TIMEOUT_MS): Promise<CheckResult[]> {
	return Promise.all(
		checks.map(async (check): Promise<CheckResult> => {
			const started = Date.now();
			let findings: Finding[];
			try {
				findings = await withTimeout(Promise.resolve().then(check.run), check.timeoutMs ?? defaultTimeoutMs);
				if (findings.length === 0) findings = [{ status: "ok", message: "nothing to report" }];
			} catch (err) {
				const reason = err instanceof Error ? err.message : String(err);
				findings = [warn(`check could not run: ${reason}`, err instanceof CheckTimeoutError ? "Run /doctor again; something is slow" : undefined)];
			}
			return { id: check.id, group: check.group, title: check.title, status: worstStatus(findings), findings, durationMs: Date.now() - started };
		}),
	);
}
