# AE-9 — agent-readiness audit

Is your project ready for an AI coding agent, or will it guess?

Guides to agentic engineering all converge on the same setup: clear agent
instructions, a test command the agent can run, CI that re-checks the work,
no committed secrets, reusable skills, and a context budget that does not
rot. AE-9 turns that checklist into a measurement. Point it at a project and
it scores nine checks out of 100, names the exact findings, drafts the
missing files, and can turn any task into a staged
research → plan → execute → review → ship workflow with gates.

Everything runs offline on your machine. No API keys, no network calls,
zero npm dependencies.

## Quick start

Requires Node.js 18 or newer. There is nothing to install.

```bash
git clone https://github.com/tunnabri-ops/AE-9.git
cd AE-9
npm test          # 25 tests
npm run demo      # messy example scores 20/100, tidy example 100/100
npm start         # local web studio at http://127.0.0.1:4189
```

## Usage

```bash
# Audit any project directory
node src/cli.js audit ./my-project
node src/cli.js audit ./my-project --md        # Markdown report
node src/cli.js audit ./my-project --json
node src/cli.js audit ./my-project --min 70    # exit 1 below 70, for CI

# Draft the missing files (dry run first, never overwrites)
node src/cli.js fix ./my-project
node src/cli.js fix ./my-project --write --skill release-check

# Plan a task before an agent touches code
node src/cli.js plan "fix the login crash when the password is empty"
node src/cli.js plan "migrate billing to the new provider" --size large

# What does this project cost in context?
node src/cli.js context ./my-project --limit 200000
```

## The nine checks

| Check | Points | What earns them |
|---|---:|---|
| Agent instructions | 16 | `AGENTS.md`/`CLAUDE.md`/equivalent exists, names exact test/build commands, states boundaries, has real substance |
| README | 14 | Install section, usage/example section, runnable code block, enough length to be useful |
| Tests an agent can run | 14 | Test files exist and one test command is declared (package scripts, Makefile, Cargo, Go, pytest) |
| Continuous integration | 10 | A CI workflow exists and actually runs the tests |
| Hygiene and secrets | 14 | `.gitignore` covers `.env` and build output, no committed env file, no secret-shaped strings, no generated directories in the list |
| Licence and metadata | 8 | A licence file and a package description |
| Reusable agent skills | 8 | `SKILL.md` files with valid `name`/`description` frontmatter (2 points if none — optional, but reusable) |
| Context cost | 8 | Total estimated tokens stay well inside a context window; no single huge text file dominates |
| Workflow surface | 8 | CONTRIBUTING, PR template, issue templates, changelog, docs or roadmap |

Findings are specific — `src/config.js:12 (aws-access-key)`, not "check your
security" — and fixes are ranked by points available, so the biggest win is
always first.

## Fixes it drafts

`ae9 fix` writes only files that are missing, and only with `--write`:

- `AGENTS.md` — filled in with your detected stack and real commands
  (read from `package.json`, `Makefile`, `Cargo.toml`, `go.mod`, pytest),
  plus structure and boundary sections to edit.
- `.gitignore` — stack-aware, always covering `.env` files.
- `CONTRIBUTING.md`, `.github/pull_request_template.md`, `CHANGELOG.md`.
- `skills/<name>/SKILL.md` skeleton, with `--skill <name>`.

It deliberately does **not** generate a licence: choosing one is the
project owner's decision, not a tool's.

## Web studio and MCP

`npm start` serves a local studio: load the messy or tidy example, paste
your own JSON file map (`path → content`), see the score and drafted fixes,
and generate task plans. It binds to `127.0.0.1` only.

`npm run mcp` starts an MCP stdio server so an AI agent can check a project
before working in it:

| Tool | Does |
|---|---|
| `ae9_audit` | Score a file list, with findings and ranked fixes |
| `ae9_fix` | Draft the missing files (returns content, writes nothing) |
| `ae9_plan` | Research-to-ship plan with gates for a task |
| `ae9_context` | Token estimate and what dominates it |

## Library use

```js
const ae9 = require('./src/ae9');

const report = ae9.audit({ 'README.md': '# hi', 'package.json': '{"scripts":{"test":"node --test"}}' });
console.log(report.score, report.grade, report.topFixes[0]);

const plan = ae9.planWorkflow('add CSV export', { size: 'medium' });
console.log(ae9.planToMarkdown(plan));
```

## Honest limits

- The score measures how safely an agent can work in the repo. It does not
  judge code quality, and a high score does not make a bad change good.
- Directory audits read the working tree, skipping `.git` and dependency
  directories. A `node_modules` folder on disk is not penalised; one in a
  committed file list is.
- Secret scanning is pattern-based. It catches common key shapes and
  assigned secrets, ignores obvious placeholders, and never prints the
  matched value — but it is not a substitute for a dedicated scanner or
  for rotating a key that was ever exposed.
- Token counts are estimates (about four characters per token), good for
  ranking what dominates context, not for billing.
- Task planning is deterministic and offline: it classifies the task and
  applies a proven stage structure. It does not read your codebase for you.

## Inspired by

The wave of agentic-engineering practice guides — notably
[shanraisshan/claude-code-best-practice](https://github.com/shanraisshan/claude-code-best-practice),
"from vibe coding to agentic engineering". AE-9 is an original
implementation of the idea as a runnable tool; no code or text was copied.

## Licence

MIT — see [LICENSE](LICENSE).
