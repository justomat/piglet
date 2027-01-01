import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { archiveSnapshot, code, readBuffer } from "./buffer.js";
import { capture, kinds } from "./capture.js";
import { addCandidate, demote, getCandidate, keep, listCandidates, promote, recordInjection, refuse, supersede, type ReviewResult } from "./candidates.js";
import { distill, runSleep } from "./consolidate.js";
import { dreamStore } from "./dream-store.js";
import { runPiModel } from "./model.js";
import { loadReplayTasks, planReplay, renderReplayPlan, replayDue, replayQualityLine, runReplay, summarizeReplayQuality, writeReplayReport } from "./replay.js";
import { readReplayState, writeState } from "./state.js";
import { resolveSleepRoot, withSleepSettings } from "./settings.js";
import { doctor, formatDoctor } from "./hygiene.js";
import { provisionalContext } from "./inject.js";
import { mine } from "./mine.js";
import { markdownRecords, memoryDir, sleepHome, type Environment } from "./records.js";

export type CliResult = { status: number; stdout: string };
const output = (stdout: string, status = 0): CliResult => ({ stdout, status });
const json = (value: unknown, status = 0) => output(JSON.stringify(value, null, 2), status);
const bulk = { session: { type: "string" }, model: { type: "string" }, budget: { type: "string" }, "dry-run": { type: "boolean" } } as const;
const gates = { ...bulk, force: { type: "boolean" }, "min-records": { type: "string" }, "min-interval": { type: "string" }, "min-urgency": { type: "string" }, "no-doctor-gate": { type: "boolean" } } as const;
const options = {
	capture: { text: { type: "string" }, kind: { type: "string" }, source: { type: "string" }, session: { type: "string" }, cwd: { type: "string" }, evidence: { type: "string" }, tags: { type: "string" } },
	status: { verbose: { type: "boolean", short: "v" }, cwd: { type: "string" } },
	show: {},
	promote: { "memory-dir": { type: "string" }, "dry-run": { type: "boolean" }, "confirmed-by-user": { type: "boolean" } },
	refuse: { note: { type: "string" } },
	demote: { "memory-dir": { type: "string" }, "dry-run": { type: "boolean" }, note: { type: "string" } },
	keep: { weeks: { type: "string" } },
	supersede: {},
	prune: { session: { type: "string" }, "older-than": { type: "string" } },
	inject: { project: { type: "string" }, query: { type: "string" }, topic: { type: "string" }, max: { type: "string" }, full: { type: "boolean" } },
	doctor: { json: { type: "boolean" }, stale: { type: "string" }, contradictions: { type: "boolean" }, budget: { type: "string" }, tier: { type: "string" } },
	mine: { "min-sessions": { type: "string" }, "dry-run": { type: "boolean" } },
	sleep: gates, distill: bulk,
	replay: { tasks: { type: "string" }, limit: { type: "string" }, model: { type: "string" }, budget: { type: "string" }, run: { type: "boolean" } },
	nightly: { ...gates, stale: { type: "string" }, "replay-interval": { type: "string" }, "replay-limit": { type: "string" }, "no-replay": { type: "boolean" }, "replay-budget": { type: "string" }, "replay-tasks": { type: "string" }, "mine-min-sessions": { type: "string" }, "no-mine": { type: "boolean" } },
} as const;
type Command = keyof typeof options;
const isCommand = (value: string): value is Command => Object.hasOwn(options, value);
const help = () => `Usage: node sleepctl.mjs <${Object.keys(options).join("|")}> [options]`;
const missing = (result: ReviewResult, prefix: string) => result.ok ? output(`${prefix} ${result.message}`) : output(`REFUSED ${result.reason}`, 3);

async function status(env: Environment, cwd: string, verbose: boolean) {
	const home = sleepHome(env);
	const dir = await memoryDir(env, cwd);
	const [snapshot, active, all, records, quarantine] = await Promise.all([
		readBuffer(env), listCandidates("provisional", env, cwd), listCandidates(undefined, env, cwd), markdownRecords(dir),
		readdir(path.join(home, ".quarantine")).catch(error => { if (code(error, "ENOENT")) return []; throw error; }),
	]);
	const count = Object.values(snapshot).flat().length;
	const lines = ["sleep memory: T0=disposable captures, T1=provisional awaiting review, T2=permanent (promote-only)",
		`T0 buffer      ${count} records / ${Object.keys(snapshot).length} files  (captured while you worked)`,
		`T1 candidates  ${active.length} provisional, ${all.filter(row => row.meta.get("status") === "refused").length} refused, ${all.length} total  (distilled, shown as unverified context)`,
		`   quarantine  ${quarantine.filter(name => name.endsWith(".json")).length} parked (needs human eyes)`,
		`T2 canonical   ${dir}  (${records.length} permanent records; only you can promote)`,
	];
	if (active.length) lines.push("", "provisional (context only, never directives):", ...active.slice(-12).map(row => `  ${row.id}  ${row.meta.get("source") ?? "?"}  ${row.meta.get("trust") ?? "?"}  ${row.body.replace(/\n/g, " ").slice(0, 88)}`));
	if (verbose) lines.push(...(await doctor({ env, cwd })).map(finding => "doctor: " + JSON.stringify(finding).slice(0, 160)));
	return lines.join("\n");
}

async function explicitPrune(env: Environment, session: string, hours: number) {
	const snapshot = await readBuffer(env, session);
	if (hours) {
		const cutoff = Date.now() - hours * 3600000;
		for (const file of Object.keys(snapshot)) {
			const info = await stat(path.join(sleepHome(env), "buffer", file)).catch(error => { if (!code(error, "ENOENT")) throw error; });
			if (!info || info.mtimeMs >= cutoff) delete snapshot[file];
		}
	}
	return archiveSnapshot(snapshot, env);
}

export async function cli(argv: readonly string[], { env = process.env, cwd = process.cwd(), stdin = async () => "" }: { env?: Environment; cwd?: string; stdin?: () => Promise<string> } = {}): Promise<CliResult> {
	const [cmd = "", ...args] = argv;
	if (cmd === "--help" || cmd === "-h") return output(help());
	if (!isCommand(cmd)) return output(help(), 2);
	try {
		env = await withSleepSettings(env);
		const parsed = parseArgs({ args, options: { ...options[cmd], help: { type: "boolean", short: "h" } }, allowPositionals: true });
		if (parsed.values.help) return output(`Usage: node sleepctl.mjs ${cmd} ${Object.keys(options[cmd]).map(key => `[--${key}]`).join(" ")}`.trim());
		const values: Record<string, unknown> = parsed.values;
		const str = (key: string) => { const v = values[key]; return typeof v === "string" ? v : undefined; };
		const flag = (key: string) => values[key] === true;
		const number = (key: string, fallback: number) => {
			const value = str(key);
			if (value === undefined) return fallback;
			const n = Number(value);
			if (!value.trim() || !Number.isFinite(n) || n < 0) throw new Error(`--${key} needs a nonnegative number`);
			return n;
		};
		const [id = "", second = "", ...extra] = parsed.positionals;
		if (extra.length || (second && cmd !== "supersede")) return output("Unexpected positional arguments", 2);
		const dryRun = flag("dry-run");
		const model = str("model") || env.SLEEP_MODEL;
		const dream = () => dreamStore(env, cwd, request => runPiModel({ ...request, cwd: resolveSleepRoot(env) }, env));
		const sleepOptions = () => ({ env, model, dryRun, session: str("session"), force: flag("force"), budgetUsd: number("budget", 1), minRecords: number("min-records", 3), minIntervalHours: number("min-interval", 6), minUrgency: flag("no-doctor-gate") ? 0 : number("min-urgency", 2) });
		const minePass = (minSessions: number) => dryRun ? mine({ env, minSessions, dryRun }) : mine({ env, minSessions, addCandidate: input => addCandidate(input, env, cwd) });
		const replayPass = async (taskPath: string | undefined, limit: number, budget: number, live: boolean) => {
			const tasks = await loadReplayTasks(taskPath || path.join(resolveSleepRoot(env), "replay", "tasks.json"));
			const replayOptions = { limit, budget, model };
			if (!live) return { plan: renderReplayPlan(planReplay(tasks, replayOptions)) };
			const report = await runReplay(tasks, {
				runModel: async request => {
					const result = await runPiModel({ ...request, cwd: request.workDir, addDirs: [request.workDir] }, env);
					const events: unknown[] = [];
					for (const line of result.stdout.split(/\r?\n/)) {
						try { events.push(JSON.parse(line)); } catch { /* Ignore non-JSON diagnostics. */ }
					}
					return { ...result, json: events.length ? events : undefined };
				},
				contextSource: async () => (await listCandidates("provisional", env, cwd)).map(row => ({ id: row.id, body: row.body, ts: row.meta.get("ts"), source: row.meta.get("source"), trust: row.meta.get("trust") })),
			}, replayOptions);
			const file = await writeReplayReport(report, { home: sleepHome(env) });
			if (!report.samples) return { skipped: true, reason: "no runnable replay tasks", file, report };
			if (!report.complete_pairs) return { failed: true, reason: `no complete replay pair: ${report.answered}/${report.samples} arms answered`, file, report };
			const quality = summarizeReplayQuality(report);
			await writeState(env, { last_replay: new Date().toISOString(), ...(quality ? { replay_quality: quality } : {}) });
			return { ran: true, report, file };
		};
		switch (cmd) {
			case "capture": {
				const text = str("text") || id || await stdin();
				const kind = kinds.find(value => value === (str("kind") ?? "fact"));
				const source = str("source") ?? "agent";
				if (!kind || (source !== "agent" && source !== "user" && source !== "inferred")) return output("Invalid capture kind or source", 2);
				const result = await capture({ text, kind, source, cwd: str("cwd") || cwd, session: str("session"), evidence: str("evidence")?.split(","), tags: str("tags")?.split(",") }, env);
				return result.ok ? output(`OK ${result.id}`) : output(`REFUSED ${result.reason}`, 3);
			}
			case "status": return output(await status(env, str("cwd") || cwd, flag("verbose")));
			case "show": {
				const row = await getCandidate(id, env, cwd);
				if (!row) return output("no such candidate", 2);
				const text = await readFile(row.file, "utf8");
				return output(text.trimEnd());
			}
			case "promote": return missing(await promote(id, { memoryDir: str("memory-dir"), dryRun: flag("dry-run"), confirmed: flag("confirmed-by-user") }, env, cwd), "PROMOTED");
			case "refuse": return missing(await refuse(id, str("note") ?? "", env, cwd), "REFUSED");
			case "prune": return json(await explicitPrune(env, str("session") ?? "", number("older-than", 0)));
			case "inject": {
				const block = await provisionalContext({ project: str("project"), query: str("query"), topic: str("topic"), limit: number("max", 12), full: flag("full") }, env);
				await recordInjection(block.ids, env, cwd);
				return output(block.text);
			}
			case "doctor": {
				if (flag("contradictions") || str("budget") !== undefined || str("tier") !== undefined) return output("Doctor model contradiction analysis is not supported by the Node runtime.", 2);
				return output(formatDoctor(await doctor({ env, cwd, needle: str("stale") }), flag("json")));
			}
			case "demote": return missing(await demote(id, { memoryDir: str("memory-dir"), dryRun, note: str("note") }, env, cwd), "DEMOTED");
			case "keep": return missing(await keep(id, number("weeks", 8), env, cwd), "KEPT");
			case "supersede": return missing(await supersede(id, second, env, cwd), "SUPERSEDED");
			case "mine": return json(await minePass(number("min-sessions", 2)));
			case "distill": {
				const result = await distill(dream(), { env, model, dryRun, session: str("session"), budgetUsd: number("budget", 1) });
				return json(result, result.ok === false ? 3 : 0);
			}
			case "sleep": {
				const result = await runSleep(dream(), sleepOptions());
				return json(result, result.action === "locked" || (result.action === "ran" && result.ok === false) ? 3 : 0);
			}
			case "replay": {
				const result = await replayPass(str("tasks"), number("limit", 3), number("budget", 0.5), flag("run"));
				return result.plan ? output(result.plan) : json(result, result.failed ? 3 : 0);
			}
			case "nightly": {
				const mined = flag("no-mine") ? { skipped: "--no-mine" } : await minePass(number("mine-min-sessions", 2));
				const issues = await doctor({ env, cwd, needle: str("stale") });
				const sleep = await runSleep(dream(), { ...sleepOptions(), findings: issues });
				const due = replayDue(await readReplayState(env), number("replay-interval", 168));
				let replay: Record<string, unknown>;
				try {
					replay = flag("no-replay") ? { skipped: true, reason: "--no-replay" } : dryRun ? { skipped: true, reason: "dry run", due: due.due, detail: due.reason } : !due.due ? { skipped: true, reason: due.reason } : await replayPass(str("replay-tasks"), number("replay-limit", 3), number("replay-budget", 0.5), true);
				} catch (error) { replay = { failed: true, reason: error instanceof Error ? error.message : String(error) }; }
				replay.quality_line = replayQualityLine(await readReplayState(env));
				const failed = replay.failed || sleep.action === "locked" || (sleep.action === "ran" && sleep.ok === false);
				return json({ ts: new Date().toISOString(), mine: mined, doctor: { issues }, sleep, replay }, failed ? 3 : 0);
			}
		}
	} catch (error) {
		return output(error instanceof Error ? error.message : String(error), 3);
	}
}
