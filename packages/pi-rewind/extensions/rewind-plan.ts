/** Git file mode of a submodule / nested repository entry. Its contents are never snapshotted. */
export const GITLINK_MODE = "160000";

/** One path that differs between two snapshot trees (`git diff-tree --raw`). */
export interface TreeChange {
	path: string;
	/** A = only in the second tree, D = only in the first, M = content, T = type (file/symlink). */
	status: "A" | "D" | "M" | "T";
	oldMode: string;
	newMode: string;
}

/** Parse `git diff-tree -r -z --raw --no-renames` output. */
export function parseRawTreeDiff(fields: readonly string[]): TreeChange[] {
	const changes: TreeChange[] = [];
	for (let i = 0; i + 1 < fields.length; i += 2) {
		const meta = fields[i] ?? "";
		const path = fields[i + 1] ?? "";
		const match = /^:(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ ([ADMT])$/.exec(meta);
		if (!match) throw new Error(`Unexpected git diff-tree line: ${meta}`);
		changes.push({
			path,
			status: match[3] as TreeChange["status"],
			oldMode: match[1] ?? "",
			newMode: match[2] ?? "",
		});
	}
	return changes;
}

export function isGitlinkChange(change: TreeChange): boolean {
	return change.oldMode === GITLINK_MODE || change.newMode === GITLINK_MODE;
}

/** What a restore does to one file in the worktree. */
export type RestoreAction = "overwrite" | "delete" | "recreate";

export interface PlannedRestoreChange {
	path: string;
	action: RestoreAction;
	/** The file differs from the last snapshot Pi took: the user or another tool changed it. */
	changedOutsidePi: boolean;
}

/**
 * Classify the changes needed to go from the current worktree to the target snapshot.
 * `currentToTarget` is the diff from the current tree to the target tree;
 * `lastSnapshotToCurrent` is the diff from Pi's last snapshot to the current tree.
 */
export function planRestore(
	currentToTarget: readonly TreeChange[],
	lastSnapshotToCurrent: readonly TreeChange[],
): PlannedRestoreChange[] {
	const changedOutside = new Set(lastSnapshotToCurrent.filter((c) => !isGitlinkChange(c)).map((c) => c.path));
	return currentToTarget
		.filter((change) => !isGitlinkChange(change))
		.map((change) => ({
			path: change.path,
			action: restoreActionFor(change.status),
			changedOutsidePi: changedOutside.has(change.path),
		}))
		.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function restoreActionFor(status: TreeChange["status"]): RestoreAction {
	if (status === "D") return "delete";
	if (status === "A") return "recreate";
	return "overwrite";
}

const ACTION_LABEL: Record<RestoreAction, string> = {
	overwrite: "overwrite",
	delete: "delete   ",
	recreate: "recreate ",
};

/** Dialog text that lists the files a restore will touch. */
export function formatRestorePlan(heading: string, plan: readonly PlannedRestoreChange[], maxLines = 15): string {
	const outside = plan.filter((change) => change.changedOutsidePi).length;
	const lines = [`${heading} ${plan.length} ${plan.length === 1 ? "file changes" : "files change"}:`];
	// Show files changed outside Pi first: those are the edits a restore would lose.
	const ordered = [...plan.filter((c) => c.changedOutsidePi), ...plan.filter((c) => !c.changedOutsidePi)];
	for (const change of ordered.slice(0, maxLines)) {
		const mark = change.changedOutsidePi ? "  ! changed outside Pi" : "";
		lines.push(`  ${ACTION_LABEL[change.action]} ${change.path}${mark}`);
	}
	if (ordered.length > maxLines) lines.push(`  … and ${ordered.length - maxLines} more`);
	if (outside > 0) {
		lines.push(
			`${outside} ${outside === 1 ? "file was" : "files were"} changed outside Pi since its last snapshot. An undo snapshot is taken first (/rewind undo).`,
		);
	} else {
		lines.push("An undo snapshot is taken first (/rewind undo).");
	}
	return lines.join("\n");
}
