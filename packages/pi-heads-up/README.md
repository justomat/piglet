# @geraldi/pi-heads-up

A standalone Pi extension with 1-to-1 feature parity with Claude Code's Heads-Up (`cc-plugin-you-should-know`) mod.

A background side agent watches long tasks and flags consequential details you might miss:
- **Heads up** warnings appear in a card above the editor with direct single-keypress actions.
- **Insights** appear inline in the transcript as UI-only entries that never enter the model context.

## Install

```bash
pi install npm:@geraldi/pi-heads-up
```

Or install directly from GitHub:

```bash
pi install https://github.com/justomat/pi-heads-up
```

## Keypress Actions

When a **Heads up** card is visible above the editor and the input editor is empty, press a key directly (no prefix shortcut required):

### Collapsed card

| Key | Action |
| --- | --- |
| `1` | **Explain more** — expand the title and full explanation inline |
| `2` | **Knew this** — dismiss and save topic to your known list so it is skipped in future checks |
| `3` | **Ask in chat** — send `Explain this to me: …` to the main agent |
| `0` | **Dismiss** — close the card |

Typing any normal prompt letter (such as `c`, `s`, `h`) passes straight through to the editor. Once the editor contains text, all keys go to the editor; press `alt+h` (or run `/heads-up show`) to open the focused action panel at any time.

### Expanded card (after pressing `1`)

| Key | Action |
| --- | --- |
| `s` | **Simpler** — rewrite in plain everyday words (≤100 words) |
| `l` | **Shorter** — single most important point (≤45 words) |
| `m` | **More detail** — real files, config keys, functions, and an edge case (≤160 words) |
| `c` or `3` | **Ask in chat** — send to the main agent |
| `p` | **Make a page** — ask the main agent to write a learning page artifact |
| `2` | **Knew this** — save to known topics and close |
| `n` | **Not relevant** — close and log negative feedback |
| `0` | **Dismiss** — close |
| `esc` | **Collapse** back to summary (when idle) or cancel an in-flight rewrite |

## Commands

- `/heads-up` — show status, thresholds, model, gate, known count, event tally, and logged cost
- `/heads-up on` / `/heads-up off` — enable or disable across sessions
- `/heads-up check` — run an immediate check (ignores length trigger, cooldown, and gate)
- `/heads-up show` — open the focused action panel for the current note
- `/heads-up known` — list topics marked as known
- `/heads-up known clear` — clear all known topics

## Configuration

Optional config at `~/.pi/agent/configs/heads-up.json` (run `/reload` after editing):

```json
{
  "minTools": 8,
  "minSeconds": 120,
  "cooldownSeconds": 300,
  "model": "anthropic/claude-haiku-4-5",
  "shortcut": "alt+h",
  "directKeys": true,
  "maxDigestChars": 120000,
  "gateModels": [],
  "gateThreshold": 0.5,
  "gateEnforce": false
}
```

State is persisted in `~/.pi/agent/heads-up/store.json` (known topics, recent offers, enabled state, and feedback events).

## Development

```bash
pnpm install
pnpm typecheck
pnpm test
```
