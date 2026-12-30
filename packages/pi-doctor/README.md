# @geraldi/pi-doctor

Claude Code `/doctor` for [Pi](https://pi.dev). It checks your Pi install and config and tells you how to fix each problem.

## Install

```bash
pi install npm:@geraldi/pi-doctor
```

Or install the whole [piglet](../../README.md) collection.

## Use

```text
/doctor        grouped report with ✓ ok, + suggestion, ! warning, ✗ error and a fix for each problem
/doctor json   the raw results as JSON
```

In the terminal UI the report opens in an overlay. Scroll with `↑`/`↓`, `PgUp`/`PgDn`, `g`/`G`. Close it with `Esc`, `Enter` or `q`. In print and JSON modes Pi prints the text to stderr. In RPC mode it arrives as a notification.

## Checks

| Group | What it checks |
|---|---|
| Install | Pi version against the latest on npm (3 s timeout, skipped when `PI_OFFLINE` is set), Node against Pi's `engines`, and `git`, `rg`, `fd`, `python3` on `PATH` (Python 3.10 or later for pi-memory) |
| Settings | Global and project `settings.json` parse, deprecated keys, likely typos of Pi keys, user-only keys in project settings, project trust for the current folder |
| Extensions | Configured packages missing on disk, local package paths that do not exist, packages listed twice, a package installed alone and inside a collection such as `@geraldi/piglet`, duplicate command names (`/name:1`, `/name:2`), tool name collisions and built-in tools replaced by extensions |
| Skills | Skills with the same name (which copy wins and which are shadowed), invalid `SKILL.md` frontmatter, `-path` exclusions that no longer exist |
| MCP | Each server from `mcp.json` and from extensions: invalid entries, missing commands, disabled servers, connected servers with tool counts, servers with no tools yet |
| Models | `defaultProvider`/`defaultModel` and every `enabledModels` pattern resolve in the model registry and have credentials |
| Context | Size of each loaded `AGENTS.md`/`CLAUDE.md` (warns over 40k characters) and the estimated system prompt size |
| Suggestions | Optional third-party packages that work well with piglet and are not configured yet, each with its install command. They do not count as warnings, and `/doctor` never installs them |

Each check runs in parallel with its own timeout. A check that fails or hangs shows as a warning and the rest of the report still appears. The extension uses only the public extension API and file reads. It never prints secrets from `auth.json`.

Pi does not expose extension load errors to extensions, so `/doctor` cannot report an extension that failed to load. Pi shows those at startup.
