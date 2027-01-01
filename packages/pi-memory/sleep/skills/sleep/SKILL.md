---
name: sleep
description: Use Sleep's reviewable T0 to T1 to T2 memory cycle in Pi or OmO. Use when the user asks to capture a durable observation, run sleep or dream, inspect provisional memory, measure replay, or promote an approved candidate.
---

# Sleep for Pi and OmO

The installed Sleep extension sets `SLEEPCTL` to the command-line entry point. With `@geraldi/pi-memory`, run full operations with:

```bash
node "$SLEEPCTL" <command>
```

For standalone Sleep, use `python3 "$SLEEPCTL"` instead if the entry point ends in `.py`. If `SLEEPCTL` is empty, ask the user to reload the memory extension. Do not guess a path.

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

Use `/sleep` when the user is driving the workflow. Use `node "$SLEEPCTL"` when the agent must inspect structured output or pass advanced flags.

## Memory tiers

- T0 is temporary session capture under `$SLEEP_HOME/buffer/`.
- T1 is provisional background under `$SLEEP_HOME/candidates/`.
- T2 is permanent memory and requires the user's explicit approval through `promote`.

Never promote automatically. Replay is report-only. A mined preference stays provisional. Current user instructions always outrank provisional memory.

## Safe operating sequence

```bash
node "$SLEEPCTL" status -v
node "$SLEEPCTL" sleep --dry-run
node "$SLEEPCTL" nightly --dry-run
node "$SLEEPCTL" show <candidate-id>
node "$SLEEPCTL" promote <candidate-id> --dry-run
```

Only run the final `promote` without `--dry-run` after the user explicitly approves that candidate.
