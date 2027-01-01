// Publish every package whose version is not on npm yet, then the collection.
//   node scripts/release.mjs --plan          print what would be published
//   node scripts/release.mjs --verify BASE   fail when a changed package has the same version
//   node scripts/release.mjs                 publish (CI, through npm trusted publishing)
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMissingVersionBumps, runRelease } from "./release-workflow.mjs";
import { collectBuildInputs, projectSharedSourceChanges } from "./shared-release-inputs.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const registry = "https://registry.npmjs.org";
const manifestPath = (dir) => path.join(root, dir, "package.json");
const readManifest = (dir) => JSON.parse(readFileSync(manifestPath(dir), "utf8"));

const workspaces = [];
for (const entry of readdirSync(path.join(root, "packages"))) {
	const dir = `packages/${entry}`;
	if (!existsSync(manifestPath(dir))) continue;
	const { name, version, private: isPrivate } = readManifest(dir);
	if (!isPrivate) workspaces.push({ dir, name, version });
}
const { name, version } = readManifest(".");
const inventory = { workspaces, collection: { dir: ".", name, version } };

async function isPublished({ name, version }) {
	const res = await fetch(`${registry}/${name.replace("/", "%2f")}`, { headers: { "cache-control": "no-cache" } });
	if (res.status === 404) return false;
	if (!res.ok) throw new Error(`${name}: npm returned ${res.status}`);
	return version in (await res.json()).versions;
}

const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });

const [mode, base] = process.argv.slice(2);
if (mode === "--verify") {
	const changed = git("diff", "--no-renames", "--name-only", "-z", base, "HEAD").split("\0").filter(Boolean);
	const affected = [...changed, ...projectSharedSourceChanges(changed, collectBuildInputs())];
	const problems = findMissingVersionBumps(inventory, affected, ({ dir }) => {
		try {
			return JSON.parse(git("show", `${base}:${path.posix.join(dir, "package.json")}`)).version;
		} catch {
			return undefined; // Treat an unreadable base manifest as a new package.
		}
	});
	if (problems.length) {
		const messages = problems.map(({ name, version }) => `${name} changed but is still ${version}`);
		console.error(`${messages.join("\n")}\nRun: npm run bump -- <package> [patch|minor|major]`);
		process.exit(1);
	}
	console.log("versions ok");
} else {
	const plan = mode === "--plan";
	const publish = plan ? undefined : ({ dir }) =>
		execFileSync("npm", ["publish"], { cwd: path.join(root, dir), stdio: "inherit" });
	const failed = [];
	let hasPending = false;
	for await (const { kind, target, error } of runRelease(inventory, { isPublished, publish })) {
		const specifier = `${target.name}@${target.version}`;
		if (kind === "pending") {
			hasPending = true;
			console.log(`${plan ? "would publish" : "publishing"} ${specifier}`);
		} else {
			console.error(`${specifier}: ${error.message}`);
			failed.push(specifier);
		}
	}
	if (!hasPending) console.log("Nothing to publish.");
	if (failed.length) {
		console.error(`Failed to publish: ${failed.join(", ")}`);
		process.exitCode = 1;
	}
}
