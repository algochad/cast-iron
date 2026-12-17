#!/usr/bin/env node
// Move an imported conversation to a different workspace, so it is filed under a project
// you actually browse (e.g. out of /tmp into your home workspace).
//
// Usage : node refile-workspace.mjs <target-v2-dir> <session-id|importKey> <new-workspace-dir>
//
// Updates workspace_dir, project_workspace_dir and project_id (creating the target project
// row the same way the app's own trigger does), then refreshes that project's aggregates.

import { DatabaseSync } from 'node:sqlite';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const [TARGET, WHO, NEW_WS] = process.argv.slice(2);
if (!TARGET || !WHO || !NEW_WS) {
  console.error('usage: node refile-workspace.mjs <target-v2-dir> <session-id|importKey> <new-workspace-dir>');
  process.exit(2);
}
const dbPath = path.join(TARGET, 'sqlite', 'runtime-state.sqlite');
if (!existsSync(dbPath)) { console.error('no runtime database at ' + dbPath); process.exit(1); }

const db = new DatabaseSync(dbPath);
db.exec('PRAGMA busy_timeout = 15000');

const byId = db.prepare('SELECT * FROM local_runtime_sessions WHERE session_id = ?').get(WHO);
const byKey = db.prepare(`SELECT * FROM local_runtime_sessions
  WHERE json_extract(extra_data_json, '$.importKey') = ?`).get(WHO);
const row = byId ?? byKey;
if (!row) { console.error('no imported session matches ' + WHO); process.exit(1); }

const oldProject = row.project_id;
const oldWs = row.workspace_dir;

// target project (create it the way the app's insert trigger does)
let proj = db.prepare(`SELECT project_id FROM local_runtime_projects
  WHERE project_kind = 'workspace' AND workspace_dir = ?`).get(NEW_WS);
if (!proj) {
  const now = row.updated_at_ms;
  db.prepare(`INSERT INTO local_runtime_projects
    (project_kind, workspace_dir, latest_activity_at_ms, created_at_ms, updated_at_ms)
    VALUES ('workspace', ?, ?, ?, ?)`).run(NEW_WS, now, now, now);
  proj = db.prepare(`SELECT project_id FROM local_runtime_projects
    WHERE project_kind = 'workspace' AND workspace_dir = ?`).get(NEW_WS);
}

const record = JSON.parse(row.record_json);
record.workspaceDir = NEW_WS;

db.exec('BEGIN');
try {
  db.prepare(`UPDATE local_runtime_sessions
    SET workspace_dir = ?, project_workspace_dir = ?, project_id = ?, record_json = ?
    WHERE session_id = ?`).run(NEW_WS, NEW_WS, proj.project_id, JSON.stringify(record), row.session_id);

  // refresh both projects' aggregates with the app's own SQL
  const agg = `UPDATE local_runtime_projects
    SET latest_activity_at_ms = COALESCE((
          SELECT MAX(s.updated_at_ms) FROM local_runtime_sessions s
          WHERE s.project_id = local_runtime_projects.project_id
            AND s.columnar_version = 3 AND s.archived = 0 AND s.visibility <> 'hidden'
            AND s.session_kind NOT IN ('peek', 'channel', 'cron')
        ), 0),
        session_count = (
          SELECT COUNT(*) FROM local_runtime_sessions s
          WHERE s.project_id = local_runtime_projects.project_id
            AND s.columnar_version = 3 AND s.archived = 0 AND s.visibility <> 'hidden'
            AND s.session_kind NOT IN ('peek', 'channel', 'cron')
            AND s.parent_session_id IS NULL
        )
    WHERE project_id IN (?, ?)`;
  db.prepare(agg).run(oldProject ?? 0, proj.project_id);
  db.exec('COMMIT');
} catch (err) { db.exec('ROLLBACK'); console.error('refile failed:', err.message); process.exit(1); }

console.log(`moved "${row.title}" from ${oldWs} -> ${NEW_WS} (project ${proj.project_id})`);
db.close();
