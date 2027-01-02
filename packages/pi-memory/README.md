# @geraldi/pi-memory

Tiered observational memory with a dream cycle for [Pi](https://pi.dev).

It joins two MIT projects into one Pi package:

- [pi-observational-memory](https://github.com/elpapi42/pi-observational-memory) keeps the **current session** small. It turns raw messages into observations and reflections, and uses them as the compaction summary.
- [Sleep](https://github.com/aydinnyunus/sleep) (`pi-sleep-agent`) keeps memory **across sessions**. A dream pass turns a buffer of notes into provisional memory. Nothing becomes permanent until you approve it.

A bridge connects the two. The notes that keep a session small also feed the dream pass.

## Tiers

| Tier | What it holds | Lifetime | Written by |
|---|---|---|---|
| Raw | Messages in the session | Until compaction | Pi |
| Observations | Dated notes with a relevance level | Session branch | Observer model |
| Reflections | Stable facts drawn from observations | Session branch | Reflector model |
| T0 buffer | Notes waiting for the dream pass | Until consolidated | Bridge, your prompts, file-touching tools |
| T1 provisional | Unverified memory, injected into matching projects | Until promoted or refused | Dream pass |
| T2 permanent | Memory you approved | Permanent | Only `/sleep promote <id>` |

```text
session:  raw -> observations -> reflections -> compaction summary
                     |               |
                     +---- bridge ---+
                             v
across:   T0 buffer -> dream pass -> T1 provisional -> /sleep promote -> T2 permanent
```

The bridge sends every reflection and each observation with `high` or `critical` relevance to T0. These records have `source: agent`, because a model wrote them. Sleep therefore will not make one permanent as a user preference unless you confirm it.

## Install

```bash
pi install npm:@geraldi/pi-memory
```

Requirements:

- Pi 1.12 or newer, on Windows, macOS or Linux.
- The Node.js version that Pi requires. This package does not need Python.

Do not install `pi-observational-memory` or `pi-sleep-agent` with this package. Both would register the same commands and hooks twice.

## Commands and tools

| Surface | Purpose |
|---|---|
| `/om:status` | Show the in-session memory state, progress and worker errors |
| `/om:view [full]` | Show the session memory and copy it to the clipboard |
| `recall` tool | Get the exact source of an in-session observation or reflection id |
| `memory_search` tool | Ranked keyword search over approved (T2) and provisional (T1) memory, with `tier`, `tag`, `project` and `includeArchived` filters. Read-only |
| `/sleep status` | Show the buffer, provisional, quarantined and permanent counts |
| `/sleep sleep [force]` | Run the dream pass now (it runs in the background) |
| `/sleep nightly [dry-run]` | Mine repeated preferences, consolidate, run hygiene checks and replay |
| `/sleep show <id>` | Show a provisional record |
| `/sleep promote <id>` | Make a provisional record permanent |
| `/sleep refuse <id>` | Mark a provisional record as wrong |
| `/sleep doctor` | Report duplicate, stale and contradicting records |
| `# <note>` | Save a one-line note to the buffer as a user preference. No model turn runs |
| `#<kind> <note>` | Same, with a kind: `#pref`, `#warn`, `#proc` or `#fact` (also the long names, and `#warn: ...`) |

A `#` note must be one line and start with `#` and then a space, or with `#` and one of the kind names above. Anything else goes to the model as a normal prompt: `##`, `#!`, `#123 fix this`, `#tag ...`, an empty `#`, and pasted text with more than one line. A note goes to the buffer like any other capture, so it reaches permanent memory only after the dream pass and `/sleep promote`.

See the [Sleep guide](sleep/README.md) for the Node CLI, review commands and model costs. The [Sleep skill](sleep/skills/sleep/SKILL.md) lists Pi shortcuts.


## Recall from other agents

`dist/recall-mcp.mjs` is a read-only MCP server with one tool, `recall`. It searches the same memory from Claude Code, Codex or any other MCP client.

```json
{
  "mcpServers": {
    "dream_memory": {
      "command": "node",
      "args": ["<home>/.pi/agent/npm/node_modules/@geraldi/pi-memory/dist/recall-mcp.mjs"]
    }
  }
}
```

Replace `<home>` with your home directory. The server also reads the files of the older `pi-memory` plugin in `~/.pi/agent/memory`, when they exist.

### Claude Code hooks

The package can also install Claude Code hooks and a Sleep skill. They capture prompts and tool outcomes and start gated background dream passes. They use the Claude CLI for model calls by default.

```sh
node <package>/dist/claude-install.mjs install --dry-run
node <package>/dist/claude-install.mjs install
```

The installer reads `$CLAUDE_HOME/settings.json`, or `~/.claude-work/settings.json` when `CLAUDE_HOME` is unset. Use `--settings <path>` to choose another file. The file must already exist. The installer backs it up, preserves unrelated hooks and does not overwrite an existing Sleep skill. Run `node <package>/dist/claude-install.mjs uninstall` to remove the hooks and skill it installed. If it reports an existing skill, update that skill manually for the Node runtime.

Add `--nightly` to install or remove the optional Claude scheduler at 03:41. Use `--nightly --dry-run` first. This schedule enables replay, which can spend model budget. It refuses to install when it detects a legacy Sleep or Pi nightly scheduler. Scheduler detection is best effort; check for existing jobs before installing it. Do not enable the Pi scheduler while the Claude scheduler is installed, including when starting Pi later. The scheduler config does not save credentials, so configure Claude authentication for unattended runs separately.

Remove legacy Python Sleep hooks with their original uninstaller before installing Node hooks. The installer refuses to add Node hooks when it finds legacy hooks, because Python and Node writers do not share locks. Do not run both runtimes against one store.

## How it runs

- On each turn, observational memory may run the observer, reflector or dropper in the background. See [observational/docs/how-it-works.md](observational/docs/how-it-works.md).
- When the agent settles, sleep checks its gate. By default it needs at least 3 records and 6 hours since the last pass. Urgent findings can waive the time interval. Pi runs this check and any consolidation in a background process.
- By default, the Pi extension calls a model through `pi -p` with no extensions, skills, context files or MCP servers. It uses your default Pi model, or `SLEEP_MODEL` when that is set.
- At each request, sleep adds T1 memory for the current project to the context. The block is marked as unverified background.
- Each turn, approved T2 memory is added to the system prompt (preferences, then procedures and warnings, then the newest facts), up to `PI_MEMORY_T2_MAX_CHARS` (16000). The block is rebuilt only when T2 changes, so the prompt cache keeps working.
- Every day at 03:00 the full dream pass (`nightly`) runs. See [Daily dream pass](#daily-dream-pass).

## Daily dream pass

The extension installs one OS scheduler entry, so the pass runs even when Pi is closed:

| OS | Scheduler | If the machine was off at 03:00 |
|---|---|---|
| macOS | launchd agent `dev.geraldi.pi-memory.nightly` | launchd runs it on wake; the next Pi start runs it after a power-off |
| Linux | systemd user timer `pi-memory-nightly.timer` (`Persistent=true`), or a crontab block when systemd is missing | systemd runs it at boot; with cron, the next Pi start runs it |
| Windows | Task Scheduler task `pi-memory-nightly` | the next Pi start runs it |

Every scheduler runs the same command: `node <package>/dist/sleepctl.mjs scheduler --config $SLEEP_HOME/pi-memory-nightly.config.json --log`. The config file holds `PATH`, `PI_BIN` and `SLEEP_HOME`, never credentials. A lock under `$SLEEP_HOME` makes sure the pass runs once per day. If no scheduler can be installed, a timer inside Pi runs the pass while Pi is open. Output goes to `$SLEEP_HOME/logs/nightly.log`.

The pass mines repeated preferences, runs the hygiene checks and consolidates the buffer when the gate passes. Replay, which spends model budget to measure memory, is off unless `nightlyReplay` is true.

Settings, in `~/.pi/agent/settings.json` or `<project>/.pi/settings.json`:

```json
{ "pi-memory": { "nightly": true, "nightlyAt": "03:00", "nightlyReplay": false } }
```

Set `"nightly": false` (or `PI_MEMORY_NIGHTLY=off`) to turn it off. The scheduler entry is removed at the next Pi start.

## Upgrade from the Python runtime

Existing Sleep records stay in place. Close old Pi sessions before upgrading and open a new session to update the scheduler. Update any recall clients to use the Node command above. Do not run a standalone Python Sleep writer against the same `SLEEP_HOME` while the Node runtime is writing. The two runtimes do not share write locks.

Recall can also read the older `pi-memory` plugin files without importing them. The standalone Python import script for those files was removed with the Python runtime.

## Configuration

Observational memory reads the `observational-memory` key in `~/.pi/agent/settings.json` or `<project>/.pi/settings.json`. See [observational/docs/configuration.md](observational/docs/configuration.md).

| Variable | Default | Effect |
|---|---|---|
| `PI_MEMORY_BRIDGE` | `important` | `important`: reflections plus high and critical observations. `all`: every observation and reflection. `reflections`: reflections only. `off`: no bridge |
| `SLEEP_HOME` | `~/.sleep` | Where sleep keeps the buffer, candidates, permanent memory and logs |
| `SLEEP_MODEL` | Pi default | Model for the dream pass, for example `anthropic/claude-sonnet-4-5` |
| `PI_BIN` | `pi` on `PATH` | Pi executable or JavaScript entry point for dream and replay. On Windows, use an `.exe` or JavaScript entry point, not a `.cmd` shim |
| `SLEEP_LLM_TRANSPORT` | Pi for Pi, Claude for Claude hooks | Set to `pi` or `claude` to select the model transport |
| `CLAUDE_BIN` | `claude` on `PATH` | Claude executable or JavaScript entry point for dream and replay |
| `ANTHROPIC_MODEL` | Claude Haiku fallback | Claude model when `SLEEP_MODEL` is not set |
| `SLEEP_DISABLE` | unset | `1` turns off sleep capture, injection and the bridge |
| `PI_OBSERVATIONAL_MEMORY_PASSIVE` | unset | `1` stops the observational memory workers |
| `PI_MEMORY_T2` | on | `off` stops adding T2 memory to the system prompt |
| `PI_MEMORY_T2_MAX_CHARS` | `16000` | Size limit of the T2 block |
| `PI_MEMORY_NIGHTLY` | settings | `off` or `on` overrides the `nightly` setting |
| `PI_MEMORY_NIGHTLY_AT` | settings | `HH:MM` overrides `nightlyAt` |

The Node runtime supports Pi and Claude model transports, but not the standalone Sleep `omo` or HTTP transports. Claude receives the requested `--budget` as `--max-budget-usd`. Pi does not enforce that amount; check your model provider's spending controls before enabling dream or replay. Environment values override values in `$SLEEP_HOME/env`. From a shell, run `node <package>/dist/sleepctl.mjs --help` for the available commands.

## Changes from upstream

- `src/` is new. It holds the combined entry and the bridge.
- `src/sleep/` contains the Node Sleep runtime and read-only MCP recall server. The standalone Python Sleep runtime was removed. The Pi extension is in `src/sleep/extension.ts`. The `sleep/` directory holds prompts, replay tasks, the Pi skill and documentation.
- `observational/src` imports `Type` from `typebox`, as Pi 1.12 recommends.
- `observational/tests/oauth-end-to-end.test.ts` also mocks `/chat/completions`, because Pi 1.12 sends `kimi-coding` requests to that endpoint.

Both upstream histories are kept in this repository. To pull upstream changes:

```bash
git subtree pull --prefix=observational https://github.com/elpapi42/pi-observational-memory.git master
git subtree pull --prefix=sleep https://github.com/aydinnyunus/sleep.git main
```

A `sleep` subtree pull brings back the upstream Python runtime. Delete those files again after the pull.

## Develop

```bash
npm install
npm run typecheck
npm test            # Node tests
npm run build       # Pi extension and command-line entry points
```

## License

MIT. See [LICENSE](LICENSE). The upstream notices are in [observational/LICENSE](observational/LICENSE) and [sleep/LICENSE](sleep/LICENSE).
