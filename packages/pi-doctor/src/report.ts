import type { CheckResult, Status } from "./types.ts";

export const STATUS_SYMBOL: Record<Status, string> = { ok: "✓", info: "+", warn: "!", error: "✗" };

export interface ReportLine {
	kind: "summary" | "group" | "finding" | "fix" | "blank" | "plain";
	text: string;
	status?: Status;
}

export function summarize(results: readonly CheckResult[]): { errors: number; warnings: number } {
	let errors = 0;
	let warnings = 0;
	for (const result of results) {
		for (const finding of result.findings) {
			if (finding.status === "error") errors++;
			else if (finding.status === "warn") warnings++;
		}
	}
	return { errors, warnings };
}

export function summaryText(results: readonly CheckResult[]): string {
	const { errors, warnings } = summarize(results);
	if (errors === 0 && warnings === 0) return `All ${results.length} checks passed`;
	const parts = [];
	if (errors > 0) parts.push(`${errors} error${errors === 1 ? "" : "s"}`);
	if (warnings > 0) parts.push(`${warnings} warning${warnings === 1 ? "" : "s"}`);
	return `${parts.join(", ")} across ${results.length} checks`;
}

/** Report as structured lines, grouped in first-seen group order; the overlay styles these. */
export function reportLines(results: readonly CheckResult[]): ReportLine[] {
	const groups = new Map<string, CheckResult[]>();
	for (const result of results) groups.set(result.group, [...(groups.get(result.group) ?? []), result]);
	const lines: ReportLine[] = [{ kind: "summary", text: summaryText(results) }];
	for (const [group, groupResults] of groups) {
		lines.push({ kind: "blank", text: "" }, { kind: "group", text: group });
		for (const result of groupResults) {
			for (const finding of result.findings) {
				lines.push({ kind: "finding", status: finding.status, text: `${STATUS_SYMBOL[finding.status]} ${result.title}: ${finding.message}` });
				if (finding.fix) lines.push({ kind: "fix", status: finding.status, text: `    → ${finding.fix}` });
			}
		}
	}
	return lines;
}

export function formatText(results: readonly CheckResult[]): string {
	const body = reportLines(results).map((line) => (line.kind === "finding" ? `  ${line.text}` : line.kind === "fix" ? `  ${line.text}` : line.text));
	return `Pi doctor: ${body.join("\n")}\n`;
}

export function formatJson(results: readonly CheckResult[]): string {
	return `${JSON.stringify({ summary: summarize(results), checks: results }, null, 2)}\n`;
}
