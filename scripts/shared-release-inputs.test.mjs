import assert from "node:assert/strict";
import test from "node:test";
import { findMissingVersionBumps } from "./release-workflow.mjs";
import { collectBuildInputs, projectSharedSourceChanges as project } from "./shared-release-inputs.mjs";

const builds = collectBuildInputs();
const projectSharedSourceChanges = (files) => project(files, builds);

const context = { dir: "packages/pi-context", name: "@geraldi/pi-context", version: "0.1.0" };
const doctor = { dir: "packages/pi-doctor", name: "@geraldi/pi-doctor", version: "0.2.0" };
const btw = { dir: "packages/pi-btw", name: "@geraldi/pi-btw", version: "0.1.0" };
const memory = { dir: "packages/pi-memory", name: "@geraldi/pi-memory", version: "0.5.0" };
const collection = { dir: ".", name: "@geraldi/piglet", version: "0.5.0" };
const inventory = { workspaces: [context, doctor, btw, memory], collection };

// The existing bump check only bumps a workspace when a changed file lives under it,
// so feed it the original paths plus the projected shared-source entries.
const bumpsFor = (changed) =>
	findMissingVersionBumps(inventory, [...changed, ...projectSharedSourceChanges(changed)], (target) => target.version);

test("an exact shared source projects to each consumer workspace", () => {
	assert.deepEqual(projectSharedSourceChanges(["packages/pi-shared/src/report-view.ts"]), [
		"packages/pi-context/package.json",
		"packages/pi-doctor/package.json",
	]);
});

test("the clipboard source projects to each consumer workspace", () => {
	assert.deepEqual(projectSharedSourceChanges(["packages/pi-shared/src/clipboard.ts"]), [
		"packages/pi-btw/package.json",
		"packages/pi-memory/package.json",
	]);
});

test("unrelated files do not project to any workspace", () => {
	const changed = ["packages/pi-doctor/src/report.ts", "packages/pi-context/src/context-report.ts", "packages/pi-shared/src/other.ts", "README.md"];
	assert.deepEqual(projectSharedSourceChanges(changed), []);
});

test("test-only and node_modules paths do not affect consumers", () => {
	assert.deepEqual(projectSharedSourceChanges(["packages/pi-shared/src/clipboard.test.ts", "packages/pi-shared/tests/clipboard.ts", "packages/pi-shared/node_modules/clipboard.ts"]), []);
	assert.deepEqual(bumpsFor(["packages/pi-shared/src/report-view.test.ts"]), []);
});

test("new inputs and repeated entrypoints need no consumer list", () => {
	const record = { manifest: "packages/new/package.json", inputs: ["packages/pi-shared/src/new.ts"] };
	assert.deepEqual(project(["packages/pi-shared/src/new.ts"], [record, record]), [record.manifest]);
});

test("the shared build tool projects to pi-memory", () => {
	assert.ok(projectSharedSourceChanges(["scripts/build-package.mjs"]).includes("packages/pi-memory/package.json"));
});

test("the shared build tool affects each package that uses it", () => {
	assert.deepEqual(bumpsFor(["scripts/build-package.mjs"]), [btw, context, doctor, memory, collection]);
});

test("a change to both a shared source and the build tool does not duplicate consumers", () => {
	assert.deepEqual(bumpsFor(["packages/pi-shared/src/report-view.ts", "scripts/build-package.mjs"]), [btw, context, doctor, memory, collection]);
});

test("a shared report-view change forces its consumers and the collection to bump", () => {
	assert.deepEqual(bumpsFor(["packages/pi-shared/src/report-view.ts", "README.md"]), [context, doctor, collection]);
});

test("a shared clipboard change forces its two consumers and the collection to bump", () => {
	assert.deepEqual(bumpsFor(["packages/pi-shared/src/clipboard.ts"]), [btw, memory, collection]);
});

test("mixing a shared change with an unrelated one keeps existing workspace impact", () => {
	assert.deepEqual(bumpsFor(["packages/pi-shared/src/clipboard.ts", "packages/pi-doctor/src/report.ts"]), [btw, doctor, memory, collection]);
});
