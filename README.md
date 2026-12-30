# piglet

A collection of packages for the [Pi coding agent](https://pi.dev). Install all of them together, or only the ones you want.

| Package | What it does |
|---|---|
| [`@geraldi/pi-memory`](packages/pi-memory) | Long-term memory with a daily dream pass, search and MCP recall. Needs Python 3.10 or later |
| [`@geraldi/pi-btw`](packages/pi-btw) | `/btw` side questions that stay out of the session history |
| [`@geraldi/pi-context`](packages/pi-context) | `/context` view of what fills the context window |
| [`@geraldi/pi-doctor`](packages/pi-doctor) | `/doctor` checks the Pi install and config and suggests fixes |
| [`@geraldi/pi-heads-up`](packages/pi-heads-up) | Background side-agent warnings and insights |
| [`@geraldi/pi-monitor`](packages/pi-monitor) | Background monitors that wake the agent, instead of long blocking `sleep` calls |
| [`@geraldi/pi-quiet-footer`](packages/pi-quiet-footer) | A quieter footer |
| [`@geraldi/pi-rex-inspector`](packages/pi-rex-inspector) | Opens the pi-subagents run inspector in a Rex pane |
| [`@geraldi/pi-rewind`](packages/pi-rewind) | File snapshots at every turn, restored from `/tree`, `/fork` and `/clone`, like Claude Code `/rewind` |
| [`@geraldi/pi-virtual-model`](packages/pi-virtual-model) | `~latest/<family>` and custom routing models |

## Install

Everything:

```bash
pi install npm:@geraldi/piglet
```

One package:

```bash
pi install npm:@geraldi/pi-btw
```

Use one way or the other. If you install the collection and a single package together, Pi loads that extension twice. To turn off part of the collection, run `pi config`.

Install from npm, not from the git URL. The git checkout does not contain the built `pi-memory` extension.

## Develop

```bash
npm install
npm run check
```

Each folder in `packages/` is a separate npm package with its own version. The root `package.json` is the collection. After you add a package or change its `pi`, `files` or `peerDependencies` fields, run `npm run sync` to update the root.

## Release

1. Raise the versions: `npm run bump -- pi-btw` (add `minor` or `major` when needed). This also raises the collection version, because the collection contains a copy of each package.
2. Merge to `main`. GitHub Actions runs all checks, then publishes every version that is not on npm yet.

`npm run release:plan` shows what the next release will publish. Publishing uses npm trusted publishing, so there is no npm token in the repository. A new package needs one manual `npm publish`, then `npm trust github <name> --file release.yml --repo justomat/piglet --allow-publish`.
