// npm run bump -- pi-btw [patch|minor|major]   (several package names are allowed)
// Raises each package's version, then the collection by the same level, and updates the lockfile.
// `npm version` does the version math and the lockfile update; this script only checks names first.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const LEVELS = ["major", "minor", "patch"];
const args = process.argv.slice(2);
const level = LEVELS.includes(args.at(-1)) ? args.pop() : "patch";
const dirs = [...new Set(args.map((name) => `packages/${name.replace(/^@geraldi\//, "")}`))];
// `npm version -w <typo> --include-workspace-root` bumps only the root, so reject unknown names before calling npm.
const missing = dirs.filter((dir) => !existsSync(path.join(root, dir, "package.json")));
if (!dirs.length || missing.length) {
	console.error(missing.length ? `No such package: ${missing.join(", ")}` : "Usage: npm run bump -- <package...> [patch|minor|major]");
	process.exit(1);
}
execFileSync("npm", ["version", level, ...dirs.flatMap((dir) => ["-w", dir]), "--include-workspace-root", "--no-git-tag-version"], {
	cwd: root,
	stdio: ["ignore", "ignore", "inherit"],
});
for (const dir of [...dirs, ""]) {
	const pkg = JSON.parse(readFileSync(path.join(root, dir, "package.json"), "utf8"));
	console.log(`${pkg.name}@${pkg.version}`);
}
