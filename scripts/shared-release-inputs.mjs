import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Use a fresh directory per run so removed imports and entrypoints leave no stale records.
export function collectBuildInputs() {
	const dir = mkdtempSync(path.join(tmpdir(), "piglet-inputs-"));
	try {
		execFileSync("npm", ["run", "build"], {
			cwd: path.resolve(import.meta.dirname, ".."),
			env: { ...process.env, PIGLET_BUILD_INPUTS: dir },
			stdio: ["ignore", "ignore", "inherit"],
		});
		const records = readdirSync(dir).map((file) => JSON.parse(readFileSync(path.join(dir, file), "utf8")));
		if (!records.length) throw new Error("No package builds reported their inputs.");
		return records;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

export function projectSharedSourceChanges(changedFiles, builds) {
	const changed = new Set(changedFiles);
	const consumers = builds.filter(({ inputs }) => inputs.some((file) => changed.has(file)));
	return [...new Set(consumers.map(({ manifest }) => manifest))].sort();
}
