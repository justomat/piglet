export type Status = "ok" | "warn" | "error";

/** One line of a check: what was found and, for problems, how to fix it. */
export interface Finding {
	status: Status;
	message: string;
	fix?: string;
}

export interface CheckResult {
	id: string;
	group: string;
	title: string;
	status: Status;
	findings: Finding[];
	durationMs: number;
}

const STATUS_RANK: Record<Status, number> = { ok: 0, warn: 1, error: 2 };

export function worstStatus(findings: readonly Finding[]): Status {
	let worst: Status = "ok";
	for (const finding of findings) {
		if (STATUS_RANK[finding.status] > STATUS_RANK[worst]) worst = finding.status;
	}
	return worst;
}

export function ok(message: string): Finding {
	return { status: "ok", message };
}

export function warn(message: string, fix?: string): Finding {
	return fix ? { status: "warn", message, fix } : { status: "warn", message };
}

export function error(message: string, fix?: string): Finding {
	return fix ? { status: "error", message, fix } : { status: "error", message };
}
