# Playbook format

## Anatomy

```
<playbook-id>/
  PLAYBOOK.md        entry point: front-matter, purpose, steps, guardrails, verification
  playbook.json     machine-readable manifest (same ids as the front-matter)
  steps/            optional: one file per long step
  scripts/          optional: runnable helpers
  references/       optional: deep detail, loaded on demand
  templates/        optional: copyable starting points
  examples/         optional: worked examples
```

- The directory name is the playbook id: lowercase, hyphenated.
- `PLAYBOOK.md` is the only file every reader must read. Everything else is optional and
  loaded on demand.

## PLAYBOOK.md front-matter

```yaml
---
id: agent-session-migration          # matches the directory name
title: Migrate Codex and oh-my-pi conversations into MiniMax Code
version: 1.0.0                      # semver; bump on any behavioural change
technique: migration                # free-form category: migration | diagnosis | release | ...
status: stable                       # stable | draft | deprecated
requires: [node, bash, sqlite3]     # tools the machine must have
applies_to: [minimax-code]          # products / runtimes this works on
read_when: >                        # when to reach for it
  The user wants another agent's conversations imported into MiniMax Code.
tags: [migration, codex, omp]
files:                               # the interesting files, for a reader deciding what to open
  - scripts/install.mjs
  - references/format-reference.md
---
```

| Key | Required | Notes |
|---|---|---|
| `id` | yes | Directory name, lowercase-hyphenated |
| `title` | yes | One line, imperative-ish |
| `version` | yes | semver; readers should note it |
| `technique` | yes | The single technique this playbook covers |
| `status` | no | `stable` (default), `draft`, `deprecated` |
| `requires` | no | Tool names a reader should check before starting |
| `applies_to` | no | Products the procedure targets |
| `read_when` | no | One sentence that helps a reader route to the right playbook |
| `tags` | no | Search tags |
| `files` | no | The files worth opening, so a reader does not scan the tree |

## playbook.json

The same facts, machine-readable — so tooling can list, filter and check playbooks without
parsing prose.

```json
{
  "schemaVersion": 1,
  "id": "agent-session-migration",
  "title": "Migrate Codex and oh-my-pi conversations into MiniMax Code",
  "version": "1.0.0",
  "technique": "migration",
  "status": "stable",
  "requires": ["node >= 18", "bash", "sqlite3"],
  "applies_to": ["minimax-code"],
  "tags": ["migration", "codex", "omp"],
  "entry": "PLAYBOOK.md",
  "files": [
    { "path": "scripts/install.mjs", "kind": "script", "purpose": "applies a bundle to a v2 data directory" }
  ],
  "steps": ["preflight", "convert", "validate", "hand-off", "verify"],
  "verification": {
    "command": "node scripts/verify.mjs <v2-dir>",
    "expect": "imported ok: N, failed: 0"
  }
}
```

Keep `id`, `title` and `version` identical to the front-matter. If they ever disagree, the
JSON is the machine truth and the front-matter is a bug.

## Where playbooks live

| Scope | Location |
|---|---|
| Built into a plugin | `<plugin>/playbooks/<id>/` |
| User-level | `~/.minimax/playbooks/<id>/` |
| Project-level | `<workspace>/.playbooks/<id>/` |
| Inside a skill | `skills/<name>/playbooks/<id>/` |
| Shared | a git repo, a tarball, a plugin marketplace entry |

A plugin that ships playbooks lists them in `plugin.json` only indirectly — the skills array
points at skills; playbooks live beside it and are discovered from the plugin root.
