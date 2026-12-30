# pi-rex-inspector

A Pi extension that lets [pi-subagents](https://github.com/nicobailon/pi-subagents) open its run inspector in a [Rex](https://rex.superlogical.com) pane.

pi-subagents has inspectors for tmux, Herdr and Ghostty only. In Rex, Fleet's Enter/H fails with "No inspector plugin is available". This extension adds a `rex` inspector, so Enter/H and `subagent_inspector` work in Rex too.

## Install

```bash
pi install npm:@geraldi/pi-rex-inspector
```

pi-subagents must be installed too. When it is not loaded, this extension does nothing.

## How it works

- The inspector is available when `REX_BLOCK` is set, which Rex does in every terminal it opens.
- `open` runs `rex split` beside the Pi pane and starts the pi-subagents inspector runner there. The pane label is `pi-subagents:<run id>:<child index>`.
- A binding file in the run folder, `inspectors/rex[-<index>].json`, records the pane's block ID.
- `status` and `close` use `rex block inspect` and `rex block close`. `close` only closes a pane that still has the run's label.
- Closing the pane does not stop the subagent run.

Set `REX_BIN` to use a `rex` command that is not on `PATH`.
