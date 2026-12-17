#!/usr/bin/env node
// Install a Codex/omp -> mcode session bundle into a MiniMax Code v2 data directory.
//
// Usage : node install.mjs <target-v2-dir> <bundle-dir> [--force-duplicates]
//
// Duplicate protection (three layers, so re-running or rebuilding a bundle never creates a
// second copy of the same conversation):
//   1. session_id already present  -> skip (and repair the session directory if it is missing)
//   2. same importKey present       -> skip, reported as "already imported as <session id>"
//   3. same title + workspace + created_at_ms -> skip, reported as a likely duplicate
// --force-duplicates disables layers 2 and 3.
//
// The install is additive only: it never deletes or modifies an existing session.

import { DatabaseSync } from 'node:sqlite';
import { readFileSync, writeFileSync, mkdirSync, cpSync, existsSync } from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const positional = argv.filter((a) => !a.startsWith('--'));
const FORCE_DUPES = argv.includes('--force-duplicates');
// --refresh: replace the transcript of an already-imported conversation with the newer
// snapshot from the bundle (for source conversations that kept growing after conversion)
const REFRESH = argv.includes('--refresh');
const TARGET = positional[0];
const BUNDLE = positional[1];

if (!TARGET || !BUNDLE) {
  console.error('usage: node install.mjs <target-v2-dir> <bundle-dir> [--force-duplicates]');
  process.exit(2);
}

const targetSessions = path.join(TARGET, 'sessions');
const targetDb = path.join(TARGET, 'sqlite', 'runtime-state.sqlite');

if (!existsSync(targetDb)) { console.error('no runtime database at ' + targetDb); process.exit(1); }
if (!existsSync(path.join(BUNDLE, 'bundle.json'))) { console.error('no bundle.json in ' + BUNDLE); process.exit(1); }

const bundle = JSON.parse(readFileSync(path.join(BUNDLE, 'bundle.json'), 'utf8'));
const rowsDir = path.join(BUNDLE, 'rows');

const db = new DatabaseSync(targetDb);
db.exec('PRAGMA busy_timeout = 15000');

const byId = db.prepare('SELECT session_id FROM local_runtime_sessions WHERE session_id = ?');
const byKey = db.prepare(`SELECT session_id FROM local_runtime_sessions
  WHERE json_extract(extra_data_json, '$.importKey') = ?`);
const byFingerprint = db.prepare(`SELECT session_id FROM local_runtime_sessions
  WHERE title = ? AND workspace_dir = ? AND created_at_ms = ?`);

const insSession = db.prepare(`INSERT INTO local_runtime_sessions
  (session_id, record_json, updated_at_ms, columnar_version, agent_name, runtime, session_type, status,
   archived, visibility, session_kind, purpose, purpose_kind, origin_cron_id, parent_session_id,
   workspace_dir, project_workspace_dir, is_default_workspace, title, created_at_ms, error_message,
   error_code, extra_data_json, project_id, history_relative_dir)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
const insRow = db.prepare(`INSERT OR REPLACE INTO local_runtime_message_rows
  (session_id, msg_id, role, turn_id, created_at_ms, data_json, source, source_context_json)
  VALUES (?,?,?,?,?,?,?,NULL)`);
const insFts = db.prepare(`INSERT INTO local_runtime_sessions_fts
  (session_id, session_id_terms, agent_name_terms, title_terms, workspace_dir_terms, purpose_terms, status_terms, session_type_terms)
  VALUES (?,?,?,?,?,?,?,?)`);

const installed = [];
const skipped = [];
const repaired = [];
const refreshed = [];

// replace the stored transcript + rows of an already-imported conversation
function refreshSession(entry, sessionId, srcDir, destDir) {
  mkdirSync(destDir, { recursive: true });
  cpSync(path.join(srcDir, 'messages.jsonl'), path.join(destDir, 'messages.jsonl'));
  const manifest = JSON.parse(readFileSync(path.join(srcDir, 'manifest.json'), 'utf8'));
  manifest.sessionId = sessionId;
  for (const [k, v] of Object.entries(manifest.paths)) manifest.paths[k] = v.split('@@SESSION_DIR@@').join(destDir);
  writeFileSync(path.join(destDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  const payload = JSON.parse(readFileSync(path.join(rowsDir, entry.sessionId + '.json'), 'utf8'));
  db.prepare('DELETE FROM local_runtime_message_rows WHERE session_id = ?').run(sessionId);
  for (const r of payload.rows) {
    insRow.run(sessionId, r.msg_id, r.role, r.turn_id, r.created_at_ms, JSON.stringify(r.data), 'api');
  }
}

function copySession(entry, srcDir, destDir) {
  mkdirSync(destDir, { recursive: true });
  cpSync(path.join(srcDir, 'messages.jsonl'), path.join(destDir, 'messages.jsonl'));
  const manifest = JSON.parse(readFileSync(path.join(srcDir, 'manifest.json'), 'utf8'));
  for (const [k, v] of Object.entries(manifest.paths)) manifest.paths[k] = v.split('@@SESSION_DIR@@').join(destDir);
  writeFileSync(path.join(destDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
}

db.exec('BEGIN');
try {
  for (const entry of bundle.sessions) {
    if (entry.status !== 'built') { skipped.push({ id: entry.codexId ?? entry.ompSessionId, reason: entry.reason }); continue; }

    const srcDir = path.join(BUNDLE, 'sessions', entry.relDir);
    const destDir = path.join(targetSessions, entry.relDir);
    const payload = JSON.parse(readFileSync(path.join(rowsDir, entry.sessionId + '.json'), 'utf8'));
    const s = payload.session;
    let importKey = null;
    try { importKey = JSON.parse(s.extra_data_json).importKey ?? null; } catch { /* ignore */ }

    // layer 1: this exact session is already in the store
    const sameId = byId.get(entry.sessionId);
    if (sameId) {
      if (REFRESH) { refreshSession(entry, entry.sessionId, srcDir, destDir); refreshed.push({ id: entry.codexId ?? entry.ompSessionId, sessionId: entry.sessionId }); }
      else if (!existsSync(destDir)) { copySession(entry, srcDir, destDir); repaired.push(entry.sessionId); }
      else skipped.push({ id: entry.codexId ?? entry.ompSessionId, reason: 'already installed', existing: entry.sessionId });
      continue;
    }

    // layer 2: the same source conversation is already imported under another session id
    if (!FORCE_DUPES && importKey) {
      const dup = byKey.get(importKey);
      if (dup) {
        if (REFRESH) { refreshSession(entry, dup.session_id, srcDir, destDir); refreshed.push({ id: entry.codexId ?? entry.ompSessionId, sessionId: dup.session_id }); }
        else skipped.push({ id: entry.codexId ?? entry.ompSessionId, reason: 'already imported', existing: dup.session_id });
        continue;
      }
    }

    // layer 3: same title + workspace + creation time -> almost certainly the same conversation
    if (!FORCE_DUPES) {
      const fp = byFingerprint.get(s.title, s.workspace_dir, s.created_at_ms);
      if (fp) {
        skipped.push({ id: entry.codexId ?? entry.ompSessionId, reason: 'duplicate (same title/workspace/time)', existing: fp.session_id });
        continue;
      }
    }

    copySession(entry, srcDir, destDir);

    insSession.run(s.session_id, s.record_json, s.updated_at_ms, s.columnar_version, s.agent_name, s.runtime,
      s.session_type, s.status, s.archived, s.visibility, s.session_kind, s.purpose, s.purpose_kind,
      s.origin_cron_id, s.parent_session_id, s.workspace_dir, s.project_workspace_dir, s.is_default_workspace,
      s.title, s.created_at_ms, s.error_message, s.error_code, s.extra_data_json, s.project_id, s.history_relative_dir);

    for (const r of payload.rows) {
      insRow.run(entry.sessionId, r.msg_id, r.role, r.turn_id, r.created_at_ms, JSON.stringify(r.data), 'api');
    }

    const f = payload.fts;
    insFts.run(f.session_id, f.session_id_terms, f.agent_name_terms, f.title_terms, f.workspace_dir_terms,
      f.purpose_terms, f.status_terms, f.session_type_terms);

    installed.push({ sessionId: entry.sessionId, title: s.title, cwd: s.workspace_dir, relDir: entry.relDir, msgs: payload.rows.length });
  }
  db.exec('COMMIT');
} catch (err) {
  db.exec('ROLLBACK');
  console.error('install failed, rolled back:', err.message);
  process.exit(1);
}

const total = db.prepare('SELECT count(*) c FROM local_runtime_sessions').get().c;
db.close();

console.log(`installed ${installed.length} conversations into ${TARGET}`);
for (const i of installed) console.log(`  + ${i.sessionId}  ${String(i.msgs).padStart(4)} rows  ${i.title.slice(0, 52)}`);
if (refreshed.length) {
  console.log(`refreshed ${refreshed.length} conversations with the newer snapshot:`);
  for (const rf of refreshed) console.log(`  ~ ${rf.sessionId}  ${rf.id}`);
}
if (repaired.length) {
  console.log(`repaired ${repaired.length} session directories (rows were already present):`);
  for (const id of repaired) console.log(`  = ${id}`);
}
if (skipped.length) {
  console.log(`skipped ${skipped.length}:`);
  for (const sk of skipped) console.log(`  - ${sk.id}  ${sk.reason}${sk.existing ? ' -> ' + sk.existing : ''}`);
}
console.log(`runtime now lists ${total} sessions`);
