# pi-monitor

A Pi extension that replaces long blocking `sleep` and polling bash calls with background monitors. A monitor wakes the agent when its condition fires.

A blocking wait holds the turn, and the prompt cache can expire while it waits. With a monitor, the agent ends its turn. When the work is done, a follow-up message starts a new turn.

## Install

```bash
pi install npm:@geraldi/pi-monitor
```

## Tools

### `monitor`

Starts a shell command in the background, in the session's working directory, and returns at once with an id such as `m1`.

| Parameter | Meaning |
|---|---|
| `command` | Shell command to run. Required. |
| `until` | JavaScript regex tested on each stdout and stderr line. The first matching line fires the monitor. |
| `stopOnMatch` | Kill the process when `until` matches. Default `false`. |
| `timeout` | Seconds before the monitor fires anyway and kills the process. Default 1800, maximum 21600. |
| `expectedSeconds` | Estimate of how long until the monitor fires. Controls cache warming, see below. |

The monitor fires on the first of these:

- the process exits,
- a line matches `until`,
- `timeout` passes.

If the process exits before the timeout, the monitor waits up to 300 ms for final output. A matching line in that output still counts; the timeout does not interrupt the drain.

The agent then gets a message with the monitor id, the reason (exit code, matched line or timeout), the elapsed time and the last 40 output lines. The message is sent as a follow-up, so it waits until the current run has no more tool calls. If the session is idle, it starts a turn.

Examples:

```text
monitor({ command: "gh run watch 123 --exit-status" })
monitor({ command: "tail -n 0 -F deploy.log", until: "Deployed|ERROR", stopOnMatch: true })
monitor({ command: "until curl -sf localhost:3000; do sleep 2; done", timeout: 300 })
monitor({ command: "sleep 600" })
```

The command runs with Pi's `shellPath` and `shellCommandPrefix` settings, like the built-in bash tool.

### `monitor_list`

Lists monitors with id, state, `until` pattern and command. It keeps up to 20 fired monitors whose processes have ended. Monitors with live processes remain listed even after they fire.

### `monitor_stop`

Kills a monitor's process and cancels its message. Use `{ id: "all" }` to stop every monitor.

## Sleep guard

The extension blocks a bash call when:

- its top-level `sleep` statements add up to more than 270 seconds, such as `sleep 600` or `npm test && sleep 5m`, or
- the whole command is a `while` or `until` loop whose body only sleeps (and maybe prints), such as `while ! curl -sf localhost:3000; do sleep 2; done`.

The block reason tells the model to use `monitor` instead. A bash call with a `timeout` of 270 seconds or less is never blocked.

Detection is conservative. It reads only the part of the command it can split without a shell parser, and stops at the first quote, `$`, parenthesis, brace, `<`, backslash or `#`. Commands that only mention sleep, such as `grep -r 'sleep 900' src`, `timeout 10 sleep 900` or `sleep 900 &`, are not blocked.

To change the limit, create `~/.pi/agent/configs/pi-monitor.json`:

```json
{ "sleepLimitSeconds": 600 }
```

## Cache warming

By default, Pi keeps the prompt cache warm while the session is idle only when it is worth it. Pi assumes a 15% chance that a request arrives in time. A pending monitor makes the next request near certain. So while a monitor is pending and the session is idle, the extension asks Pi to warm, if a cache miss costs more than a refresh.

If `expectedSeconds` says the monitor fires more than about 55 minutes from now, the extension does not force warming, because a cache entry cannot be kept that long. With no pending monitor, it leaves Pi's decision unchanged. Pi's own safety limits on warming still apply.

## Shutdown

Each monitor runs in its own process group. On session shutdown (quit, reload, `/new`, `/resume`, `/fork`), the extension kills every monitor process with its children.
