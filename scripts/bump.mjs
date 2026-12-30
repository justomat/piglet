// npm run bump -- pi-btw [patch|minor|major]   (several package names are allowed)
// Raises each package's version, then the collection by the same level, and updates the lockfile.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const LEVELS = ["major", "minor", "patch"];
const args = process.argv.slice(2);
const level = LEVELS.includes(args.at(-1)) ? args.pop() : "patch";
const dirs = args.map((name) => `packages/${name.replace(/^@geraldi\//, "")}`);
const missing = dirs.filter((dir) => !existsSync(path.join(root, dir, "package.json")));
if (!dirs.length || missing.length) {
	console.error(missing.length ? `No such package: ${missing.join(", ")}` : "Usage: npm run bump -- <package...> [patch|minor|major]");
	process.exit(1);
}
const lockFile = path.join(root, "package-lock.json");
const lock = JSON.parse(readFileSync(lockFile, "utf8"));
for (const dir of [...new Set(dirs), ""]) {
	const file = path.join(root, dir, "package.json");
	const pkg = JSON.parse(readFileSync(file, "utf8"));
	const parts = pkg.version.split(".").map(Number);
	const at = LEVELS.indexOf(level);
	pkg.version = parts.map((n, i) => (i < at ? n : i === at ? n + 1 : 0)).join(".");
	writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
	if (lock.packages[dir]) lock.packages[dir].version = pkg.version;
	if (!dir) lock.version = pkg.version;
	console.log(`${pkg.name}@${pkg.version}`);
}
writeFileSync(lockFile, `${JSON.stringify(lock, null, 2)}\n`);
