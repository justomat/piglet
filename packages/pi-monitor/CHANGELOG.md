# Changelog

## [0.1.0] - 2026-12-31

- Add the `monitor` tool: run a shell command in the background and wake the agent with a follow-up message when the process exits, a line matches `until`, or `timeout` passes. Optional `stopOnMatch` and `expectedSeconds`.
- Add `monitor_list` and `monitor_stop`.
- Block bash calls that sleep longer than 270 seconds or only run a sleep loop. Set the limit in `~/.pi/agent/configs/pi-monitor.json`.
- Keep the prompt cache warm while a monitor is pending and the session is idle.
- Kill all monitor processes on session shutdown.
