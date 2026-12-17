---
name: ae-9-agent-readiness
description: Audit a project for AI-agent readiness before working in it, draft the missing instruction files, and plan a task research-to-ship.
---

# AE-9 agent readiness

## When to use
Before starting work in an unfamiliar repository, when a user asks why an
agent keeps guessing in their project, or when setting up a new project so
agents can work in it safely. Not a code-quality review.

## Steps
1. Run `node src/cli.js audit <dir>` and read the findings, not just the score.
2. If instructions, tests or hygiene fail, show the user the drafted fixes
   from `node src/cli.js fix <dir>` (dry run) before writing anything.
   Only write with `--write` after they agree. Never overwrite existing files.
3. If a secret finding appears, report path and line only — never the value —
   and tell the user rotation is required.
4. For the task itself, run `node src/cli.js plan "<task>"` and follow the
   stage gates: reproduce/research first, tests before and after, full diff
   review, honest summary of what was verified.
5. Report the score before and after any fixes you applied.

## Limits
Pattern-based secret scanning, estimated token counts, working-tree audit.
A high score means an agent can work safely in the repo; it says nothing
about whether a particular change is correct.
