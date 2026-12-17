# Distributing a batch of stories across developers

A companion to the review-time-log flow: the same private headless browser and the same
`assign.mjs`, applied to a **set of sibling stories** the user wants spread over several
people. The hard part is not the write — it is deciding which stories belong together, and
noticing that the board moved while you were deciding.

## The rules that must hold

1. **A story that already has an assignee keeps it.** Not even to fix an imbalance. If
   somebody assigned it to themselves while you were planning, that assignment is the truth.
2. **Related stories go to the same developer.** A split related group is the failure this
   procedure exists to prevent.
3. **No single developer carries the batch.** Spread it, unless rule 2 forbids spreading it.
4. **The user decides domain ownership.** History in Azure DevOps tells you who *used to*
   work on an area; the user knows who is working on it *now*. Ask, do not infer.

## 1. Read the batch

One parent story usually holds the batch — read the batch as "the children of one parent".

```bash
scripts/audit.mjs --org "<org>" --project "<project>" --state "<state>"
```

For a precise read of assignees, revisions, states and parents, fetch the items directly
(see `references/ado-rest.md`): `GET /{org}/_apis/wit/workitems?ids=…&$expand=relations`,
at most 100 ids per request, and **bisect** a batch that 404s.

Record for every item: id, title, state, rev, assignee name, assignee **id**, parent. Also
record `System.ChangedDate` and `System.ChangedBy` — they are how you detect a board that
moved under you.

**Verify:** you can state, per item, who owns it today and whether it changed since your
first read.

## 2. Find out whether "related" means an Azure DevOps link

Usually it does not. Fetch the relations of every item in the batch and look at the
`rel` values:

```bash
curl -s "http://127.0.0.1:9222/json/list" >/dev/null   # the browser must be up
# inside the page context:
GET /{org}/_apis/wit/workitems?ids=…&$expand=relations&api-version=7.1
```

What you will normally find in a story batch is only:

- `System.LinkTypes.Hierarchy-Reverse` → the shared parent,
- `System.LinkTypes.Hierarchy-Forward` → the child tasks.

No `System.LinkTypes.Related`, no `Hyperlink`, no `Duplicate`. **All fifteen items of
one parent are then "related" through the parent**, which is not the useful reading: the
parent link groups the batch for navigation, not for ownership.

So relatedness has to be read from the content of the stories.

## 3. Judge relatedness from the content

Read the description and the acceptance criteria of every item in the batch
(`System.Description`, `Microsoft.VSTS.Common.AcceptanceCriteria`). Evidence, strongest
first:

| Evidence | Example | Strength |
|---|---|---|
| One story's criteria cite the other | "#900129: take every account found while investigating **US-07**" | hard — same developer, no exception |
| One story's criteria depend on another's UI | "#900126: bulk delete shows *one* confirmation dialog" — the dialog is built in #900124 | hard — same developer |
| Same defect shape, same batch, same children | "Tickets | Unable to create Ticket" vs "Changes | Unable to create change request" | strong — pair them unless the user says otherwise |
| Same title family, same screen | "Team | As an agency admin, I want …" | medium — a family, not always one developer |
| Same domain, different screen | Notifications vs Team | weak — do not use it alone |

Two stories that are already assigned to **different** people are a warning sign: the team
itself treats them as separate, so do not merge them.

**Verify:** for every pair you placed together, you can name the sentence in the content
that makes them one piece of work. For every pair you separated, you can name the content
that makes them independent.

## 4. Resolve the people — watch for two accounts with one name

Azure DevOps can hold two accounts with the same display name. In this organisation:

| Display name | id | uniqueName |
|---|---|---|
| dev.one | `607fb5d3-2ea2-4a39-8ae6-cd995e89e38e` | dev.one@example.com |
| dev.two | `80934356-…` | dev.two@example.com |

`assign.mjs` resolves a display name through WIQL and then checks the resolved
`displayName` matches — it will not let you write a name that resolves to somebody else,
but it will happily pick **either** of two accounts that share a name. Check the resolved
`uniqueName` against the account that already holds the sibling items of the same batch;
that is the one the user is looking at on the board.

Note that `/_apis/identities` and `/_apis/identities/{id}` **404** in this organisation.
Read the identity from a work item that already carries the person.

## 5. Propose the split, and let the user correct it

Present a table — story, title, current owner, proposed owner, and the reason — plus the
resulting count per person. Then ask the open questions, one decision each:

- a story that could sit with either of two people (the loose end of a cluster),
- a person who would end up with far more than the others,
- whether a cluster should follow its historical owner instead of the balance.

The counts are a proposal, not a rule. When the user says "X is working on invitations",
that is domain knowledge you do not have — take it over the balance argument.

**Verify:** the user approved the exact mapping, and you can show the counts it produces.

## 6. Re-read immediately before writing

The board moves while you plan. In one run, between the first read and the write:

- 13:43 — a developer assigned two stories to himself,
- 15:12 — he took a third,
- 17:41 — another developer took a fourth.

So the batch you planned is not the batch you write. Re-read assignees immediately before
the write, and drop from the plan anything that now has an assignee — rule 1 outranks the
plan, and the user's plan was made against an older board.

**Verify:** the set of ids you are about to write is still unassigned, and the ids you
dropped are still assigned.

## 7. Write, one call per person

```bash
scripts/assign.mjs --org "<org>" --ids "<ids>" --assignee "<name>" --dry-run   # first
scripts/assign.mjs --org "<org>" --ids "<ids>" --assignee "<name>"            # then
```

One call per person, so the output says who got what. Run the calls **one at a time** — two
page-driving scripts against one browser target kill each other's execution context.

**Verify:** each call prints one line per item and `failed: 0`.

## 8. Verify the batch

Re-read every item of the batch and confirm:

- the tally per person is what the user approved,
- no item is left unassigned,
- each written item's rev moved by exactly one,
- state, title, parent, type and completed work did not move.

**Verify:** you can print the final distribution and every item's rev.

## What this run produced (2026-12-15)

ServisDesk (MSI-Ticketing), parent #900105 "December 2026", 15 User Stories, 8 already
assigned, 7 to place. There were **no** Related links — only hierarchy — so the clusters
were read from the content:

| Cluster | Stories | Evidence | Developer |
|---|---|---|---|
| ticket attachments | #900122, #900123, #900124, #900126 | #900126's criteria need the dialog built in #900124 | dev.six (5 in total) |
| invitation / team accounts | #900128, #900129, and #900127 at the edge | #900129 cites US-07 = #900128 | dev.four (7) |
| "unable to create" | #900130, #900131 | same defect shape, same batch | dev.four |
| notifications mail | #900127 | the email layer of the invitation flow | dev.one (3) |

Final tally: dev.six 5, dev.four 7, dev.one 3 — no unassigned item, no split related group.
Two of the five writes were overtaken by the board (#900126 → dev.six 15:12, #900130 →
dev.four 17:41) and were correctly left alone.
