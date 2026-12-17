#!/usr/bin/env node
// Backfill the source identity (importKey) onto conversations that were installed before
// importKey existed, so later bundle rebuilds are matched by identity instead of by title.
//
// Usage : node backfill-import-keys.mjs <target-v2-dir> <bundle-dir> [<bundle-dir> ...]
//
// Matching: title + workspace_dir + created_at_ms (the same fingerprint the installer uses).
// Only rows that carry importedFrom but no importKey are touched.

import { DatabaseSync } from 'node:sqlite';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const TARGET = argv[0];
const BUNDLES = argv.slice(1);
if (!TARGET || !BUNDLES.length) {
  console.error('usage: node backfill-import-keys.mjs <target-v2-dir> <bundle-dir> [<bundle-dir> ...]');
  process.exit(2);
}
const dbPath = path.join(TARGET, 'sqlite', 'runtime-state.sqlite');
if (!existsSync(dbPath)) { console.error('no runtime database at ' + dbPath); process.exit(1); }

// fingerprint -> importKey, taken from the bundles
const wanted = new Map();
for (const b of BUNDLES) {
  const bundle = JSON.parse(readFileSync(path.join(b, 'bundle.json'), 'utf8'));
  for (const entry of bundle.sessions) {
    if (entry.status !== 'built') continue;
    const payload = JSON.parse(readFileSync(path.join(b, 'rows', entry.sessionId + '.json'), 'utf8'));
    const s = payload.session;
    let key = null;
    try { key = JSON.parse(s.extra_data_json).importKey ?? null; } catch { /* ignore */ }
    if (!key) continue;
    wanted.set(`${s.title}\u0000${s.workspace_dir}\u0000${s.created_at_ms}`, key);
  }
}

const db = new DatabaseSync(dbPath);
db.exec('PRAGMA busy_timeout = 15000');
const rows = db.prepare(`SELECT session_id, title, workspace_dir, created_at_ms, extra_data_json
  FROM local_runtime_sessions
  WHERE extra_data_json LIKE '%importedFrom%' AND json_extract(extra_data_json, '$.importKey') IS NULL`).all();

const upd = db.prepare('UPDATE local_runtime_sessions SET extra_data_json = ? WHERE session_id = ?');
let filled = 0, unmatched = [];
db.exec('BEGIN');
try {
  for (const r of rows) {
    const key = wanted.get(`${r.title}\u0000${r.workspace_dir}\u0000${r.created_at_ms}`);
    if (!key) { unmatched.push(r.title?.slice(0, 40)); continue; }
    const extra = JSON.parse(r.extra_data_json);
    extra.importKey = key;
    upd.run(JSON.stringify(extra), r.session_id);
    filled++;
  }
  db.exec('COMMIT');
} catch (err) { db.exec('ROLLBACK'); console.error('backfill failed:', err.message); process.exit(1); }

const remaining = db.prepare(`SELECT count(*) c FROM local_runtime_sessions
  WHERE extra_data_json LIKE '%importedFrom%' AND json_extract(extra_data_json, '$.importKey') IS NULL`).get().c;
db.close();

console.log(`importKey backfilled on ${filled} of ${rows.length} imported conversations`);
if (unmatched.length) {
  console.log(`${unmatched.length} could not be matched to a bundle entry:`);
  for (const t of unmatched) console.log(`  - ${t}`);
}
console.log(`still without importKey: ${remaining}`);
