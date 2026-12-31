function orderedWorkspaces({ workspaces }) {
	return [...workspaces].sort((a, b) => (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0));
}

export function findMissingVersionBumps(inventory, changedFiles, baseVersion) {
	// Check workspace paths conservatively: even unpacked build inputs can affect a release.
	const touched = orderedWorkspaces(inventory).filter(({ dir }) => changedFiles.some((file) =>
		file.startsWith(`${dir}/`) && !/(^|\/)(tests?|node_modules)\/|\.test\.|(^|\/)\.gitignore$/.test(file),
	));
	if (touched.length) touched.push(inventory.collection);
	return touched.filter((target) => baseVersion(target) === target.version);
}

// Finish all registry checks first. Yield each pending target before attempting its publish.
// Omit the publish adapter to report the plan only.
export async function* runRelease(inventory, { isPublished, publish }) {
	const pending = [];
	// The collection goes last because it ships copies of the workspaces.
	for (const target of [...orderedWorkspaces(inventory), inventory.collection]) {
		if (!(await isPublished(target))) pending.push(target);
	}
	for (const target of pending) {
		yield { kind: "pending", target };
		if (!publish) continue;
		try {
			await publish(target);
		} catch (error) {
			yield { kind: "failed", target, error };
		}
	}
}
