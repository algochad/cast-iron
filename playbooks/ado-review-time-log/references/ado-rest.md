# Azure DevOps REST, from a signed-in page

Everything below runs **inside a signed-in `dev.azure.com` page** (see
`references/private-browser.md`). An unauthenticated request to the same URL redirects to a
sign-in page — that redirect is **not** evidence that the session expired.

## The organisation and its projects

```js
const projects = await get('/org/_apis/projects?api-version=7.1');
// -> [{ id, name, state, visibility }, …]
```

The project **name** is what `--project` takes. A display label is not a project name:
"Payments Portal" is not a project — those stories live in **Payments AI** — and
"ServisDesk (MSI-Ticketing)" is one project, not two. List the projects before assuming a
name.

## Work items, parents, children

```js
const get = async (u) => {
  const r = await fetch(u, { headers: { Accept: 'application/json' }, credentials: 'include' });
  if (!r.ok) throw new Error('read ' + r.status);
  return r.json();
};
const b = await get('/org/_apis/wit/workitems?ids=155184,155214&$expand=relations&api-version=7.1');
```

- parent link (child → parent): relation `System.LinkTypes.Hierarchy-Reverse`
- child links (parent → children): relation `System.LinkTypes.Hierarchy-Forward`

Batch at most 100 ids per request.

## WIQL is POST-only

```js
const r = await fetch('/org/_apis/wit/wiql?api-version=7.1', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
  credentials: 'include',
  body: JSON.stringify({ query: "SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = 'Payments Project' AND [System.WorkItemType] = 'User Story'" }),
});
```

Sending WIQL as `GET ?query=…` returns `VS403483` ("the controller … is not valid").
`@Me` resolves to the signed-in user.

The Analytics OData endpoint (`analytics.dev.azure.com/…/_odata/v4.0-preview/WorkItems`)
answers `VS403527` on accounts without a paid licence — use the WIT REST API instead.

## Revision history: the authoritative transition dates

```
GET /org/_apis/wit/workitems/{id}/updates?api-version=7.1
```

Each revision carries `fields[System.State] = {oldValue, newValue}` and a `revisedDate`.

**The trap:** the revision that carries a state change reports
`revisedDate: "9999-01-01T00:00:00Z"` — a sentinel. Filtering those revisions out deletes
the very transition you are looking for, which is how a story's "Ready for Review" date goes
missing. The authoritative date for a state change is
`Microsoft.VSTS.Common.StateChangeDate.newValue` in the same revision:

```js
const real = (v) => (typeof v === 'string' && !v.startsWith('9999') ? v : null);
const dateOf = (u) => {
  const f = u.fields || {};
  return real(f['Microsoft.VSTS.Common.StateChangeDate']?.newValue)
    || real(u.revisedDate)
    || real(f['System.ChangedDate']?.newValue)
    || real(f['System.AuthorizedDate']?.newValue)
    || null;
};
```

`System.ChangedDate` moves with **any** edit, so it is the wrong field for "when did this
become reviewable".

## State names differ per project

The same state name is not valid in every project. In `Payments Project` a Task closes with
`Done`; in `Payments AI` the Task states are New, To Do, Active, **Closed**, Removed —
`Done` is rejected by validation, which is the safe way to find out.

Ask for the list rather than guessing:

```
GET /org/{project}/_apis/wit/workitemtypes/Task/states?api-version=7.1
// -> ["New", "To Do", "Active", "Closed", "Removed"]
```

## Links between work items

A child points at its parent through `System.LinkTypes.Hierarchy-Reverse`; the parent
lists `System.LinkTypes.Hierarchy-Forward`. Azure DevOps keeps both sides in step, so
patching one side is enough:

```js
const body = [
  { op: 'test', path: '/rev', value: currentRev },
  { op: 'add', path: '/relations/-', value: {
      rel: 'System.LinkTypes.Hierarchy-Reverse',
      url: 'https://dev.azure.com/{org}/_apis/wit/workItems/{parentId}',
  } },
];
```

**A link does not bump `rev`.** A relation-only change is recorded in the revision feed
as a revision with a `relations` block (`{"added": [...]}`) and *no* field changes, at
the **same** rev number. So `rev + 1` is the invariant for a field change (state,
assignee) and is simply false for a link — check that `rev` did not go backwards, and
verify the link by reading both ends.

## Org-wide activity feed

To see what moved anywhere in the organisation in a date window, not just on one item:

```js
const rev = await get(
  '/org/_apis/wit/reporting/workitemrevisions?api-version=7.1' +
  '&fields=System.Id,System.Title,System.State,System.WorkItemType,System.TeamProject,System.AssignedTo,System.ChangedDate,System.Tags' +
  '&includeLatestOnly=true&includeIdentityRef=true&startDateTime=2026-10-01T00:00:00Z&$maxPageSize=900');
```

`includeLatestOnly` returns the current revision of everything touched since
`startDateTime`. This answers "what did this team work on in November" in one call; the
per-item `/updates` feed answers "when exactly did *this* item change state".

## Patching a work item

Only change what you mean to change. Guard the revision so a concurrent edit is not
overwritten, validate first, then verify:

```js
const body = [
  { op: 'test', path: '/rev', value: currentRev },
  { op: 'replace', path: '/fields/System.State', value: 'Ready for UAT' },
];
await fetch('/org/_apis/wit/workitems/' + id + '?api-version=7.1&validateOnly=true', {
  method: 'PATCH',
  headers: { 'Content-Type': 'application/json-patch+json', Accept: 'application/json', 'X-TFS-FedAuthRedirect': 'Suppress' },
  credentials: 'include',
  body: JSON.stringify(body),
});
```

`scripts/set-states.mjs` does exactly this and then re-reads the item, asserting: the state
changed, `rev` incremented by one, and title, assignee, parent and type are unchanged.

Assigning is the same pattern with `{ op: 'add', path: '/fields/System.AssignedTo', value: uniqueName }`.
Resolve `uniqueName` from an item that already has that person assigned; never hard-code a
display name.

## Fields worth knowing

| Field | Meaning |
|---|---|
| `System.State` | current state |
| `System.AssignedTo` | identity object: `id`, `displayName`, `uniqueName` |
| `System.ChangedDate` | last change of **any** field |
| `Microsoft.VSTS.Common.StateChangeDate` | when the state last changed |
| `Microsoft.VSTS.Scheduling.CompletedWork` / `RemainingWork` | hours the Time Log extension maintains |
| `System.AreaPath` | the area path (iteration) an item sits in |
| `System.Tags` | free-text tags |
| `Microsoft.VSTS.Common.ResolvedDate` | when the item was resolved |
