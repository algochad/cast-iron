#!/usr/bin/env node
/**
 * Add Time Log entries to Review tasks, through the extension's own save routine
 * (onAddClick in the frame's main world - the same code path as clicking "Add").
 *
 * IDEMPOTENT: a task that already carries an entry with the same date, type and minutes is
 * reported as "already-logged" and is not written again. That makes a re-run after a crash
 * safe - but always reconcile with verify-logs.mjs first, because a save can land even when
 * the process dies before its own verification.
 *
 * Usage:
 *   write-logs.mjs --plan <plan.json> [--dry-run] [--port 9222]
 *
 * plan.json:
 *   { "entries": [ { "taskId": 155184, "project": "ServisDesk (MSI-Ticketing)",
 *                    "date": "2026-12-03", "minutes": 30, "type": "Review", "comment": "" } ] }
 */
import { readFileSync } from 'node:fs';
import { CDP, liveFrameSession, openWorkItem, readLogRowsFrom, parseArgs, sleep } from './lib/cdp.mjs';

const args = parseArgs();
if (!args.plan) {
  console.error('usage: write-logs.mjs --plan <plan.json> [--dry-run] [--port N]');
  process.exit(2);
}
const plan = JSON.parse(readFileSync(args.plan, 'utf8'));
const entries = plan.entries || [];
if (!entries.length) { console.error('plan has no entries'); process.exit(2); }
const org = plan.org || args.org;
if (!org) { console.error('plan needs an "org" field, or pass --org'); process.exit(2); }

const dryRun = !!args['dry-run'];
const page = await CDP.attachPage();
const br = await CDP.attachBrowser();
await br.send('Target.setDiscoverTargets', { discover: true });

const results = [];
for (const e of entries) {
  const minutes = Number(e.minutes ?? 30);
  const type = e.type || 'Review';
  const rec = { taskId: e.taskId, date: e.date, minutes, type };
  try {
    await openWorkItem(page, org, e.project, e.taskId);
    let sid = await liveFrameSession(br, { wantWorkItemId: e.taskId });
    if (!sid) throw new Error('time log frame unavailable');

    // the extension loads its time types asynchronously from project ExtensionData
    let types = null, user = null;
    for (let i = 0; i < 40; i++) {
      const st = await br.evalFn(() => ({
        hasFn: typeof onAddClick === 'function',
        workItemId: typeof workItemId === 'undefined' ? null : workItemId,
        types: (typeof timeTypes === 'undefined' || !timeTypes) ? null : timeTypes,
        user: (typeof VSS !== 'undefined' && VSS.getWebContext) ? VSS.getWebContext().user.name : null,
      }), null, { sessionId: sid }).catch(() => null);
      if (st && st.types && st.types.length) { types = st.types; user = st.user; break; }
      sid = (await liveFrameSession(br, { wantWorkItemId: e.taskId })) || sid;
      await sleep(1000);
    }
    if (!types) throw new Error('extension time types never loaded');
    if (!types.includes(type)) throw new Error('time type not offered by this project: ' + type);
    rec.user = user;

    const before = await readLogRowsFrom(br, { id: e.taskId, tries: 12 });
    const existing = before.find((r) => r[3] === e.date && r[4] === type && r[1] === hoursMinutes(minutes));
    if (existing) { rec.status = 'already-logged'; rec.row = existing; results.push(rec); continue; }

    if (dryRun) { rec.status = 'would-log'; results.push(rec); continue; }

    await br.evalFn(({ minutes, date, type, comment }) => {
      document.getElementById('hours').value = '0';
      document.getElementById('minutes').value = String(minutes);
      document.getElementById('comment').value = comment || '';
      selectedDate = date;            // YYYY-MM-DD, normalised by the extension
      selectedTimeType = type;        // must be one of the project's time types
      onAddClick();                   // the extension's own save routine
    }, { minutes, date: e.date, type, comment: e.comment || '' }, { sessionId: sid });

    // the extension reloads its frame after saving, so re-acquire the session to verify
    let hit = null;
    for (let i = 0; i < 30; i++) {
      await sleep(1000);
      const sid2 = await liveFrameSession(br, { wantWorkItemId: e.taskId, waitMs: 6000 });
      if (!sid2) continue;
      const rows = await readLogRowsFrom(br, { id: e.taskId, tries: 3 });
      hit = rows.find((r) => r[3] === e.date && r[4] === type && r[1] === hoursMinutes(minutes));
      if (hit) break;
    }
    if (!hit) throw new Error('entry did not appear in the log table');
    rec.status = 'logged';
    rec.row = hit;
  } catch (err) {
    rec.status = 'failed';
    rec.error = String(err);
    results.push(rec);
    break;
  }
  results.push(rec);
}

function hoursMinutes(mins) {
  const h = Math.floor(mins / 60), m = mins % 60;
  return h + ':' + String(m).padStart(2, '0');
}

const logged = results.filter((r) => r.status === 'logged').length;
const skipped = results.filter((r) => r.status === 'already-logged').length;
const planned = results.filter((r) => r.status === 'would-log').length;
const failed = results.filter((r) => r.status === 'failed').length;
for (const r of results) {
  console.log(`#${r.taskId} ${r.date} ${r.minutes}m ${r.type} -> ${r.status}${r.error ? ' : ' + r.error : ''}`);
}
console.log(`entries: ${results.length}, logged: ${logged}, already-logged: ${skipped}${dryRun ? ', would-log: ' + planned : ''}, failed: ${failed}`);
process.exit(failed ? 1 : 0);
