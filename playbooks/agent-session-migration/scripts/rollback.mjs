#!/usr/bin/env node
// Remove previously installed Codex-import sessions from a MiniMax Code v2 data directory.
//
// Usage : node rollback.mjs <target-v2-dir> <bundle-dir>
//
// Only sessions listed in the bundle are touched. Existing native sessions are never modified.

import { DatabaseSync } from 'node:sqlite';
import { readFileSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';

const raw = process.argv.slice(2);
const ALL = raw.includes('--all');
const argv = raw.filter((a) => !a.startsWith('--'));
const TARGET = argv[0];
const BUNDLE = argv[1];
if (!TARGET || (!BUNDLE && !ALL)) { console.error('usage: node rollback.mjs <target-v2-dir> <bundle-dir> | --all'); process.exit(2); }

const dbPath = path.join(TARGET, 'sqlite', 'runtime-state.sqlite');
if (!existsSync(dbPath)) { console.error('no runtime database at ' + dbPath); process.exit(1); }
const bundle = BUNDLE ? JSON.parse(readFileSync(path.join(BUNDLE, 'bundle.json'), 'utf8')) : { sessions: [] };

const db = new DatabaseSync(dbPath);
db.exec('PRAGMA busy_timeout = 15000');
const ids = ALL
  ? db.prepare(`SELECT session_id FROM local_runtime_sessions WHERE extra_data_json LIKE '%"importedFrom"%'`).all().map((r) => r.session_id)
  : bundle.sessions.filter((s) => s.sessionId).map((s) => s.sessionId);

function db2Dirs(target, dbFile, sessionIds) {
  const d = new DatabaseSync(dbFile, { readOnly: true });
  const rows = d.prepare('SELECT history_relative_dir FROM local_runtime_sessions WHERE session_id = ?');
  const out = [];
  for (const id of sessionIds) { const r = rows.get(id); if (r?.history_relative_dir) out.push(r.history_relative_dir); }
  d.close();
  return out;
}

const relDirs = db2Dirs(TARGET, dbPath, ids);

let removed = 0;
db.exec('BEGIN');
try {
  for (const id of ids) {
    const present = db.prepare('SELECT count(*) c FROM local_runtime_sessions WHERE session_id = ?').get(id).c;
    if (!present) continue;
    db.prepare('DELETE FROM local_runtime_message_rows WHERE session_id = ?').run(id);
    db.prepare('DELETE FROM local_runtime_message_row_migrations WHERE session_id = ?').run(id);
    db.prepare('DELETE FROM local_runtime_sessions_fts WHERE session_id = ?').run(id);
    db.prepare('DELETE FROM local_runtime_sessions WHERE session_id = ?').run(id);
    removed++;
  }
  db.exec('COMMIT');
} catch (err) { db.exec('ROLLBACK'); console.error('rollback failed:', err.message); process.exit(1); }
db.close();

for (const rel of relDirs) {
  const dir = path.join(TARGET, 'sessions', rel);
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
}
console.log(`removed ${removed} imported sessions from ${TARGET}`);
