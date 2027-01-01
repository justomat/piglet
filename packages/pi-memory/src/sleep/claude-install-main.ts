import { defaultClaudeSettings, installClaude } from "./claude-install.js";
import { syncClaudeScheduler } from "./claude-scheduler.js";
import { claudeSchedulerSpec, realClaudeSchedulerHost } from "./claude-scheduler-host.js";
try {
 const args = process.argv.slice(2), action = args.shift();
 if (action !== "install" && action !== "uninstall") throw new Error("usage: claude-install.mjs install|uninstall [--settings PATH] [--dry-run]");
 let settings = defaultClaudeSettings(), dryRun = false, nightly = false;
 while (args.length) {
  const arg = args.shift();
  if (arg === "--dry-run") dryRun = true;
  else if (arg === "--nightly" || arg === "--launchd") nightly = true;
  else if (arg === "--settings" && args.length) settings = args.shift()!;
  else throw new Error(`unknown or incomplete argument: ${arg}`);
 }
 const schedule = nightly ? { spec: claudeSchedulerSpec(), host: realClaudeSchedulerHost(), options: { remove: action === "uninstall", dryRun } } : undefined;
 if (schedule && !dryRun) await syncClaudeScheduler(schedule.spec, schedule.host, { ...schedule.options, dryRun: true });
 const result = await installClaude(settings, action === "uninstall", dryRun);
 for (const line of result.report) console.log(line);
 console.log(result.changed ? (dryRun ? "would update settings or skill" : "updated settings or skill") : "settings and skill unchanged");
 if (schedule && action === "install" && result.report.some(line => line.startsWith("skip:"))) throw new Error("Claude settings are missing; scheduler was not installed.");
 if (schedule) {
  const scheduled = await syncClaudeScheduler(schedule.spec, schedule.host, schedule.options);
  for (const line of scheduled.report) console.log(line);
 }
} catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
