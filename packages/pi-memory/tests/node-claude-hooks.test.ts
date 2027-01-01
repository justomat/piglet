import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { mergeClaude, installClaude } from "../src/sleep/claude-install.js";

const dirs: string[] = [];
async function fixture() { const dir = await mkdtemp(path.join(tmpdir(), "claude-hooks-")); dirs.push(dir); return dir; }
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
describe("Claude standalone hooks", () => {
 it("merges idempotently and removes only owned commands even in shared entries", () => {
  const commands = { UserPromptSubmit: "our command" };
  const doc: any = { other: true, hooks: { UserPromptSubmit: [{ matcher: "*", hooks: [{ type: "command", command: "other" }] }], Stop: "unknown" } };
  expect(mergeClaude(doc, false, commands).changed).toBe(true);
  expect(mergeClaude(doc, false, commands).changed).toBe(false);
  doc.hooks.UserPromptSubmit[0].hooks.push(doc.hooks.UserPromptSubmit.pop().hooks[0]);
  expect(mergeClaude(doc, true, commands).changed).toBe(true);
  expect(doc).toEqual({ other: true, hooks: { UserPromptSubmit: [{ matcher: "*", hooks: [{ type: "command", command: "other" }] }], Stop: "unknown" } });
 });
 it("refuses to install alongside existing legacy Sleep hooks", async () => {
  const dir = await fixture(), settings = path.join(dir, "settings.json");
  const original = JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "/old/sleep/hooks/sleep-capture.sh" }] }] } });
  await writeFile(settings, original);
  await expect(installClaude(settings, false, false)).rejects.toThrow(/legacy Sleep hooks/i);
  expect(await readFile(settings, "utf8")).toBe(original);
 });
 it("leaves malformed buckets and hooks untouched", () => {
  const doc = { hooks: { Stop: { hooks: [] } } };
  expect(mergeClaude(doc, false, { Stop: "ours" })).toEqual({ changed: false, report: ["Stop: unrecognized shape, left alone"] });
  expect(() => mergeClaude({ hooks: [] }, false)).toThrow();
 });
 it("backs up settings, supports dry run and uninstall, and skips missing settings", async () => {
  const dir = await fixture(), settings = path.join(dir, "settings.json"), original = '{"theme":"dark"}\n';
  await writeFile(settings, original);
  expect((await installClaude(settings, false, true)).changed).toBe(true);
  expect(await readFile(settings, "utf8")).toBe(original);
  expect((await installClaude(settings, false, false)).changed).toBe(true);
  expect(await readFile(path.join(dir, "skills", "sleep", "SKILL.md"), "utf8")).toContain("SLEEP_HOST_TRANSPORT=claude");
  expect((await installClaude(settings, false, false)).changed).toBe(false);
  expect((await readdir(dir)).filter(n => n.includes(".bak-"))).toHaveLength(1);
  expect((await installClaude(settings, true, false)).changed).toBe(true);
  await expect(readFile(path.join(dir, "skills", "sleep", "SKILL.md"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(JSON.parse(await readFile(settings, "utf8"))).toEqual({ theme: "dark", hooks: {} });
  expect((await installClaude(path.join(dir, "missing"), false, false)).changed).toBe(false);
 });
 it("preserves a user-managed Sleep skill on install and uninstall", async () => {
  const dir = await fixture(), settings = path.join(dir, "settings.json"), skill = path.join(dir, "skills", "sleep", "SKILL.md");
  await mkdir(path.dirname(skill), { recursive: true });
  await writeFile(settings, "{}\n");
  await writeFile(skill, "my own skill\n");
  expect((await installClaude(settings, false, false)).report.join(" ")).toContain("left unchanged");
  await installClaude(settings, true, false);
  expect(await readFile(skill, "utf8")).toBe("my own skill\n");
 });
 it("captures prompts and tool failures silently with proper provenance", async () => {
  const dir = await fixture(), home = path.join(dir, "state"); await mkdir(home);
  const hook = path.resolve("dist/claude-hooks.mjs");
  const run = (mode: string, payload: unknown, extra = {}) => spawnSync(process.execPath, [hook, mode], { input: JSON.stringify(payload), encoding: "utf8", env: { ...process.env, SLEEP_HOME: home, SLEEP_DISABLE: "0", SLEEP_LLM_INVOKED: "0", ...extra } });
  const prompt = run("capture", { user_prompt: [{ text: "Please use clear names" }], session_id: "one", cwd: dir });
  expect([prompt.status, prompt.stdout]).toEqual([0, ""]);
  run("capture-tool", { toolName: "Read", toolInput: { filePath: "foo.ts" }, toolResponse: { isError: true }, session_id: "one", cwd: dir });
  run("capture", { prompt: "ignored", session_id: "one" }, { SLEEP_DISABLE: "1" });
  run("capture", { prompt: "nested model call", session_id: "one" }, { SLEEP_LLM_INVOKED: "1" });
  const rows = (await readFile(path.join(home, "buffer/one.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({ text: "Please use clear names", source: "user", kind: "preference" });
  expect(rows[1]).toMatchObject({ text: "session touched foo.ts via Read (failed)", source: "agent", kind: "fact" });
  expect((await readFile(path.join(home, "logs/hook-fires.log"), "utf8")).trim().split("\n")).toHaveLength(2);
 });
});
