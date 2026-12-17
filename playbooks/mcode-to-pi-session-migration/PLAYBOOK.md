---
id: mcode-to-pi-session-migration
title: Migrate MiniMax Code conversations into native pi sessions
version: 1.0.0
technique: migration
status: stable
requires: [node, bash, sqlite3]
applies_to: [pi, minimax-code]
read_when: >
  The user wants their MiniMax Code (mcode) chat history continued inside pi or the pdev
  bundle, or asks why a migrated conversation lost its title, its model or its tool history.
tags: [migration, minimax-code, pi, sessions]
files:
  - scripts/inventory-mcode.mjs
  - scripts/convert-mcode-to-pi.mjs
  - scripts/install.sh
  - scripts/verify.mjs
  - scripts/rollback.mjs
  - references/format-reference.md
---

# Migrate MiniMax Code conversations into native pi sessions

Turn MiniMax Code (mcode) chat history into **native pi sessions**: real session files in
pi's own layout, so they appear in pi's session list, keep their title, their tool calls and
their compaction boundary, and can be resumed.

The result is not an export. Each conversation becomes a file pi itself could have written,
read back by pi's own loader.

## When to use this

- "Bring my MiniMax Code chats into pi."
- "Continue the conversation I had in mcode, but in pi/pdev."
- "Why did the imported conversation lose its title, its model or its tool history?"

Not for: moving a conversation between two pi sessions (that is pi's own `/fork`), or
importing Codex/omp history into MiniMax Code (that is the `agent-session-migration`
playbook).

## Prerequisites

- MiniMax Code with history under `~/.minimax` (the `v2/sessions` tree plus
  `v2/sqlite/runtime-state.sqlite`).
- `node` (18+), `bash`, `sqlite3`.
- pi **closed** for the apply step.

## Steps

### 1. Preflight — inventory the sources

Read, never write.

```bash
node scripts/inventory-mcode.mjs
```

It prints every conversation with its title, workspace and message count, plus the reason for
each skip (no transcript directory, no messages, no workspace directory). The runtime store
holds three kinds of session — `conversation`, `task` and `peek` — and all of them are
listed, so narrow the set with `--limit` or `--only` before converting.

**Verify:** you can name every conversation you intend to migrate and where its transcript is.

### 2. Convert — build a bundle

```bash
node scripts/convert-mcode-to-pi.mjs --out <work>/bundle
```

Options: `--mcode-dir <dir>` (another MiniMax Code data dir), `--only <id>` (repeatable),
`--limit <n>`, `--model <provider/model>` (pin the model pi should restore), `--dry-run`.

The converter writes one file per conversation into
`<work>/bundle/sessions/<cwd-slug>/` plus a `manifest.json` beside them. File names and
entry ids are derived from the source session id and message ids, so the same source always
produces the same bundle: re-running replaces files instead of adding a second copy of the
same conversation.

**Verify:** the converter prints one line per conversation, and the skipped ones say why.

### 3. Validate against a scratch agent dir

Never against the live one.

```bash
bash scripts/install.sh --agent-dir <work>/scratch-agent <work>/bundle
node scripts/verify.mjs --agent-dir <work>/scratch-agent --bundle <work>/bundle
node scripts/verify.mjs --agent-dir <work>/scratch-agent --bundle <work>/bundle --export <work>/exports
```

`install.sh` refuses to run while pi is running. `verify.mjs` checks the file shape and,
with `--export`, asks pi itself to read every session and export it to HTML — the only way
to prove the runtime accepts the file.

Then prove idempotency: run `install.sh` a second time and confirm the number of session
files did not change.

**Verify:** `verify.mjs` prints `migrated ok: N, failed: 0` and
`no duplicate source conversations`, and every exported HTML file contains the
conversation text.

### 4. Hand off — the user applies it

pi owns its agent directory, and an agent must not write it (see Guardrails). So the last
step belongs to the user. Quit pi completely, then:

```bash
bash scripts/install.sh --agent-dir ~/.pi/agent <work>/bundle
```

`install.sh` copies the files and writes a receipt to
`<agent-dir>/pdev-migration-receipts/<bundle-id>.json`. Re-running it is safe.

pi keeps sessions in `<agent-dir>/sessions` unless `PI_CODING_AGENT_SESSION_DIR` or the
`sessionDir` setting points somewhere else. If either is set, import into that directory
instead (`--agent-dir <dir>` always means `<dir>/sessions`).

### 5. Verify in the live agent dir

```bash
node scripts/verify.mjs --agent-dir ~/.pi/agent
```

Then open the migrated session in pi: `pi --agent-dir ~/.pi/agent --session <file>`, or pick
it from the session list. The title must be the MiniMax Code title, not the first user
message.

## Guardrails

- **The agent must not write the user's live pi agent directory.** Build the bundle in a
  neutral directory, validate it against a scratch agent dir, and hand the user one command.
- **The source data is read-only.** Never modify `~/.minimax`.
- **Apply with pi closed.** pi caches its session list at startup; files copied into a live
  agent dir may not show up until the next start.
- **Never delete what you did not create.** The rollback script removes only the session files
  whose header id matches an imported id.
- **The system prompt is not imported.** pi regenerates its own; only the conversation is
  carried over.

## Verification

```bash
node scripts/verify.mjs --agent-dir <agent-dir> --bundle <bundle>
```

Expect `migrated ok: N, failed: 0` and `no duplicate source conversations`.

## Rollback

```bash
node scripts/rollback.mjs --agent-dir <agent-dir> --bundle <bundle> --yes
```

Without `--yes` it only lists what it would remove.

## Traps

- **The session footer crashed on the first import.** MiniMax Code's older messages (the
  openai-responses era) carry no `usage` at all, and pi reads `usage.input` without a
  null guard. The converter writes a zero usage for those messages.
- **The model was lost on open.** Those same messages have `model: null`, and pi restores
  the model from the last assistant message, so it fell back with "Could not restore model
  x/y". Pass `--model provider/model` to pin it: pi takes the last `model_change` entry,
  so the converter appends one.
- **The title showed the first prompt.** pi reads a session's title from a `session_info`
  entry; without one it falls back to the first user message.
- **`endTurn` is not a pi stop reason.** MiniMax Code records `endTurn`; pi knows `stop`,
  `length`, `toolUse`, `error`, `aborted`, `pending`. The converter maps it.
- **MiniMax Code's reminders must not reach the model.** They are `custom` messages with
  `display: false`; pi's `custom_message` entry *does* enter the LLM context (as a user
  message), so they are written as plain `custom` entries instead.
- **The compaction pointed at itself.** pi's compaction entry needs `firstKeptEntryId` to be
  the id of the first *kept* entry, not its own id.
- **The running-pi guard matched the wrong thing.** A guard that greps a command line can fire
  on the very shell executing it, and a node-based pi is not a process named `pi`. `install.sh`
  matches the process name `pi` and, separately, a command line that *starts* with
  `node … installs/pi/…`.
- **`pi --export` takes the session file first.** `pi --export <out.html> <session>` fails
  with "File not found"; the output path is the positional argument.
- **Clearing a test directory does not always delete it.** Where `rm -rf` is redirected to a
  trash tool the directory comes back empty — rebuild the bundle instead of reusing it.
- **A live session's last line can be half-written.** The converter drops unparseable trailing
  lines and reports the transcript as truncated.
- **The imported session may not be in pi's list.** pi lists sessions per working directory:
  the conversation lands under the workspace slug of its original `workspace_dir`, and a
  conversation that ran in `/tmp` is filed under `--tmp--`.
