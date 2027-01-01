import { spawn } from "node:child_process";
import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { closeSync, openSync } from "node:fs";
import path from "node:path";
import { capture } from "./capture.js";
import { sleepHome } from "./records.js";
import { runtimePath, sleepRoot } from "./paths.js";
import { isPipelinePayload } from "./safety.js";

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const string = (v: unknown) => v == null ? "" : String(v);

async function fire(event: string, raw: string) {
 try {
  const dir = path.join(sleepHome(), "logs");
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, "hook-fires.log");
  if ((await stat(file).catch(() => null))?.size! > 256 * 1024) await rename(file, file + ".1");
  await appendFile(file, `${new Date().toISOString()}\t${event}\tbytes=${Array.from(raw).length}\n`, { mode: 0o600 });
 } catch { /* Hook accounting is best effort. */ }
}

function launchSleep(sync: boolean) {
 const args = [runtimePath("sleepctl"), "sleep", "--min-records", process.env.SLEEP_MIN_RECORDS || "3", "--min-interval", process.env.SLEEP_MIN_INTERVAL || "6"];
 const log = path.join(sleepHome(), "logs", "hook.log");
 return mkdir(path.dirname(log), { recursive: true }).then(() => {
  const fd = openSync(log, "a", 0o600);
  try {
   const child = spawn(process.execPath, args, { cwd: sleepRoot, detached: !sync, windowsHide: true, env: { ...process.env, SLEEP_HOST_TRANSPORT: "claude" }, stdio: ["ignore", fd, fd] });
   child.on("error", () => {});
   if (!sync) { child.unref(); return; }
   return new Promise<void>(resolve => { child.on("close", () => resolve()); child.on("error", () => resolve()); });
  } finally { closeSync(fd); }
 });
}

export async function claudeHook(mode: string, raw: string) {
 if (process.env.SLEEP_DISABLE === "1" || process.env.SLEEP_LLM_INVOKED === "1") return;
 if (mode === "consolidate") { await launchSleep(process.env.SLEEP_SYNC === "1"); return; }
 if (mode !== "capture" && mode !== "capture-tool") return;
 if (mode === "capture-tool" && (!raw.trim() || !await stat(sleepHome()).then(s => s.isDirectory()).catch(() => false))) return;
 await fire(mode === "capture" ? "userprompt" : "posttool", raw);
 let payload: unknown;
 try { payload = JSON.parse(raw); } catch { return; }
 if (!object(payload)) return;
 const session = string(payload.session_id || ""), cwd = string(payload.cwd || "");
 if (mode === "capture") {
  let text = "";
  for (const key of ["prompt", "user_prompt", "message", "userMessage"]) {
   const value = payload[key];
   const candidate = typeof value === "string" ? value : Array.isArray(value) ? value.filter(object).map(b => string(b.text ?? "")).filter(Boolean).join(" ") : "";
   if (candidate.trim()) { text = candidate.trim(); break; }
  }
  if (!text || Array.from(text).length > 8000 || isPipelinePayload(text)) return;
  await capture({ text, kind: "preference", source: payload.pi_source == null || payload.pi_source === "interactive" ? "user" : "inferred", session, cwd, tags: ["hook:userprompt"] });
 } else {
  const tool = string(payload.tool_name || payload.toolName || "tool");
  const input = payload.tool_input || payload.toolInput;
  let file = "";
  if (object(input)) for (const key of ["file_path", "path", "notebook_path", "filePath"]) if (typeof input[key] === "string" && input[key].trim()) { file = input[key].trim(); break; }
  const response = payload.tool_response || payload.toolResponse;
  const failed = (object(response) && (response.is_error || response.isError || response.interrupted || response.success === false)) || payload.is_error || payload.isError;
  const outcome = failed ? "failed" : "ok";
  try { await capture({ text: file ? `session touched ${file} via ${tool} (${outcome})` : `session ran ${tool} (${outcome})`, kind: "fact", source: "agent", session, cwd, evidence: file ? [file, `${tool} ${outcome}`] : [`${tool} ${outcome}`], tags: ["hook:posttool"] }); } catch { /* Still trigger after a failed capture, as the shell hook does. */ }
  if (raw.includes('"tool_name":"Write"') || raw.includes('"tool_name":"Edit"') || raw.includes('"tool_name":"MultiEdit"')) await launchSleep(false);
 }
}
