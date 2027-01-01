// Recorded outputs of the retired Python sleepkit runtime. See fixtures/sleepkit/README.md.
import { readFileSync } from "node:fs";
import path from "node:path";

const HOME_PATH = /<HOME>((?:\/[\w.-]+)*)/g;

function restoreHome(value: unknown, home: string): unknown {
	if (typeof value === "string") return value.replace(HOME_PATH, (_match, rest: string) => path.join(home, ...rest.split("/").filter(Boolean)));
	if (Array.isArray(value)) return value.map(item => restoreHome(item, home));
	if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, restoreHome(item, home)]));
	return value;
}

/** Load `fixtures/sleepkit/<name>.json`, turning each `<HOME>/a/b` path back into a native path under `home`. */
export function readSleepkitFixture<T = any>(name: string, home: string): T {
	const file = path.resolve(__dirname, "fixtures/sleepkit", name + ".json");
	return restoreHome(JSON.parse(readFileSync(file, "utf8")), home) as T;
}
