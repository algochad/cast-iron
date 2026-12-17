# Format reference — MiniMax Code conversations to pi sessions

Two formats meet here: the **source** (MiniMax Code's `~/.minimax` tree) and the **target**
(pi's session files). The converter is a mapping between them, so both are written down
here field by field.

## 1. The source: MiniMax Code

### 1.1 Conversation index — `v2/sqlite/runtime-state.sqlite`

Table `local_runtime_sessions`:

| Column | Type | Meaning |
|---|---|---|
| `session_id` | text | the id, e.g. `mvs_de5e7a4eea6e41ec8edfc3b3951ddc67` |
| `title` | text | the conversation title (may be NULL) |
| `workspace_dir` | text | the working directory the conversation ran in |
| `created_at_ms` / `updated_at_ms` | integer | epoch milliseconds |
| `session_kind` | text | `conversation`, `task`, `peek` — only `conversation` has a transcript |
| `columnar_version` | integer | the runtime's own projection version; not needed here |

Read it with `sqlite3 -json`, read-only. The file is the runtime's live state: never write
it.

### 1.2 Transcripts — `v2/sessions/YYYY/MM/DD/<dir>/`

```
<dir>/manifest.json     { sessionId, createdAtMs, paths: { … } }
<dir>/messages.jsonl    one JSON object per line
<dir>/llm-call.json     api / model / tools / system prompt snapshot
<dir>/snapshots/        tool images and oversized outputs
```

Each line of `messages.jsonl`:

```json
{ "message_id": "…", "turn_id": "…", "message": { "role": "…", … } }
```

Message roles that occur:

| Role | Fields | Notes |
|---|---|---|
| `user` | `content`: array of `{type:"text",text}` / `{type:"image",data,mimeType}` | same shape as pi's user content |
| `assistant` | `content`: array of `text` / `thinking` / `toolCall`; `api`; `provider`; `model`; `stopReason`; `responseId`; `timestamp`; optional `usage` | `toolCall` = `{type,id,name,arguments}`; `thinking` = `{type,thinking,thinkingSignature?}` |
| `toolResult` | `toolCallId`, `toolName`, `content`, `details`, `isError`, `timestamp` | same shape as pi's tool result |
| `custom` | `customType`, `content`, `display`, optional `details` / `hostMetadata` | the runtime's own reminders; all of them are `display:false` |
| `compactionSummary` | `summary`, `tokensBefore`, `tokensBeforeSource` | at most one per transcript, at index 0 |

Measured on a live store: `api` is `openai-responses`, `anthropic-messages` or
`openai-codex-responses`; `stopReason` is `endTurn`, `toolUse` or `stop`; **2032 of 3558
assistant messages have `model: null` and no `usage` at all** (the openai-responses era).

## 2. The target: pi session files

### 2.1 Layout

```
<agent-dir>/sessions/<cwd-slug>/<timestamp>_<session-id>.jsonl
```

- **cwd-slug** = `--` + the resolved cwd with the leading separator removed and every
  `/`, `\` or `:` replaced by `-`, plus a closing `--`. `/home/you` becomes
  `--home-you--`, `/tmp` becomes `--tmp--`.
- **timestamp** = the ISO timestamp with `:` and `.` replaced by `-`:
  `2026-12-17T09-03-46-014Z`.
- pi discovers sessions by scanning `<agent-dir>/sessions/**/*.jsonl`; there is no index to
  migrate.

### 2.2 The file

The first line is the header. Everything after it is an entry, and every entry has an
`id` (8 hex characters) and the `parentId` of the entry it follows. The first entry's
`parentId` is `null`.

```json
{"type":"session","version":3,"id":"mvs_…","timestamp":"2026-12-17T09:03:46.014Z","cwd":"/home/you"}
{"type":"session_info","id":"d195cadb","parentId":null,"timestamp":"…","name":"Build pdev CLI plugin bundle"}
{"type":"message","id":"…","parentId":"d195cadb","timestamp":"…","message":{"role":"user","content":[…]}}
```

Entry types the converter emits:

| Type | Fields | Participates in the LLM context? |
|---|---|---|
| `session` | `version`, `id`, `timestamp`, `cwd`, optional `parentSession` | header |
| `session_info` | `name` | no — this is the **session title**; the last one wins |
| `message` | `message`: `user` / `assistant` / `toolResult` | yes |
| `compaction` | `summary`, `firstKeptEntryId`, `tokensBefore`, optional `details`, `usage`, `fromHook` | the summary replaces the messages before it |
| `custom` | `customType`, `data` | **no** |
| `custom_message` | `customType`, `content`, `display`, `details` | **yes** — converted to a user message |
| `model_change` | `provider`, `modelId` | no — it records the model selection |

### 2.3 What pi does with the file

- **Title**: `buildSessionInfo` takes the name from the last `session_info` entry; without
  one it shows the first *user* message.
- **Model**: `getBranchSelection` walks the branch backwards and takes the last
  `model_change`, else the last assistant message's `provider`/`model`. The model is
  only restored when the catalog has it **and** the provider has credentials; otherwise pi
  prints "Could not restore model `<provider>/<model>`" and uses the default model.
- **Usage**: `addUsageToTotals` reads `usage.input`, `usage.output`,
  `usage.cacheRead`, `usage.cacheWrite` and `usage.cost.total` with no null guard, and the
  session footer calls it for every assistant message. A missing `usage` throws.
- **Compaction**: `firstKeptEntryId` must be the id of the first entry that is kept, not the
  compaction's own id.
- **Thinking**: pi drops thinking blocks that come from another provider/model, so replaying
  a migrated transcript under a different model is safe.

## 3. The mapping

| MiniMax Code | pi | Rule |
|---|---|---|
| `session_id` | header `id` | kept as is (it satisfies pi's session-id pattern) |
| `title` | `session_info.name` | one `session_info` entry, first in the chain |
| `workspace_dir` | header `cwd` + the directory slug | the slug is derived from it |
| `created_at_ms` | header `timestamp` + the file name timestamp | epoch ms to ISO |
| `role: user` | `message` with role `user` | copied |
| `role: assistant` | `message` with role `assistant` | `api` kept when pi knows it, else `openai-completions`; `model` falls back to `unknown`; `usage` is normalised; `endTurn` becomes `stop` |
| `role: toolResult` | `message` with role `toolResult` | copied |
| `role: custom` | `custom` entry | **not** `custom_message`: these are the runtime's hidden reminders and must stay out of the model's context |
| `role: compactionSummary` | `compaction` entry | `firstKeptEntryId` points at the next entry |
| `--model provider/model` | a trailing `model_change` entry | pi takes the last one, so it wins over the model recorded in the transcript |

### 3.1 Usage normalisation

```json
{"input":24266,"output":119,"cacheRead":3072,"cacheWrite":0,"totalTokens":27457,
 "cost":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0,"total":0}}
```

Every assistant message gets this shape. Missing numbers become `0`, and `totalTokens`
falls back to the sum of the four token counts.

### 3.2 Determinism

Entry ids are `sha256("<session id>:<message id>").slice(0, 8)`, with a salt on collision.
The same source therefore always yields the same file names and the same ids, which is what
makes a re-import replace a session instead of duplicating it.

## 4. Where the pi behaviour was read from

- `@earendil-works/pi-coding-agent/dist/core/session-manager.js` — `CURRENT_SESSION_VERSION
  = 3`, `buildSessionInfo` (title, first message), `getSessionContextSettings`,
  `sessionEntryToContextMessages`, the cwd slug.
- `@earendil-works/pi-coding-agent/dist/core/virtual-models.js` — `getBranchSelection`.
- `@earendil-works/pi-coding-agent/dist/core/sdk.js` — the startup model restore.
- `@earendil-works/pi-coding-agent/dist/core/usage-totals.js` — `addUsageToTotals`.
- `@earendil-works/pi-coding-agent/dist/core/session-manager.d.ts` — the entry types.
- `@earendil-works/pi-ai/dist/api/transform-messages.js` — thinking-block handling.
- `@earendil-works/pi-ai/dist/types.d.ts` — `Usage`, `StopReason`, `KnownApi`.
