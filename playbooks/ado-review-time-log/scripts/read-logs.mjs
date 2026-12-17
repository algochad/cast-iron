#!/usr/bin/env node
/**
 * Read the Time Log entries of one or more work items, through the Time Log extension frame.
 *
 * READ-ONLY.
 *
 * Usage: read-logs.mjs --org <org> --project <project> --ids <id,id,id> [--port 9222]
 */
import { CDP, readLogRows, parseArgs } from './lib/cdp.mjs';

const args = parseArgs();
const org = args.org, project = args.project;
const ids = String(args.ids || '').split(',').map((s) => Number(s.trim())).filter(Boolean);
if (!org || !project || !ids.length) {
  console.error('usage: read-logs.mjs --org <org> --project <project> --ids <id,id,id> [--port N]');
  process.exit(2);
}

const page = await CDP.attachPage();
const br = await CDP.attachBrowser();
await br.send('Target.setDiscoverTargets', { discover: true });

const out = [];
for (const id of ids) {
  const rec = { id };
  try {
    rec.rows = await readLogRows(page, br, { org, project, id });
    rec.minutes = rec.rows.reduce((t, r) => {
      const [h, m] = (r[1] || '0:0').split(':').map(Number);
      return t + (h || 0) * 60 + (m || 0);
    }, 0);
  } catch (e) {
    rec.error = String(e);
  }
  out.push(rec);
}

console.log(JSON.stringify(out, null, 1));
console.log('items: ' + out.length + ', entries: ' + out.reduce((t, r) => t + (r.rows ? r.rows.length : 0), 0));
process.exit(out.some((r) => r.error) ? 1 : 0);
