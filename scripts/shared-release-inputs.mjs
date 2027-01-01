const consumersBySource = new Map([
	["lib/report-view.ts", ["pi-context", "pi-doctor"]],
	["lib/clipboard.ts", ["pi-btw", "pi-memory"]],
	["scripts/build-package.mjs", ["pi-btw", "pi-context", "pi-doctor", "pi-memory"]],
]);

// The version check groups changed paths by workspace. A manifest path marks
// a consumer as changed even when the shared input lives outside its workspace.
export function projectSharedSourceChanges(changedFiles) {
	const consumers = new Set(changedFiles.flatMap((file) => consumersBySource.get(file) ?? []));
	return [...consumers].map((name) => `packages/${name}/package.json`);
}
