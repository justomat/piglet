<div align="center">

# Sleep

**Give your coding agents useful memory without giving memory control.**

Capture while agents work. Consolidate when they stop. Promote only what you approve.


[![Runtime dependencies](https://img.shields.io/badge/runtime%20dependencies-0-ffcb47?labelColor=111827&style=flat-square)](#install)

</div>

Sleep adds a reviewable memory cycle to Pi and Claude Code. It records useful observations during a session, turns them into provisional memory after the session, and keeps permanent memory behind an explicit human approval step.

<p align="center">
  <img src=".github/assets/sleep-replay.png" alt="Terminal showing the sleep cycle: agents capture observations, sleep consolidates them into provisional memory, and only your promote makes them permanent" width="920" />
</p>

<p align="center">
<em>The whole loop in one screen: agents write disposable captures (T0) while they work, <code>sleep</code> distills them into provisional memory (T1) that your next session can use, and nothing becomes permanent (T2) until you run <code>promote</code>.</em>
</p>

## What you get

- **Automatic capture.** Hooks and the Pi extension collect useful observations while you work.
- **Budgeted consolidation.** Sleep runs only after the record and time gates pass.
- **A named consolidation window.** One pass is shown the newest 120 T0 records per project.
  A buffer past that is never silent: `distill --dry-run` and the pass itself report how many
  records fell outside the window, `status` says it before the next pass runs, and `doctor`
  reports it as its own finding. Records outside the window are shown to no pass and stay in
  T0 for a later one; only the records a pass actually consumed leave the buffer. The count
  is printed instead of being inferred from the proposal count.
- **A pass that reads its own report.** `doctor` findings are not decoration: `sleep` and
  `nightly` score them, and a problem that gets worse while it waits (a backlog past the read
  window, an unconfirmed memory still being served as context) waives the `--min-interval` check
  so the pass runs now instead of on the clock. The record floor always holds, the reason in the
  report names the interval as waived and the score that waived it, and `--min-urgency 0` (or
  `--no-doctor-gate`) restores the flat policy exactly. Scoring reads the hygiene report only;
  it makes no model call, so the unattended path spends nothing new.
- **Review before permanence.** New memories stay provisional until you promote or refuse them.
- **A refusal is a verdict, not a queue entry.** `refuse` records a judgement, and the record
  keeps its text and its place in the review pool so `status` can show what was judged and
  why. That is the opposite of promotion, which moves the record's T1 file out of the pool and
  into the archive because its T2 copy is now canonical; `set_status` makes that move for every
  path instead of `promote` doing it by hand, so no caller can leave a promoted file behind in
  `candidates/`. A refused record cannot be promoted again until the refusal is cleared, and
  `demote` reopens the record it retracted rather than leaving it in the archive, so a memory
  someone just took back is not silently re-approved the next time it is promoted (it used to
  write a second T2 file when it was).
  Both directories are read by the two things that need the whole picture: the refusal gate
  (`refused_collision`, so a rejected idea cannot return as a fresh review just by moving its
  file) and `status`, whose refused list prints archived refusals too.
- **Nightly dream cycle.** Mine repeated preferences, consolidate recent observations, and measure memory effects while you are away.
- **A skipped pass is recorded.** Sleep not running used to leave one line in a log nobody
  reads while `state.json` kept the previous run's numbers, so thirteen silent nights looked
  like a healthy store. Every attempt now stamps `last_sleep_attempt`, keeps the reason and the
  gate numbers in `last_sleep_skip`, and counts consecutive skips in `sleep_skip_count`;
  `status` prints it as `last attempt <ts> (<reason>; N skipped in a row)`. `last_sleep` is
  left alone, because that field answers when memory last changed, not when sleep last looked.
  A `--dry-run` still writes nothing.
- **Measured replay.** Run the same task with memory off and on before deciding whether a memory helps. Each completed pass leaves a one-line quality summary (`helps / hurts / ties`) in `status` and in the nightly report, so the question stays answerable between passes; a pass whose two arms ran the same prompt says it measured nothing instead of reporting zeros.
- **Kind-aware lifetimes.** A record's `kind` decides how long a quiet stretch is normal.
  `doctor` measures each provisional against its own row instead of one flat cutoff: a fact is
  cheap to re-learn and cheap to drop (4 weeks unrediscovered / 8 weeks unserved), a preference
  is a statement about you and people are slow (13 / 26), a procedure is durable but testable
  (8 / 12), and an environment warning stays true long after nobody touched it (52 / 52). Every
  finding names the kind and the threshold it used, records without a known kind keep the old
  flat default, and nothing here drops or demotes anything.
- **Selective archive.** The automatic pass archives only what it consumed: the exact records a
  project's model call returned proposals for, or answered `No proposals.` to. A record the
  pass could not read (outside its project's window), could not attribute to a project, or that
  belongs to a project whose model call failed stays in T0 for the next pass, so a partial
  night never drains the buffer and never re-reads what it already archived. The pass report
  carries `moved`, `archived_records` and `remaining` under `pruned`. `prune` with no
  `--session` still clears the whole buffer under the file-level rule, which is what an
  explicit clear-out means.
- **Kind-aware promotion.** `promote` refuses to make an agent's reading of a *preference*
  permanent: a statement about what you want needs your own words, while a fact, procedure or
  warning is confirmed by the human running `promote` (you read it and chose it). The refusal
  message names which rule stopped it and how to answer it: `sleep promote <id>
  --confirmed-by-user` is you saying "yes, I want that", so the record is written with
  `source: user` and the date you confirmed it, and the T1 trace keeps the same receipt. The
  flag answers only the provenance question; the speculative-source check still runs first.
- **Repeated preference detection.** `mine` finds instructions you gave in multiple sessions without a model call.
- **Project isolation.** A project's provisional memory is injected only into that project.
- **Reviewable permanence.** Each approved memory in your index carries its review date and source, so you can tell when a saved instruction was pinned.
- **Relevance-ranked injection.** With a query, provisional memory is ordered by overlap with the live request and each line carries its age, so the most relevant record survives the `--max` cut and stale facts read as stale.
- **Two clocks per record.** `ts` is when the record was written; `event_at` is when
  the thing it describes actually happened, and it is written **only when the record
  states a date** (a date equal to the capture day is not a second clock). An empty
  `event_at` means the record does not say, never a guess, so `show` can answer
  "when was this true" without inventing an event time. Both clocks are read, not just
  stored: when `doctor` flags a contradicting pair it names the older side as the claim
  on the pair's `event_at` (falling back to `ts` when neither record states a date), so
  a fact you file today about a state that was already superseded is not handed back as
  the newer claim; injection appends `(described a state Nd old)` when the two clocks
  differ, and the adjudicator model is shown both, named as older or newer than the
  capture.
- **Tagged records.** Consolidation writes 1-4 lowercase topic tags per record (`deploy|aws`),
  normalized and capped in `store`, and `inject --topic` selects on them. A tag is a
  hint a model proposed, so a wrong tag costs a missing filter hit, never a wrong fact.
- **Served-record accounting.** Every injection stamps the records it actually printed (`injected`, `injected_at` on the record itself), so `doctor` can name a provisional that **no session has ever asked for** in 8+ weeks (`unused-candidate-never-served`). That is a different fact from "nobody re-learned it", and only the record can tell the two apart; report only, nothing is dropped.
- **Indexed by default.** A long observation is injected as its opening claim plus a pointer (`[+714 chars: /sleep show <id>]`) instead of its whole narrative; `inject --full` prints the complete bodies. The block states its warning once in the frame and each line carries only its own `source`/`trust`; measured on a live pool: 5581 -> 3377 characters with the index, then 3359 -> **2896** once the per-line frame stopped repeating (~28% of the block had been identical prose).
- **A queue that is not moving.** Three report lines answer three different questions about a provisional record that has gone quiet: `stale-candidate-unrediscovered` (nobody re-learned it), `unused-candidate-never-served` (nobody ever saw it), and `served-ignored` (sessions carried it and nothing happened - two or more injections with no rediscovery, past half its kind's window). The third one is the stuck-queue shape, and the answer to it is a decision rather than a wait: promote it, refuse it, or say `sleep keep <id>` and name the window you are parking it for. A kept record keeps its status and its body; only the queue lines stand down, and they come back when the window ends. A fourth line, `never-served-candidate`, answers the same question at the other end of the wait: a provisional record that has been in the store for two weeks and has never reached a session at all. Nothing was decided about it and nothing was learned from it, so it is named while the session it came from is still fresh. All four remain report-only.
- **Stale-value scan.** `doctor --stale <value>` finds which approved records still hold a value you know has changed (for example a deployment URL). Unreviewed provisional candidates are also flagged: a fact the agent proposed once and never rediscovered for 4+ weeks keeps getting injected into every session's context, so `doctor` surfaces it as `stale-candidate-unrediscovered` (a report line it never acts on, nothing is dropped).
- **Safety gates.** Secrets are redacted, hostile text is quarantined, and machine-generated prompts cannot claim user provenance.

## Install

This copy of Sleep ships inside [`@geraldi/pi-memory`](../README.md). Its runtime is the
Node command-line tool `sleepctl` (`dist/sleepctl.mjs` in the package). It does not need
Python.

```bash
pi install npm:@geraldi/pi-memory
```

The Pi extension captures user messages and tool activity into T0, injects matching T1
provisional memory into the agent context, and wakes the sleep gate after the agent
settles. It also sets `SLEEPCTL` to the path of `dist/sleepctl.mjs`. This README writes
`sleepctl` for that command:

```bash
alias sleepctl='node "$SLEEPCTL"'                   # inside a Pi session
alias sleepctl='node <package>/dist/sleepctl.mjs'   # from any other shell
```

Verify that the extension loaded:

```bash
pi -p 'hi' >/dev/null 2>&1
tail -4 ~/.sleep/logs/extension.log
```

The log should contain `session_start`, `publish`, and `agent_settled` entries.

For Claude Code, the package installs capture hooks and an optional nightly scheduler
with `node <package>/dist/claude-install.mjs install`. See
[Claude Code hooks](../README.md#claude-code-hooks).

## Quick start

Check the installation:

```bash
sleepctl status -v
sleepctl doctor
sleepctl sleep --dry-run
```

Capture a useful observation manually when needed:

```bash
sleepctl capture   --text "The staging gateway requires X-Route: blue."   --kind fact   --source user
```

Run a consolidation pass:

```bash
sleepctl sleep --dry-run
sleepctl sleep --force
```

Review the resulting candidate before making it permanent:

```bash
sleepctl status -v
sleepctl show <candidate-id>
sleepctl promote <candidate-id> --dry-run
sleepctl promote <candidate-id>
```

Reject an incorrect candidate without deleting its audit trail:

```bash
sleepctl refuse <candidate-id> --note "Incorrect for the current deployment."
```

The rejected record stays in T1: `status` lists it under `refused` with your note, and a later
`promote` of the same id is refused with `refusing to promote a record judged wrong` until the
judgement changes. Nothing is deleted, so the text that was judged is still readable.

## Day-to-day workflow

After installation, normal sessions need no extra commands:

1. The integration captures observations into the temporary T0 buffer.
2. The sleep gate waits for at least 3 records and 6 hours since the previous pass.
3. A model condenses the buffer into provisional T1 candidates.
4. Provisional candidates can appear as clearly marked background context in matching projects.
5. You inspect candidates and choose whether to promote them into permanent T2 memory.

```text
session activity -> T0 buffer -> gated sleep -> T1 provisional memory
                                                   |
                                             review or replay
                                                   |
                                             explicit promote
                                                   |
                                             T2 permanent memory
```

## Dream cycle

Dream is Sleep's unattended reflection phase. It does not update model weights and it never writes permanent memory on its own.

A dream pass performs four steps:

1. **Mine.** Find instructions you repeated across separate sessions in the same project. This step is deterministic and makes no model call.
2. **Consolidate.** When the sleep gate passes, ask the configured model to turn recent T0 observations into provisional T1 candidates.
3. **Hygiene.** Run the read-only `doctor` scan and fold any findings (duplicate headings, near-duplicate or contradicting candidates, broken supersede links, candidates no session was ever served, records parked in quarantine awaiting review, or stale values when you pass `--stale <value>`) into the night's report.
4. **Replay.** When replay is due, run selected tasks with provisional memory off and on, then write a comparison report.

Every result stays reviewable. Candidates remain in T1 until you explicitly run `promote`.

Preview the complete dream pass without model calls or writes:

```bash
sleepctl nightly --dry-run
sleepctl nightly --dry-run --stale https://old.internal/app   # also scan approved memory for a changed value
```

Run it now:

```bash
sleepctl nightly --force
```

Run the two dream components separately when you want more control:

```bash
sleepctl mine --dry-run
sleepctl mine

sleepctl replay --limit 3              # show the replay plan
sleepctl replay --run --limit 3 --budget 0.10
```

`--budget` is the maximum cost per task across both replay arms. Dream reports are written under `$SLEEP_HOME/reports/` and never trigger promotion automatically.

## Useful commands

| Command | Purpose |
|---|---|
| `sleepctl status -v` | Show buffer, candidate, quarantine, and permanent-memory status |
| `sleepctl sleep --dry-run` | Check whether the sleep gate would run |
| `sleepctl sleep --force` | Run consolidation now |
| `sleepctl show <id>` | Inspect a candidate and its rendered context |
| `sleepctl promote <id>` | Move an approved candidate to permanent memory |
| `sleepctl promote <id> --confirmed-by-user` | Promote a *preference* an agent read out of your behaviour, after you have read it and said it is right: the record is written with `source: user` and the date you confirmed it |
| `sleepctl demote <id> --note "..."` | Un-approve a promoted memory: mark the approved record as retracted (kept on record, not deleted) and reopen the candidate as refused. Also accepts a permanent record's filename slug or the `id:` it carries, so a memory whose candidate record is gone is still reversible |
| `sleepctl refuse <id> --note "..."` | Record that a candidate is incorrect |
| `sleepctl keep <id> [--weeks N]` | Park a candidate for N weeks (default 8) without deciding: the record stays provisional and the queue checks (`stale-candidate-unrediscovered`, `unused-candidate-never-served`, `served-ignored`) stop naming it until the window ends. Nothing is dropped and no status changes, because "I have seen this and I am not deciding yet" is a real answer |
| `sleepctl replay --run --limit 3` | Compare selected tasks with memory off and on |
| `sleepctl status -v` | ... and the last measured memory quality (`3 helps / 1 hurts / 4 ties from 8 samples`, or "no replay measurement has run yet") |
| `sleepctl mine --dry-run` | Find preferences repeated across sessions |
| `sleepctl nightly --dry-run` | Preview the unattended nightly workflow |
| `sleepctl sleep --min-urgency <points>` | Score the hygiene findings and let them waive `--min-interval` (default 2: a growing backlog or a stale candidate clears it, a dangling link does not). `--min-urgency 0` or `--no-doctor-gate` keeps the flat policy, and the record floor (`--min-records`) is never waived |
| `sleepctl doctor` | Find duplicate or overlapping memory records, flag contradicting candidates (same subject, one side carries a correction marker) and print the `supersede <older> <newer>` command to run, flag provisional candidates unrediscovered past their kind's threshold (4 weeks for a fact, 13 for a preference, 8 for a procedure, 52 for a warning; kind and threshold appear in the finding), flag records no session was ever served past their kind's unused threshold (8 / 26 / 12 / 52), flag provisional records that have sat for 2+ weeks and were never served at all (`never-served-candidate`), flag records that sessions did carry and then never acted on (`served-ignored`: two or more injections, no rediscovery, and half the kind's stale window gone by - the shape a stuck queue leaves behind), flag supersede pointers that name a record no longer in the store, report a T0 buffer larger
than the 120-record consolidation window (with the count left outside it), and report records
parked in quarantine awaiting a human (report only: it never supersedes, drops, merges or un-parks anything itself) |
| `sleepctl doctor --stale <value>` | Show which approved records still hold a stale value (e.g. a changed URL) |
| `sleepctl doctor --contradictions` | Ask a model to adjudicate shortlisted pairs of provisional records for conflicts (`--budget`, default $0.25); report-only, and each finding carries the `supersede <older> <newer>` command to run |
| `sleepctl doctor --contradictions --tier t2` | Adjudicate pairs of **approved** permanent memory instead of candidates (`--tier both` does both); a T2 finding is labelled `contradicting-memory` and carries the `demote <older>` command, because approved memory is un-approved, never superseded |

The headless model call picks its transport by what exists on the machine, in this order:
the host agent's own `omo -p` (used when an `omo` binary is on PATH), then `claude
--bare --print`, then a direct HTTPS call to the endpoint in `~/.sleep/env` (needs both
`ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN`). Force one with
`SLEEP_LLM_TRANSPORT=omo|claude|http` in the shell or `~/.sleep/env` (the shell
wins). A failed transport does not silently fall back. OmO uses its own default
model unless `--model` or `SLEEP_MODEL` supplies an OmO model name. The
`ANTHROPIC_MODEL` setting is only for Claude and HTTP.
| `sleepctl prune [--session <id>] [--older-than <hours>]` | Archive consumed T0 scratch, file-level: with `--session` only that session's records move, with no `--session` the whole buffer is cleared. This is the explicit clear-out, so it moves whole files and ignores kinds; the selective rule that archives only the records a model call consumed belongs to the automatic pass (`run_sleep` reports `moved` / `archived_records` / `remaining` under `pruned`) |
| `sleepctl supersede <old> <new>` | Mark `<old>` invalid as of now and `<new>` valid as of now (`valid_until` / `valid_from`), so the window a memory was true is readable from the files |
| `sleepctl inject --project "$PWD"` | Print provisional context for the current project, newest first, each line dated |
| `sleepctl inject --project "$PWD" --query "..."` | Same, but rank records by overlap with the live request so the most relevant survive `--max` |
| `sleepctl inject --project "$PWD" --full` | Print each record's whole body instead of the index line |
| `sleepctl inject --project "$PWD" --topic deploy` | Only records whose `tags` carry that topic (an index lookup, not a keyword search) |

Run `sleepctl <command> --help` for command-specific options.

## Capture and replay hygiene

Sleep does not capture its own model calls or serve its raw runner prompts as
memory. `mine` looks for recurring preference language in repeated user text;
repetition alone does not turn a one-off command into a preference. `inject`
updates its served counters with an atomic candidate write and skips broken
candidate files. These checks do not promote, edit, or delete historical memory.

Consolidation shows up to 120 existing candidate summaries from the same project.
Failed model calls do not write proposals and archive nothing; a mixed pass
archives only the records its successful projects consumed. Replay selects a task-relevant provisional context
of at most 24 KiB. A failed arm or one without an answer makes the pair unscorable.
If no pair completes, nightly writes a diagnostic report without advancing the
replay clock or replacing the previous quality summary.

## Supported agents

Pi loads Sleep through the `@geraldi/pi-memory` extension. Claude Code uses the hooks
from `dist/claude-install.mjs`. Both share `$SLEEP_HOME`, so candidates reviewed from
one client are visible to the other when the project scope matches.

## Configure unattended model calls

Interactive runs inherit your current environment. Scheduled macOS runs read additional values from `$SLEEP_HOME/env`, which defaults to `~/.sleep/env`.

```bash
mkdir -p ~/.sleep
touch ~/.sleep/env
chmod 600 ~/.sleep/env
```

The file accepts `KEY=VALUE` lines. Common settings are:

```text
ANTHROPIC_API_KEY=...
ANTHROPIC_BASE_URL=...
ANTHROPIC_MODEL=...
SLEEP_MODEL=...
```

An explicit `--model` wins over `SLEEP_MODEL`, which wins over `ANTHROPIC_MODEL`. Existing process environment variables win over values in the file.

Before enabling the schedule, test the same path manually:

```bash
sleepctl nightly --dry-run
sleepctl sleep --force --budget 0.10
```

## Review and safety model

Sleep separates memory into three tiers:

| Tier | Meaning | Who writes it |
|---|---|---|
| T0 | Temporary session observations | Hooks, extension, or `capture` |

A tool event records the tool and its outcome (`Bash failed`, `Edit ok`) on the
record's `evidence` line, so a "fact" that came out of a failed command is
visible as such in review. A call with no file path keeps the tool and outcome
too (and claims no path it does not have).
| T1 | Provisional memory shown as unverified background | Consolidation and `mine` |
| T2 | Permanent memory | Only an explicit `promote` command |

Additional safeguards:

- Model output is always stamped as agent-generated and cannot mark itself user-confirmed.
- Provisional memory is rendered as background, not as an instruction.
- Secret-like values are replaced with redaction markers.
- Prompt-injection and exfiltration shapes are moved to quarantine.
- Mixed-project buffers are partitioned by project and consolidated separately; unaddressed records stay in T0.
- Replay reports results but never promotes memory automatically.
- Every model call has an explicit budget limit.

## Data and logs

All runtime data lives under `$SLEEP_HOME`, which defaults to `~/.sleep`:

```text
buffer/         temporary T0 records
candidates/     provisional T1 records
memory/         permanent T2 memory: one file per record plus its MEMORY.md index
reports/        replay reports
logs/           hook and nightly logs
.quarantine/    rejected unsafe input
state.json      sleep and replay timestamps, and the last measured memory-quality summary
env             optional scheduled-run environment (also where SLEEP_MEMORY_DIR is read from)
```

Useful logs:

```bash
~/.sleep/logs/hook-fires.log
~/.sleep/logs/hook.log
~/.sleep/logs/nightly.log
```

Use another home for testing or for a separate memory pool:

```bash
SLEEP_HOME=/tmp/my-sleep sleepctl status -v
```

### Where permanent memory is written

T2 lives in one fixed place: `$SLEEP_HOME/memory` (`~/.sleep/memory` by default).
It is sleep's own store and not a host's project memory, so it does not move with the
directory a hook happened to run in and it cannot collide with the agent host's own
memory files. `status` prints the path it resolved, on the `T2 canonical` line.

`SLEEP_MEMORY_DIR` overrides it. Set it in `~/.sleep/env` for a scheduled run that
has no shell of its own:

```text
SLEEP_MEMORY_DIR=/path/to/another/store
```

The two keys sleep reads from that file are `SLEEP_MEMORY_DIR` and `SLEEP_MODEL`;
a value exported in the environment always wins over the file. Every `promote` and
`demote` names the store it wrote, so a pass that landed somewhere unexpected says so
rather than looking successful.

An install that predates this keeps reading the project memory directory its records
actually sit in, because a store has an external reader worth more than a tidy path.
Run `sleepctl status` to see which one is in force before moving records by hand.

## Troubleshooting

**Nothing was captured**

```bash
sleepctl status -v
sleepctl doctor
```

Check `~/.sleep/logs/hook-fires.log`. If it is empty, the integration did not fire. If it contains events but the buffer is empty, the events were ignored or quarantined.

**Sleep keeps skipping**

The default gate requires 3 records and a 6-hour interval. Inspect the decision with:

```bash
sleepctl sleep --dry-run
```

Use `--force` only when you intentionally want a model call.

**The scheduled pass cannot reach the model**

Confirm that `~/.sleep/env` exists, has mode `0600`, and contains the same provider settings used by your interactive shell. A `SLEEP_MEMORY_DIR` line in that same file is honoured by scheduled runs; see [Where permanent memory is written](#where-permanent-memory-is-written). Then run `sleepctl sleep --force` before relying on the scheduled pass (launchd / cron / Task Scheduler).

**A candidate appears in the wrong context**

Run `sleepctl show <id>` and check its `cwd`. Mixed-project batches are partitioned by canonical `cwd`; each project is consolidated independently, while records without a project address stay in T0.

## More documentation

- [Sleep: the reviewable-memory extension for coding agents](https://aydinnyunus.github.io/2026/11/01/sleep-agent-memory-extension/) (blog)
- [Measured evidence and validation history](docs/EVIDENCE.md)
- [Agent-memory landscape: what other tools do that sleep does not](docs/MEMORY-TOOLS-COMPARISON.md)
- [Sleep Framework analysis](sleep-framework.md)
- [`/sleep` skill](skills/sleep/SKILL.md)
