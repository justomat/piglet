---
name: sleep
description: Use Sleep's reviewable T0 to T1 to T2 memory cycle in Pi. Use when the user asks to capture a durable observation, run sleep or dream, inspect provisional memory, measure replay, or promote an approved candidate.
---

# Sleep for Pi

The installed Sleep extension sets `SLEEPCTL` to the command-line entry point. With `@geraldi/pi-memory`, run full operations with:

```bash
node "$SLEEPCTL" <command>
```

If `SLEEPCTL` is empty, ask the user to reload the memory extension. Do not guess a path.

## User-facing command

The package registers `/sleep`:

```text
/sleep status
/sleep capture <text>
/sleep sleep [force]
/sleep mine [dry-run]
/sleep nightly [dry-run|force]
/sleep review
/sleep show <candidate-id>
/sleep promote <candidate-id>
/sleep refuse <candidate-id>
/sleep replay [run]
/sleep doctor
```

`/sleep capture` saves a user preference. For agent observations, use `node "$SLEEPCTL" capture --source agent --kind fact --text "..."`. `/sleep sleep` starts a live check. Use the CLI below for a dry run. Pi does not enforce `--budget`. Use `node "$SLEEPCTL"` when the agent must inspect structured output or pass advanced flags.

## Memory tiers

If `SLEEP_HOME` is unset, Sleep uses `~/.sleep`. Run `status` to check the actual T2 directory.

- T0 is temporary session capture under `$SLEEP_HOME/buffer/`.
- T1 is provisional background under `$SLEEP_HOME/candidates/`.
- T2 is permanent memory and requires the user's explicit approval through `promote`.

Never promote automatically. Replay is report-only. A mined preference stays provisional. Current user instructions always outrank provisional memory.

## Safe operating sequence

```bash
node "$SLEEPCTL" status -v
node "$SLEEPCTL" sleep --dry-run
node "$SLEEPCTL" nightly --dry-run
node "$SLEEPCTL" show ID
node "$SLEEPCTL" promote ID --dry-run
```

Replace `ID` with a T1 candidate ID from `status`, not a T0 capture ID. Only run the final `promote` without `--dry-run` after the user explicitly approves that candidate.
