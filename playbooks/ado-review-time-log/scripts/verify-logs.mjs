#!/usr/bin/env node
/**
 * Reconcile time-log entries against the extension's own document collection - the ledger.
 *
 * Use this after a write, and after a crash, to prove what actually landed: per work item,
 * per date, and per type. The Time Log Summary pivot is not needed and may not even render.
 *
 * READ-ONLY.
 *
 * Usage:
 *   verify-logs.mjs --org <org> --ids <id,id,id> [--user "<display name>"] [--from YYYY-MM-DD]
 *                     [--to YYYY-MM-DD] [--port 9222]
 */
import { CDP, liveFrameSession, openWorkItem, parseArgs } from './lib/cdp.mjs';
import { getWorkItems } from './lib/ado.mjs';

const args = parseArgs();
const org = args.org;
const ids = String(args.ids || '').split(',').map((s) => Number(s.trim())).filter(Boolean);
if (!org || !ids.length) {
  console.error('usage: verify-logs.mjs --org <org> --project <project> --ids <id,id,id> [--user "<name>"] [--from D] [--to D] [--port N]');
  process.exit(2);
}
const user = args.user || null;
const from = args.from || null;
const to = args.to || null;

// the ledger lives in the extension service, reachable only from the extension frame
const page = await CDP.attachPage();
const br = await CDP.attachBrowser();
await br.send('Target.setDiscoverTargets', { discover: true });
if (!args.project) {
  console.error('a --project is needed to open a work item page (any project in the org will do)');
  process.exit(2);
}
await openWorkItem(page, org, args.project, ids[0]);

let sid = null;
for (let i = 0; i < 30 && !sid; i++) {
  sid = await liveFrameSession(br, { waitMs: 8000 });
}
if (!sid) { console.error('time log frame unavailable'); process.exit(1); }

const ledger = await br.evalFn(async () => {
  const ds = await VSS.getService(VSS.ServiceIds.ExtensionData);
  const docs = await ds.getDocuments('TimeLogData');
  return docs.map((d) => ({ id: d.id, wi: d.workItemId, date: d.date, minutes: d.minutes, type: d.type, user: d.user, comment: d.comment || '' }));
}, null, { sessionId: sid });

const mine = user ? ledger.filter((d) => d.user === user) : ledger;
const perItem = Object.fromEntries(ids.map((id) => [id, mine.filter((d) => d.wi === id).map((d) => d.date + ' ' + d.minutes + 'm ' + d.type)]));
const byDate = {};
for (const d of mine) {
  if (from && d.date < from) continue;
  if (to && d.date > to) continue;
  byDate[d.date] = (byDate[d.date] || 0) + Number(d.minutes);
}
const { items } = await getWorkItems(page, org, ids);
const fields = Object.fromEntries(items.map((w) => [w.id, {
  state: w.fields['System.State'],
  completedWork: w.fields['Microsoft.VSTS.Scheduling.CompletedWork'] ?? null,
  assignee: w.fields['System.AssignedTo']?.displayName ?? null,
}]));

console.log(JSON.stringify({
  user: user || '(all users)',
  perItem,
  dailyTotals: Object.entries(byDate).sort().map(([d, m]) => d + ' ' + Math.floor(m / 60) + 'h' + String(m % 60).padStart(2, '0')),
  workItemFields: fields,
  ledgerSize: ledger.length,
}, null, 1));
process.exit(0);
