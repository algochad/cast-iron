# cast-iron — Forge

One pi plugin that bundles the whole toolchain, so `pi` behaves like your
Claude Code setup: sub-agents, plan mode, MCP, codemode, ponytail, OpenSpec,
the Nexum (Dialagram) router, the native MiniMax API provider with multi-key
rotation, the mcode runtime features ported to pi, the playbooks plugin, and
the CastIron look — a white-and-orange theme with the CASTIRON wordmark over
the welcome box.

`cast-iron` is a fork of
[`jhonburn-villamor/pdev`](https://github.com/jhonburn-villamor/pdev) targeting
the packaged pi 1.8.0. The `pi/` directory is a git submodule pointing at the
[`algochad/pi`](https://github.com/algochad/pi) fork of
[`earendil-works/pi`](https://github.com/earendil-works/pi). All of the
bundle's own extensions are native TypeScript/JS under `extensions/`; the
third-party plugins stay declared as npm dependencies.

Start a session with `castiron` (or its `forge` alias) and it comes up branded;
`pi` works the same, just without the wordmark.

```bash
pi install git:github.com/algochad/cast-iron   # from the cast-iron fork
pi install "$(pwd)"                            # from a checkout
git submodule update --init pi                 # optional: the pi fork source
```

Put the helper commands on `PATH` (`~/.local/bin` is already on it):

```bash
ln -sfn "$(pwd)/bin/forge.mjs" ~/.local/bin/castiron
ln -sfn "$(pwd)/bin/forge.mjs" ~/.local/bin/forge
ln -sfn "$(pwd)/bin/pdev.mjs"  ~/.local/bin/pdev
```

## Setup

Two follow-up steps keep pi quiet and give you models.

**1. Credentials.** The bundle registers the `nexum` router and the native
`minimax-api` provider (pi's built-in `minimax` provider stays untouched), but
neither works until it has a key:

```bash
/login nexum              # inside pi: paste a Dialagram key (dgr_…), validated against /v1/models
/login minimax-api        # inside pi: paste a MiniMax key for the multi-key mcode provider
pi auth login minimax --api-key   # pi's built-in MiniMax provider
```

`/minimax keys add <key> [name]` adds extra keys to the mcode-style rotation
pool without logging out; `MINIMAX_API_KEYS` accepts a comma/space separated
list as an alternative.

Both keys can also be migrated straight from an existing omp install:

```bash
omp auth export > /tmp/omp-creds.json
node -e '
const fs=require("fs"),H=process.env.HOME;
const c=JSON.parse(fs.readFileSync("/tmp/omp-creds.json","utf8")).credentials;
const map={nexum:"nexum","minimax-code":"minimax"};
const a=JSON.parse(fs.readFileSync(H+"/.pi/agent/auth.json","utf8"));
for(const [from,to] of Object.entries(map)){
  const hit=c.find(x=>x.provider===from);
  if(hit) a[to]={type:"api_key",key:hit.credential.key};
}
fs.writeFileSync(H+"/.pi/agent/auth.json",JSON.stringify(a,null,2)+"\n",{mode:0o600});
'
rm -f /tmp/omp-creds.json
```

**2. Turn off pi's built-in codemode and mcp.** The bundle ships replacements
(`@boozedog/pi-codemode` registers the `codemode` tool, `pi-mcp-extension`
registers `/mcp`). Pi skips its own copies, but prints a warning on every start.
Disabling them explicitly in `~/.pi/agent/settings.json` silences it:

```json
{ "extensions": ["-builtin:codemode", "-builtin:mcp"] }
```

**Theme.** The CastIron look applies the `forge` theme at startup (the theme
id stays `forge` for compatibility) — white text with orange accents — and pi
persists that choice, replacing the previous `theme` value in
`~/.pi/agent/settings.json`. Put `"theme": "omarchy-system"` back to revert, or
run `/forge look off`.

**Startup.** `"quietStartup": true` in the same file hides pi's list of loaded
skills, prompts and extensions, so a session opens on the CastIron banner alone.
`castiron`/`forge` turns it on for you if it is not set.

## Modes, agents and model roles

pdev runs in one of six modes. **Ctrl+Tab** cycles through them, `/pdev-mode <id>`
jumps to one, and `pi --pdev-mode ops` starts in one.

| Mode | Tools | Agent budget (defaults) | What it is for |
|---|---|---|---|
| `chat` | read-only | 1 session, no subagents | conversation only |
| `plan` | read-only | 1 session, **3 search agents** | design before you edit |
| `dev` | all | 1 session, **2 developer agents** | fixes, reviews, new code |
| `general` | all | 1 session, 2 developer agents | machine, environment, configuration |
| `ops` | all + confirm destructive | 1 session, **3 scan agents** | deploy, monitor, roll back |
| `secops` | all + confirm destructive | 1 session, **3 advanced search agents** | security work |

The budget is enforced, not advisory: a fourth parallel search agent in plan
mode is refused with the reason, and the session chat keeps working while its
subagents run. Every budget is configurable.

### The bundled agent types

pdev ships four pi-subagents agent types, so a mode's budget is meaningful:

| Role | Agent type | Tools | Purpose |
|---|---|---|---|
| developer | `pdev-developer` | all | implements one bounded change and verifies it |
| search | `pdev-search` | read, grep, find, ls | fast read-only parallel search |
| scan | `pdev-scan` | + bash (read-only) | services, logs, units, configuration |
| advanced | `pdev-advanced` | + bash (read-only) | dependencies, secrets, exposure |

In a mode with a budget, only the pdev agent types are allowed — the model is
told which ones, and anything else is refused.

### Model roles

`/conf` binds a model and an effort level to a role. The layout follows omp's
model roles: one `provider/model:effort` value per role.

```
/conf                              open the role table
/conf show                         print the role table
/conf role <session|mode> <value>  bind the session or a mode
/conf agent <role> <value>         bind an agent role
/conf budget <mode> <role> <n>     set a concurrency budget
/conf reset                        drop every override
```

```
Forge model roles:
  session      nexum/qwen-3.8-max:high      the live session model
  chat         —                            no agents
  plan         nexum/qwen-3.8-max-thinking:medium   3×search
  dev          —                            2×developer
  general      —                            2×developer
  ops          —                            3×scan
  secops       —                            3×advanced
pdev agent roles:
  developer    nexum/qwen-3.8-max:medium
  search       —
  scan         —
  advanced     —
```

A role without a model keeps the session's; a role without an effort keeps the
session's level. The picker only offers effort levels the chosen model
actually supports, so a role cannot be bound to a level the provider would
silently drop.

### Effort per role

`/effort` sets the effort level on its own, without touching the model:

```
/effort                        pick the level for the current model
/effort <level>                set the session's level
/effort mode <mode> <level>    set a mode's level
/effort agent <role> <level>   set an agent role's level
/effort show                   print every role's level
```

pi's own `/thinking` changes the level of the running session and forgets it
on the next start. `/effort` binds the level to a role instead: it lands in
`pdev.json`, so it survives a restart, and a mode or an agent role that names
no level keeps the session's. Only the levels the role's model actually
supports are accepted — `/effort medium` on a model without it is refused
instead of being silently clamped.

A mode that names its own level wins over the session's, and the live session
keeps the mode's level until the mode changes.

### Effort levels

`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` — pi's
levels. What they do depends on the provider:

| Provider | How the effort is sent |
|---|---|
| `nexum` (the router) | `reasoning_effort` on the OpenAI-compatible request |
| `minimax` (pi's built-in) | `thinking.budget_tokens` on the Anthropic request (1k/2k/8k/16k) |
| `zai` (pi's built-in) | `thinking` + `reasoning_effort` |

Two things about the router are worth knowing:

* The router's `*-thinking` model variants reason; the plain ones ignore the
  effort level entirely. `off` does not switch reasoning off on a `*-thinking`
  variant — pick a plain variant for that.
* The provider declares `supportsReasoningEffort` explicitly. Left to pi's
  URL-based auto-detection it would be off for `dialagram.me`, and the effort
  level would be accepted by pi and then dropped before the request went out.

Set `PDEV_NEXUM_BASE_URL` to point the router at another gateway or a mock.

## What is in the bundle

| Plugin | What it gives you |
|---|---|
| [`@tintinweb/pi-subagents`](https://github.com/tintinweb/pi-subagents) | Claude Code style sub-agents, parallel runs, fleet view, custom agent types, workflows |
| [`@narumitw/pi-plan-mode`](https://pi.dev/packages/@narumitw/pi-plan-mode) | Codex style `/plan` mode: explore, write a plan, review it, approve before edits |
| [`pi-mcp-extension`](https://github.com/irahardianto/pi-mcp-extension) | MCP client: stdio, SSE, streamable HTTP, OAuth 2.1 |
| [`@boozedog/pi-codemode`](https://github.com/boozedog/pi-codemode) | codemode: one typed `execute_tools` call instead of many small tool calls |
| [`@dietrichgebert/ponytail`](https://github.com/DietrichGebert/ponytail) | ponytail: the lazy senior dev ruleset, on by default at `full` |
| [`openspec-pi`](https://github.com/tobias-weiss-ai-xr/pi-openspec) + [`@fission-ai/openspec`](https://github.com/Fission-AI/OpenSpec) | spec-driven development: `/ospec`, `/opsx-*` prompts, official OpenSpec skills and the OpenSpec CLI itself |
| [`billion-context-pi`](https://github.com/ranxianglei/billion-context-pi) | context compression: model-driven layered summaries with `compress`, `decompress`, `search_context` and a high prefix-cache hit rate |
| pdev providers | `nexum` — the Dialagram router, live model discovery, `/login nexum` |
| pdev minimax (native) | `minimax-api` — MiniMax Code's Anthropic-compatible provider: global/CN regions, multi-key pool with cooldown and retry probing, Retry-After tracking, relay headers, per-model context overrides, `/minimax` |
| pdev mcode runtime (native) | `session_store`/`session_load`, runaway/repetition guard, `/goal`, `/btw`, `/review`, `/mcode` status |
| CastIron look | the `forge` theme (white with orange accents), the CASTIRON wordmark, spinner verbs, terminal title |
| pdev playbooks | the MiniMax playbooks plugin ported to pi: `playbook-reader`, `playbook-author` and the three built-in playbooks |
| pdev modes | six modes (chat, plan, dev, general, ops, secops) with Ctrl+Tab cycling, per-mode agent budgets and the bundled `pdev-*` agent types |
| pdev model roles | `/conf` binds a model and an effort level to the session, a mode or an agent role; `/effort` sets the effort alone |

Everything is one installable package. The third-party plugins are declared as
dependencies and loaded from the package's own `node_modules`, so
`pi list` shows a single entry and `pi update --extensions` keeps it current.

## Providers

```bash
/login nexum     # paste a Dialagram key (dgr_…); it is validated against /v1/models
```

* `nexum` serves every model the router fronts (DeepSeek, Qwen, Meta Muse, MiniMax, …).
  The catalog is discovered live from `GET /v1/models` and cached for offline starts;
  a static fallback list keeps the provider usable when the router is unreachable.
* `NEXUM_API_KEY` is used as a fallback when nothing is stored.
* MiniMax itself is pi's built-in provider (`minimax`, direct API, `MINIMAX_API_KEY`);
  the bundle does not shadow it. MiniMax models the router fronts are reachable
  through `nexum` as well.

### MiniMax API (mcode) provider

`extensions/minimax.ts` adds `minimax-api`, an Anthropic-compatible provider
ported from MiniMax Code. It uses the same global/CN endpoints as pi's built-in
provider but adds mcode's BYOK behaviour:

* **Regions and base URL** — `MINIMAX_REGION=global|cn`, or
  `/minimax region global|cn`. `MINIMAX_BASE_URL` / `MINIMAX_API_BASE_URL` (or
  `/minimax base-url <url>`) overrides the endpoint, e.g. for a relay.
* **Multiple keys** — keys are collected in precedence order: stored
  `/login minimax-api` key, `MINIMAX_API_KEYS`, `MINIMAX_API_KEY`, then
  `pdev.json` `minimax.apiKeys`. Duplicates are dropped and `${ENV_VAR}`
  references resolve from the environment. Refused keys (401/403), quota
  errors (402, quota-worded 429/5xx) and rate limits (429) rest in an in-memory
  pool with exponential backoff; the pool rotates to the next healthy key,
  probes the earliest resting one when all are resting, and honours
  `Retry-After` / `retry-after-ms` / HTTP-date reset headers when longer than
  the fallback cooldown.
* **Relay headers** — `MINIMAX_RELAY_HEADERS` (JSON object) and
  `minimax.relayHeaders` in `pdev.json` are applied to outgoing `minimax`,
  `minimax-cn` and `minimax-api` requests.
* **Context overrides** — `minimax.modelContextLimits` in `pdev.json` (or
  `/minimax limit <modelId> <tokens>`) changes a model's context window.

```
/minimax                         show provider status, keys, rests, last response
/minimax keys list
/minimax keys add <key> [name]
/minimax keys remove <id|name|index>
/minimax keys clear
/minimax region global|cn
/minimax base-url <url|default>
/minimax header <name> <value|->   add/remove a relay header
/minimax limit <modelId> <tokens|0>
```

The key pool is in memory per pi process. Retry/rate-limit status is tracked
from provider responses and shown by `/minimax` and `/mcode`; pi itself still
owns the actual request retry loop.

## mcode runtime features

`extensions/mcode.ts` ports a pragmatic subset of MiniMax Code's runtime ideas
as native pi extensions:

* **Session store/load** — tools `session_store` and `session_load` keep named
  JSON values out of prompt history and persist them as custom session entries
  so they survive reload/resume.
* **Runaway guard** — watches a run for identical tool calls with identical
  arguments, repeated identical results, repeated error families (numbers and
  ids normalised) and A-B-A-B action cycles. At the threshold (default 3,
  `mcode.guardAfterOccurrences` in `pdev.json`, `0` disables) it sends a
  steering reminder instead of silently looping. Signals are listed by
  `/mcode`.
* **`/goal <tokens> <objective>`** — bounded autonomous objective with a token
  budget (`80k`, `1m`, or a plain number; default `mcode.defaultGoalBudget`).
  The active goal is added to the system prompt, usage is tracked from
  assistant responses, a warning fires at 75%, and the budget exhaustion stops
  the run with a steering message. `/goal off` clears it.
* **`/btw <question>`** — side question answered against a compact excerpt of
  the current conversation without adding to the main transcript (single
  model completion, no tools).
* **`/review`** — asks the current model to review the local git diff against
  `HEAD`.
* **`/mcode`** — runtime status: guard counters/signals, active goal, session
  store size, MiniMax key pool and last retry-after state.

Not ported verbatim: mcode's PTC `run_code` sandbox and script cache, its
media/413 recovery and the full multi-provider compaction pipeline. Pi's own
built-in tools/compaction and `billion-context-pi` cover those instead.

Model roles:

```yaml
# ~/.pi/agent/settings.json
{
  "defaultProvider": "nexum",
  "defaultModel": "qwen-3.8-max",
  "defaultThinkingLevel": "high"
}
```

## Modes

pdev ships six operating modes. Each one decides which tools the agent may use
and what guidance it gets.

| Mode | Tools | Use it for |
|---|---|---|
| `chat` | read only, no shell | conversation; the agent cannot change anything |
| `plan` | read only, no shell | planning: design and get approval before edits (OpenSpec propose + the plan-mode plugin) |
| `dev` | everything | bug fixes, code review, building from scratch — spec-driven |
| `general` | everything | machine, environment and configuration work |
| `ops` | everything, destructive commands need confirmation | deployment, monitoring, rollback, infrastructure |
| `secops` | everything, destructive commands need confirmation | security work on code and infrastructure |

```
/pdev-mode            # pick a mode
/pdev-mode plan       # switch by name
pdev mode general     # same thing, through the bundle command
pi --pdev-mode ops    # start in a mode
```

The mode is remembered in `~/.pi/agent/pdev.json`. In `chat` and `plan` the
edit, write and shell tools are removed from the model and anything that slips
through is blocked, so the agent cannot modify the machine.

## The CastIron look

* the `forge` theme id: white text with orange accents (the old `claude-code`
  themes ship along as alternates)
* the CASTIRON wordmark in the welcome box — orange C, white letters, orange frame
* the terminal title reads `✻ CastIron · <cwd>` by default
* the ✻ spinner with rotating verbs, the terminal title, the hidden thinking label

```
/forge look off      # turn the chrome off, keep everything else
/forge look on
```

Settings live in `~/.pi/agent/pdev.json`.

## ponytail

ponytail ships with the bundle and is on by default at `full`.

```
/ponytail              # show or switch the level
/ponytail ultra
/pdev ponytail off     # persist a different default
```

## OpenSpec

The OpenSpec CLI ships inside the bundle, so no global install is needed:

```bash
openspec init --tools pi   # in a project that should use spec-driven development
```

Set `PDEV_OPENSPEC=global` (or `"openspec": { "preferGlobalCli": true }` in
`pdev.json`) to prefer a globally installed CLI.

## CastIron — pi, rebranded

The bundle brands the session as **CastIron**: the welcome box, the terminal
title and the status bar say CastIron.

```bash
castiron              # start a session
castiron "fix the build"
castiron --continue
forge                 # backward-compatible alias
```

`castiron` (and `forge`) is a launcher around `pi`; it sets the brand and
refuses to start when the bundle is not registered in pi's settings. Rename it
with:

```
/pdev brand MyAgent
```

The brand lives in `~/.pi/agent/pdev.json` (`"brand": "CastIron"` by default;
`CASTIRON_BRAND` or `PDEV_BRAND` overrides it for one launch).

## The pdev CLI

```bash
pdev list      # every bundled plugin and its installed version
pdev doctor    # check pi, the bundle, the providers and the CLI
pdev install   # the command that installs this bundle into pi
```

## Notes

* `@boozedog/pi-codemode` is an archived project (last release 0.5.1, built
  against the older `@mariozechner/*` 0.73 API). It loads on pi 1.10 and takes
  over the `codemode` tool, so pi's built-in codemode steps aside. It stays
  opt-in: start pi with `--codemode`.
* `pi-mcp-extension` replaces pi's built-in MCP support (pi skips
  `builtin:mcp` automatically). Configure servers in `~/.pi/agent/mcp.json`.
* The playbooks plugin is a port of the MiniMax plugin; the playbooks themselves
  are unchanged, except for `mcode-to-pi-session-migration`, which is new: it
  migrates MiniMax Code conversations into native pi sessions.
* The MiniMax API provider and mcode runtime extensions are native
  reimplementations of ideas from
  [`MiniMax-AI/minimax-code`](https://github.com/MiniMax-AI/minimax-code) (MIT);
  see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
* `pi/` is a git submodule for the `algochad/pi` fork. The plugin runs against
  the installed pi 1.8.0; the submodule is reference source for the fork, not a
  build dependency of the npm package.
* `billion-context-pi` is the in-process variant of billion-context (no proxy to
  start). Its native proxy mode (`bili plugin install pi`) is mutually exclusive
  with it — both active means double compression, so the bundle ships only the
  in-process one.

## License

MIT for the cast-iron/pdev code. The bundled plugins and the MiniMax Code
inspired modules keep their upstream licenses and attribution — see
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
