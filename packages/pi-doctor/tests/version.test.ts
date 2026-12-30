import { describe, expect, it } from "vitest";
import { checkNodeVersion, checkPiVersion, compareVersions, satisfiesEngineRange } from "../src/checks/version.ts";

describe("compareVersions", () => {
	it("orders dotted versions numerically", () => {
		expect(compareVersions("1.12.0", "1.9.9")).toBe(1);
		expect(compareVersions("v22.19.0", "22.19.0")).toBe(0);
		expect(compareVersions("1.2", "1.2.1")).toBe(-1);
		expect(compareVersions("2.0.0-beta.1", "2.0.0")).toBe(0);
	});
});

describe("checkPiVersion", () => {
	it("warns with an update hint when npm has a newer version", () => {
		const [finding] = checkPiVersion("1.11.0", { kind: "found", version: "1.12.0" }, "@earendil-works/pi-coding-agent");
		expect(finding?.status).toBe("warn");
		expect(finding?.message).toContain("1.12.0 is available");
		expect(finding?.fix).toContain("pi update");
	});

	it("is ok when current, offline, or the lookup fails", () => {
		expect(checkPiVersion("1.12.0", { kind: "found", version: "1.12.0" }, "pi")[0]?.status).toBe("ok");
		expect(checkPiVersion("1.12.0", { kind: "offline" }, "pi")[0]?.message).toContain("PI_OFFLINE");
		expect(checkPiVersion("1.12.0", { kind: "failed", reason: "timeout" }, "pi")[0]).toMatchObject({ status: "ok", message: expect.stringContaining("timeout") });
	});
});

describe("node engine check", () => {
	it("evaluates >= ranges and alternatives", () => {
		expect(satisfiesEngineRange("22.19.0", ">=22.19.0")).toBe(true);
		expect(satisfiesEngineRange("20.1.0", ">=22.19.0")).toBe(false);
		expect(satisfiesEngineRange("20.1.0", ">=24 || >=20.0.0")).toBe(true);
		expect(satisfiesEngineRange("20.1.0", "^20")).toBeUndefined();
	});

	it("reports an error for an unsupported Node", () => {
		const [finding] = checkNodeVersion({ nodeVersion: "20.11.0", enginesNode: ">=22.19.0" });
		expect(finding?.status).toBe("error");
		expect(finding?.fix).toContain(">=22.19.0");
	});

	it("accepts Bun and unknown ranges", () => {
		expect(checkNodeVersion({ nodeVersion: "22.0.0", bunVersion: "1.2.0", enginesNode: ">=22.19.0" })[0]?.status).toBe("ok");
		expect(checkNodeVersion({ nodeVersion: "22.0.0", enginesNode: "^22" })[0]?.status).toBe("ok");
	});
});
