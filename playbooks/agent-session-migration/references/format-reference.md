# Reference — the MiniMax Code v2 session format

Everything here was derived by reading a live MiniMax Code installation; re-derive it on a
new machine if the app version has moved (the shape has been stable across 0.8.x).

## Directory layout

```
<data-dir>/v2/
  sessions/YYYY/MM/DD/HH-MM-SS-mmm-session_<base64url(sessionId)>/
      manifest.json
      messages.jsonl
  sqlite/runtime-state.sqlite     <- session index, message rows, FTS
```

- The date/time in the directory name is **UTC** (`HH-MM-SS-mmm`).
- The suffix is `base64url(sessionId)` with the padding stripped:
  `mvs_b8bd3f92f8fc4c8e8b181383ed1b8ecf` → `bXZzX2I4YmQzZjkyZjhmYzRjOGU4YjE4MTM4M2VkMWI4ZWNm`.
- Session ids look like `mvs_` + 32 hex chars.
- `manifest.json` keys: `schemaVersion, sessionId, createdAtMs, updatedAtMs, source, layout,
  paths{sessionDir, ledger, display, snapshot, reports, messages}`.
  `layout` is `"v2-final-dated-session"`, `source` is `"local-runtime"`.
- `ledger.jsonl`, `display.jsonl`, `snapshot.json` are optional; a native session may not
  have them.

## messages.jsonl

One JSON object per line:

```json
{"message_id":"msg-…","turn_id":"turn_…","message":{"role":"user","content":[{"type":"text","text":"…"}],
 "timestamp":1796879526595,"canonicalTextRange":{"startOffset":0,"endOffset":42}}}
```

Observed key sets (compare against a native session on the target machine):

| role | keys inside `message` | content part types |
|---|---|---|
| `user` | role, content, timestamp, canonicalTextRange | `text` |
| `assistant` | role, content, api, provider, model, usage, stopReason, timestamp, responseId | `text`, `thinking`, `toolCall` |
| `toolResult` | role, toolCallId, toolName, content, details, isError, timestamp | `text` |

- `toolCall` part: `{type, id, name, arguments}` — `arguments` is an object.
- `thinking` part: `{type, thinking}` (+ optional `thinkingSignature` for Anthropic).
- `turn_id` groups a user message with the assistant messages and tool results that answer it.

## Runtime tables

`local_runtime_sessions` — one row per session; the **columnar columns** are what the listing
path reads (`record_json` is the legacy projection):

```
session_id TEXT PRIMARY KEY, record_json TEXT NOT NULL, updated_at_ms INTEGER NOT NULL,
columnar_version INTEGER NOT NULL DEFAULT 0, agent_name TEXT, runtime TEXT, session_type TEXT,
status TEXT, archived INTEGER NOT NULL DEFAULT 0, visibility TEXT NOT NULL DEFAULT 'visible',
session_kind TEXT NOT NULL DEFAULT 'unknown',   -- conversation | task | peek | channel | cron
purpose TEXT, purpose_kind TEXT, origin_cron_id TEXT, parent_session_id TEXT,
workspace_dir TEXT, project_workspace_dir TEXT, is_default_workspace INTEGER NOT NULL DEFAULT 0,
title TEXT, created_at_ms INTEGER, error_message TEXT, error_code INTEGER,
extra_data_json TEXT NOT NULL DEFAULT '{}', project_id INTEGER, history_relative_dir TEXT
```

- `columnar_version = 3` is the current shape; the listing filters on it.
- `runtime` is `"pi-agent"` for local sessions; `agent_name` is the agent that owns it.
- `session_kind = 'conversation'`, `visibility = 'visible'`, `archived = 0`,
  `status = 'idle'` for a conversation that is not running.
- `history_relative_dir` is the session directory path relative to `<v2>/sessions`.
- `extra_data_json` carries app settings (titleSource, appMode, effectiveModel, …) — a free
  slot for your own keys such as `importedFrom` and `importKey`.

`local_runtime_message_rows` — one row per user/assistant message:

```
id INTEGER PK, session_id TEXT, msg_id TEXT, role TEXT, turn_id TEXT, created_at_ms INTEGER,
data_json TEXT, source TEXT, source_context_json TEXT, UNIQUE(session_id, msg_id)
```

`data_json` for a user row:
```json
{"msg_id":"…","role":"user","msg_content":"…","msg_type":1,"timestamp":…,
 "query_key":"turn:turn_…","turnId":"turn_…","source":"api"}
```

for an assistant row: `msg_type: 2`, plus optional `thinking_content` and
`tool_calls: [{tool_name, tool_call_id, tool_call_status, tool_call_args}]`.

`local_runtime_sessions_fts` — fts5 table with a `session_id UNINDEXED` column and
`session_id_terms, agent_name_terms, title_terms, workspace_dir_terms, purpose_terms,
status_terms, session_type_terms`.

`local_runtime_message_row_migrations` — `(session_id, display_rows_backfilled_at_ms)`.
Leave the row **absent** for imported sessions so the app backfills display rows itself.

`local_runtime_session_fts_keys` — the app rebuilds the sessions FTS from here; it backfills
keys for any session it has not seen, then repopulates `local_runtime_sessions_fts`.

## The FTS term encoding

One token per character of the **lowercased** text, each token `'c' + hex(codePoint)`:

```
"Migrate all Codex conversations and sessions"
→ c6d c69 c67 c72 c61 c74 c65 c20 c61 c6c c6c c20 c63 c6f c64 c65 c78 …
```

Query it the same way:

```sql
SELECT s.title FROM local_runtime_sessions_fts f
JOIN local_runtime_sessions s ON s.session_id = f.session_id
WHERE local_runtime_sessions_fts MATCH '"c6d c69 c63 c72"';   -- "micr"
```

Non-BMP characters are one token for the whole code point (📋 → `c1f4cb`).

## Project grouping

An AFTER INSERT trigger on `local_runtime_sessions` (for `columnar_version = 3`) creates the
project row and assigns `project_id`:

- `project_kind = 'workspace'`, `workspace_dir = project_workspace_dir` (or `'default'`
  when `is_default_workspace = 1`);
- it then recomputes that project's `latest_activity_at_ms` and `session_count`.

Trigger-created project rows keep `listed_at_ms` / `recent_at_ms` NULL, because the app
normally sets those itself when it creates a project — the `add_project_listed_at` migration
(v70) only fills NULLs at migration time.

## Codex rollout records

```json
{"timestamp":"…","ordinal":0,"type":"session_meta|event_msg|response_item|turn_context|…","payload":{…}}
```

| What you want | Where it lives |
|---|---|
| user prompt | `event_msg` / `item_completed` → `item.type = "UserMessage"` → `item.content[].text` |
| user prompt (fallback) | `response_item` / `message` / `role = "user"` — strip `<environment_context>` and `<user_instructions>` |
| assistant text | `response_item` / `message` / `role = "assistant"` → `content[].text` (`output_text`) |
| reasoning | `response_item` / `reasoning` → `summary[].text` (often empty; the blob is encrypted) |
| tool call | `response_item` / `custom_tool_call` or `function_call` → `call_id, name, input` |
| tool result | `response_item` / `custom_tool_call_output` or `function_call_output` → `call_id, output` |
| turn id | `turn_context` / `turn_id`, also on `event_msg` / `task_started` |
| cwd, model, cli version | `session_meta` payload |

## omp session records

```json
{"type":"session","id":"…","timestamp":"…","cwd":"…"}
{"type":"title"|"title_change","title":"…"}
{"type":"message","message":{"role":"user|assistant|toolResult|developer","content":[…]}}
```

- omp's assistant messages already carry `api, provider, model, usage, stopReason, responseId`
  and content parts `text` / `thinking` (with a `summary` array) / `toolCall`
  (`{id, name, arguments, intent}`) — very close to the mcode shape.
- `toolResult` messages: `{role, toolCallId, toolName, content[], details, isError}`.
- Drop `developer` messages and `compaction` records.

## Talking to the app

**ACP** (the editor-facing protocol) is the one that exposes session methods:

```
initialize  { protocolVersion: 1, clientCapabilities: {…},
              capabilities: { desktopService: { transportProtocolVersion: 2 } } }
            → send the "initialized" notification
session/list    {}                       → { sessions: [{sessionId, cwd, title, updatedAt}] }
session/load    { sessionId, cwd, mcpServers: [] }   → replays the transcript as session/update notifications
```

The SSH app-server (`mcode app-server --stdio`) only exposes
`runtime/authContext`, `server/prepareRestart` and `desktopService/transport` — it rejects
`session/*` as unknown methods. Use ACP for session reads.

## Local runtime authoring notes

- The session-listing path uses the columnar columns; `record_json` is only the legacy
  projection and is ignored for listings.
- Listing filters: `columnar_version = 3`, `archived = 0`, `visibility <> 'hidden'`,
  `session_kind NOT IN ('peek','channel','cron')`, `parent_session_id IS NULL`.
- The store is SQLite in WAL mode; the app holds it open, so write it with the app closed and
  a busy timeout.
