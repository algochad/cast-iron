#!/usr/bin/env node
/**
 * Move work items to a new state, changing nothing else.
 *
 * Each change is revision-guarded (op "test" on /rev), validated with validateOnly, applied,
 * then re-read and checked: state changed, rev incremented, title, assignee, parent and type
 * unchanged.
 *
 * Usage:
 *   set-states.mjs --org <org> --changes <changes.json> [--dry-run] [--port 9222]
 *
 * changes.json: { "changes": [ { "id": 155270, "state": "Ready for UAT" } ] }
 */
import { readFileSync } from 'node:fs';
import { CDP, parseArgs, ensureOrg } from './lib/cdp.mjs';
import { setStates } from './lib/ado.mjs';

const args = parseArgs();
if (!args.org || !args.changes) {
  console.error('usage: set-states.mjs --org <org> --changes <changes.json> [--dry-run] [--port N]');
  process.exit(2);
}
const file = JSON.parse(readFileSync(args.changes, 'utf8'));
const changes = file.changes || [];
if (!changes.length) { console.error('changes file has no entries'); process.exit(2); }

const page = await CDP.attachPage();
await ensureOrg(page, args.org);
const results = await setStates(page, args.org, changes, { dryRun: !!args['dry-run'] });

// "already" (the item is in that state) and "validated" (dry-run) are no-ops, not failures.
const OK = new Set(['moved', 'already', 'validated']);
const counts = { moved: 0, already: 0, validated: 0, failed: 0 };
for (const r of results) {
  const b = r.before || {}, a = r.after || {};
  const ok = r.checks ? Object.values(r.checks).every(Boolean) : true;
  if (OK.has(r.status) && ok) counts[r.status]++;
  else counts.failed++;
  console.log(`#${r.id} ${b.state || '?'} -> ${a.state || r.target} [${r.status}]${ok ? '' : ' CHECKS:' + JSON.stringify(r.checks || {})}${r.error ? ' : ' + r.error : ''}${r.validate && r.validate !== 'ok' ? ' : ' + r.validate : ''}`);
}
console.log(`moved: ${counts.moved}, already: ${counts.already}, validated: ${counts.validated}, failed: ${counts.failed}`);
process.exit(counts.failed ? 1 : 0);
