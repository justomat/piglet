# piglet

A collection of packages for the [Pi coding agent](https://pi.dev). Install all of them together, or only the ones you want.

| Package | What it does |
|---|---|
| [`@geraldi/pi-memory`](packages/pi-memory) | Long-term memory with a daily dream pass, search and MCP recall |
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

## Works well with

These packages are by other authors and are not part of piglet. Install the ones you want with `pi install npm:<name>`. `/doctor` lists the ones you do not have.

| Package | What it does |
|---|---|
| [`pi-subagents`](https://www.npmjs.com/package/pi-subagents) | Delegates work to child agents. `pi-rex-inspector` needs it |
| [`pi-web-access`](https://www.npmjs.com/package/pi-web-access) | Web search and page, PDF, GitHub and video fetching |
| [`@quintinshaw/pi-dynamic-workflows`](https://www.npmjs.com/package/@quintinshaw/pi-dynamic-workflows) | Scripted workflows across many subagents |
| [`@vndv/pi-codegraph`](https://www.npmjs.com/package/@vndv/pi-codegraph) | Code structure queries. Needs the `codegraph` CLI |
| [`@ff-labs/pi-fff`](https://www.npmjs.com/package/@ff-labs/pi-fff) | Fast fuzzy file and content search |
| [`@juicesharp/rpiv-ask-user-question`](https://www.npmjs.com/package/@juicesharp/rpiv-ask-user-question) | Structured questions from the model |
| [`@juicesharp/rpiv-todo`](https://www.npmjs.com/package/@juicesharp/rpiv-todo) | A live todo list for the model |
| [`pi-image-context-trimmer`](https://www.npmjs.com/package/pi-image-context-trimmer) | Fewer repeated image uploads |
| [`@cortexkit/pi-openai-auth`](https://www.npmjs.com/package/@cortexkit/pi-openai-auth) | Several ChatGPT accounts for `openai-codex`. This may be against OpenAI's terms, so read its README first |

## Develop

```bash
npm install
npm run check
```

Each folder in `packages/` is a separate npm package with its own version. The root `package.json` is the collection. After you add a package or change its `pi`, `files` or `peerDependencies` fields, run `npm run sync` to update the root.

`packages/pi-shared` (`@geraldi/pi-shared`) holds private shared code. It is never published. Packages import it by name as a dev dependency, and their builds bundle the code they use. Users do not install it separately.

## Release

1. Raise the versions: `npm run bump -- pi-btw` (add `minor` or `major` when needed). Pass every affected package when shared code changes. This also raises the collection version, because the collection contains a copy of each package.
2. Merge to `main`. GitHub Actions runs all checks, then publishes every version that is not on npm yet.

`npm run release:plan` shows what the next release will publish. Publishing uses npm trusted publishing, so there is no npm token in the repository. A new package needs one manual `npm publish`, then `npm trust github <name> --file release.yml --repo justomat/piglet --allow-publish`.
