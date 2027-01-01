import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { ClaudeSchedulerHost, ClaudeSchedulerSpec } from "./claude-scheduler.js";
import { runtimePath } from "./paths.js";
import { sleepHome, type Environment } from "./records.js";

export function claudeSchedulerSpec(env: Environment = process.env): ClaudeSchedulerSpec {
 const values: Record<string, string> = {};
 for (const key of ["PATH", "HOME", "USERPROFILE", "CLAUDE_HOME", "CLAUDE_BIN", "SLEEP_MODEL", "SLEEP_MEMORY_DIR", "SLEEP_LLM_TRANSPORT"]) {
  const value = env[key];
  if (value) values[key] = value;
 }
 return { node: process.execPath, runner: runtimePath("sleepctl"), sleepHome: path.resolve(sleepHome(env)), env: values };
}

export function realClaudeSchedulerHost(): ClaudeSchedulerHost {
 return {
  platform: process.platform, home: homedir(), uid: typeof process.getuid === "function" ? process.getuid() : 0,
  readFile(file) {
   try { return readFileSync(file, "utf8"); }
   catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  },
  writeFile(file, text) {
   mkdirSync(path.dirname(file), { recursive: true });
   writeFileSync(file, text, { flag: "wx", mode: 0o600 });
  },
  removeFile(file) { unlinkSync(file); },
  exec(command, args, input) {
   return new Promise(resolve => {
    const child = spawn(command, args, { stdio: "pipe", windowsHide: true });
    let stdout = "", stderr = "", error = "";
    child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
    child.stdout.on("data", (text: string) => { stdout += text; });
    child.stderr.on("data", (text: string) => { stderr += text; });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    child.on("error", e => { error = e.message; });
    child.on("close", code => resolve({ ok: code === 0 && !error, stdout, stderr: error || stderr, ...(command === "schtasks" && code === 1 && /(?:cannot find the file specified|system cannot find the file)/i.test(stderr) ? { missing: true } : {}) }));
   });
  },
 };
}
