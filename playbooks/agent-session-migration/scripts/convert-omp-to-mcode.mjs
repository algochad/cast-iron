#!/usr/bin/env node
// Convert oh-my-pi (omp) sessions into a portable MiniMax Code session bundle.
//
// Source : ~/.omp/agent/sessions/<cwd-slug>/<ISO>_<session-id>.jsonl
// Output : same bundle layout as convert-codex-to-mcode.mjs
//          <out>/sessions/<YYYY/MM/DD>/<dir>/{manifest.json,messages.jsonl}
//          <out>/rows/<sessionId>.json
//          <out>/bundle.json
//
// Usage : node convert-omp-to-mcode.mjs --out <bundle-dir> [--omp-home <dir>]

import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { randomBytes, createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';

const argv = process.argv.slice(2);
const argOf = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback; };
const OMP_HOME = argOf('--omp-home', path.join(os.homedir(), '.omp'));
const OUT = argOf('--out');
if (!OUT) { console.error('usage: --out <bundle-dir> [--omp-home <dir>]'); process.exit(2); }

const AGENT_NAME = 'mavis';
const RUNTIME = 'pi-agent';
const SESSIONS_DIR = path.join(OMP_HOME, 'agent', 'sessions');

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64url').replace(/=+$/, '');
const pad = (n, w) => String(n).padStart(w, '0');
const tsMs = (iso) => (iso ? Date.parse(iso) : Date.now());

function charTerms(s) {
  let out = '';
  for (const ch of String(s ?? '').toLowerCase()) out += ' c' + ch.codePointAt(0).toString(16);
  return out.trim();
}

function buildSessionDir(createdAtMs) {
  const d = new Date(createdAtMs);
  return {
    rel: `${d.getUTCFullYear()}/${pad(d.getUTCMonth() + 1, 2)}/${pad(d.getUTCDate(), 2)}`,
    stamp: `${pad(d.getUTCHours(), 2)}-${pad(d.getUTCMinutes(), 2)}-${pad(d.getUTCSeconds(), 2)}-${pad(d.getUTCMilliseconds(), 3)}`,
  };
}

function textOf(parts) {
  return (parts || []).filter((p) => p.type === 'text').map((p) => p.text || '').join('\n');
}

function thinkingOf(part) {
  if (part.thinking) return part.thinking;
  const sum = part.summary || [];
  const t = sum.map((s) => s.text || s.content?.text || '').join('\n').trim();
  return t;
}

function convertContent(content, role) {
  const out = [];
  let text = '';
  let thinking = '';
  const toolCalls = [];
  for (const p of content || []) {
    if (p.type === 'text') { text += (text ? '\n' : '') + (p.text || ''); }
    else if (p.type === 'thinking') { const th = thinkingOf(p); if (th) thinking += (thinking ? '\n' : '') + th; }
    else if (p.type === 'toolCall') toolCalls.push({ id: p.id, name: p.name, arguments: p.arguments });
  }
  return { text, thinking, toolCalls };
}

function buildMessages(records, sessionId) {
  const lines = [];
  const rows = [];
  let turnCounter = 0;
  let currentTurn = null;
  let lastTs = null;

  for (const rec of records) {
    if (rec.type !== 'message') continue;
    const m = rec.message || {};
    const role = m.role;
    const at = m.timestamp ?? tsMs(rec.timestamp);

    if (role === 'user') {
      currentTurn = `turn_${sessionId.slice(0, 8)}_${++turnCounter}`;
      const text = textOf(m.content);
      if (!text.trim()) continue;
      const messageId = `msg-${randomBytes(16).toString('hex')}`;
      lines.push({ message_id: messageId, turn_id: currentTurn,
        message: { role: 'user', content: [{ type: 'text', text }], timestamp: at,
                   canonicalTextRange: { startOffset: 0, endOffset: text.length } } });
      rows.push({ msg_id: messageId, role: 'user', turn_id: currentTurn, created_at_ms: at,
        data: { msg_id: messageId, role: 'user', msg_content: text, msg_type: 1, timestamp: at,
                query_key: `turn:${currentTurn}`, turnId: currentTurn, source: 'api' } });
      lastTs = at;
      continue;
    }

    if (role === 'assistant') {
      const { text, thinking, toolCalls } = convertContent(m.content);
      const content = [];
      if (thinking) content.push({ type: 'thinking', thinking });
      if (text) content.push({ type: 'text', text });
      for (const tc of toolCalls) content.push({ type: 'toolCall', id: tc.id, name: tc.name, arguments: tc.arguments });
      if (!content.length) continue;
      const messageId = `msg-${randomBytes(16).toString('hex')}`;
      const turn = currentTurn || (currentTurn = `turn_${sessionId.slice(0, 8)}_1`);
      lines.push({ message_id: messageId, turn_id: turn,
        message: { role: 'assistant', content,
                   api: m.api ?? 'anthropic-messages', provider: m.provider ?? 'minimax', model: m.model ?? null,
                   usage: m.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
                   stopReason: m.stopReason ?? 'endTurn', timestamp: at, responseId: m.responseId ?? messageId } });
      const data = { msg_id: messageId, role: 'assistant', turn_id: turn, turnId: turn, timestamp: at, msg_type: 2,
                     msg_content: text, source: 'api' };
      if (thinking) data.thinking_content = thinking;
      if (toolCalls.length) {
        data.tool_calls = toolCalls.map((tc) => ({
          tool_name: tc.name, tool_call_id: tc.id, tool_call_status: 2,
          tool_call_args: typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments ?? {}),
        }));
      }
      rows.push({ msg_id: messageId, role: 'assistant', turn_id: turn, created_at_ms: at, data });
      lastTs = at;
      continue;
    }

    if (role === 'toolResult') {
      const messageId = `msg-${randomBytes(16).toString('hex')}`;
      const turn = currentTurn || (currentTurn = `turn_${sessionId.slice(0, 8)}_1`);
      lines.push({ message_id: messageId, turn_id: turn,
        message: { role: 'toolResult', toolCallId: m.toolCallId, toolName: m.toolName,
                   content: [{ type: 'text', text: textOf(m.content) }], details: null,
                   isError: !!m.isError, timestamp: at } });
      lastTs = at;
      continue;
    }
    // 'developer' / system-flavoured messages are dropped on purpose
  }
  return { lines, rows, lastTs };
}

function* sessionFiles(dir) {
  if (!existsSafe(dir)) return;
  for (const slug of readdirSync(dir)) {
    const sub = path.join(dir, slug);
    let entries = [];
    try { entries = readdirSync(sub); } catch { continue; }
    for (const f of entries) {
      if (!f.endsWith('.jsonl')) continue;
      yield { slug, file: path.join(sub, f), name: f };
    }
  }
}

function existsSafe(p) { try { statSync(p); return true; } catch { return false; } }

const index = [];
let skipped = 0;

for (const { file, name } of sessionFiles(SESSIONS_DIR)) {
  const raw = readFileSync(file, 'utf8');
  const records = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try { records.push(JSON.parse(line)); } catch { /* tolerate partial line */ }
  }

  const meta = records.find((r) => r.type === 'session');
  let title = '';
  for (const r of records) {
    if (r.type === 'title' || r.type === 'title_change') if (r.title) title = r.title;
  }
  if (!meta) { skipped++; index.push({ ompFile: name, status: 'skipped', reason: 'no session record' }); continue; }
  const ompId = meta.id;
  const cwd = meta.cwd || process.cwd();
  const createdAtMs = tsMs(meta.timestamp);

  const { lines, rows, lastTs } = buildMessages(records, ompId);
  if (!lines.length) { skipped++; index.push({ ompFile: name, status: 'skipped', reason: 'no messages' }); continue; }

  // Deterministic id: rebuilding the bundle must not create a second session for the same thread
  const importKey = `omp:${ompId}`;
  const sessionId = 'mvs_' + createHash('sha256').update(importKey).digest('hex').slice(0, 32);
  const { rel, stamp } = buildSessionDir(createdAtMs);
  const relDir = `${rel}/${stamp}-session_${b64(sessionId)}`;
  const finalTitle = (title || `omp conversation ${ompId.slice(0, 8)}`).slice(0, 200);
  const updatedAtMs = lastTs || createdAtMs;

  const manifest = {
    schemaVersion: 1, sessionId, createdAtMs, updatedAtMs,
    source: 'local-runtime', layout: 'v2-final-dated-session',
    paths: { sessionDir: '@@SESSION_DIR@@', ledger: '@@SESSION_DIR@@/ledger.jsonl', display: '@@SESSION_DIR@@/display.jsonl',
             snapshot: '@@SESSION_DIR@@/snapshot.json', reports: '@@SESSION_DIR@@/reports', messages: '@@SESSION_DIR@@/messages.jsonl' },
  };

  const extraData = {
    titleSource: 'auto', titleReviewState: 'completed', appMode: 'coding', toolCallMode: 'ptc',
    effectiveModel: 'minimax/MiniMax-M3.1-Flash', effectiveModelVariant: 'thinking',
    effectiveModelThinking: { effort: 'default' }, effectiveModelContextWindow: 512000,
    origin: 'user', sessionDataVersion: 4, sessionOrigin: 'local-runtime',
    importedFrom: 'omp', importKey, ompSessionId: ompId, ompSessionFile: file, ompTitle: title,
  };

  const sessionRow = {
    session_id: sessionId,
    record_json: JSON.stringify({ sessionId, agentName: AGENT_NAME, workspaceDir: cwd, runtime: RUNTIME,
      sessionType: 'root', archived: false, visibility: 'visible', status: 'idle', createdAtMs, updatedAtMs }),
    updated_at_ms: updatedAtMs, columnar_version: 3, agent_name: AGENT_NAME, runtime: RUNTIME,
    session_type: 'root', status: 'idle', archived: 0, visibility: 'visible', session_kind: 'conversation',
    purpose: null, purpose_kind: '', origin_cron_id: null, parent_session_id: null,
    workspace_dir: cwd, project_workspace_dir: cwd, is_default_workspace: 0, title: finalTitle,
    created_at_ms: createdAtMs, error_message: null, error_code: null,
    extra_data_json: JSON.stringify(extraData), project_id: null, history_relative_dir: relDir,
  };

  const ftsRow = {
    session_id: sessionId, session_id_terms: charTerms(sessionId), agent_name_terms: charTerms(AGENT_NAME),
    title_terms: charTerms(finalTitle), workspace_dir_terms: charTerms(cwd), purpose_terms: '',
    status_terms: charTerms('idle'), session_type_terms: charTerms('root'),
  };

  const dir = path.join(OUT, 'sessions', relDir);
  mkdirSync(dir, { recursive: true });
  mkdirSync(path.join(OUT, 'rows'), { recursive: true });
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  writeFileSync(path.join(dir, 'messages.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  writeFileSync(path.join(OUT, 'rows', sessionId + '.json'), JSON.stringify({ session: sessionRow, fts: ftsRow, rows }, null, 2));

  index.push({ ompFile: name, ompSessionId: ompId, sessionId, relDir, title: finalTitle, cwd,
    status: 'built', messages: lines.length, rows: rows.length });
  console.log(`[built] ${ompId}  ${String(lines.length).padStart(4)} msgs  ${finalTitle.slice(0, 58)}`);
}

const summary = {
  generatedAt: new Date().toISOString(), dryRun: false, source: 'omp', ompHome: OMP_HOME,
  total: index.length, built: index.filter((i) => i.status === 'built').length, skipped, sessions: index,
};
mkdirSync(OUT, { recursive: true });
writeFileSync(path.join(OUT, 'bundle.json'), JSON.stringify(summary, null, 2));
console.log(`\nbuilt ${summary.built}/${index.length} omp conversations (skipped ${skipped})`);
