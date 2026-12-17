# The review workflow, end to end

## 1. Find the review work

```
SELECT [System.Id] FROM WorkItems
WHERE [System.TeamProject] = '<project>' AND [System.WorkItemType] = 'Task'
  AND [System.Title] CONTAINS 'Review'
```

Query the **whole project**, not only the children of the stories you are interested in:
orphaned Review tasks (no parent link at all) are invisible to a parent-scoped query.

## 2. Map each task to its parent

`System.LinkTypes.Hierarchy-Reverse` on the task gives the parent story. A task with no
parent is an **orphan** — a real defect, not a query artefact.

## 3. Filter on the parent state, and say so

| Keep | Drop |
|---|---|
| `Ready for Review`, `Signed-off by QA`, `Ready for UAT` | `New`, `Active`, `In Progress`, `Under UAT`, `On Hold`, `Removed` |

The **task's** state is separate: a Review task typically stays `New` or `To Do` until
someone closes it. Report the parent state and the task state side by side — the user asked
for exactly that distinction.

## 4. Get real transition dates

For each story in scope, pull `/workitems/{id}/updates` and read the transition into its
current state (see `references/ado-rest.md` for the sentinel trap).

## 5. Check what kind of parent it is

```js
const parentTypes = items.reduce((acc, t) => {
  const type = t.parent?.type ?? 'No parent';
  acc[type] = (acc[type] || 0) + 1;
  return acc;
}, {});
```

Report it explicitly. In one project this produced `{ "User Story": 98, "No parent": 1 }` —
no Bug reviews at all, which is exactly what the user wanted to know.

## 6. Propose before writing

Always show a table (date → task → minutes, plus per-project totals and the resulting daily
load) and get explicit approval. Plans are cheap to revise while nothing has been written.

Plan file format:

```json
{
  "org": "<org>",
  "entries": [
    { "taskId": 155184, "project": "<project>", "date": "2026-12-03",
      "minutes": 30, "type": "Review", "comment": "" }
  ]
}
```

## The reverse check: stories with no Review task

A parent-scoped query only ever finds stories that already have a Review child. Run the
other direction as well:

```bash
scripts/stories-without-review.mjs --org "<org>" --project "<project>"
```

It reports two different gaps:

- **stories with no Review task at all** — review work that was never tracked, so no review
  time can exist for them. If a story is already deployed, that is a finding to report, not
  a task to log.
- **Review tasks that carry no time** — a review that was closed without being logged, or
  one that is still open.

Match the Review task on its **title** (the part before the `|` separator), never on the
whole title string: a story description that happens to contain the word "review" is not a
review task.

## When a story has no Review task but the review happened

Some stories were never given a Review task, yet the review was done. Creating one is
the honest record, and the date must come from the story itself — its own
`Ready For Review` transition — not from the day of the run:

1. create the task on the story (`scripts/create-task.mjs`), inheriting the story's area
   and iteration, assigned to the reviewer;
2. log the review time on the new task, dated on the story's reviewable date;
3. close the task (`scripts/set-states.mjs`) — after the time, because a task moved to
   `Done` needs `CompletedWork`.

Then re-run `scripts/stories-without-review.mjs`: the story should no longer appear as
unreviewed.

## Scheduling rules

| Rule | Value |
|---|---|
| Working pattern | weekdays, ~8 h/day |
| Review duration | **30 minutes max** per Review task |
| Leave | excluded |
| Holidays | excluded (ask which) |
| Weekends | excluded |
| Future dates | excluded |
| Date preference | at or after the parent's reviewable date |

Two more rules that only became visible once real entries existed (2026-12-14):

| Rule | Value |
|---|---|
| Duration | **30 minutes per Review task, always** — not the task's `OriginalEstimate` |
| Tasks with `CompletedWork` but no ledger row | leave them alone: their work is already recorded |

### The estimate does not set the duration

A Review task carries an `OriginalEstimate` that was usually set by the reviewer when the
task was created, and it is frequently **larger than the review**: in this organisation
two Review tasks with `est=2` hours both hold a single 0:30 entry. Every one of the 12
Review entries that existed before 2026-12-14 was exactly 30 minutes, including those two.
Log 30 minutes and let `CompletedWork` read 0.5 h — the estimate is a planning number for
the work item, not a record of the time spent.

The one exception is a **Build / Unit Testing / Review** subtask trio under a story whose
estimates the user explicitly asked to be met (see `references/testing.md` §12): there the
log is written to the estimate, because the story is being closed against those numbers.

### `CompletedWork` without a ledger row means the work is already recorded

Some Review tasks carry a `CompletedWork` (1 h, 0.25 h) while their log table is **empty**
and the ledger holds no row for them. Those 11 tasks were *not* given an entry in the
2026-12-14 run, and their `CompletedWork` was verified unchanged afterwards.

The reason matters: the extension's `updateWorkItemTimes(minutes)` maintains
`CompletedWork` **from the ledger rows on that work item**. A task whose only record of
1 hour is the field itself has nothing in the ledger, so a fresh 30-minute entry would
recompute the field from that single row and **overwrite** 1 h with 0.5 h — destroying a
recorded hour of work rather than adding to it.

So: before writing to a task with no log row, read `CompletedWork`. If it is non-zero, the
work is already recorded — close the task, but do not add an entry. Only tasks with
`CompletedWork` empty *and* no log row need a new entry.

### When the parent story has no reviewable date

A Review task whose parent story never became reviewable (`Removed`, `On Hold`, `Active`)
has no date of its own to inherit. Two things then decide the date, and both must hold:

1. the day is a weekday the user actually works, is not leave or a holiday, and the day's
   total stays within the 8 h cap **measured against the ledger**;
2. the date is not earlier than the task's own creation date.

In the 2026-12-14 run the 6 Payments AI tasks were dated 2026-12-07 (their parents had been
`On Hold` since 17 November and one parent was `Active` since 3 December, so any later
working day was equally defensible), the 5 Affilio tasks 2026-12-09 (their parents became
`Ready For Review` on 16 November), and the 4 ServisDesk tasks 2026-12-14 — their parents
only became `Ready For Review` on 11 December, and 11 December was already 9 h 30 m, so
the only date that satisfied both the parent date and the daily cap was 14 December. The
user chose that date explicitly.

When the parent date and the daily cap conflict, **ask**. The trade-off is visible: the
parent date pushes a day over the cap, a later day breaks the "at or after the parent's
reviewable date" rule. One question with the two consequences spelled out is cheaper than
either a wrong ledger or a silent rule break.| Granularity | one entry per Review task; **never** a second entry on the parent story |

Compute the daily load from the **ledger** (`references/time-log-extension.md`), not by
adding up the tasks you happen to know about: other work on other projects lands on the same
days, and guessing understates them.

## Writing and closing

- A task moved to `Done` needs `CompletedWork` — log the time first, then close it.
- Closing a Review task and closing its parent story are separate decisions; do the child
  first, then the parent.
- Changing a parent story's state can be rejected while a child task is still open, so close
  the children first.

## Verification

Two independent channels, both required:

1. **the ledger** — per work item, per date, per type, and the daily totals;
2. **the REST fields** — `System.State`, `Microsoft.VSTS.Scheduling.CompletedWork`, and that
   rev incremented by exactly one.

Reconcile: entries × minutes = expected total; no date on a weekend, a holiday, leave, or in
the future; no day above the agreed daily cap.

## Assigning a batch of stories to a team

When the user asks for work to be spread over several developers rather than reviewed and
logged, the same browser and `assign.mjs` are used, but the deciding step is different:
related stories must stay with one developer, and the board moves while you decide.
`references/assignment-spread.md` has the full procedure — how to read relatedness out of
descriptions when the stories carry no *Related* link, how to tell two accounts with the
same display name apart, and why the assignees must be re-read immediately before the
write.
