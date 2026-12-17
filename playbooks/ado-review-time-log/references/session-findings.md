# Session findings: what the previous run found, per project

A dated snapshot of the audit that produced this playbook (session of 2026-12-09/10, org
`contosoph`). It is **not** a rule and it is **not** current state — it is the prior
evidence, kept so the next agent can tell a known shape from a new one. Re-run `audit.mjs`
before trusting any of it.

## The rule set that session ran on

| Rule | Value |
|---|---|
| Working pattern | Monday + Tuesday, 8 h/day |
| Review duration | 30 minutes max per Review task |
| Leave | 23–27 November 2026 excluded |
| Holiday | 8 December 2026 excluded |
| Weekends / future dates | excluded |
| Date preference | at or after the parent's QA-ready date |
| Granularity | one entry per Review task; the parent id goes in the comment, never a second log |

The resulting plan (15 entries, 30 min each = 7 h 30 m):

| Date | Project | Review tasks | Hours |
|---|---|---|---:|
| Mon Nov 30 | Payments | 155277 | 0:30 |
| Tue Dec 1 | Payments | 155280, 155283 | 1:00 |
| Wed Dec 2 | ServisDesk | 155214, 155221 | 1:00 |
| Thu Dec 3 | ServisDesk | 155184, 155190 | 1:00 |
| Fri Dec 4 | Payments Portal | 155115, 155118 | 1:00 |
| Mon Dec 7 | ServisDesk | 155196, 155202 | 1:00 |
| Wed Dec 9 | ServisDesk | 155226, 155232 | 1:00 |
| Thu Dec 10 | Payments | 155286, 155289 | 1:00 |

Totals: ServisDesk 4 h · Payments Portal 1 h · Payments 2 h 30 m.

## Assigned Review tasks

**ServisDesk (MSI-Ticketing)** — 49 Review tasks assigned to the reviewer; 14 still `New`:

| Task | Parent | Parent state |
|---|---|---|
| 140962, 140964 | 140550, 140556 | Under UAT |
| 155184, 155190 | 154954, 154959 | Signed-off by QA |
| 155196, 155202 | 154960, 154961 | Signed-off by QA |
| 155214, 155221, 155226, 155232 | 154967, 154968, 154969, 154970 | Ready For Review |
| 156327, 156333, 156339, 156345 | 156324, 156330, 156336, 156342 | In Progress / Active |

**Payments Portal lives in the Payments AI project** — there is no project called "Payments Portal":

| Task | Parent | Parent state | Was |
|---|---|---|---|
| 155115 | 155106 *Payments Portal Onboarding* | Under Review | unassigned |
| 155118 | 155107 *Payments Portal LLC* | Ready For Review | unassigned |

**Payments Project** — 5 Review tasks, reassigned from another engineer:

| Task | Parent | Parent state |
|---|---|---|
| 155277 | 155270 *Canvas Security* | Ready for Review |
| 155280 | 155271 *AI Duplicates* | Ready for Review |
| 155283 | 155272 *Canvas UX* | Ready for Review |
| 155286 | 155273 *Run Logs & Previews* | Ready for Review |
| 155289 | 155274 *ETL Platform* | Ready for Review |

## Bug reviews

**None.** Of 99 Review tasks in ServisDesk, 98 hang under User Stories and one has no
parent at all. Payments and Payments AI were checked the same way.

## Review-relevant story history

| Story | Entered | Notes |
|---|---|---|
| 154954 | Ready For QA Testing Dec 1, Signed-off by QA Dec 2 | |
| 154959 | Ready For QA Dec 2 → For Fixing Dec 1 → Signed-off by QA Dec 2 | rework cycle |
| 154960 | Ready For Review Nov 27, Signed-off by QA Dec 7 | |
| 154961 | Signed-off by QA Dec 2 → For Fixing Dec 2 → Closed (Not Deployable) Dec 7 → Signed-off by QA Dec 7 | messy cycle |
| 154967–154970 | Ready For Review Dec 2 (after Ready For QA Testing) | |
| 154962 *Service Catalog* | Ready For QA Testing **Dec 9** | the most recent QA-ready story |
| 155270–155274 (Payments) | Ready for Review Nov 20, 23, 26, 26, 27 | |

## Payments Portal development time already logged (November 2026 only)

| Story | Build | Unit Testing |
|---|---|---|
| 154601 US card payments via Whop | 154602 — 20 h (Nov 3, 4, 5, 6) | 154603 — 4 h (Nov 3–6) |
| 154706 Whop onboarded into the microservice | 154707 — 20 h (Nov 9, 10, 11) | 154708 — 4 h (Nov 9–12) |
| 155025 Recurring card payments via Whop | 155026 — 12 h (Nov 16, 17) | 155027 — 4 h (Nov 17) |
| 155142 Payments Portal Payments fixes / ₱30 fee | 155143 — 12 h (Nov 18, 19) | 155144 — 4 h (Nov 19) |

**80 h** of Build + Unit Testing on Payments Portal stories, all in November; nothing in December.
All four stories are **Under UAT** and assigned to the reviewer.

**Payments Portal dev work assigned but not yet logged:**

| Story | State | Child tasks |
|---|---|---|
| 156269 *Payments — clearer card payment labels* | Active | 156280 Build, 156281 Unit Testing |
| 155097 *Payments Portal Migration to crmSubscription* | On Hold | 156362 Build, 156363 Unit Testing |
| 129861 *Payments — sandbox-mode toggle* | On Hold | 156365 Build, 156366 Unit Testing |

ServisDesk and Payments have **no** Build/Unit Testing logs for the reviewer — only Review
time. One Meeting log exists on #900002 "Administrative Task" (5 h, Jul 2/3/6) under #900001
ADHOC, which is Closed (Not Deployable).

## Payments Build/Unit Testing ownership

Payments's Build and Unit Testing tasks belong to **dev.one** or are unassigned; the
reviewer holds only the Review tasks. Stories 147815/147819/147823/147827/147831/147835/147839
are *Deployed to Staging*; 147843–147875 are *Deployed to Staging* with `To Do` child tasks.

## Update of 2026-12-14

Everything below is **closed state**, verified on both the ledger and the REST fields.

### Review tasks

| | |
|---|---|
| Open Review tasks assigned to the reviewer | 0 (was 38) |
| Review tasks with no time and no `CompletedWork` | 0 (was 15) |
| Review tasks with a `CompletedWork` but no ledger row | 11 — left as they were, on purpose |

The 38 closed tasks were Payments AI 19, ServisDesk 14, Affilio 5. The 15 that needed an
entry were dated 2026-12-07 (6 Payments AI), 2026-12-09 (5 Affilio) and 2026-12-14
(4 ServisDesk), 30 minutes each.

The 11 tasks that were left alone — #900003, #900004, #900061, #900062, #900063, #900064,
#900065, #900066 (1 h) and #900067, #900068, #900069 (0.25 h) — all in Payments AI — hold
`CompletedWork` with an empty log table. Their work is already recorded; a new entry
would have overwritten the field rather than added to it.

### Story #900100 Merchant Onboarding

`Ready for UAT` → **`Deployed to Production`**, rev 5 → 6. Its three subtasks (#900101
Build, #900102 Unit Testing, #900103 Review) were closed and fully logged on 2026-12-11
and each subtask's `CompletedWork` equals its estimate exactly (10, 4, 2). The story
itself still carries no time log of its own — its work is recorded on the subtasks.

### Ledger

The reviewer's entries: **131 → 146**, no duplicates. Daily totals after the run:
2026-12-07 4 h 30, 2026-12-09 4 h 00, 2026-12-10 8 h 00, 2026-12-11 9 h 30,
2026-12-14 2 h 00.
## Known gaps that were left open

- The 16 orphaned Payments Review tasks were logged, closed and **assigned to the reviewer**
  (2026-12-10), and **re-parented** on 2026-12-11 to the SSO stories they belong to
  (#900023 → #900020, #900027 → #900024, … #900042 → #900041). The mapping came from the
  id groups each story was created in, not from guesswork.
- Still detached in the same 16 groups: the original **Build** and **Unit Test** tasks
  (#900021, #900022, #900025, #900026, … 32 in all, all `New`), replaced by the live
  #900000xx Build/Unit Testing tasks. Left alone — the reviewer asked only about the Review
  tasks.
- The 10 ETL stories (#900008–#900017) had **no Review task at all**; one was created on
  each on 2026-12-11, with 30 minutes logged on the date the story itself became
  `Ready For Review` (7–24 August, 16 September). All 49 Payments stories now carry a Review
  task.
- The 9 Payments Review tasks that were closed with no time (#900050, #900051, #900052, #900053,
  #900054, #900055, #900056, #900058, #900060) were logged at 0:30 each and **assigned to the
  reviewer** on 2026-12-11, on 30 Nov and 1–10 Dec.
- #900099 (another engineer's Review task, under the one `Active` story) was never touched.
- The relay extension entry in `~/.config/microsoft-edge-stable-flags.conf` was left in
  place; it is inert without Developer mode.

## Update of 2026-12-15

### The December ServisDesk batch

Parent **#900105 "December 2026"** (ServisDesk (MSI-Ticketing), created by Louwella
Tolentino) holds **15 User Stories** — the rows of the user's board screenshot. They carry
no *Related* links at all; the only relations are the shared parent and their child tasks,
so relatedness was read from the descriptions and acceptance criteria.

| Cluster | Stories | Evidence | Owner |
|---|---|---|---|
| ticket attachments | #900122, #900123, #900124, #900126 | #900126's criteria need the confirmation dialog built in #900124 | dev.six |
| invitation / team accounts | #900128, #900129 | #900129 cites "US-07" = #900128 | dev.four |
| notifications mail | #900127 | the mail layer of the invitation flow | dev.one |
| "unable to create" | #900130, #900131 | same defect shape, same batch, same children | dev.four |
| change management | #900116, #900117, #900118, #900119, #900120 | already split by the team | dev.one / dev.four |

Final tally: **dev.six 5, dev.four 7, dev.one 3** — no unassigned story, no related group split.

### Facts worth remembering

- **Two accounts named "dev.one"**: `60e3b234-…` (dev.one@example.com,
  the one on this December batch) and `80934356-…` (dev.two@example.com,
  "dev.two"). `assign.mjs` resolves the display name, not the account.
- **Historical owners**: invitation email delivery and the invitation flow are dev.six's
  (#900018, #900019, #900007); the "Team | As an agency admin" family is dev.four's
  (#900005, #900006); ticket-detail UI is dev.six's; the "Unable to create" pair is
  dev.four's. The user decides who works on what now — history is not authority.
- **The team assigns to themselves during the session.** #900122 and #900123 went to dev.six
  at 13:43, #900126 at 15:12, #900130 to dev.four at 17:41. Every plan was re-read before
  the write.
- **#900091 "Hitpay Webhook"** keeps its `Ready For Review` state by the user's decision
  (2026-12-15), even though its Review task #900094 is `Closed` with 0:30 logged on
  2026-12-14.

## Update of 2026-12-17

### Payments Portal security-hardening stories

Three User Stories were created in **Payments AI** for the merged security-hardening work, one
per pull-request pair (one Payments Portal PR plus one portal-submodule PR):

| Story | PRs | Points | Assignee |
|---|---|---|---|
| #900133 Wallet Security | Payments Portal #187 + portal #441 | 12 | reviewer.one |
| #900135 Ticketing Security | Payments Portal #195 + portal #442 | 8 | dev.three |
| #900134 Credential Security | Payments Portal #194 + portal #443 (still open) | 13 | reviewer.one |

All three are `New`, in iteration `Payments AI\Iteration 1`, area `Payments AI`, value area
`Business`, priority 2, with no parent and no child tasks.

### Accounts worth knowing

- **dev.three is two accounts**: an AAD account `dev.three.alt@example.com`
  (id `2385348a-…`) that holds **161** Payments AI User Stories, and an Contoso account
  `dev.three@example.com` (id `9cbe3176-…`) with 4. A pending-bind identity
  shadows the AAD account's uniqueName, so the assignee field refuses it as ambiguous; the
  story therefore sits on the **Contoso** account while the rest of his stories sit on the AAD
  one. Both render as "dev.three" in the board.
- **The signed-in account cannot create tags** in this organisation, and this project uses
  tags only for KPI flags.
- **Descriptors are not identity values here**: the account GUID and the `aad.`/`msa.`
  descriptor both come back as "unknown identity" for `System.AssignedTo`.
### Wallet-module removal story

A fourth story, **#900136**, covers the **complete removal of the wallet module** from
Payments Portal. The rule "one PR pair, one story" applies to a service PR plus the portal PR it
pins; this work is a six-PR stack in one repository with no portal counterpart, so it
becomes one story:

| PR | Change |
|---|---|
| #188 | remove payout webhook handling |
| #189 | delete the wallet and payout modules |
| #190 | drop the payout API base url config |
| #191 | remove payouts/wallets from the saligpay-node SDK (breaking — 1.0.0) |
| #192 | remove the dev-proxy wallet/payout routes |
| #193 | remove the wallet/payout docs and openapi paths |

It is `New`, 16 points, priority 2, area `Payments AI`, iteration `Payments AI\Iteration 1`, value
area `Business`, no tags, no parent and no children, assigned to **reviewer.one.alt**
(`dev.five@example.com`, id `ed8b86bd-…`, 131 Payments AI
stories) — a different person from dev.three.

**Scope boundary recorded in the story:** the Prisma models `WalletAccount`,
`WalletTransfer` and `Payout` and their tables **stay** as historical data (no destructive
migration, so the payout audit history survives); there is no 410 tombstone, unmatched
`/api/wallet` and `/api/payout` fall through to the salig-router fallback; merchant
subscriptions to `payout.created` / `payout.updated` become dormant; the OAuth register
`walletId` stays; the portal’s `WALLET_*` settings are untouched; publishing SDK 1.0.0
is an operator action, not part of the story.

### A read-back that reported a false difference

The create reported `descriptionSet: false` on intact content. Azure DevOps re-encodes
text as HTML entities when it stores a description (`"` becomes `&quot;`), and the
comparison decoded only `&nbsp;` and `&amp;`. The description itself was correct; the
comparator was wrong. `create-story.mjs` now decodes the named and numeric entities, and
`--verify-id <id>` re-checks an existing story against its spec without writing.
### The subtask trio

All four stories now carry the usual three subtasks - **Build**, **Unit Testing** and
**Review** - as children of the story:

| Story | Subtasks | Owner | Estimates |
|---|---|---|---|
| #900133 Wallet Security | #900137, #900138, #900139 | reviewer.one | 8 h / 4 h / 2 h |
| #900134 Credential Security | #900140, #900141, #900142 | reviewer.one | 8 h / 4 h / 2 h |
| #900135 Ticketing Security | #900143, #900144, #900145 | dev.three | none |
| #900136 Wallet | #900146, #900147, #900148 | reviewer.one.alt | none |

All twelve are work item type `Task`, state `New`, with the area and iteration inherited from
the parent story. The convention was read from the live organisation: 60 Payments AI subtasks
with these three titles were sampled, and every Payments AI story checked carries the same three
with the story owner holding all of them. Estimates were put only on the six subtasks assigned
to the reviewer.

### The story owners, as accounts

| Person | Account | Story |
|---|---|---|
| reviewer.one | `reviewer.one@example.com` | #900133, #900134 |
| dev.three | `dev.three@example.com` (Contoso) | #900135 |
| reviewer.one.alt | `dev.five@example.com` | #900136 |

### Two more things worth knowing

- **#900135 was moved to Deployed to Production** by someone else after it was created - it read
  as `New` when it was last verified at 15:34 and as `Deployed to Production` at 16:09. The
  board moves on its own while a plan is being made.
- **The private browser session expires on its own.** The `.visualstudio.com` session cookie
  lapsed at 09:00:22 UTC on 2026-12-17, mid-run: every REST call in the page failed with
  `TypeError: Failed to fetch`, the same call without credentials answered `203`, and with
  them `401 TF400813` for the anonymous user. Stopping the private browser and starting it
  again re-copies the live profile and restores the session - the live profile is only read.
