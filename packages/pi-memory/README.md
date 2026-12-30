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
- Python 3.10 or newer on `PATH` (`python3`, or `python` on Windows). Set `PI_MEMORY_PYTHON` to use another interpreter. Sleep needs no other Python packages.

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

The `sleep` skill tells the agent how to use the sleep CLI.


## Recall from other agents

`sleep/recall-mcp.py` is a read-only MCP server with one tool, `recall`. It searches the same memory from Claude Code, Codex or any other MCP client. It needs Python 3.10 or later.

```json
{
  "mcpServers": {
    "dream_memory": {
      "command": "python3",
      "args": ["-B", "<home>/.pi/agent/npm/node_modules/@geraldi/pi-memory/sleep/recall-mcp.py"]
    }
  }
}
```

Replace `<home>` with your home directory. The server also reads the files of the older `pi-memory` plugin in `~/.pi/agent/memory`, when they exist.

## How it runs

- On each turn, observational memory may run the observer, reflector or dropper in the background. See [observational/docs/how-it-works.md](observational/docs/how-it-works.md).
- When the agent settles, sleep checks its gate. By default it needs at least 3 records and 6 hours since the last pass. If the gate passes, the dream pass runs as a separate background process.
- The dream pass calls a model through `pi -p` with no extensions, skills, context files or MCP servers. It uses your default Pi model, or `SLEEP_MODEL` when that is set.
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

Every scheduler runs the same command: `<python> <package>/sleep/pi-nightly.py --config $SLEEP_HOME/pi-memory-nightly.config.json --log`. The config file holds `PATH`, `PI_BIN` and `SLEEP_HOME`, never credentials. A lock under `$SLEEP_HOME` makes sure the pass runs once per day. If no scheduler can be installed, a timer inside Pi runs the pass while Pi is open. Output goes to `$SLEEP_HOME/logs/nightly.log`.

The pass mines repeated preferences, consolidates the buffer (when at least 3 records wait), and runs the hygiene report. Replay, which spends model budget to measure memory, is off unless `nightlyReplay` is true.

Settings, in `~/.pi/agent/settings.json` or `<project>/.pi/settings.json`:

```json
{ "pi-memory": { "nightly": true, "nightlyAt": "03:00", "nightlyReplay": false } }
```

Set `"nightly": false` (or `PI_MEMORY_NIGHTLY=off`) to turn it off. The scheduler entry is removed at the next Pi start.

## Migrate from npm `pi-memory`

```bash
cd <package>/sleep && python3 -m sleepkit.migrate_pi_memory --dry-run
cd <package>/sleep && python3 -m sleepkit.migrate_pi_memory --scratch-cwd 'REGEX=~/src/project'
```

`MEMORY.md` entries become approved T2 records. Open scratchpad items become T1 warnings tagged `todo`, filed under the project that `--scratch-cwd` names. Daily logs are not migrated. The old files are not changed. The run is safe to repeat.

## Configuration

Observational memory reads the `observational-memory` key in `~/.pi/agent/settings.json` or `<project>/.pi/settings.json`. See [observational/docs/configuration.md](observational/docs/configuration.md).

| Variable | Default | Effect |
|---|---|---|
| `PI_MEMORY_BRIDGE` | `important` | `important`: reflections plus high and critical observations. `all`: every observation and reflection. `reflections`: reflections only. `off`: no bridge |
| `SLEEP_HOME` | `~/.sleep` | Where sleep keeps the buffer, candidates, permanent memory and logs |
| `SLEEP_MODEL` | Pi default | Model for the dream pass, for example `anthropic/claude-sonnet-4-5` |
| `SLEEP_LLM_TRANSPORT` | `pi` inside Pi | `pi`, `claude`, `omo` or `http`. Set this or put it in `~/.sleep/env` to override the default |
| `SLEEP_DISABLE` | unset | `1` turns off sleep capture, injection and the bridge |
| `PI_OBSERVATIONAL_MEMORY_PASSIVE` | unset | `1` stops the observational memory workers |
| `PI_MEMORY_T2` | on | `off` stops adding T2 memory to the system prompt |
| `PI_MEMORY_T2_MAX_CHARS` | `16000` | Size limit of the T2 block |
| `PI_MEMORY_NIGHTLY` | settings | `off` or `on` overrides the `nightly` setting |
| `PI_MEMORY_NIGHTLY_AT` | settings | `HH:MM` overrides `nightlyAt` |
| `PI_MEMORY_PYTHON` | found on `PATH` | Python interpreter for the sleep runtime |

The sleep runtime also works from a shell. In the installed package, run `python3 <package>/sleep/sleep.py status -v`. See [sleep/README.md](sleep/README.md) for the full CLI, the nightly schedule and the safety model.

## Changes from upstream

- `src/` is new. It holds the combined entry and the bridge.
- `sleep/sleepkit/llm.py` has a new `pi` transport and a `SLEEP_HOST_TRANSPORT` default below the operator's own choice.
- `sleep/sleepkit/omcapture.py` is new. It writes bridge notes to T0 in one call.
- `sleep/extension/index.ts` finds its Python runtime inside this package first, and uses `SLEEP_PYTHON`.
- `sleep/recall-mcp.py` and `sleep/sleepkit/recall_mcp.py` are new: the read-only MCP recall server for other agents.
- `sleep/sleepkit/search.py` is new: the search behind `memory_search` (also `python3 -m sleepkit.search <words>`).
- `sleep/sleepkit/t2context.py`, `pinightly.py`, `migrate_pi_memory.py` and `sleep/pi-nightly.py` are new: T2 rendering, the daily pass and migration.
- `sleep nightly` has a new `--no-replay` flag.
- `observational/src` imports `Type` from `typebox`, as Pi 1.12 recommends.
- `observational/tests/oauth-end-to-end.test.ts` also mocks `/chat/completions`, because Pi 1.12 sends `kimi-coding` requests to that endpoint.

Both upstream histories are kept in this repository. To pull upstream changes:

```bash
git subtree pull --prefix=observational https://github.com/elpapi42/pi-observational-memory.git master
git subtree pull --prefix=sleep https://github.com/aydinnyunus/sleep.git main
```

## Develop

```bash
npm install
npm run typecheck
npm test            # vitest (observational + bridge) and the Python unittest suite
npm run build       # bundles src/index.ts into dist/index.ts
```

## License

MIT. See [LICENSE](LICENSE). The upstream notices are in [observational/LICENSE](observational/LICENSE) and [sleep/LICENSE](sleep/LICENSE).
