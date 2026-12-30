export type Status = "ok" | "info" | "warn" | "error";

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

const STATUS_RANK: Record<Status, number> = { ok: 0, info: 1, warn: 2, error: 3 };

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

/** An optional suggestion. It is not a problem and does not count in the summary. */
export function info(message: string, fix?: string): Finding {
	return fix ? { status: "info", message, fix } : { status: "info", message };
}

export function warn(message: string, fix?: string): Finding {
	return fix ? { status: "warn", message, fix } : { status: "warn", message };
}

export function error(message: string, fix?: string): Finding {
	return fix ? { status: "error", message, fix } : { status: "error", message };
}
