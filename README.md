# piglet

A collection of packages for the [Pi coding agent](https://pi.dev). Install all of them together, or only the ones you want.

| Package | What it does |
|---|---|
| [`@geraldi/pi-memory`](packages/pi-memory) | Long-term memory with a daily dream pass, search and MCP recall. Needs Python 3.10 or later |
| [`@geraldi/pi-btw`](packages/pi-btw) | `/btw` side questions that stay out of the session history |
| [`@geraldi/pi-context`](packages/pi-context) | `/context` view of what fills the context window |
| [`@geraldi/pi-doctor`](packages/pi-doctor) | `/doctor` checks the Pi install and config and suggests fixes |
| [`@geraldi/pi-heads-up`](packages/pi-heads-up) | Background side-agent warnings and insights |
| [`@geraldi/pi-quiet-footer`](packages/pi-quiet-footer) | A quieter footer |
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

To publish one package, run `npm publish -w @geraldi/pi-btw`. To publish the collection, run `npm publish` in the root. Increase the collection version when any package changes, because it contains a copy of each one.
