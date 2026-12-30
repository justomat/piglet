# @geraldi/pi-context

Claude Code `/context` for [Pi](https://pi.dev) (`@earendil-works/pi-coding-agent`): see what fills the current context window.

## Features

- **Usage summary:** model, context window, used tokens and percent (from Pi's own `getContextUsage()`), free space, and the auto-compaction threshold and reserve from your settings (including per-model overrides).
- **Breakdown by category:** system prompt base, context files (each `AGENTS.md` / `CLAUDE.md` listed with its path), skills, tool definitions of the active tools (name, description and JSON schema), and the messages in the context window, split into user, assistant, tool results, custom messages and compaction/branch summaries.
- **Largest items:** the largest tool definitions and the largest tool results, each tool result labelled with its path or command.
- **Visual bar and table:** a colored bar of the whole window (used categories, free space, auto-compaction buffer) and a table with tokens, percent of the window and item counts.
- **Reconciled with Pi:** the estimated sum is compared with the total Pi reports. The difference is shown as *Unattributed*.
- **Scrollable overlay:** opens a centered overlay in the TUI. Plain text in print and RPC mode.

## Install

```bash
pi install npm:@geraldi/pi-context
```

Then reload Pi with `/reload` or restart your session.

## Usage

```text
/context        # overlay with bar, table and largest items
/context json   # raw numbers as JSON
```

Overlay keys: `Esc`, `Enter`, `Space` or `q` closes; `↑` / `↓` (or `j` / `k`), `PageUp` / `PageDown` and `g` / `G` scroll.

## How the numbers are made

All category numbers are estimates. They use the same chars/4 heuristic as Pi's `estimateTokens`, not the provider's tokenizer.

- The total at the top is the number Pi reports: the input tokens of the last model response plus estimates for later messages. Right after a compaction, Pi does not know it until the next response, so `/context` shows the estimate instead.
- Messages are those in the current context window, with compaction applied (`buildSessionProjection()`), so messages before the latest compaction are not counted.
- The system prompt is Pi's current prompt (`getSystemPrompt()`). Context files and skills are counted only when they appear in it, and the rest is the base.
- Tool definitions are the active tools minus hidden declarations. A tool's size is its name, description and JSON schema.
- *Unattributed* is the reported total minus the estimated sum. It covers tokenizer differences, provider overhead, and prompt or tool changes made by other extensions per request (`before_agent_start`, `context`, `before_provider_request`), which `/context` cannot see. A negative difference means the chars/4 estimate is high.
- In a new session Pi reports 0 until the first request. The estimate then shows what that request will carry.

## Development

```bash
npm install
npm run check
```

## License

MIT
