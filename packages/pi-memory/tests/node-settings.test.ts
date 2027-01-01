import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { sleepHome as recordsSleepHome } from "../src/sleep/records.js";
import { memoryDisabled, parseSleepEnv, readSleepEnvFile, resolveSleepRoot, runtimePath, sleepDisabled, sleepHome, withSleepEnvFile, withSleepSettings } from "../src/sleep/settings.js";

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
const tempHome = async () => { const dir = await mkdtemp(path.join(tmpdir(), "sleep-settings-")); dirs.push(dir); return dir; };
const homeKey = process.platform === "win32" ? "USERPROFILE" : "HOME";

it("resolves the Sleep store from SLEEP_HOME, then the env's home folder, then the OS", () => {
	expect(sleepHome({ SLEEP_HOME: "/tmp/store", [homeKey]: "/home/u" })).toBe("/tmp/store");
	expect(sleepHome({ [homeKey]: "/home/u" })).toBe(path.join("/home/u", ".sleep"));
	expect(sleepHome({})).toBe(path.join(homedir(), ".sleep"));
	expect(recordsSleepHome).toBe(sleepHome);
});

it("reports disabled Sleep for SLEEP_DISABLE=1 and for nested model calls", () => {
	expect(sleepDisabled({})).toBe(false);
	expect(sleepDisabled({ SLEEP_DISABLE: "0", SLEEP_LLM_INVOKED: "0" })).toBe(false);
	expect(sleepDisabled({ SLEEP_DISABLE: "1" })).toBe(true);
	expect(sleepDisabled({ SLEEP_LLM_INVOKED: "1" })).toBe(true);
	expect(memoryDisabled({ SLEEP_DISABLE: "1" })).toBe(false);
	expect(memoryDisabled({ SLEEP_LLM_INVOKED: "1" })).toBe(true);
});

it("resolves SLEEP_REPO at call time and finds the package's runtime and assets", () => {
	expect(resolveSleepRoot({ SLEEP_REPO: "/tmp/repo" })).toBe("/tmp/repo");
	const root = resolveSleepRoot({});
	expect(path.basename(root)).toBe("sleep");
	expect(runtimePath("sleepctl")).toBe(path.join(path.dirname(root), "dist", "sleepctl.mjs"));
});

it("parses env lines and lists malformed ones without guessing", () => {
	const text = "# comment\n\nexport SLEEP_MODEL = 'quoted model'\nANTHROPIC_AUTH_TOKEN=\"token\"\r\nnot a setting\nSLEEP_MODEL=second\n1BAD=x\nEMPTY=\n";
	const { values, invalidLines } = parseSleepEnv(text);
	expect(Object.fromEntries(values)).toEqual({ SLEEP_MODEL: "quoted model", ANTHROPIC_AUTH_TOKEN: "token", EMPTY: "" });
	expect(invalidLines).toEqual([5, 7]);
});

it("treats a missing env file as empty", async () => {
	const home = await tempHome();
	expect(await readSleepEnvFile({ SLEEP_HOME: home })).toEqual({ file: path.join(home, "env"), values: new Map(), invalidLines: [] });
	expect(await withSleepEnvFile({ SLEEP_HOME: home })).toEqual({ SLEEP_HOME: home });
	expect(await withSleepSettings({ SLEEP_HOME: home })).toEqual({ SLEEP_HOME: home });
});

it("fills only unset sleepctl settings and ignores malformed lines", async () => {
	const home = await tempHome();
	await writeFile(path.join(home, "env"), "SLEEP_MODEL=file-model\nSLEEP_LLM_TRANSPORT=claude\nSLEEP_MEMORY_DIR=~/mem\nANTHROPIC_AUTH_TOKEN=secret\nbroken line\n");
	expect(await withSleepSettings({ SLEEP_HOME: home, SLEEP_MODEL: "env-model" })).toEqual({
		SLEEP_HOME: home, SLEEP_MODEL: "env-model", SLEEP_LLM_TRANSPORT: "claude", SLEEP_MEMORY_DIR: "~/mem",
	});
});

it("ignores an unreadable env file for sleepctl settings but fails the model environment", async () => {
	const home = await tempHome();
	await mkdir(path.join(home, "env"));
	expect(await withSleepSettings({ SLEEP_HOME: home })).toEqual({ SLEEP_HOME: home });
	await expect(withSleepEnvFile({ SLEEP_HOME: home })).rejects.toThrow();
});

it("fills every unset key for the model environment and rejects malformed lines", async () => {
	const home = await tempHome();
	const file = path.join(home, "env");
	await writeFile(file, "ANTHROPIC_AUTH_TOKEN=secret\nSLEEP_MODEL=file-model\n");
	expect(await withSleepEnvFile({ SLEEP_HOME: home, SLEEP_MODEL: "env-model" })).toEqual({ SLEEP_HOME: home, SLEEP_MODEL: "env-model", ANTHROPIC_AUTH_TOKEN: "secret" });
	await writeFile(file, "ANTHROPIC_AUTH_TOKEN=secret\nbroken line\n");
	await expect(withSleepEnvFile({ SLEEP_HOME: home })).rejects.toThrow(`Invalid environment setting on line 2 of ${file}`);
});
