# Authoring rules, in detail

## Front-matter, exactly

```yaml
---
id: <directory-name>
title: <one line>
version: <semver>
technique: <category>
status: stable | draft | deprecated
requires: [<tool>, ...]
applies_to: [<product>, ...]
read_when: >
  <one sentence that routes a reader to this playbook>
tags: [<tag>, ...]
files:
  - <path worth opening>
---
```

`read_when` is the routing sentence. Write it for someone who has the symptom, not for
someone who already knows the technique: "The user wants another agent's conversations
imported into MiniMax Code", not "this playbook is about migration".

## Step shape

Each step says what to do, how to do it, and how you will know it worked:

```markdown
### 3. Validate against a scratch store

Run `<script> --target <scratch>`. A scratch store is one the app itself created, so the
schema you insert into is the app's own contract.

**Verify:** the verifier prints `imported ok: N, failed: 0`, and the session count is
unchanged after a second run.
```

## Guardrails section

Always present, even when it says "none":

```markdown
## Guardrails

- The agent must not write to the runtime's own state directory. Build the artifact in a
  neutral directory and hand the user one command.
- Do not modify the source data. Read only.
```

A guardrail is a *decision* the reader inherits. Write it as a decision, not as advice.

## Traps section

One entry per surprise: symptom, cause, fix. This is what saves the next agent an hour.

```markdown
## Traps

- **Search looked broken.** The app tokenizes titles as one token per character of the
  *lowercased* text, so an uppercase title never matches a lowercase query. Lowercase before
  tokenizing.
- **The thread index pointed at a file that does not exist.** Older rollouts are zstd
  compressed and the index records the plain path. Try the `.zst` suffix as a fallback.
```

## Scripts

- Take every path as an argument; never default to a machine path.
- Print what they changed, one line per item, and a final count.
- Exit non-zero when a step fails; roll back partial writes where that is possible.
- Be idempotent, and say how, in the script's own header comment.
- Keep them small enough to read in one sitting. If a script grows past that, it is doing two
  jobs.

## Versioning

`version` is semver and covers the *procedure*, not the writing:

- patch — wording, comments, a fixed typo;
- minor — a new optional step, a new flag, an extra source supported;
- major — the procedure changed shape (different artifacts, different order, different
  preconditions).

Bump the version whenever a reader following the old text would get a different result.
