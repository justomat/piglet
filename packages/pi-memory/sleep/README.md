# Sleep

Sleep keeps notes across sessions. It can suggest a memory and show it in later sessions. Only `promote` makes it permanent. Review each suggestion before you approve it.

| Tier | Contents | How records get there |
|---|---|---|
| T0 | Temporary observations in the buffer | Pi, Claude Code hooks, or a manual capture |
| T1 | Candidates for review | A model summarizes observations, or `mine` finds repeated instructions |
| T2 | Approved memories | You explicitly promote a candidate |

## Install

This version of Sleep ships with [@geraldi/pi-memory](../README.md). It uses Node.js, not Python. If you already use the Piglet collection, do not install a second copy.

```bash
pi install npm:@geraldi/pi-memory
```

Start a new Pi session and enter `/sleep status`. If you used the Python runtime, [finish the upgrade](../README.md#upgrade-from-the-python-runtime) before you start a second writer. The two runtimes do not share locks.

For Claude Code, see [Claude Code hooks](../README.md#claude-code-hooks). Claude uses its own installed skill. Unlike Pi, it does not automatically add T1 to each request.

## Quick start

In Pi, use `/sleep status` to see counts and up to 12 provisional candidates. Use `/sleep doctor` to check for problems. To save a note without a model turn, start a single line with `#fact `, `#pref `, `#proc ` or `#warn `. A plain `# ` saves a preference.

For advanced options, use the Node command in a shell. Pi sets `SLEEPCTL` for processes it starts. In a separate shell, set it to the absolute path of `dist/sleepctl.mjs` inside the installed `pi-memory` package. The following examples use a POSIX shell function:

```bash
sleepctl() { node "${SLEEPCTL:?Set SLEEPCTL to the installed sleepctl.mjs path}" "$@"; }
sleepctl --help
sleepctl status -v
sleepctl doctor
sleepctl sleep --dry-run
```

These checks do not call a model. A dry run checks the decision to run, not your model credentials. Use `sleepctl COMMAND --help` to list flags. Pi's `/sleep` command accepts only the [short forms](skills/sleep/SKILL.md), not arbitrary CLI flags.

### Capture and review

To save a fact, run this example from the project directory after replacing the text with your own observation:

```bash
sleepctl capture --kind fact --source user --text 'The staging build uses the blue configuration.'
```

Use `--source user` only for the user's own words. The CLI defaults to `--source agent`. A capture returns a **T0 ID**. `show` needs a **T1 candidate ID**, which is available only after a candidate is created.

Wait for a consolidation pass, or run `sleepctl sleep --force` if you intend to bypass the normal checks and pay for model calls. A pass may produce no candidates. Run `sleepctl status -v` and copy a candidate ID. Replace `ID` in these examples with that value.

```bash
sleepctl show ID
sleepctl promote ID --dry-run
```

`show` prints the stored record, including its source and project. Choose one action:

| Command | Result |
|---|---|
| `sleepctl promote ID` | Write the approved record to T2, update `MEMORY.md`, and archive the candidate. |
| `sleepctl promote ID --confirmed-by-user` | Record explicit user confirmation. Required for a preference whose source is not `user`. |
| `sleepctl keep ID --weeks 8` | Defer queue reminders. The record stays provisional and can still appear in context. The default is eight weeks. |
| `sleepctl refuse ID --note 'Incorrect'` | Retain the record and note, exclude it from provisional context, and block promotion. |
| `sleepctl supersede OLD_ID NEW_ID` | Mark the old candidate as replaced and the new one as provisional. Record the link and validity dates. |

To retract a permanent memory, preview `sleepctl demote ID --dry-run`. Then use `sleepctl demote ID --note 'Outdated'` to remove the index entry and mark the memory as retracted. If the original candidate exists, Sleep marks it refused. You can also identify the approved record by its filename without `.md`.

## What Pi adds to a request

Pi supplies provisional notes as unverified background, not instructions. Your current instructions take priority. Pi also adds approved T2 records to the system prompt unless you set `PI_MEMORY_T2=off`.

To inspect provisional context for the current project:

```bash
sleepctl inject --project "$PWD" --query 'staging build' --max 5
sleepctl inject --project "$PWD" --topic deploy --full
```

`--project` includes records from that directory and its descendants. Without it, the CLI does not filter by project. `--query` ranks records by matching words, then by timestamp. `--topic` filters tags. The default limit is 12. `--full` displays whole notes instead of previews.

`inject` updates usage counters for matching records it can identify. A legacy file with a missing or mismatched `id` can appear under its filename even though `show`, review commands and usage counters require a matching ID. Inspect the file before you repair its metadata.

Sleep masks concrete targets in unverified context. It also checks captures for likely secrets and suspicious instructions. Inspect `.quarantine/` before reusing any flagged text. These checks cannot guarantee that notes, logs or model inputs contain no sensitive data.

## Dream cycle

After Pi finishes a turn, Sleep normally waits for at least three T0 records and six hours since the last pass. Some `doctor` findings can waive the interval, but not the record minimum. The default urgency threshold is two points. Use `--no-doctor-gate` to ignore urgency, or `--min-records` and `--min-interval` to change the thresholds for one run. The interval is in hours.

Consolidation groups observations by project and uses up to 120 records per project per pass. A successful `sleep` pass archives the rows it processed. Rows outside the window, rows without a project and rows from failed groups stay in the buffer. `distill` runs consolidation directly without the normal gate or automatic buffer archive.

A nightly pass looks for repeated instructions, runs `doctor`, checks whether to consolidate and then considers replay. `mine` needs no model and defaults to two distinct sessions. It can add provisional preferences but cannot approve them.

```bash
sleepctl mine --dry-run
sleepctl nightly --dry-run
sleepctl replay --limit 3
```

These commands preview the work. To run a live nightly pass without replay, use `sleepctl nightly --no-replay`. This can still call the model for consolidation. `--force` overrides the consolidation gate, not the replay interval.

### Replay and schedules

Replay runs each selected task twice, once without provisional context and once with it. It reports differences and never promotes a record. A pair needs answers from both runs to count as complete. If no pair completes, Sleep does not advance the replay clock.

- A manual `sleepctl nightly` can run replay when due. The default interval is 168 hours. Use `--no-replay` to skip it.
- The [Pi schedule](../README.md#daily-dream-pass) defaults to 03:00 with replay **off**. Set `nightlyReplay` to `true` to allow scheduled replay.
- The optional Claude schedule enables replay. Do not enable both schedulers for the same store.

For a live comparison, run `sleepctl replay --run --limit 3 --budget 0.50`. Read [model costs](#model-costs) first. The command returns the report path. Nightly output includes the latest quality summary. `status -v` shows diagnostic findings, not replay scores.

Each replay uses the task list and prompt under the current `SLEEP_REPO`, which defaults to the package's `sleep/` directory. `replay --tasks FILE` or `nightly --replay-tasks FILE` replaces only the task list.

## Configure unattended model calls

Sleep calls the Pi or Claude CLI. To choose one, set `SLEEP_LLM_TRANSPORT=pi` or `SLEEP_LLM_TRANSPORT=claude`. Sleep does not switch providers on failure. The Node runtime does not support OmO or direct HTTP calls.

By default, Pi uses Pi and Claude hooks use Claude. Without a host setting, a shell uses Claude if `CLAUDE_BIN` is set and Pi otherwise. Set `PI_BIN` or `CLAUDE_BIN` to select an executable or JavaScript entry point. `--model` overrides `SLEEP_MODEL`. Without either, Pi uses its default model and Claude checks `ANTHROPIC_MODEL` before using its fallback.

`SLEEP_HOME` defaults to `~/.sleep`. Pi respects an existing value but does not export the default. Use an absolute path for a custom store. For example, to create a private settings file on macOS or Linux:

```bash
home="${SLEEP_HOME:-$HOME/.sleep}"
mkdir -p "$home"
touch "$home/env"
chmod 600 "$home/env"
```

Use `KEY=VALUE` lines. The CLI reads `SLEEP_MEMORY_DIR`, `SLEEP_MODEL` and `SLEEP_LLM_TRANSPORT` from this file. Model calls also load other settings, such as provider credentials. Existing environment values take precedence. Protect the file and keep it out of version control.

### Model costs

**Pi does not enforce `--budget`.** Set spending limits with your provider before you enable unattended calls. Claude receives a `--max-budget-usd` value per call. A consolidation pass can make several calls, one per project. For replay, Sleep splits the requested amount per task equally between the two calls. Neither value limits the total cost of a nightly pass.

## Data and logs

Paths below are relative to `SLEEP_HOME` unless you override the permanent store.

| Path | Contents |
|---|---|
| `buffer/` | T0 records, one JSON Lines file per session |
| `candidates/` | Provisional and reviewed candidates |
| `memory/` | Approved records and the `MEMORY.md` index |
| `archive/` | Processed buffer rows and record history |
| `.quarantine/` | Flagged inputs for review |
| `reports/` and `replay/runs/` | Replay reports and individual task results |
| `state.json` | Consolidation and replay state |
| `logs/` | Extension, hook, replay and scheduler output |

### Where permanent memory is written

Check the `T2 canonical` line in `sleepctl status` before you promote anything. `SLEEP_MEMORY_DIR` overrides the default. If the default `memory/` has no Markdown files, Sleep can use a legacy Claude project store with existing records. For an isolated test, set both `SLEEP_HOME` and `SLEEP_MEMORY_DIR` to new directories.

## Troubleshooting

- **No captures:** Check `logs/extension.log` for Pi or `logs/hook-fires.log` for Claude. Check `SLEEP_DISABLE`, the selected store and the quarantine count. Background consolidation writes to `logs/hook.log`.
- **Consolidation skipped:** Run `sleepctl sleep --dry-run` and inspect the reason. `sleepctl doctor --json` reports problems without changing records. `sleepctl doctor --stale 'old-value'` searches approved text for a specific value.
- **Conflicting records:** `doctor` flags likely duplicates, corrections, stale candidates and broken links. Review both records before acting. The Node CLI rejects `doctor --contradictions`, `--tier` and `--budget`; it does not use a model for this scan.
- **Damaged buffer:** `buffer-invalid-utf8` gives the session, affected line count and first line number. Sleep skips those lines and preserves their bytes. Back up the file before repairing it.
- **Old buffer files:** `sleepctl prune --session SESSION --older-than 24` archives valid rows from a session file last modified at least 24 hours ago. Without filters, `prune` archives valid rows across all sessions, including unprocessed notes. It has no dry run.
- **Scheduled call failed:** Check `logs/nightly.log`, the executable path and credentials available to the scheduled job. A successful dry run does not test authentication.

For integration settings and migration instructions, see the [package README](../README.md). For Pi commands and approval rules, see the [Sleep skill](skills/sleep/SKILL.md).
