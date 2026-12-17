---
name: playbook-author
description: >
  Design and author technique playbooks — versioned file bundles that capture one repeatable
  procedure so another agent can repeat it on another machine. Use when the user asks to
  write, package, standardise or share a procedure as a playbook, or wants an existing
  workflow turned into one.
descriptions:
  zh-Hans: '设计并编写技术 Playbook（可复现操作的文件包）。'
---

# Authoring a playbook

A playbook captures **one technique** so that it can be repeated — by another agent, on another
machine, months later — without rediscovering the traps. The value is not the procedure: it
is the *procedure plus everything that was learned while doing it*.

The format is specified in `references/playbook-format.md` (the same reference the reader
skill uses). `templates/` holds a scaffold to copy.

## When a playbook is the right artifact

| Situation | Right artifact |
|---|---|
| One-shot answer, no repetition | Just do it |
| A rule the model should apply on a trigger | A **skill** (one instruction file, description-triggered) |
| A repeatable procedure with steps, scripts and a verification | A **playbook** |
| A procedure the *user* must run | A playbook with a hand-off step, plus the command |

If the work happens once and will never be repeated, a playbook is overhead — say so and do
the work.

## The seven rules that make a playbook good

1. **No machine-specific absolute paths.** Scripts take paths as arguments. A playbook that
   hardcodes `/home/someone/.config` breaks on the next machine and cannot be tested
   anywhere else.
2. **Separate what the agent may do from what only the user may do.** State it as an explicit
   guardrail. If a runtime protects its own state, the playbook builds the artifact and hands
   the user one command — it does not hunt for a way around the guardrail.
3. **Make every step verifiable.** Each step states how you will know it worked (a command, an
   observable state). A playbook without a verification step is a guess.
4. **Record the traps.** The traps section is the highest-value part of the whole file: every
   surprise you hit, what it looked like, and why the obvious fix was wrong.
5. **Keep the entry point short.** `PLAYBOOK.md` holds the route, not the knowledge. Deep
   detail goes to `references/` so a reader loads it only when the step needs it.
6. **Be idempotent by design.** If the procedure writes anything, give it a stable identity
   (a derived id, a dedupe key) so running it twice produces one result, not two. Say how.
7. **Test it away from the target.** Build a scratch copy of whatever you are about to change,
   run the procedure against it, and only then hand over. A procedure you have only ever run
   against the live thing is untested.

## Authoring workflow

1. **Write the procedure as you would do it**, step by step, in a scratch note.
2. **Collect the traps** as you hit them — do not defer this to the end.
3. **Draft `PLAYBOOK.md`**: front-matter, purpose, when to use, steps, guardrails,
   verification, traps, then the references.
4. **Extract scripts** for anything mechanical. Give them arguments, exit non-zero on failure,
   and print a one-line summary of what they changed.
5. **Write `playbook.json`** with the same ids and version.
6. **Run the checklist** below, then test the playbook end to end against a scratch copy.
7. **Package it**: a tarball for a single machine, a git repo for shared use, or a plugin when
   it should arrive as a built-in playbook with skills beside it.

## Packaging as a plugin

When a playbook should ship with skills that teach agents to use it, put it in a plugin:

```
<plugin>/
  .minimax-plugin/plugin.json     # manifest; "skills" lists the SKILL.md paths
  skills/<skill-name>/SKILL.md    # the skills
  playbooks/<id>/                 # the built-in playbook
```

The same bundle as a pi package:

```
<package>/
  package.json                   # manifest; "pi": { "skills": ["./skills"] }
  skills/<skill-name>/SKILL.md   # the skills
  playbooks/<id>/                # the built-in playbook
```

The plugin's manifest declares the skills; the playbooks sit beside them and are discovered
from the plugin root. A reader skill should tell readers where built-in playbooks live — the
plugin root is two levels above `skills/<name>/`.

## Pre-publish checklist

- [ ] Every script takes paths as arguments; none hardcodes a machine path.
- [ ] Every step has a stated verification.
- [ ] The guardrails section says explicitly what the agent must not do.
- [ ] The traps section is populated — an empty one means the procedure was not really tested.
- [ ] Idempotency is stated and implemented (stable ids / dedupe keys).
- [ ] `playbook.json` and the front-matter agree on id, title and version.
- [ ] The whole playbook ran against a scratch copy, and the run output is recorded.
- [ ] Version bumped if anything changed since the last release.
