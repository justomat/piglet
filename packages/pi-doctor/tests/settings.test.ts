import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkSettingsFile, editDistance, readSchemaKeys, type SettingsSchemaKeys } from "../src/checks/settings.ts";

const schema: SettingsSchemaKeys = {
	known: new Set(["defaultModel", "defaultProvider", "packages", "skills", "queueMode", "httpProxy", "enabledModels"]),
	deprecated: new Map([["queueMode", "Legacy setting migrated to steeringMode."]]),
};

const user = (text: string | undefined) => ({ scope: "user" as const, path: "/agent/settings.json", text });

describe("checkSettingsFile", () => {
	it("is ok when the file is missing", () => {
		expect(checkSettingsFile(user(undefined), schema)).toEqual([{ status: "ok", message: "/agent/settings.json not present" }]);
	});

	it("reports invalid JSON as an error", () => {
		const [finding] = checkSettingsFile(user('{ "defaultModel": "x", }'), schema);
		expect(finding?.status).toBe("error");
		expect(finding?.message).toContain("not valid JSON");
	});

	it("rejects a non-object top level", () => {
		expect(checkSettingsFile(user("[]"), schema)[0]?.message).toContain("not a JSON object");
	});

	it("flags deprecated keys and likely typos, and lists extension keys as ok", () => {
		const findings = checkSettingsFile(user(JSON.stringify({ queueMode: "all", defaultModle: "x", subagents: {}, packages: [] })), schema);
		expect(findings).toContainEqual(expect.objectContaining({ status: "warn", message: expect.stringContaining('"queueMode" is deprecated') }));
		expect(findings).toContainEqual(expect.objectContaining({ status: "warn", message: expect.stringContaining('did you mean "defaultModel"') }));
		expect(findings).toContainEqual({ status: "ok", message: expect.stringContaining("subagents") });
	});

	it("warns about user-only keys in project settings", () => {
		const findings = checkSettingsFile({ scope: "project", path: "/p/.pi/settings.json", text: '{"httpProxy":"http://x"}' }, schema);
		expect(findings).toContainEqual(expect.objectContaining({ status: "warn", message: expect.stringContaining('"httpProxy" is ignored in project settings') }));
	});

	it("skips key checks when the schema is unavailable", () => {
		expect(checkSettingsFile(user('{"whatever":1}'), undefined)).toEqual([{ status: "ok", message: "/agent/settings.json is valid (1 keys)" }]);
	});
});

/** The workspace hoists the Pi dev dependency; walk up to the nearest node_modules copy. */
function findInstalledSettingsSchema(): string {
	let dir = path.dirname(fileURLToPath(import.meta.url));
	while (true) {
		const candidate = path.join(dir, "node_modules", "@earendil-works", "pi-coding-agent", "schemas", "settings.schema.json");
		if (existsSync(candidate)) return candidate;
		const parent = path.dirname(dir);
		if (parent === dir) throw new Error("settings.schema.json not found");
		dir = parent;
	}
}

describe("readSchemaKeys", () => {
	it("reads known and deprecated keys from Pi's shipped settings schema", () => {
		const keys = readSchemaKeys(JSON.parse(readFileSync(findInstalledSettingsSchema(), "utf8")));
		expect(keys?.known.has("defaultModel")).toBe(true);
		expect(keys?.deprecated.has("queueMode")).toBe(true);
		expect(keys?.deprecated.has("defaultModel")).toBe(false);
	});

	it("returns undefined for a malformed schema", () => {
		expect(readSchemaKeys(null)).toBeUndefined();
		expect(readSchemaKeys({})).toBeUndefined();
	});
});

describe("editDistance", () => {
	it("counts edits", () => {
		expect(editDistance("kitten", "sitting")).toBe(3);
		expect(editDistance("same", "same")).toBe(0);
	});
});
