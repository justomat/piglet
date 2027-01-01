import path from "node:path";

/** All scheduler and filesystem access is supplied by the caller; tests can use an in-memory host. */
export interface ClaudeSchedulerHost {
 platform: NodeJS.Platform;
 home: string;
 uid: number;
 readFile(file: string): string | null;
 writeFile(file: string, text: string): void;
 removeFile(file: string): void;
 /** For schtasks queries, missing must be true only when the task is confirmed absent. */
 exec(command: string, args: string[], input?: string): Promise<{ ok: boolean; stdout: string; stderr: string; missing?: boolean }>;
}
export interface ClaudeSchedulerSpec {
 node: string;
 runner: string;
 sleepHome: string;
 /** Only explicitly selected environment values are persisted, including PATH and Claude settings. */
 env: Record<string, string>;
}
export interface ClaudeSchedulerResult { changed: boolean; report: string[] }
const label = "dev.geraldi.pi-memory.claude-nightly";
const task = "pi-memory-claude-nightly";
const begin = "# BEGIN pi-memory-claude-nightly (managed by @geraldi/pi-memory)";
const end = "# END pi-memory-claude-nightly";
const quote = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
const windowsQuote = (s: string) => `"${s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/g, '$1$1')}"`;

/** Opt-in daily 03:41 schedule. Calls sleepctl's existing slot-claiming scheduler. */
export async function syncClaudeScheduler(spec: ClaudeSchedulerSpec, host: ClaudeSchedulerHost, options: { remove?: boolean; dryRun?: boolean } = {}): Promise<ClaudeSchedulerResult> {
 const paths = host.platform === "win32" ? path.win32 : path.posix;
 if (!paths.isAbsolute(spec.node) || !paths.isAbsolute(spec.runner) || !paths.isAbsolute(spec.sleepHome)) throw new Error("node, runner and sleepHome must be absolute paths");
 if (Object.values(spec.env).some(v => /[\0\r\n]/.test(v)) || [spec.node, spec.runner, spec.sleepHome].some(v => /[\0\r\n]/.test(v))) throw new Error("scheduler values cannot contain newlines or NUL");
 if (host.platform === "win32" && [spec.node, spec.runner, spec.sleepHome].some(v => /[%"]/.test(v))) throw new Error("Windows scheduler paths cannot contain percent signs or quotes");
 const config = paths.join(spec.sleepHome, "claude-nightly.config.json");
 const text = JSON.stringify({ at: "03:41", replay: true, env: { ...spec.env, SLEEP_HOME: spec.sleepHome, SLEEP_HOST_TRANSPORT: "claude" } }, null, 2) + "\n";
 const command = [spec.node, spec.runner, "scheduler", "--config", config, "--log"];
 const existingConfig = host.readFile(config);
 if (existingConfig !== null && existingConfig !== text) throw new Error("Claude scheduler config differs; left unchanged");
 const remove = options.remove === true;
 const dry = options.dryRun === true;
 const report: string[] = [];
 const exec = async (cmd: string, args: string[], input?: string) => {
  const result = await host.exec(cmd, args, input);
  if (!result.ok) throw new Error(`${cmd} failed: ${result.stderr || result.stdout || "unknown error"}`);
  return result;
 };
 let changed = false;
 if (host.platform === "linux") {
  const read = await host.exec("crontab", ["-l"]);
  if (!read.ok && !/no crontab for /i.test(read.stderr)) throw new Error(`cannot read crontab: ${read.stderr || "unknown error"}`);
  const current = read.ok ? read.stdout : "";
  if (!remove && /(?:aydinnyunus-sleep-nightly|sleep\.py\s+nightly)/i.test(current)) throw new Error("Legacy Sleep cron detected; remove it before installing Claude scheduler");
  if (!remove) {
   if (current.includes("# BEGIN pi-memory-nightly (managed by @geraldi/pi-memory)")) throw new Error("Pi nightly scheduler detected; disable it before installing Claude scheduler");
   const pi = await host.exec("systemctl", ["--user", "is-enabled", "pi-memory-nightly.timer"]);
   if (pi.ok) throw new Error("Pi nightly scheduler detected; disable it before installing Claude scheduler");
   if (!/not found|no such file|ENOENT|does not exist/i.test(pi.stderr) && !/^(disabled|not-found|static|indirect|masked)\s*$/i.test(pi.stdout)) throw new Error("Unable to check Pi nightly scheduler");
  }
  const lines = current.split("\n");
  const starts = lines.flatMap((v, i) => v === begin ? [i] : []);
  const ends = lines.flatMap((v, i) => v === end ? [i] : []);
  if (starts.length !== ends.length || starts.length > 1 || (starts.length && ends[0] !== starts[0] + 2)) throw new Error("Malformed Claude scheduler cron block; left unchanged");
  const line = `41 3 * * * ${command.map(quote).join(" ").replace(/%/g, "\\%")} ` .trimEnd();
  if (starts.length && lines[starts[0] + 1] !== line) throw new Error("Claude scheduler cron block differs; left unchanged");
  if (starts.length) lines.splice(starts[0], 3);
  const base = lines.join("\n").replace(/\n+$/, "");
  const next = [base, ...(!remove ? [[begin, line, end].join("\n")] : [])].filter(Boolean).join("\n");
  const normalized = next ? next + "\n" : "";
  changed = remove ? starts.length > 0 : starts.length === 0;
  if (changed && !dry) { if (!remove && existingConfig === null) host.writeFile(config, text); await exec("crontab", ["-"], normalized); }
 } else if (host.platform === "darwin") {
  const file = path.join(host.home, "Library", "LaunchAgents", `${label}.plist`);
  const legacy = path.join(host.home, "Library", "LaunchAgents", "com.aydinnyunus.sleep-nightly.plist");
  const domain = `gui/${host.uid}`;
  if (!remove && (host.readFile(legacy) !== null || (await host.exec("launchctl", ["print", `${domain}/com.aydinnyunus.sleep-nightly`])).ok)) throw new Error("Legacy Sleep launchd scheduler detected; remove it first");
  if (!remove && (host.readFile(path.join(host.home, "Library", "LaunchAgents", "dev.geraldi.pi-memory.nightly.plist")) !== null || (await host.exec("launchctl", ["print", `${domain}/dev.geraldi.pi-memory.nightly`])).ok)) throw new Error("Pi nightly scheduler detected; disable it first");
  const plist = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array>${command.map(s => `<string>${xml(s)}</string>`).join("")}</array><key>StartCalendarInterval</key><dict><key>Hour</key><integer>3</integer><key>Minute</key><integer>41</integer></dict></dict></plist>\n`;
  const current = host.readFile(file);
  const loaded = (await host.exec("launchctl", ["print", `${domain}/${label}`])).ok;
  if ((current !== null && current !== plist) || (loaded && current === null)) throw new Error("Unrecognized Claude launchd job; left unchanged");
  changed = remove ? current !== null || loaded : current === null || !loaded;
  if (changed && !dry) {
   if (remove) { if (loaded) await exec("launchctl", ["bootout", `${domain}/${label}`]); if (current !== null) host.removeFile(file); }
   else { if (existingConfig === null) host.writeFile(config, text); if (current === null) host.writeFile(file, plist); await exec("launchctl", ["bootstrap", domain, file]); await exec("launchctl", ["enable", `${domain}/${label}`]); await exec("launchctl", ["print", `${domain}/${label}`]); }
  }
 } else if (host.platform === "win32") {
  const legacy = await host.exec("schtasks", ["/Query", "/TN", "aydinnyunus-sleep-nightly"]);
  if (!remove && legacy.ok) throw new Error("Legacy Sleep task detected; remove it first");
  if (!remove && !legacy.ok && !legacy.missing) throw new Error("Unable to check legacy Sleep task");
  if (!remove) {
   const pi = await host.exec("schtasks", ["/Query", "/TN", "pi-memory-nightly"]);
   if (pi.ok) throw new Error("Pi nightly scheduler detected; disable it first");
   if (!pi.missing) throw new Error("Unable to check Pi scheduled task");
  }
  const query = await host.exec("schtasks", ["/Query", "/TN", task, "/XML"]);
  if (!query.ok && !query.missing) throw new Error("Unable to check Claude scheduled task");
  // Refuse to delete or replace a task unless its action references our exact config.
  if (query.ok && (!query.stdout.includes(xml(config)) || !query.stdout.includes("scheduler"))) throw new Error("Unrecognized Claude scheduled task; left unchanged");
  changed = remove ? query.ok : !query.ok;
  if (changed && !dry) {
   if (remove) await exec("schtasks", ["/Delete", "/TN", task, "/F"]);
   else { if (existingConfig === null) host.writeFile(config, text); await exec("schtasks", ["/Create", "/TN", task, "/SC", "DAILY", "/ST", "03:41", "/TR", command.map(windowsQuote).join(" ")]); }
  }
 } else throw new Error(`Unsupported scheduler platform: ${host.platform}`);
 if (remove && existingConfig !== null) { if (!dry) host.removeFile(config); changed = true; }
 if (!remove && existingConfig === null && !changed) { if (!dry) host.writeFile(config, text); changed = true; }
 report.push(changed ? `${dry ? "would " : ""}${remove ? "remove" : "install"} Claude nightly scheduler (03:41)` : `Claude nightly scheduler ${remove ? "absent" : "unchanged"}`);
 return { changed, report };
}
