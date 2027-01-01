import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { runNightlyScheduler } from "../src/sleep/nightly-runner.js";
import { syncClaudeScheduler, type ClaudeSchedulerHost } from "../src/sleep/claude-scheduler.js";
import { claudeSchedulerSpec } from "../src/sleep/claude-scheduler-host.js";

const spec = { node: "/node path/node", runner: "/pkg/sleepctl.mjs", sleepHome: "/tmp/sleep home", env: { PATH: "/bin", CLAUDE_HOME: "/tmp/claude", SLEEP_LLM_TRANSPORT: "custom" } };
function fixture(platform: NodeJS.Platform = "linux") {
 const files = new Map<string, string>();
 const calls: { cmd: string; args: string[]; input?: string }[] = [];
 let cron = "MAILTO=me\n";
 let loaded = false;
 const host: ClaudeSchedulerHost = {
  platform, home: "/home/test", uid: 123,
  readFile: p => files.get(p) ?? null,
  writeFile: (p, text) => { files.set(p, text); },
  removeFile: p => { files.delete(p); },
  exec: async (cmd, args, input) => {
   calls.push({ cmd, args, input });
   if (cmd === "crontab") { if (args[0] === "-l") return { ok: true, stdout: cron, stderr: "" }; cron = input ?? ""; return { ok: true, stdout: "", stderr: "" }; }
   if (cmd === "launchctl") {
    if (args[0] === "print") return { ok: args[1].includes("pi-memory.claude-nightly") && loaded, stdout: "", stderr: "" };
    if (args[0] === "bootstrap") loaded = true;
    if (args[0] === "bootout") loaded = false;
    return { ok: true, stdout: "", stderr: "" };
   }
   return { ok: false, stdout: "", stderr: "not found" };
  },
 };
 return { host, files, calls, getCron: () => cron, setCron: (value: string) => { cron = value; } };
}
describe("Claude standalone scheduler", () => {
 it("never persists model credentials in scheduler config", () => {
  const result = claudeSchedulerSpec({ SLEEP_HOME: "/tmp/sleep", PATH: "/bin", ANTHROPIC_AUTH_TOKEN: "secret", ANTHROPIC_API_KEY: "secret", CLAUDE_BIN: "/bin/claude" });
  expect(result.env).toEqual({ PATH: "/bin", CLAUDE_BIN: "/bin/claude" });
 });
 it("installs an isolated Claude config and cron job, is idempotent and removes only its own entries", async () => {
  const f = fixture();
  expect((await syncClaudeScheduler(spec, f.host)).changed).toBe(true);
  const config = JSON.parse(f.files.get("/tmp/sleep home/claude-nightly.config.json")!);
  expect(config).toMatchObject({ at: "03:41", replay: true, env: { SLEEP_HOME: spec.sleepHome, SLEEP_HOST_TRANSPORT: "claude", SLEEP_LLM_TRANSPORT: "custom", CLAUDE_HOME: "/tmp/claude" } });
  expect(f.getCron()).toContain("41 3 * * * '/node path/node' '/pkg/sleepctl.mjs' 'scheduler'");
  expect((await syncClaudeScheduler(spec, f.host)).changed).toBe(false);
  expect((await syncClaudeScheduler(spec, f.host, { remove: true })).changed).toBe(true);
  expect(f.getCron()).toBe("MAILTO=me\n");
  expect(f.files.size).toBe(0);
 });
 it("uses the existing runner's once-per-slot claim and Claude environment", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "claude-scheduler-test-"));
  try {
   const f = fixture();
   const localSpec = { ...spec, sleepHome: home };
   await syncClaudeScheduler(localSpec, f.host);
   const config = path.join(home, "claude-nightly.config.json");
   writeFileSync(config, f.files.get(config)!);
   let runs = 0;
   const options = { now: () => new Date(2025, 0, 1, 4, 0), env: {}, stdout: () => {}, runNightly: ({ env }: { env: NodeJS.ProcessEnv }) => { expect(env.SLEEP_HOST_TRANSPORT).toBe("claude"); runs++; return 0; } };
   await runNightlyScheduler(["--config", config], options);
   await runNightlyScheduler(["--config", config], options);
   expect(runs).toBe(1);
  } finally { rmSync(home, { recursive: true, force: true }); }
 });
 it("dry runs without mutating host state", async () => {
  const f = fixture();
  expect((await syncClaudeScheduler(spec, f.host, { dryRun: true })).changed).toBe(true);
  expect(f.files.size).toBe(0);
  expect(f.getCron()).toBe("MAILTO=me\n");
  expect(f.calls.every(c => c.args[0] === "-l" || c.cmd === "systemctl")).toBe(true);
 });
 it("refuses legacy or malformed cron and failed reads", async () => {
  const f = fixture();
  f.setCron("# BEGIN aydinnyunus-sleep-nightly\n");
  await expect(syncClaudeScheduler(spec, f.host)).rejects.toThrow("Legacy");
  f.setCron("# BEGIN pi-memory-claude-nightly (managed by @geraldi/pi-memory)\nother\n");
  await expect(syncClaudeScheduler(spec, f.host)).rejects.toThrow("Malformed");
  f.host.exec = async () => ({ ok: false, stdout: "", stderr: "permission denied" });
  await expect(syncClaudeScheduler(spec, f.host)).rejects.toThrow("cannot read crontab");
 });
 it("creates and removes its own launchd agent without touching Pi", async () => {
  const f = fixture("darwin");
  expect((await syncClaudeScheduler(spec, f.host)).changed).toBe(true);
  const plist = [...f.files.entries()].find(([name]) => name.endsWith(".plist"))!;
  expect(plist[0]).toContain("claude-nightly.plist");
  expect(plist[1]).toContain("<integer>41</integer>");
  expect((await syncClaudeScheduler(spec, f.host)).changed).toBe(false);
  await syncClaudeScheduler(spec, f.host, { remove: true });
  expect(f.files.size).toBe(0);
  expect(f.calls.some(c => c.args[0] !== "print" && c.args.join(" ").includes("dev.geraldi.pi-memory.nightly"))).toBe(false);
 });
 it("requires explicit task absence on Windows and never replaces an unknown task", async () => {
  const f = fixture("win32");
  const win = { ...spec, node: "C:\\Node\\node.exe", runner: "C:\\pkg\\sleepctl.mjs", sleepHome: "C:\\Sleep" };
  await expect(syncClaudeScheduler(win, f.host)).rejects.toThrow("Unable to check legacy");
  f.host.exec = async (_cmd, args) => args.includes("aydinnyunus-sleep-nightly") || args.includes("pi-memory-nightly")
   ? { ok: false, stdout: "", stderr: "", missing: true }
   : { ok: true, stdout: "<Task>someone else's task</Task>", stderr: "" };
  await expect(syncClaudeScheduler(win, f.host)).rejects.toThrow("Unrecognized");
  expect(f.files.size).toBe(0);
 });
 it("refuses an edited config before making changes", async () => {
  const f = fixture();
  f.files.set("/tmp/sleep home/claude-nightly.config.json", "user data");
  await expect(syncClaudeScheduler(spec, f.host, { remove: true })).rejects.toThrow("config differs");
  expect(f.calls).toHaveLength(0);
 });
});
