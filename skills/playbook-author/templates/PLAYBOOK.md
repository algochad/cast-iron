---
id: <directory-name>
title: <one line: what the technique achieves>
version: 0.1.0
technique: <category>
status: draft
requires: []
applies_to: []
read_when: >
  <the symptom a reader has, in one sentence>
tags: []
files: []
---

# <Title>

<One paragraph: what this technique is, and what "done" looks like.>

## When to use this

- <trigger 1>
- <trigger 2>

Not for: <the near-miss cases, and what to do instead.>

## Prerequisites

- <tool or state the machine must have>
- <anything that must be true before starting>

## Steps

### 1. <First step>

<What to do, how, and how you will know it worked.>

**Verify:** <command or observable state>

### 2. <Next step>

...

## Guardrails

- <what the agent must not do, and why>
- <what only the user may do>

## Verification

<The end-to-end check, with the command and the expected output.>

## Traps

- **<Symptom>.** <Cause>. <Fix>.

## Files

| Path | Purpose |
|---|---|
| `scripts/` | <what the scripts do> |
| `references/` | <what to read when> |
