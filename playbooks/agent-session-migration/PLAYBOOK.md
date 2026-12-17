---
id: agent-session-migration
title: Migrate Codex and oh-my-pi conversations into native MiniMax Code sessions
version: 1.0.0
technique: migration
status: stable
requires: [node, bash, sqlite3]
applies_to: [minimax-code]
read_when: >
  The user wants another agent's chat history brought into MiniMax Code — Codex CLI/VS Code
  conversations, oh-my-pi (omp) sessions, or a question about why an imported conversation is
  missing from the conversation list.
tags: [migration, codex, omp, sessions, minimax-code]
files:
  - scripts/migrate.sh
  - scripts/convert-codex-to-mcode.mjs
  - scripts/convert-omp-to-mcode.mjs
  - scripts/install.mjs
  - scripts/verify.mjs
  - scripts/rollback.mjs
  - scripts/refile-workspace.mjs
  - scripts/backfill-import-keys.mjs
  - references/format-reference.md
---

# Migrate Codex and oh-my-pi conversations into native MiniMax Code sessions

Turn another agent's chat history into **native MiniMax Code conversations**: real session
directories plus runtime rows, so they show up in the conversation list, group by workspace,
are searchable by title, and can be resumed.

The result is not an export. Each conversation becomes a session the app itself could have
written, and it is resumable in place.

## When to use this

- "Bring my Codex conversations into MiniMax Code."
- "Import the oh-my-pi sessions."
- "Why is <conversation> missing from the conversation list?" — the last step of this
  procedure, and `references/format-reference.md`, answer it.

Not for: moving a conversation *between* MiniMax Code profiles (that is `session/fork`), or
reading a Codex conversation without importing it (that is the `resume-codex` skill).

## Prerequisites

- Codex CLI/VS Code with history under `~/.codex`, and/or oh-my-pi under `~/.omp`.
  Both are optional; the driver uses whichever it finds.
- `node` (18+), `bash`, `sqlite3`.
- MiniMax Code **closed** for the apply step.

## Steps

### 1. Preflight — inventory the sources

Read, never write.

- Codex: `~/.codex/state_5.sqlite` → `threads` (id, rollout_path, cwd, name,
  created_at_ms, updated_at_ms, model, cli_version, source, archived). Transcripts live in
  `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` (older ones `.jsonl.zst`) and
  `~/.codex/archived_sessions/`.
- oh-my-pi: `~/.omp/agent/sessions/<cwd-slug>/<ISO>_<session-id>.jsonl`, titles in
  `~/.omp/agent/history.db` → `session_titles`, index in `~/.omp/agent/transcripts.db`.

Note the counts and how many conversations have no messages at all.

**Verify:** you can name every conversation you intend to migrate and where its transcript is.

### 2. Convert — build a bundle

```bash
node scripts/convert-codex-to-mcode.mjs --out <work>/bundle
node scripts/convert-omp-to-mcode.mjs   --out <work>/bundle-omp
```

Or run both plus the validation in one go:

```bash
bash scripts/migrate.sh --out <work>
```

Each conversation becomes a session directory (`manifest.json` + `messages.jsonl`) and a set
of runtime rows, keyed by a stable `importKey` (`codex-cli:<thread id>`, `omp:<session id>`)
with a session id derived from it — so rebuilding the bundle yields the same ids and a
re-install never doubles up.

**Verify:** the converter prints one line per conversation, and the skipped ones say why.

### 3. Validate against a scratch store

Never against the live one. Let the **app** create the schema, so you insert into its own
contract:

```bash
node scripts/make-scratch-store.mjs <work>/scratch
node scripts/install.mjs <work>/scratch/v2 <work>/bundle
node scripts/install.mjs <work>/scratch/v2 <work>/bundle-omp
node scripts/verify.mjs <work>/scratch/v2
```

Then prove the duplicate protection, each of which must leave the session count unchanged:
install again; install a bundle whose ids differ but whose `importKey` matches; install a
rebuilt bundle over an older install.

Finally ask the **app**, not yourself, what it thinks it has. Drive ACP over stdio
(`initialize` with `protocolVersion: 1` and
`capabilities.desktopService.transportProtocolVersion: 2`, then the `initialized`
notification) and use `session/list` and `session/load`:
`scripts/probe-acp.mjs` is a working example.

**Verify:** `verify.mjs` prints `imported ok: N, failed: 0` and
`no duplicate source conversations`; `session/list` returns every migrated conversation and
`session/load` replays its history.

### 4. Hand off — the user applies it

The running app owns its own data directory, and an agent must not write it (see
Guardrails). So the last step belongs to the user. Quit MiniMax Code completely, then:

```bash
bash scripts/install.sh <v2-dir> <work>/bundle <work>/bundle-omp
```

`install.sh` refuses to run while the app is up, backfills source identities onto
conversations that were installed by an older build, applies every bundle, and verifies.
Re-running it is safe.

### 5. Verify in the live store

```bash
node scripts/verify.mjs <v2-dir>
```

If a conversation is in the store but invisible in the list, work through
"Missing from the conversation list" below.

## Guardrails

- **The agent must not write the runtime's own state directory** (the `v2` directory inside
  the MiniMax Code data directory). The runtime protects it in every permission mode, and a
  script that merely names it next to a write counts as writing it. Build the bundle in a
  neutral directory and hand the user one command — do not look for a way around the guard.
- **The source data is read-only.** Never modify `~/.codex` or `~/.omp`.
- **Apply with the app closed.** Writing the store while the app holds it open risks a
  half-applied state.
- **Never delete what you did not create.** The rollback script removes only the sessions whose
  `importKey` matches an installed bundle.

## Verification

```bash
node scripts/verify.mjs <v2-dir>
```

Expect `imported ok: N, failed: 0`, `no duplicate source conversations`, and a session
count equal to the previous count plus the imported ones. Then confirm in the app: the
conversations appear in the list and open with their history.

## Missing from the conversation list

1. Ask the app: `session/list` via ACP. If it is there, the data is fine and the problem is
   where it is filed.
2. Its **workspace**. A conversation imported from a run in `/tmp` is filed under a `/tmp`
   project and may not appear in a workspace-grouped list. Move it:
   `node scripts/refile-workspace.mjs <v2-dir> <session-id|importKey> <new-workspace>`.
3. Its **title**. Search matches lowercased character tokens; a conversation renamed in the app
   no longer matches the fingerprint — the `importKey` backfill in `install.sh` fixes that.
4. Its **size**. A conversation with thousands of messages can be slow enough to look absent.

## Sources that keep growing

A live agent session is still being written, so a snapshot goes stale. Re-convert and refresh
in place — same session id, no duplicates:

```bash
node scripts/convert-omp-to-mcode.mjs --out <work>/bundle-omp
node scripts/install.mjs <v2-dir> <work>/bundle-omp --refresh
```

## Traps

- **Titles were unsearchable.** The app tokenizes as one token per character of the
  *lowercased* text (`'c' + hex(codePoint)`). Lowercase before tokenizing.
- **A thread's transcript "did not exist".** Older Codex rollouts are zstd compressed while
  the index records the plain path. Try the `.jsonl.zst` suffix as a fallback.
- **User prompts looked like system noise.** Codex's `response_item` user message carries
  `<environment_context>` wrappers; take the prompt from `event_msg`/`item_completed`
  (`UserMessage`) instead.
- **Some conversations had no messages.** Those threads are empty shells — skip them; do not
  fabricate a conversation.
- **The listing ignored `record_json`.** The list path reads the columnar columns
  (`columnar_version = 3`); `record_json` is the legacy projection.
- **The search index looked wrong after an import.** The app rebuilds
  `local_runtime_sessions_fts` itself from `local_runtime_session_fts_keys`; hand-written FTS
  rows do not survive, and do not need to.
- **The app refused to index the messages.** Writing
  `local_runtime_message_row_migrations` tells the app the display rows are already
  backfilled. Leave it unset so the app runs its own canonical backfill.
- **Projects appeared with no listing metadata.** The project trigger only fires on INSERT, so
  trigger-created project rows keep `listed_at_ms` NULL; the app normally sets that itself.
- **A second copy appeared after re-running.** Only possible if the identity keys were missing:
  `node scripts/backfill-import-keys.mjs <v2-dir> <bundle> [<bundle> ...]` restores them.
