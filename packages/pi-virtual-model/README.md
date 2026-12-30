# pi-virtual-model

A pi package that adds virtual models. A virtual model is a selectable model that picks a real (physical) model for each request. It uses pi's native `pi.registerVirtualModel()` API (pi 1.12+). The package does no authentication: each request goes to a physical model through that model's own provider and credentials.

Virtual providers start with `~`, so you can tell them apart from real providers in `/model`, `--model`, and `enabledModels`.

## What you get

**`~latest/<family>` for every model family.** The package groups every model that has credentials into families, across all providers, and registers one `~latest` model per family:

| Virtual model | Routes to (example) |
|---|---|
| `~latest/claude-opus` | `anthropic/claude-opus-5-6` |
| `~latest/claude-fable` | `ais/claude/fable-5-2` |
| `~latest/gpt-astra` | `openai-codex/gpt-6.3-astra` |
| `~latest/deepseek-flash` | `ais/deepseek/v4.1-flash-1204` |

**Custom virtual models** from a config file, for example `~cheap/deepseek-latest` or a `~virtual/smart` model that falls back to GPT when Claude fails.

## Install

```bash
pi install npm:@geraldi/pi-virtual-model
```

To try it first: `pi -e npm:@geraldi/pi-virtual-model`.

The first session after install discovers the families and writes them to `<agent-dir>/pi-virtual-model.cache.json`. From then on the `~latest` models exist at startup, so `--model '~latest/claude-opus'` and `enabledModels` entries work. In the very first session, use `/virtual-models` or open `/model` after startup.

Quote the name in a shell: `'~latest/...'`. An unquoted leading `~` can trigger tilde expansion.

## How a family and "latest" are found

The model ID is split into a family, a version, and an optional snapshot date. For an ID with `/`, the slashes count as `-`, so `ais/claude/fable-5-2` and `anthropic/claude-fable-5-2` are the same family.

| Model ID | Family | Version | Date |
|---|---|---|---|
| `claude-opus-5-5` | `claude-opus` | 5.5 | |
| `gpt-6.3-astra` | `gpt-astra` | 6.3 | |
| `deepseek-v4.1-flash-1017` | `deepseek-flash` | 4.1 | `1017` (MMDD) |
| `claude-haiku-4-5-20251001` | `claude-haiku` | 4.5 | `20251001` |
| `gpt-4o-2024-08-06` | `gpt-4o` | | `20240806` |
| `kimi-k3` | `kimi` | 3 | |
| `o4-mini` | `o-mini` | 4 | |

Number tokens with 4, 6, or 8 digits that form a valid date are snapshot dates, not versions. This includes 4-digit dates such as `1204`. IDs that contain `latest` are skipped.

The newest model is chosen in this order:

1. The highest version wins: `5-5` > `5` > `4-8`, and `6.10` > `6.9`.
2. For the same version, an undated ID wins over a dated snapshot, because the undated ID is the provider's rolling alias.
3. Among snapshots, the newer date wins. A 4-digit date has no year, so mixed date lengths compare month and day only.
4. A remaining tie between providers goes to the provider that sorts first. To control this, set `preferProviders`.

## Routing rules

- **A new user message** goes to the newest model of the family. Use pins to hold a version.
- **Tool follow-ups and retries** stay on the model that handled the turn. Prompt caches and thinking signatures stay valid.
- **Fallback providers** (`latest.fallbackProviders`, for example `["ais"]`) are used only when no other provider can serve the family, or when the others are blocked.
- **Limits and outages fail over.** If a request through a virtual model fails with a usage limit, quota, rate limit, 429/503/529, or overload error, that provider is skipped for `cooldownMinutes` (default 15). pi does not retry subscription limits by itself, so the error text is rewritten into a retryable message, and pi's own retry goes to the next provider. The original error is kept in the message field `piVirtualModelError`.
- **A model your account cannot use** (for example a 404 `not_found_error`, even though the catalog lists the model) is skipped for 24 hours. Only that model is skipped, and the retry goes to the next newest version. The block is saved in the cache file, so later sessions skip the model too.
- **No model with credentials:** the request fails with `No <family> model with credentials`.
- **A changed target** shows a notice in interactive mode: `~latest/claude-opus now routes to …`.

## Configuration

The optional file `<agent-dir>/virtual-models.json` (normally `~/.pi/agent/virtual-models.json`) controls the package. It is read at startup and on `/reload`.

```json
{
  "latest": {
    "enabled": true,
    "providers": ["*"],
    "exclude": ["*/*-preview"],
    "minMembers": 1,
    "fallbackProviders": ["ais"],
    "cooldownMinutes": 15,
    "notifyOnChange": true
  },
  "pins": {
    "~latest/claude-opus": "ais/claude/opus-5-5"
  },
  "models": [
    { "provider": "~cheap", "id": "deepseek-latest", "targets": ["ais/deepseek/*"] },
    {
      "id": "smart",
      "name": "Smart",
      "targets": ["~latest/claude-opus", "~latest/gpt-astra"],
      "strategy": "fallback"
    },
    { "provider": "~fast", "id": "sol", "targets": ["~latest/gpt-sol"], "thinkingLevel": "low" }
  ]
}
```

| Key | Meaning |
|---|---|
| `latest.providers` | Provider globs to scan. The default is every provider with credentials. |
| `latest.exclude` | `provider/model` globs that `~latest` ignores. |
| `latest.minMembers` | Smallest family that gets a `~latest` model. |
| `latest.preferProviders` | Provider globs in priority order. If a preferred provider has the family, only that provider's models count. |
| `latest.fallbackProviders` | Provider globs used only when no other provider can serve the family, or after a failure. Also applies to custom models. |
| `latest.cooldownMinutes` | How long a provider is skipped after a limit or availability error. |
| `pins` | `~latest/<family>` mapped to a fixed target. |
| `models[].provider` | Provider the model is listed under. A missing `~` is added. The default is `~virtual`. |
| `models[].targets` | Tried in order. A target is a `provider/model-id`, a `~latest/<family>`, or a glob. A glob such as `openai-codex/gpt-*-astra` picks the newest match. |
| `models[].strategy` | `first` (default) uses the first target that resolves. `fallback` also moves to the next target when pi retries a failed request. |
| `models[].thinkingLevel` | Forces this thinking level on every request. |
| `models[].thinkingLevels` | Levels offered for selection. The default is the union of the targets' levels. |
| `subagentAliases` | Default `true`. Keeps `modelResponseAliases` in the pi-subagents config up to date. See below. |

## pi-subagents model check

[pi-subagents](https://github.com/nicobailon/pi-subagents) checks that a child ran the model it was launched with. A child placed in a Rex or Herdr tab (`machine: "local"`) reports the physical model ID, such as `claude-opus-5-5`, not `~latest/claude-opus`, so the check fails with `model_verification_failed`.

To prevent this, each sync writes `modelResponseAliases` into `<agent-dir>/extensions/subagent/config.json`. Every virtual model gets the IDs of all models it can route to: all members of a `~latest` family, and the resolved targets of a custom model. The package owns only keys that start with `~`. It replaces them as a set, so removed models disappear, and keeps every other key and setting. It writes nothing when the `extensions/subagent` folder does not exist, when the file is not valid JSON, or when the content is unchanged. Set `"subagentAliases": false` to turn this off.

## Commands

- `/virtual-models` lists every virtual model and its current target.
- `/virtual-models refresh` refreshes the provider catalogs first.

## Tests

```bash
npm test   # Node.js 22.18+; the tests import .ts directly
```

## Limitations

- `~latest` models appear at startup only after one session has written the cache. A family that is new since the last session appears after the session starts.
- Families come from name parsing. An unusual ID (for example `gpt-4o` without a date) has no version and is skipped. Pin it or use a custom model with an exact target.
- The agent directory comes from `PI_CODING_AGENT_DIR` or `~/.pi/agent`. The `--agent-dir` flag is not detected.
- After a virtual model is removed, pi falls back to the physical model that answered last.
