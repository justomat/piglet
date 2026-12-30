// Publish every package whose version is not on npm yet, then the collection.
//   node scripts/release.mjs --plan          print what would be published
//   node scripts/release.mjs --verify BASE   fail when a changed package has no version increase
//   node scripts/release.mjs                 publish (CI, through npm trusted publishing)
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const registry = "https://registry.npmjs.org";
const read = (dir) => JSON.parse(readFileSync(path.join(root, dir, "package.json"), "utf8"));
const dirs = readdirSync(path.join(root, "packages"))
	.sort()
	.map((name) => `packages/${name}`)
	.filter((dir) => existsSync(path.join(root, dir, "package.json")) && !read(dir).private);
// The collection is last: it contains a copy of every package.
const targets = [...dirs, "."];

async function published({ name, version }) {
	const res = await fetch(`${registry}/${name.replace("/", "%2f")}`, { headers: { "cache-control": "no-cache" } });
	if (res.status === 404) return false;
	if (!res.ok) throw new Error(`${name}: npm returned ${res.status}`);
	return version in (await res.json()).versions;
}

const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });

function verify(base) {
	const changed = git("diff", "--name-only", base, "HEAD").split("\n").filter(Boolean);
	const problems = [];
	const needsBump = (dir) => {
		const { name, version } = read(dir);
		let before;
		try {
			before = JSON.parse(git("show", `${base}:${path.posix.join(dir, "package.json")}`)).version;
		} catch {
			return; // new package
		}
		if (before === version) problems.push(`${name} changed but is still ${version}`);
	};
	// Tests and lockfiles do not reach users, so they need no release.
	const shipped = (file) => !/(^|\/)(tests?|node_modules)\/|\.test\.|(^|\/)\.gitignore$/.test(file);
	const touched = dirs.filter((dir) => changed.some((file) => file.startsWith(`${dir}/`) && shipped(file)));
	touched.forEach(needsBump);
	if (touched.length) needsBump(".");
	if (problems.length) {
		console.error(`${problems.join("\n")}\nRun: npm run bump -- <package> [patch|minor|major]`);
		process.exit(1);
	}
	console.log("versions ok");
}

const args = process.argv.slice(2);
if (args[0] === "--verify") {
	verify(args[1]);
} else {
	const pending = [];
	for (const dir of targets) if (!(await published(read(dir)))) pending.push(dir);
	if (!pending.length) console.log("Nothing to publish.");
	// One package that cannot publish must not block the others or the collection.
	const failed = [];
	for (const dir of pending) {
		const { name, version } = read(dir);
		console.log(`${args[0] === "--plan" ? "would publish" : "publishing"} ${name}@${version}`);
		if (args[0] === "--plan") continue;
		try {
			execFileSync("npm", ["publish"], { cwd: path.join(root, dir), stdio: "inherit" });
		} catch (error) {
			console.error(`${name}@${version}: ${error.message}`);
			failed.push(`${name}@${version}`);
		}
	}
	if (failed.length) {
		console.error(`Failed to publish: ${failed.join(", ")}`);
		process.exitCode = 1;
	}
}
