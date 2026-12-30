# @geraldi/pi-rewind

Claude Code `/rewind` for [Pi](https://pi.dev): Pi snapshots your files at every turn, and `/tree`, `/fork` and `/clone` can put the files back to how they were at the entry you pick.

It works in git repositories and in plain folders. Snapshots live in a separate store under Pi's agent folder, so your project's `.git`, index, branches and stashes are never touched.

## Install

```bash
pi install npm:@geraldi/pi-rewind
```

Then reload Pi with `/reload` or restart your session. Needs the `git` binary on `PATH`. Without it, the extension says so once and stays off.

## Usage

Work as usual. Pi takes a snapshot before each prompt runs and after each turn.

**`/tree`**: pick an earlier entry. When the files differ from the snapshot of that entry, Pi lists what would change and asks:

```text
Restore files to this point? 3 files change:
  delete    notes.md  ! changed outside Pi
  overwrite app.ts
  recreate  old-helper.ts
1 file was changed outside Pi since its last snapshot. An undo snapshot is taken first (/rewind undo).

> Restore files + go to entry
  Go to entry, keep files
  Cancel
```

- `overwrite`: the file goes back to its old content.
- `delete`: the file did not exist at that point and is removed.
- `recreate`: the file was deleted since and comes back.
- `! changed outside Pi`: you or another tool edited the file after Pi's last snapshot. Restoring loses that edit unless you undo.

If the files already match, `/tree` asks nothing. A user message restores the files from before that prompt ran. Any other entry restores the files from the end of its turn. An entry without a snapshot of its own uses the nearest earlier one.

**`/fork` and `/clone`**: the same list, with these choices: `Restore files + fork` (or `clone`), `Fork, keep files`, `Restore files only (stay in this session)` and `Cancel`.

**`/rewind`**: shows the store folder, the number of snapshots, the last snapshot and whether an undo is available.

**`/rewind undo`**: puts back the files from right before the last restore. Running it again redoes the restore.

## What is snapshotted

- The session folder (`cwd`) and everything below it. Not the rest of the repository when you start Pi in a subfolder.
- Files that git would see: your `.gitignore` files inside the folder apply, `.git/` is always left out, and so are `node_modules/`, `.venv/`, `__pycache__/` and `.DS_Store`.
- Files over 20 MB are skipped, with a warning naming them.
- Folders that contain their own `.git` (nested repositories) are skipped, and a restore never deletes them.

To change the default exclusions, edit `info/exclude` in the store folder (`/rewind` shows its path).

Pi turns snapshots off for the session, with one notice, when:

- the session folder is your home folder or a filesystem root,
- the folder has more than 50,000 files after exclusions,
- or the first snapshot takes longer than 10 seconds.

## How it works

Each session folder gets a bare git repository at `~/.pi/agent/rewind/<hash of the folder path>/` (or under `PI_CODING_AGENT_DIR`). Git runs with `GIT_DIR` set to that store, `GIT_WORK_TREE` set to the session folder and a per-session index file, so unchanged files are not hashed again. Your global and system git config are ignored.

Snapshots are deduplicated by tree: a turn that changes nothing adds nothing. Every snapshot stays reachable from a single ref, `refs/pi-rewind/keep`, and nothing is pruned. To reclaim space, delete the store folder; sessions then lose their snapshots.

The link from session entries to snapshots is stored as hidden `pi-rewind` custom entries in the session file. It survives `/resume`, compaction, `/fork` and `/clone`. A forked session also reads its parent sessions.

Before a restore, Pi takes a snapshot of the current files as the undo point. Every path is checked to stay inside the session folder, including through symlinked folders, before anything is written or deleted. Only files that differ are touched: ignored, excluded and oversized files are left as they are.

## Known limits

- Snapshots happen at turn boundaries, not per tool call. A restore goes to the state at the end of a turn, or before a prompt.
- Without an interactive UI (`pi -p`, JSON mode), no dialog is shown and files are never restored.
- `/fork` "Restore files only" restores the files and then cancels the fork. Pi declares a `skipConversationRestore` result for `session_before_fork`, but Pi 1.12 ignores it, so this is the only way to restore files without forking.
- Ignored files, empty folders, the contents of nested repositories and files over 20 MB are not part of snapshots and are never restored.
- `.gitignore` files above the session folder do not apply when Pi runs in a subfolder of a repository.
- Restoring a file that is now ignored still writes it back if it was in the snapshot.
- Storage grows with every distinct state of the folder. Git stores each file content once, compressed, so this is usually small.

## Development

```bash
npm install
npm run check
```

## License

MIT
