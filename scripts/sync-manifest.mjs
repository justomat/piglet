// Derive the root (collection) manifest from packages/*: Pi resources, published files
// and host peer dependencies. `--check` fails instead of writing when it is out of date.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const file = path.join(root, "package.json");
const before = readFileSync(file, "utf8");
const pkg = JSON.parse(before);
const pi = {};
const files = ["README.md", "LICENSE"];
const peers = {};
for (const name of readdirSync(path.join(root, "packages")).sort()) {
	const manifest = path.join(root, "packages", name, "package.json");
	if (!existsSync(manifest)) continue;
	const child = JSON.parse(readFileSync(manifest, "utf8"));
	if (child.private || !child.pi) continue;
	if (Object.keys(child.dependencies ?? {}).length) {
		throw new Error(`${name} has runtime dependencies; bundle them or add support for them here`);
	}
	const at = (p) => path.posix.join("packages", name, p);
	for (const [kind, entries] of Object.entries(child.pi)) {
		if (Array.isArray(entries)) (pi[kind] ??= []).push(...entries.map((p) => `./${at(p)}`));
	}
	files.push(at("package.json"), ...child.files.map(at));
	Object.assign(peers, child.peerDependencies);
}
Object.assign(pkg, { files, pi, peerDependencies: Object.fromEntries(Object.entries(peers).sort()) });
const after = `${JSON.stringify(pkg, null, 2)}\n`;
if (after !== before) {
	if (process.argv.includes("--check")) {
		console.error("package.json is out of date. Run: npm run sync");
		process.exit(1);
	}
	writeFileSync(file, after);
}
