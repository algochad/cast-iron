# The Time Log extension, from the inside

Azure DevOps extension **TimeLog** (`TimeLog.time-logging-extension`, v1.0.42) stores its
data in the `TimeLogData` collection of the organisation's ExtensionData service. Its UI is
a cross-origin iframe; its scripts are readable, and reading them is the fastest way to know
exactly what a write does.

## The two "Time Log" tabs

A work item page shows **two** tabs with the identical visible label. Select by element id,
never by text:

| Tab id | Contribution | Use |
|---|---|---|
| `__bolt-tab-paluis-noesis-TimeLog-time-log-tab` | paluis-noesis TimeLog | the other app |
| `__bolt-tab-TimeLog-time-logging-extension-time-log-form-page` | TimeLog free extension | **the one to use** |

Robust discovery (in case the id changes):

```js
const times = [...document.querySelectorAll('[role=tab]')]
  .map((x) => ({ id: x.id, label: x.textContent?.trim() }))
  .filter((x) => x.label === 'Time Log');
if (times.length !== 2) throw new Error('expected two Time Log tabs, found ' + times.length);
```

## The form

Inside `iframe[src*="/time-log-detail.html"]`:

| Element | Selector | Notes |
|---|---|---|
| Hours | `#hours` | integer |
| Minutes | `#minutes` | step 15 |
| Date | `.combo.date-time input` | VSS combo, text `YYYY-MM-DD` |
| Time type | `.combo.list input` | VSS combo; options are `li[role=option]` |
| Comment | `#comment` | free text |
| Add | `#addButton` | submits immediately |
| Log table | `#timeLogTable` | columns: X · Time · User · Date · Type · Comment |
| Messages | `#messageDiv` / `#ErrorMessageDiv` | success / failure text |

Time types come from project ExtensionData (`TimeTypes`), not from the DOM: the option list
is empty until the combo is opened. Observed values: Administrative Tasks, Analysis, Design,
Development, Knowledge Transfer, Meeting, Research, Review, Testing, Ticket Resolution.

## The save routine

`onAddClick()` is declared at the top level of `time-log-detail.js`, so in the frame's
**main world** it can be called directly — the same code path as clicking "Add":

```js
await br.evalFn(({ minutes, date, type, comment }) => {
  document.getElementById('hours').value = '0';
  document.getElementById('minutes').value = String(minutes);
  document.getElementById('comment').value = comment || '';
  selectedDate = date;        // YYYY-MM-DD; normalised with moment()
  selectedTimeType = type;    // must be one of the project's time types
  onAddClick();
}, { minutes: 30, date: '2026-11-04', type: 'Review', comment: '' }, { sessionId });
```

What it does, in order:

1. refuses if `workItemId <= 0`;
2. refuses if the state is literally `"Closed"` — `itemIsClosed()` compares against
   `"Closed"` only, so a task in state `Done` **can** still receive time;
3. refuses if hours + minutes is 0, or `selectedDate` / `selectedTimeType` is empty;
4. normalises `selectedDate` with `moment(date).format('YYYY-MM-DD')`;
5. validates `selectedTimeType` against `timeTypes` — an unloaded list throws
   `TypeError: Cannot read properties of undefined (reading 'find')`;
6. creates the document in `TimeLogData` and calls `updateWorkItemTimes(minutes)`, which
   maintains the work item's `CompletedWork` / `RemainingWork`.

## Removing an entry

Keep the work item field in step — delete the document *and* decrement `CompletedWork`:

```js
const ds = await VSS.getService(VSS.ServiceIds.ExtensionData);
const doc = await ds.getDocument('TimeLogData', docId);
updateWorkItemTimes(0 - doc.minutes);
await ds.deleteDocument('TimeLogData', docId);
getLogs();
```

`onDeleteClick(docId)` is the UI equivalent, but it shows a confirmation dialog.

## The ledger

The extension service holds **every** log in the organisation:

```js
const ds = await VSS.getService(VSS.ServiceIds.ExtensionData);
const docs = await ds.getDocuments('TimeLogData');
// [{ id, minutes, user, userId, date, dateWeek, workItemId, type, comment }, …]
```

This is the authoritative record. Daily totals, per-item entries and post-crash reconciliation
all come from here — the Time Log Summary pivot is not needed, and may not even render.

### Filter by identity, never by display name

The ledger stores both a display name and a `userId`. Display names are not unique, and in
this organisation three identities match /jhon/i:

| Display name | userId | Who |
|---|---|---|
| `reviewer.one` | `33decd03-27c7-4e6c-854c-c22c344adf82` | the signed-in user |
| `reviewer.one.unique` | `0cae2651-cfc2-43d9-831d-41ecefd550d6` | a different identity |
| `reviewer.one.alt` | `d05b2602-f1d3-4b8e-8c1c-8095732390b7` | a different person |

Filtering on the display name `reviewer.one` alone mixes 108 entries with 3 195 that
belong to other people — the daily load comes out 8 hours a day too high. Resolve the
signed-in identity from Azure DevOps and compare `userId`.

### Reading the ledger without the frame

The same collection is readable over REST, which is useful when the frame will not attach:

```
https://{account}.extmgmt.visualstudio.com/_apis/ExtensionManagement/InstalledExtensions/
  TimeLog/time-logging-extension/Data/Scopes/Default/Current/Collections/TimeLogData/Documents
```

The extension called that host with the Azure DevOps session's bearer token
(`Authorization`, `Accept: application/json;api-version=3.1-preview.1`), and it was read
successfully from the browser session. Behaviour with a personal access token was **not**
tested. The in-frame read above needs no token handling, which is why the scripts use it.

## Two behaviours that will bite

- **The table fills asynchronously.** The first render shows the DataTables empty message
  ("There is no time logged. Use 'Add' to log time."), which has one cell. A real row has six.
  Poll until a row has ≥ 5 cells.
- **The extension recreates its frame after a save**, which kills the CDP session. Re-acquire
  the session to verify — and never re-write because the verification failed: the write may
  have landed.
