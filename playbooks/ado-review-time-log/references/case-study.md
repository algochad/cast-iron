# Case study: the Payments project (Azure DevOps)

A complete run of this procedure, with the numbers, so the next agent can sanity-check
their own.

## What the project looked like

- 49 user stories: 43 `Deployed to Staging`, 5 `Ready for Review`, 1 `Active`.
- 39 Review tasks: 5 under the ready-for-review stories, 17 under deployed stories (8 owned
  by the reviewer, 9 unassigned), 1 under the Active story (someone else's), and **16
  orphans** — state `New`, no assignee, no parent link.
- The 5 ready-for-review stories (#900083 Canvas Security, #900084 AI Duplicates, #900085
  Canvas UX, #900086 Run Logs & Previews, #900087 ETL Platform) were all assigned to another
  engineer; their Build and Unit Testing children were done, and only the Review child
  belonged to the reviewer — still `To Do`, with 30 minutes logged each.

## The gap that was found

8 Review tasks were `Done` (all closed on the same day) with **zero** time logged, under
stories that had already deployed. The stories' timelines gave the review window: they
entered review on 4–12 November and deployed on 18 November.

## What was written

| Date | Tasks | Minutes | Day load after |
|---|---|---|---|
| 2026-11-04 | #900070 | 30 | 6:30 |
| 2026-11-06 | #900071, #900072, #900073, #900074 | 120 | 8:00 |
| 2026-11-11 | #900075 | 30 | 7:30 |
| 2026-11-12 | #900076, #900077 | 60 | 2:00 |

Then the 16 orphans: 30 minutes each, 10 on 12 November and 6 on 13 November.

Final ledger: 13 review tasks owned by the reviewer, each with exactly one 0:30 Review entry,
240 + 480 = 720 minutes across the two batches.

## Two corrections that had to be made

1. **A duplicate entry.** The first write attempt saved, but its verification session died
   before the row could be read, so a second entry landed on the same task. REST caught it
   (`CompletedWork` = 1.0 instead of 0.5) and the extra document was removed with the
   extension's own delete path. Always cross-check `CompletedWork`.
2. **The wrong target state.** "Ready for review items should move to a deployment status"
   was read as `Deployed to Staging`; the user actually wanted `Ready for UAT`. The
   stories' end state was corrected, and the revision history shows the extra hop
   (`Ready for Review` → `Deployed to Staging` → `Ready for UAT`).

## Crash recovery

The machine lost power mid-batch. On restart, the ledger showed 14 of 16 orphan entries had
landed; only the last two were missing. Re-running the writer blindly would have been safe
(it skips entries that already exist) but reconciling first is what made the answer exact.

## End state

- 21 Review tasks closed (`Done`), each with exactly one 0:30 Review entry.
- 5 stories in `Ready for UAT`; the project reads 43 `Deployed to Staging`, 5
  `Ready for UAT`, 1 `Active`, 0 `Ready for Review`.
- 1 Review task still open (#900099) — owned by another engineer, under the one Active
  story, out of scope.
