import assert from "node:assert/strict";
import test from "node:test";
import { findMissingVersionBumps, runRelease } from "./release-workflow.mjs";

const doctor = { dir: "packages/pi-doctor", name: "@geraldi/pi-doctor", version: "0.2.0" };
const memory = { dir: "packages/pi-memory", name: "@geraldi/pi-memory", version: "0.5.0" };
const collection = { dir: ".", name: "@geraldi/piglet", version: "0.5.0" };
const inventory = { workspaces: [memory, doctor], collection };

test("verification requires both the changed workspace and the collection to bump", () => {
	const changed = ["packages/pi-doctor/tsconfig.json"];
	assert.deepEqual(findMissingVersionBumps(inventory, changed, (target) => target.version), [doctor, collection]);
	assert.deepEqual(findMissingVersionBumps(inventory, changed, () => "0.1.0"), []);
});

test("a new workspace does not need a previous version, but the collection still needs a bump", () => {
	const changed = ["packages/pi-doctor/package.json"];
	const baseVersion = (target) => target === collection ? collection.version : undefined;
	assert.deepEqual(findMissingVersionBumps(inventory, changed, baseVersion), [collection]);
});

test("test-only and collection-only changes do not require a bump", () => {
	const changed = [
		"packages/pi-doctor/tests/index.ts",
		"packages/pi-doctor/src/index.test.ts",
		"packages/pi-memory/.gitignore",
		"package-lock.json",
	];
	assert.deepEqual(findMissingVersionBumps(inventory, changed, (target) => target.version), []);
});

test("a plan reports only unpublished versions, with the collection last", async () => {
	const lookups = [];
	const plan = runRelease(inventory, {
		async isPublished(target) {
			lookups.push(target);
			return target === doctor;
		},
	});

	assert.deepEqual(await Array.fromAsync(plan), [
		{ kind: "pending", target: memory },
		{ kind: "pending", target: collection },
	]);
	assert.deepEqual(lookups, [doctor, memory, collection]);
});

test("a publish failure does not block later workspaces or the collection", async () => {
	const attempts = [];
	const failure = new Error("publish denied");
	const release = runRelease(inventory, {
		isPublished: async () => false,
		async publish(target) {
			attempts.push(target);
			if (target === doctor) throw failure;
		},
	});

	assert.deepEqual(await Array.fromAsync(release), [
		{ kind: "pending", target: doctor },
		{ kind: "failed", target: doctor, error: failure },
		{ kind: "pending", target: memory },
		{ kind: "pending", target: collection },
	]);
	assert.deepEqual(attempts, [doctor, memory, collection]);
});

test("a registry error aborts before any publish attempt", async () => {
	const attempts = [];
	const failure = new Error("registry unavailable");
	const release = runRelease(inventory, {
		async isPublished(target) {
			if (target === collection) throw failure;
			return false;
		},
		publish: (target) => attempts.push(target),
	});

	await assert.rejects(Array.fromAsync(release), failure);
	assert.deepEqual(attempts, []);
});
