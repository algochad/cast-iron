#!/usr/bin/env node
// Convert Codex CLI/VS Code conversations into a portable MiniMax Code session bundle.
//
// Source : <codex-home>/state_5.sqlite (threads index) + rollout-*.jsonl[.zst] transcripts
// Output : <out>/sessions/<YYYY/MM/DD>/<dir>/{manifest.json,messages.jsonl}   (native session dirs)
//          <out>/rows/<sessionId>.json                                       (runtime DB rows)
//          <out>/bundle.json                                                 (index)
//
// Usage : node convert-codex-to-mcode.mjs --out <bundle-dir> [--codex-home <dir>] [--only <threadId>]
//
// This script never touches a MiniMax Code data directory; install.mjs does that, given a target path.

import { DatabaseSync } from 'node:sqlite';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { zstdDecompressSync } from 'node:zlib';
import { randomBytes, createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';

const argv = process.argv.slice(2);
const argOf = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback; };
const CODEX_HOME = argOf('--codex-home', path.join(os.homedir(), '.codex'));
const OUT = argOf('--out');
if (!OUT) { console.error('usage: --out <bundle-dir> [--codex-home <dir>] [--only <threadId>]'); process.exit(2); }
const ONLY = argOf('--only', null);
const DRY_RUN = argv.includes('--dry-run');

const AGENT_NAME = 'mavis';
const RUNTIME = 'pi-agent';
const MAX_TOOL_TEXT = 8000;
const MAX_TOOL_ARGS = 4000;
const MAX_ASSISTANT_TEXT = 60000;

/* ---------- Codex transcript parsing ------------------------------------ */

function readRollout(file) {
  const raw = readFileSync(file);
  const text = file.endsWith('.zst') ? zstdDecompressSync(raw).toString('utf8') : raw.toString('utf8');
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* tolerate partial line */ }
  }
  return out;
}

const tsMs = (iso) => (iso ? Date.parse(iso) : Date.now());

function stripEnvironmentWrappers(text) {
  if (!text) return '';
  return text
    .replace(/<environment_context>[\s\S]*?<\/environment_context>/g, '')
    .replace(/<user_instructions>[\s\S]*?<\/user_instructions>/g, '')
    .trim();
}

function truncate(text, max) {
  const s = typeof text === 'string' ? text : String(text ?? '');
  return s.length > max ? s.slice(0, max) + `\n…[truncated ${s.length - max} chars]` : s;
}

function parseRollout(records) {
  const messages = [];
  let turnId = null;
  let meta = null;
  const toolNames = new Map();

  const push = (m) => messages.push(m);

  for (const rec of records) {
    const p = rec.payload || {};
    const t = rec.type;

    if (t === 'session_meta') { meta = p; continue; }
    if (t === 'turn_context') { turnId = p.turn_id || turnId; continue; }
    if (t === 'event_msg') {
      if (p.type === 'task_started') { turnId = p.turn_id || turnId; continue; }
      if (p.type === 'item_completed' && p.item?.type === 'UserMessage') {
        const text = (p.item.content || []).map((c) => c.text || '').join('\n').trim();
        if (text) push({ role: 'user', text, ts: tsMs(rec.timestamp), turn: turnId });
        continue;
      }
      if (p.type === 'user_message') {
        const text = (p.message || '').trim();
        if (text) push({ role: 'user', text, ts: tsMs(rec.timestamp), turn: turnId });
        continue;
      }
      continue;
    }
    if (t === 'response_item') {
      if (p.type === 'message') {
        if (p.role === 'assistant') {
          const text = (p.content || []).filter((c) => c.type === 'output_text' || c.type === 'text').map((c) => c.text || '').join('\n').trim();
          if (text) push({ role: 'assistant', text: truncate(text, MAX_ASSISTANT_TEXT), ts: tsMs(rec.timestamp), turn: turnId });
        } else if (p.role === 'user') {
          const text = stripEnvironmentWrappers((p.content || []).map((c) => c.text || '').join('\n'));
          if (text) push({ role: 'user', text, ts: tsMs(rec.timestamp), turn: turnId });
        }
        continue;
      }
      if (p.type === 'reasoning') {
        const text = (p.summary || []).map((s) => s.text || '').join('\n').trim();
        if (text) push({ role: 'thinking', text, ts: tsMs(rec.timestamp), turn: turnId });
        continue;
      }
      if (p.type === 'custom_tool_call' || p.type === 'function_call') {
        const callId = p.call_id || p.id;
        const name = p.name || 'tool';
        const rawArgs = p.input ?? p.arguments ?? '';
        let parsed = rawArgs;
        try { parsed = JSON.parse(rawArgs); } catch { /* keep raw */ }
        toolNames.set(callId, name);
        push({ role: 'toolCall', name, callId, args: parsed, argsText: truncate(rawArgs, MAX_TOOL_ARGS), ts: tsMs(rec.timestamp), turn: turnId });
        continue;
      }
      if (p.type === 'custom_tool_call_output' || p.type === 'function_call_output') {
        const callId = p.call_id || p.id;
        const name = toolNames.get(callId) || 'tool';
        const raw = p.output ?? p.result ?? '';
        const text = Array.isArray(raw) ? raw.map((c) => c.text || JSON.stringify(c)).join('\n')
          : typeof raw === 'string' ? raw : JSON.stringify(raw);
        push({ role: 'toolResult', name, callId, text: truncate(text, MAX_TOOL_TEXT), ts: tsMs(rec.timestamp), turn: turnId });
        continue;
      }
      continue;
    }
  }
  return { messages, meta };
}

/* ---------- mcode message construction ---------------------------------- */

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64url').replace(/=+$/, '');
const pad = (n, w) => String(n).padStart(w, '0');

function buildSessionDir(createdAtMs) {
  const d = new Date(createdAtMs);
  return {
    rel: `${d.getUTCFullYear()}/${pad(d.getUTCMonth() + 1, 2)}/${pad(d.getUTCDate(), 2)}`,
    stamp: `${pad(d.getUTCHours(), 2)}-${pad(d.getUTCMinutes(), 2)}-${pad(d.getUTCSeconds(), 2)}-${pad(d.getUTCMilliseconds(), 3)}`,
  };
}

// mcode encodes FTS terms as one token per character: 'c' + hex(codePoint), lowercased
// (the app's own rows lowercase first, so queries match only lowercased tokens)
function charTerms(s) {
  let out = '';
  for (const ch of String(s ?? '').toLowerCase()) out += ' c' + ch.codePointAt(0).toString(16);
  return out.trim();
}

function buildMessages(messages) {
  const lines = [];
  const rows = [];
  let pendingThinking = null;
  let currentTurn = null;
  let turnCounter = 0;

  for (const m of messages) {
    if (m.role === 'thinking') { pendingThinking = m; continue; }
    const turnId = m.turn ? `turn_${m.turn}` : (currentTurn || (currentTurn = `turn_import_${++turnCounter}`));
    currentTurn = turnId;
    const messageId = `msg-${randomBytes(16).toString('hex')}`;

    if (m.role === 'user') {
      lines.push({
        message_id: messageId, turn_id: turnId,
        message: { role: 'user', content: [{ type: 'text', text: m.text }], timestamp: m.ts,
                   canonicalTextRange: { startOffset: 0, endOffset: m.text.length } },
      });
      rows.push({ msg_id: messageId, role: 'user', turn_id: turnId, created_at_ms: m.ts,
        data: { msg_id: messageId, role: 'user', msg_content: m.text, msg_type: 1, timestamp: m.ts,
                query_key: `turn:${turnId}`, turnId, source: 'api' } });
      pendingThinking = null;
      continue;
    }

    if (m.role === 'assistant') {
      const content = [];
      if (pendingThinking?.text) content.push({ type: 'thinking', thinking: pendingThinking.text });
      content.push({ type: 'text', text: m.text });
      pendingThinking = null;
      lines.push({ message_id: messageId, turn_id: turnId,
        message: { role: 'assistant', content, api: 'openai-responses', provider: 'openai', model: null,
                   stopReason: 'endTurn', timestamp: m.ts, responseId: messageId } });
      rows.push({ msg_id: messageId, role: 'assistant', turn_id: turnId, created_at_ms: m.ts,
        data: { msg_id: messageId, role: 'assistant', turn_id: turnId, turnId, timestamp: m.ts,
                msg_type: 2, msg_content: m.text, source: 'api' } });
      continue;
    }

    if (m.role === 'toolCall') {
      const content = [{ type: 'toolCall', id: m.callId, name: m.name,
        arguments: typeof m.args === 'object' ? m.args : { input: m.argsText } }];
      lines.push({ message_id: messageId, turn_id: turnId,
        message: { role: 'assistant', content, api: 'openai-responses', provider: 'openai', model: null,
                   stopReason: 'toolUse', timestamp: m.ts, responseId: messageId } });
      rows.push({ msg_id: messageId, role: 'assistant', turn_id: turnId, created_at_ms: m.ts,
        data: { msg_id: messageId, role: 'assistant', turn_id: turnId, turnId, timestamp: m.ts, msg_type: 2,
                msg_content: '', source: 'api',
                tool_calls: [{ tool_name: m.name, tool_call_id: m.callId, tool_call_status: 2, tool_call_args: m.argsText }] } });
      continue;
    }

    if (m.role === 'toolResult') {
      lines.push({ message_id: messageId, turn_id: turnId,
        message: { role: 'toolResult', toolCallId: m.callId, toolName: m.name,
                   content: [{ type: 'text', text: m.text }], details: null, isError: false, timestamp: m.ts } });
      continue;
    }
  }
  return { lines, rows };
}

/* ---------- build bundle ------------------------------------------------ */

const codex = new DatabaseSync(path.join(CODEX_HOME, 'state_5.sqlite'), { readOnly: true });
const threads = codex
  .prepare('SELECT id, rollout_path, cwd, name, title, first_user_message, created_at_ms, updated_at_ms, model, cli_version, source, archived, tokens_used FROM threads ORDER BY created_at_ms')
  .all()
  .filter((t) => (!ONLY || t.id === ONLY));

const index = [];
let skipped = 0;

for (const th of threads) {
  let rollout = th.rollout_path;
  if (!rollout) { skipped++; index.push({ codexId: th.id, status: 'skipped', reason: 'no rollout path' }); continue; }
  // Codex keeps older rollouts zstd-compressed: the DB path omits the .zst suffix
  if (!existsSync(rollout) && existsSync(rollout + '.zst')) rollout = rollout + '.zst';
  let records;
  try { records = readRollout(rollout); }
  catch (err) { skipped++; index.push({ codexId: th.id, status: 'skipped', reason: 'read failed: ' + err.message }); continue; }

  const { messages, meta } = parseRollout(records);
  if (!messages.some((m) => m.role === 'user')) {
    skipped++; index.push({ codexId: th.id, status: 'skipped', reason: 'no user messages' }); continue;
  }

  const title = (th.name || th.title || th.first_user_message || 'Codex conversation').slice(0, 200);
  const createdAtMs = th.created_at_ms || Date.now();
  const updatedAtMs = th.updated_at_ms || createdAtMs;
  const cwd = th.cwd || meta?.cwd || process.cwd();
  // Deterministic id: rebuilding the bundle must not create a second session for the same thread
  const importKey = `codex-cli:${th.id}`;
  const sessionId = 'mvs_' + createHash('sha256').update(importKey).digest('hex').slice(0, 32);
  const { rel, stamp } = buildSessionDir(createdAtMs);
  const relDir = `${rel}/${stamp}-session_${b64(sessionId)}`;
  const { lines, rows } = buildMessages(messages);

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
    importedFrom: 'codex-cli', importKey, codexThreadId: th.id, codexCliVersion: th.cli_version,
    codexModel: th.model, codexArchived: !!th.archived,
    codexSource: typeof th.source === 'string' ? th.source : JSON.stringify(th.source),
  };

  const sessionRow = {
    session_id: sessionId,
    record_json: JSON.stringify({ sessionId, agentName: AGENT_NAME, workspaceDir: cwd, runtime: RUNTIME,
      sessionType: 'root', archived: false, visibility: 'visible', status: 'idle', createdAtMs, updatedAtMs }),
    updated_at_ms: updatedAtMs, columnar_version: 3, agent_name: AGENT_NAME, runtime: RUNTIME,
    session_type: 'root', status: 'idle', archived: 0, visibility: 'visible', session_kind: 'conversation',
    purpose: null, purpose_kind: '', origin_cron_id: null, parent_session_id: null,
    workspace_dir: cwd, project_workspace_dir: cwd, is_default_workspace: 0, title,
    created_at_ms: createdAtMs, error_message: null, error_code: null,
    extra_data_json: JSON.stringify(extraData), project_id: null, history_relative_dir: relDir,
  };

  const ftsRow = {
    session_id: sessionId, session_id_terms: charTerms(sessionId), agent_name_terms: charTerms(AGENT_NAME),
    title_terms: charTerms(title), workspace_dir_terms: charTerms(cwd), purpose_terms: '',
    status_terms: charTerms('idle'), session_type_terms: charTerms('root'),
  };

  if (!DRY_RUN) {
    const dir = path.join(OUT, 'sessions', relDir);
    mkdirSync(dir, { recursive: true });
    mkdirSync(path.join(OUT, 'rows'), { recursive: true });
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    writeFileSync(path.join(dir, 'messages.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    writeFileSync(path.join(OUT, 'rows', sessionId + '.json'),
      JSON.stringify({ session: sessionRow, fts: ftsRow, rows }, null, 2));
  }

  index.push({
    codexId: th.id, sessionId, relDir, title, cwd, status: DRY_RUN ? 'planned' : 'built',
    messages: lines.length, rows: rows.length, model: th.model, cli: th.cli_version,
    archivedInCodex: !!th.archived, source: typeof th.source === 'string' ? th.source : 'subagent',
  });
  console.log(`${DRY_RUN ? '[plan]' : '[built]'} ${th.id}  ${String(lines.length).padStart(4)} msgs  ${title.slice(0, 58)}`);
}

codex.close();

const summary = {
  generatedAt: new Date().toISOString(), dryRun: DRY_RUN, codexHome: CODEX_HOME,
  total: threads.length, built: index.filter((i) => i.status === 'built' || i.status === 'planned').length,
  skipped, sessions: index,
};
mkdirSync(OUT, { recursive: true });
writeFileSync(path.join(OUT, 'bundle.json'), JSON.stringify(summary, null, 2));
console.log(`\n${DRY_RUN ? 'planned' : 'built'} ${summary.built}/${threads.length} conversations (skipped ${skipped})`);
