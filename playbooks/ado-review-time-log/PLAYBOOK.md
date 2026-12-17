---
id: ado-review-time-log
title: Log Azure DevOps review time from an agent without touching the user's browser
version: 1.4.0
technique: browser-automation
status: stable
requires: [node >= 22, bash, microsoft-edge, azure-devops signed-in browser profile]
applies_to: [azure-devops, microsoft-edge]
read_when: >
  The user needs review work audited or review time logged in Azure DevOps, and the agent must
  not open a window on, or take control of, the browser the user is working in.
tags: [azure-devops, time-log, review, cdp, headless, edge]
files:
  - scripts/start-browser.sh
  - scripts/stop-browser.sh
  - scripts/audit.mjs
  - scripts/stories-without-review.mjs
  - scripts/read-logs.mjs
  - scripts/write-logs.mjs
  - scripts/assign.mjs
  - scripts/set-parent.mjs
  - scripts/create-task.mjs
  - scripts/create-story.mjs
  - scripts/set-states.mjs
  - scripts/verify-logs.mjs
  - scripts/lib/cdp.mjs
  - scripts/lib/ado.mjs
  - references/private-browser.md
  - references/ado-rest.md
  - references/time-log-extension.md
  - references/review-workflow.md
  - references/case-study.md
  - references/assignment-spread.md
  - references/session-findings.md
  - references/testing.md
---

# Log Azure DevOps review time from an agent without touching the user's browser

Audit review work in an Azure DevOps project, propose a time-log plan, and — only after
approval — write review entries and close the work. The agent's browser is a **private
headless Edge on a copy** of the signed-in profile, driven over CDP: the user's own window,
focus, mouse, keyboard and screen are never used, and their live profile is never written.

Done means: every approved entry exists exactly once in the extension's ledger, every
touched work item carries the state you intended and nothing else changed, and the private
browser is gone.

## When to use this

- "Log my review time for the stories that are ready for review."
- "Which review tasks still have no time on them?"
- "Close the review tasks and move the stories on."
- Any Azure DevOps work that needs an authenticated browser session while the user is
  working in their own browser.

Not for: work the user can do in their own browser right now (ask them, do not take over);
bulk non-review administration; or writing time that was not actually worked — that is not a
procedure problem, it is a policy one, and the user decides.

## Prerequisites

- Microsoft Edge on the machine.
- A signed-in Azure DevOps profile in Edge (directory + label: read `Local State` →
  `profile.info_cache`; the label is not the directory name).
- `node` 22 or later (global `WebSocket`, so no npm packages), `bash`, `rsync`.
- The organisation and project names.
- A scratch directory the agent may write to.

## Steps

### 1. Preflight — resolve the profile, read only

```bash
jq -r '.profile.info_cache | to_entries[] | [.key, .value.name, .value.user_name] | @tsv' \
  "$EDGE_USER_DATA_DIR/Local State"
```

Pick the profile **by account e-mail**, never by label or folder name. Note which directory
holds it.

**Verify:** you can state, with evidence, which on-disk directory holds the signed-in account.

### 2. Start the private browser

```bash
scripts/start-browser.sh --source "$EDGE_USER_DATA_DIR" --profile-directory "<Profile 1>" \
                         --work-dir "<scratch>" --port 9222
```

It copies the profile read-only and launches a headless Edge with a CDP endpoint. Nothing is
opened on the user's screen.

**Verify:** the command prints `cdp-ready`, and
`curl -s http://127.0.0.1:9222/json/version` returns the Edge version.

### 3. Audit — what review work exists, and when it was reviewable

```bash
scripts/audit.mjs --org "<org>" --project "<project>" --state "Ready for Review"
```

Read-only. Reports the stories in the target state, their child Review tasks with state and
assignee, the state-change timeline of each story, the whole project's Review-task
population, and the orphans. Add `--with-logs` to read each task's existing entries.

Run it **without `--project`** first to list the project's names — the display label is
often not the project name, and `--project` needs the real one.

To find the other half of the picture — the stories that were never reviewed:

```bash
scripts/stories-without-review.mjs --org "<org>" --project "<project>"
```

Read-only. Lists every story with no Review child task, and every Review task that carries
no time. A story counts as reviewed only when a child task's **title** (the part before the
`|` separator) is "Review" — the description never counts.

**Verify:** the report shows the story states, the task states, and a timeline per story.

### 4. Propose — build the plan and get approval

Read `references/review-workflow.md` for the scheduling rules and the plan format, then
write a plan file:

```json
{ "org": "<org>",
  "entries": [ { "taskId": 155184, "project": "<project>", "date": "2026-12-03",
                 "minutes": 30, "type": "Review", "comment": "" } ] }
```

Compute the resulting daily load from the ledger, not from the tasks you happen to know
about. Show the user a table — date, task, minutes, daily total — and wait for approval.

**Verify:** the user approved the exact dates, tasks and minutes you are about to write.

### 5. Write — entries first, then assignment, then state changes

```bash
scripts/write-logs.mjs --plan plan.json            # add the entries
scripts/assign.mjs --org "<org>" --ids "<ids>" --me   # assign work items to the signed-in user
scripts/set-parent.mjs --org "<org>" --changes parents.json  # link a task to its parent story
scripts/create-task.mjs --org "<org>" --project "<project>" --spec spec.json  # create a Review task
scripts/set-states.mjs --org "<org>" --changes changes.json   # close tasks, move stories
```

`write-logs.mjs` skips a task that already carries an identical entry, so it is safe to
re-run. `assign.mjs` resolves the assignee from Azure DevOps itself — the signed-in user
through WIQL `@Me` — and never hard-codes a name; it changes **only** `System.AssignedTo`.
`set-states.mjs` changes **only** `System.State`. Both validate first and then verify
that title, state, assignee, parent, type and completed work did not move. Close a child
task before moving its parent story. A task moved to `Done` needs `CompletedWork`: log
the time first. `set-parent.mjs` adds only the hierarchy relation, and refuses a task
that already has a different parent.

When a story has **no** Review task but the review did happen, create the task first:
`create-task.mjs` copies the parent’s area path and iteration, links the new task to the
story, resolves the assignee from Azure DevOps, and refuses to create a second copy of a
task the story already has. Its `assignee` takes `@Parent` (the parent story’s own
assignee), `@Me`, or a display name, and its optional `estimate` is written to
`Microsoft.VSTS.Scheduling.OriginalEstimate`. Log the time on the new task, then close it —
a task moved to `Done` needs `CompletedWork`, and the log is what provides it.

**Verify:** both commands print one line per item and a summary with `failed: 0`.

### 6. Verify — two independent channels

```bash
scripts/verify-logs.mjs --org "<org>" --project "<project>" --ids "<ids>" \
                        --user "<display name>" --from 2026-11-01
```

The ledger (what the extension actually stored) and the REST fields (`System.State`,
`CompletedWork`, rev) must agree. Reconcile the totals and confirm no date falls on a
weekend, a holiday, leave, or in the future, and that no day exceeds the agreed cap.

**Verify:** every intended entry appears exactly once, every touched item shows the intended
state, and rev moved by one.

### 7. Cleanup

```bash
scripts/stop-browser.sh --work-dir "<scratch>"
```

Kills only an instance whose command line carries `--user-data-dir=<scratch>/profile`, then
deletes the scratch copy.

**Verify:** no process holds that `--user-data-dir`, and the scratch directory is gone.

## Variant: distributing a batch of stories across developers

The same private browser and the same `assign.mjs`, applied to a set of sibling stories
the user wants spread over several people. Read `references/assignment-spread.md` first —
it carries the relatedness rules, the identity traps and the "the board moves" rule.

```bash
scripts/assign.mjs --org "<org>" --ids "<ids>" --assignee "<name>" --dry-run
scripts/assign.mjs --org "<org>" --ids "<ids>" --assignee "<name>"
```

Leave every story that already has an assignee alone. Keep related stories with one
developer, spread the rest, and let the user correct the mapping — who works on which area
is theirs to decide, not yours to infer from history. Re-read the assignees immediately
before writing: developers assign work to themselves while you are deciding.

**An assignment request stays an assignment request.** Do not create Review tasks, log
review time, close tasks, or move stories on the strength of "these are ready for review" —
that is the review workflow, and the user asks for it separately. The same rule applies to
a story that appears in a list, a screenshot or a chat message: report what is there, and
let the user ask for the next step.

**Verify:** one call per person, each printing `failed: 0`, and a final re-read that shows
the approved tally, no unassigned story, and rev moved by exactly one on each written item.

## Variant: creating User Stories from merged pull requests

When work shipped as a pull-request pair — one PR in a service repo, one PR in the submodule
it pins — create **one User Story per pair**, so a story covers the change end to end.

```bash
scripts/create-story.mjs --org "<org>" --project "<project>" --spec spec.json --dry-run
scripts/create-story.mjs --org "<org>" --project "<project>" --spec spec.json
scripts/create-story.mjs --org "<org>" --project "<project>" --spec spec.json --verify-id <id>
```

The script resolves each assignee from Azure DevOps, refuses a title that already exists in
the project, and reads every created story back field by field. Put the PR links, the
findings the change closes and the deployment notes in the description; put the observable
outcomes in the acceptance criteria.

`--verify-id <id>` re-reads a story that already exists and checks it against the spec
field by field. It writes nothing — use it to re-verify a story created in an earlier
session, and to confirm a fix to the read-back itself.

Read the project's own conventions before writing — the iteration in use, the value area, the
priority, the story points and the title shape (`Module | — As a role, I want …, so that …`)
— and check that no story already covers the same work.

**Verify:** one line per story, `created: N, skipped: 0, failed: 0`, and a re-read that shows
the title, assignee, iteration, points and both text fields on every story. `--verify-id`
must print `verified: N, failed: 0`.

## Variant: adding the subtask trio to a story

A story in this organisation usually carries the trio **Build**, **Unit Testing** and
**Review** as child work items. Read the project own convention first - in Payments AI all
three are work item type `Task`, titled exactly that, with the area and iteration inherited
from the parent story, and the owner of the story holds all three.

```bash
scripts/create-task.mjs --org "<org>" --project "<project>" --spec trio.json --dry-run
scripts/create-task.mjs --org "<org>" --project "<project>" --spec trio.json
```

```json
{ "tasks": [ { "parent": 159875, "title": "Build", "assignee": "@Parent",
                 "state": "New", "estimate": 8 } ] }
```

`assignee` accepts `@Parent` (take the parent story own assignee - the common case),
`@Me`, or a display name resolved through WIQL. `estimate` is optional and is written to
`Microsoft.VSTS.Scheduling.OriginalEstimate`; omit it to leave the estimate empty. A parent
that already has a child with the same title is skipped, so a re-run creates nothing.

**Verify:** one line per subtask with its parent, title, assignee and estimate,
`created: N, skipped: 0, failed: 0`, and a re-read of the parent showing all three children
linked back to it.

## Guardrails

- The agent must not open a window on the user's display, take their focus, or drive their
  browser. Every browser action happens in the private headless instance.
- The agent must not write to the user's live browser profile. Copy it; `rsync` reads the
  source only.
- The agent must not write to Azure DevOps before the user approves the exact plan. A
  proposal is free; a write is not.
- The agent must not log time that was not actually worked, and must not add a second entry
  to a parent story to make a total look right.
- The agent must not kill a browser process it did not start. Match on
  `--user-data-dir=<scratch>/profile`.
- The user alone decides the business rules: how long a review takes, which days are worked,
  which dates are leave or holidays, and which state an item should end in. When a state name
  is ambiguous, ask — the cost of asking is a question, the cost of guessing is a wrong state
  on a live work item.
- The agent must not delete the last remaining time-log entry of a task without saying so.

## Verification

```bash
scripts/verify-logs.mjs --org "<org>" --project "<project>" --ids "<ids>" --user "<name>"
```

Expect: one entry per approved entry, `completedWork` matching the summed minutes, and the
intended state on every item you moved.

## Traps

- **The Time Log frame is invisible to the page.** It is a cross-origin OOPIF: absent from
  `Page.getFrameTree`, unreachable by the parent page's `evaluate`. Attach to it as its own
  target (`Target.getTargets` + `Target.attachToTarget`) and address it by `sessionId`.
- **REST inside that frame returns HTML.** The frame's origin is the CDN, not Azure DevOps.
  Run every REST call in the page context.
- **`TypeError: Cannot read properties of undefined (reading 'find')` on a write.** The
  extension loads its time types asynchronously from project ExtensionData. Wait for
  `timeTypes` before writing.
- **`Session with given id not found` right after a save.** The extension recreates its
  frame. The write probably landed — re-acquire the session and verify; re-writing would
  duplicate the entry.
- **A read returns the previous work item's rows.** A frame from the last work item can still
  be alive. Match the frame's own `workItemId` before trusting it.
- **"There is no time logged" on a first read.** The table fills asynchronously. Poll until a
  row has ≥ 5 cells.
- **A state transition has no date.** The revision that carries it reports
  `revisedDate = 9999-01-01`. Use `Microsoft.VSTS.Common.StateChangeDate`.
- **A duplicate entry that verifies fine in the UI.** The UI table and the work item field can
  disagree after a crash. Cross-check `CompletedWork` through REST, and reconcile against the
  ledger after any interrupted run.
- **The pivot summary is empty.** The Time Log Summary controls may never initialise; read
  the extension's document collection instead.
- **State names differ per project.** A Payments task closes with `Done`; a Payments AI task with
  `Closed`. When a transition is rejected, list the type's states instead of guessing
  (`/_apis/wit/workitemtypes/Task/states`).
- **Edge refuses `--remote-debugging-port` on the default profile directory.** Copy the
  profile; a symlink does not help.
- **A Review task with no ledger row but a non-zero `CompletedWork`.** Its work is
  already recorded in the field. Adding an entry recomputes the field from the ledger
  rows on that item and **overwrites** the recorded hours (1 h → 0.5 h for a 30-minute
  entry). Read `CompletedWork` first: non-zero means close the task, do not log on it.
- **`OriginalEstimate` is not the duration.** Every Review entry in this organisation is
  30 minutes, including on tasks estimated at 2 hours. Log 30 minutes unless the user
  explicitly asked for the estimates to be met (a Build/Unit Testing/Review subtask trio).
- **Two page-driving scripts must not run at once.** They share one browser target, and
  one script's navigation kills the other's evaluation context ("Inspected target
  navigated or closed"). Run them one at a time.
- **A revision under your own name may not be yours.** The signed-in identity is
  shared with the user's own browser session: while you are working, the user can edit the
  same item, and both revisions carry the same author. Attribute revisions by the fields
  they carry, not by the author — `assign.mjs` sends only `test /rev` and
  `add /fields/System.AssignedTo`, so anything else in a revision came from another
  session. Its post-write checks (`titleUnchanged`, `stateUnchanged`, …) are the proof.
- **The ledger holds more than one "reviewer.one" identity.** Entries exist under `reviewer.one`, `reviewer.one.unique` and `reviewer.one.alt` — three different `userId` GUIDs, only
  one of which is the signed-in user. Filter the ledger by `userId`, never by display name:
  a name filter can silently drop your own hours or import a colleague's.
- **A batch of sibling stories carries no "Related" link.** Their only relations are the
  shared parent and the child tasks, so "related" has to be read from the descriptions and
  acceptance criteria instead — see `references/assignment-spread.md`.
- **The board moves while you plan.** Developers assign work to themselves during the
  minutes you spend deciding: in one run three of five items were taken between the first
  read and the write. Re-read the assignees immediately before writing and drop anything
  that now has an owner.
- **Two accounts, one display name.** "dev.one" (dev.one@example.com)
  and "dev.two" (dev.two@example.com) are different accounts.
  `assign.mjs` resolves a name through WIQL and checks the display name, which both
  satisfy — check the resolved `uniqueName` against the account that already holds the
  sibling items.
- **A node script that never exits.** The CDP websocket keeps the event loop alive, so a
  one-off script hangs after it has done its work and its background task reports
  `failed`/timeout while the output file is complete. End one-off scripts with
  `process.exit(0)` and read the file rather than trusting the exit status.
- **The scratch directory can be wiped mid-session.** `/tmp` is cleared by the system
  sometimes: the scratch profile copy, the one-off scripts and the Edge process holding
  them all disappear, and CDP then refuses connections. Keep the scratch work directory
  out of `/tmp`; when it is gone, re-run `start-browser.sh` — it is idempotent and
  rebuilds the copy from the signed-in profile.
- **"Failed to fetch" from inside the page.** A transient route failure to
  dev.azure.com ("Connection reset by peer" from the shell) surfaces as a TypeError in the
  page context and as an empty read from `getWorkItems`. Check the route from the shell
  with `curl -4`/`curl -6`, then retry — it is not an expired session.
- **Two accounts can share a display name.** "dev.three" is both an AAD
  account (161 Payments AI stories) and an Contoso account (4), and a pending-bind identity shadows
  the AAD account's uniqueName, so the field write is refused as "ambiguous with …". Neither
  the account GUID nor the `aad.`/`msa.` descriptor is accepted ("unknown identity"), and the
  create endpoint takes only `application/json-patch+json`. Write the story first and set the
  assignee with a follow-up PATCH; if that is ambiguous too, use the uniqueName of an account
  that is not shadowed — and say which account was used.
- **The signed-in account may not be allowed to create tags.** `TF401289: The current user
  does not have permissions to create tags` fails the whole create. Drop the tag, and check
  whether the project uses tags at all before adding one.
- **Azure DevOps re-serialises stored HTML.** It adds spaces between tags and re-encodes
  text as HTML entities (`"` becomes `&quot;`), so a raw string comparison of a
  description reports a difference on every item whose text contains a quotation mark.
  Compare the decoded text content, not the markup — strip the tags first, then decode
  the entities, or an entity's own angle brackets are stripped as if they were a tag.
- **An empty read is not an empty result set.** `getWorkItems` returns
  `{items, skipped}`. Empty `items` with a non-empty `skipped` means the read failed;
  empty `items` with an empty `skipped` means the ids were wrong.
- **The private browser signs itself out on its own.** The `.visualstudio.com` session
  cookie lasts about twelve hours. When it lapses, every REST call in the page fails with
  `TypeError: Failed to fetch` - the same call without credentials answers `203`, and with
  them `401 TF400813` for the anonymous user. That is an expired session, not a route
  problem and not a bad sign-in: stop the private browser, start it again to re-copy the
  live profile, and read one work item to confirm the session is back before retrying.
- **A parent link is `Hierarchy-Forward` on the story.** The child carries
  `System.LinkTypes.Hierarchy-Reverse` and the parent carries
  `System.LinkTypes.Hierarchy-Forward`. Filtering the parent relations on
  `System.LinkTypes.Hierarchy` alone matches nothing and looks like a story with no
  children.

## Files

| Path | Purpose |
|---|---|
| `scripts/start-browser.sh` | copy the profile, launch the private headless Edge |
| `scripts/stop-browser.sh` | stop that instance and delete the scratch copy |
| `scripts/audit.mjs` | read-only: stories in a state, their Review tasks, timelines, orphans |
| `scripts/stories-without-review.mjs` | read-only: stories with no Review task, and Review tasks carrying no time |
| `scripts/read-logs.mjs` | read-only: the Time Log entries of specific work items |
| `scripts/write-logs.mjs` | add entries from a plan file (idempotent, `--dry-run`) |
| `scripts/assign.mjs` | assign work items to the signed-in user or a named person, changing nothing else |
| `scripts/set-parent.mjs` | link a task to its parent story, changing nothing else |
| `scripts/create-task.mjs` | create work items under a story - the Build / Unit Testing / Review trio - inheriting the parent’s area and iteration, with the assignee taken from the parent or from a name, and an optional estimate |
| `scripts/create-story.mjs` | create User Stories from a spec, with an identity resolved from ADO, a duplicate-title guard and a field-by-field read-back; `--verify-id` re-checks an existing story without writing |
| `scripts/set-states.mjs` | move work items to a state, changing nothing else |
| `scripts/verify-logs.mjs` | read-only: reconcile the ledger, daily totals and item fields |
| `scripts/lib/cdp.mjs` | CDP client, frame attachment, table reads |
| `scripts/lib/ado.mjs` | REST helpers: WIQL, work items, timelines, state patches |
| `references/private-browser.md` | why the private browser works, and how to drive it |
| `references/ado-rest.md` | the REST surface, WIQL, revision history, patching |
| `references/time-log-extension.md` | the extension's UI, save routine, ledger and behaviours |
| `references/review-workflow.md` | the review workflow, scheduling rules, verification |
| `references/case-study.md` | a full run with numbers, corrections and crash recovery |
| `references/assignment-spread.md` | distributing a batch of stories across developers: relatedness, identities, a moving board |
| `references/session-findings.md` | what the previous session found, per project (a dated snapshot) |
| `references/testing.md` | how this bundle was tested, and the output it produced |
