#!/usr/bin/env node
// Read-only verification of an installed Codex import in a MiniMax Code v2 data directory.
//
// Usage : node verify.mjs <target-v2-dir>

import { DatabaseSync } from 'node:sqlite';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

const TARGET = process.argv[2];
if (!TARGET) { console.error('usage: node verify.mjs <target-v2-dir>'); process.exit(2); }
const dbPath = path.join(TARGET, 'sqlite', 'runtime-state.sqlite');
if (!existsSync(dbPath)) { console.error('no runtime database at ' + dbPath); process.exit(1); }

const db = new DatabaseSync(dbPath, { readOnly: true });
const sessions = db.prepare(`SELECT session_id, title, workspace_dir, history_relative_dir, extra_data_json
  FROM local_runtime_sessions WHERE extra_data_json LIKE '%"importedFrom"%'`).all();

let ok = 0, bad = 0;
console.log(`imported sessions found: ${sessions.length}\n`);
for (const s of sessions) {
  const dir = path.join(TARGET, 'sessions', s.history_relative_dir);
  const msgFile = path.join(dir, 'messages.jsonl');
  const manifestFile = path.join(dir, 'manifest.json');
  const rows = db.prepare('SELECT count(*) c FROM local_runtime_message_rows WHERE session_id = ?').get(s.session_id).c;
  const fts = db.prepare('SELECT count(*) c FROM local_runtime_sessions_fts WHERE session_id = ?').get(s.session_id).c;
  const msgs = existsSync(msgFile) ? readFileSync(msgFile, 'utf8').split('\n').filter(Boolean).length : 0;
  const manifestOk = existsSync(manifestFile);
  const problems = [];
  if (!manifestOk) problems.push('manifest missing');
  if (!msgs) problems.push('messages.jsonl empty/missing');
  if (!rows) problems.push('no message rows');
  if (!fts) problems.push('no search entry');
  if (problems.length) { bad++; console.log(`  FAIL ${s.session_id}  ${problems.join(', ')}  (${s.title?.slice(0,40)})`); }
  else {
    ok++;
    let src = '?';
    try { src = JSON.parse(s.extra_data_json).importedFrom ?? '?'; } catch { /* ignore */ }
    console.log(`  ok   ${s.session_id}  ${String(msgs).padStart(4)} msgs  ${String(rows).padStart(4)} rows  [${src}]  ${s.title?.slice(0,44)}`);
  }
}

const dupKeys = db.prepare(`SELECT json_extract(extra_data_json,'$.importKey') k, count(*) c
  FROM local_runtime_sessions WHERE json_extract(extra_data_json,'$.importKey') IS NOT NULL
  GROUP BY k HAVING c > 1`).all();
for (const d of dupKeys) console.log(`  DUPLICATE importKey ${d.k} appears ${d.c} times`);

const total = db.prepare('SELECT count(*) c FROM local_runtime_sessions').get().c;
const visible = db.prepare(`SELECT count(*) c FROM local_runtime_sessions WHERE agent_name='mavis' AND archived=0 AND visibility<>'hidden' AND session_kind NOT IN ('peek','cron','channel')`).get().c;
db.close();

console.log(`\nimported ok: ${ok}, failed: ${bad}`);
if (dupKeys.length) console.log(`duplicate source conversations: ${dupKeys.length}`);
else console.log('no duplicate source conversations');
console.log(`store now holds ${total} sessions (${visible} visible conversations)`);
process.exit(bad ? 1 : 0);
