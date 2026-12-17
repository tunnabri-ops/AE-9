'use strict';
/**
 * AE-9 core: agent-readiness audit, fix generation and workflow planning.
 *
 * Everything here is pure and offline. A project is represented as a map of
 * POSIX-style relative paths to text contents, so the same code audits a
 * directory on disk, a JSON file list pasted into the web studio, or a file
 * list handed over by an AI agent through the MCP server.
 */
const fs = require('node:fs');
const path = require('node:path');

const INSTRUCTION_FILES = [
  'AGENTS.md', 'CLAUDE.md', 'GEMINI.md', '.cursorrules',
  '.github/muse-instructions.md', '.aider.conf.yml', 'CONVENTIONS.md',
];
const GENERATED_DIRS = ['node_modules/', 'dist/', 'build/', '.next/', 'target/', '__pycache__/', 'vendor/'];
const SKIP_DIRS = new Set(['.git', 'node_modules', '.next', 'target', '__pycache__', '.venv', 'venv']);
const BINARY_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.zip', '.gz',
  '.mp3', '.mp4', '.mov', '.woff', '.woff2', '.ttf', '.exe', '.dll', '.so', '.dylib',
]);

/** Accept {path: content} or [{path, content}] and return a sorted Map. */
function normalizeFiles(input) {
  const map = new Map();
  const entries = input instanceof Map
    ? [...input.entries()]
    : Array.isArray(input)
      ? input.map((f) => [f && f.path, f && f.content])
      : Object.entries(input || {});
  for (const [rawPath, content] of entries) {
    if (!rawPath || typeof rawPath !== 'string') continue;
    const clean = rawPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
    if (!clean || clean.endsWith('/')) continue;
    map.set(clean, content == null ? '' : String(content));
  }
  return new Map([...map.entries()].sort((a, b) => a[0].localeCompare(b[0])));
}

function baseName(p) { return p.split('/').pop(); }
function extName(p) {
  const b = baseName(p);
  const i = b.lastIndexOf('.');
  return i > 0 ? b.slice(i).toLowerCase() : '';
}
function has(map, p) { return map.has(p); }
function findPath(map, names) {
  const lower = new Map([...map.keys()].map((k) => [k.toLowerCase(), k]));
  for (const name of names) {
    if (map.has(name)) return name;
    const hit = lower.get(name.toLowerCase());
    if (hit) return hit;
  }
  return null;
}
function pathsMatching(map, re) { return [...map.keys()].filter((p) => re.test(p)); }

function parseJsonSafe(text) {
  try { return JSON.parse(text); } catch { return null; }
}

/** Parse a leading --- frontmatter block into a flat key/value object. */
function parseFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(text || ''));
  if (!match) return null;
  const out = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line.trim());
    if (kv) out[kv[1]] = kv[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

/** Rough token estimate: about four characters per token for code and prose. */
function estimateTokens(text) { return Math.ceil(String(text || '').length / 4); }

function detectStack(input) {
  const files = normalizeFiles(input);
  const stack = [];
  if (has(files, 'package.json')) stack.push('node');
  if (has(files, 'pyproject.toml') || has(files, 'requirements.txt') || has(files, 'setup.py')) stack.push('python');
  if (has(files, 'go.mod')) stack.push('go');
  if (has(files, 'Cargo.toml')) stack.push('rust');
  if (has(files, 'composer.json')) stack.push('php');
  if (has(files, 'Gemfile')) stack.push('ruby');
  if (has(files, 'pom.xml') || has(files, 'build.gradle') || has(files, 'build.gradle.kts')) stack.push('java');
  if (pathsMatching(files, /\.csproj$/).length) stack.push('dotnet');
  if (!stack.length && pathsMatching(files, /\.html?$/).length) stack.push('static-web');
  return stack;
}

/** Commands an agent can actually run, read from the project's own metadata. */
function detectCommands(input) {
  const files = normalizeFiles(input);
  const commands = {};
  const pkg = parseJsonSafe(files.get('package.json') || '');
  if (pkg && pkg.scripts) {
    for (const key of ['test', 'build', 'lint', 'start', 'dev', 'typecheck']) {
      if (pkg.scripts[key]) commands[key] = key === 'test' || key === 'start' ? `npm ${key}` : `npm run ${key}`;
    }
  }
  const makefile = files.get('Makefile') || files.get('makefile') || '';
  for (const m of makefile.matchAll(/^([A-Za-z0-9_-]+):/gm)) {
    if (['test', 'build', 'lint', 'run', 'check'].includes(m[1]) && !commands[m[1]]) {
      commands[m[1]] = `make ${m[1]}`;
    }
  }
  if (has(files, 'Cargo.toml')) { commands.test = commands.test || 'cargo test'; commands.build = commands.build || 'cargo build'; }
  if (has(files, 'go.mod')) { commands.test = commands.test || 'go test ./...'; commands.build = commands.build || 'go build ./...'; }
  const pyproject = files.get('pyproject.toml') || '';
  if (/pytest/.test(pyproject) || pathsMatching(files, /(^|\/)test_[^/]+\.py$/).length) {
    commands.test = commands.test || 'pytest';
  }
  return commands;
}

const SECRET_PATTERNS = [
  { kind: 'private-key', re: /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { kind: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { kind: 'github-token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/ },
  { kind: 'github-fine-grained-token', re: /\bgithub_pat_[A-Za-z0-9_]{30,}\b/ },
  { kind: 'slack-token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { kind: 'api-key', re: /\bsk-[A-Za-z0-9_-]{24,}\b/ },
  { kind: 'assigned-secret', re: /\b(?:api[_-]?key|secret|password|passwd|token)\s*[:=]\s*["'][^"'\s]{12,}["']/i },
];
const PLACEHOLDER = /example|placeholder|changeme|your[-_ ]|xxx+|test|dummy|sample/i;

/**
 * Scan for committed secrets. Findings carry path, line and kind only —
 * the matched value is never returned, printed or stored.
 */
function secretScan(input) {
  const files = normalizeFiles(input);
  const findings = [];
  for (const [p, content] of files) {
    if (BINARY_EXT.has(extName(p)) || !content) continue;
    const lines = content.split(/\r?\n/);
    lines.forEach((line, i) => {
      for (const { kind, re } of SECRET_PATTERNS) {
        if (re.test(line) && !PLACEHOLDER.test(line)) {
          findings.push({ path: p, line: i + 1, kind });
          break;
        }
      }
    });
  }
  return findings;
}

/** How much context the project costs an agent, and what dominates it. */
function contextBudget(input, options = {}) {
  const files = normalizeFiles(input);
  const limit = options.limit || 128000;
  const rows = [...files.entries()].map(([p, content]) => ({
    path: p, chars: content.length, tokens: estimateTokens(content),
  })).sort((a, b) => b.tokens - a.tokens);
  const totalTokens = rows.reduce((sum, r) => sum + r.tokens, 0);
  const byExtension = {};
  for (const r of rows) {
    const ext = extName(r.path) || '(none)';
    byExtension[ext] = (byExtension[ext] || 0) + r.tokens;
  }
  const suggestions = [];
  for (const r of rows.slice(0, 5)) {
    if (r.tokens > limit * 0.1) suggestions.push(`${r.path} alone is ~${r.tokens} tokens — split it or keep it out of agent context.`);
  }
  if (totalTokens > limit) suggestions.push(`Project is ~${totalTokens} tokens, over a ${limit}-token window: point agents at a map (AGENTS.md) instead of the whole tree.`);
  if (rows.some((r) => GENERATED_DIRS.some((d) => r.path.includes(d)))) {
    suggestions.push('Generated/dependency directories are in the file list; ignore them so agents do not read them.');
  }
  return {
    files: rows.length,
    totalTokens,
    limit,
    percentOfLimit: Math.round((totalTokens / limit) * 1000) / 10,
    largest: rows.slice(0, 10),
    byExtension,
    suggestions,
  };
}

function check(id, title, max, earned, findings, fix) {
  const clamped = Math.max(0, Math.min(max, Math.round(earned)));
  return {
    id, title, max, earned: clamped,
    status: clamped === max ? 'pass' : clamped >= max / 2 ? 'warn' : 'fail',
    findings, fix,
  };
}

/**
 * Audit a project for agent readiness. Nine checks, 100 points.
 * The score measures how safely and quickly an AI coding agent can work in
 * the repo — it is not a judgement of the code itself.
 */
function audit(input, options = {}) {
  const files = normalizeFiles(input);
  const stack = detectStack(files);
  const commands = detectCommands(files);
  const checks = [];

  // 1. Agent instructions
  {
    const found = INSTRUCTION_FILES.filter((f) => has(files, f));
    const findings = [];
    let earned = 0;
    if (found.length) {
      earned += 7;
      const text = found.map((f) => files.get(f)).join('\n');
      if (/\b(test|build|lint|run)\b[^\n]{0,60}`[^`]+`|npm test|cargo test|go test|pytest|make test/i.test(text)) earned += 4;
      else findings.push('Instructions do not name the exact test/build commands.');
      if (/never|do not|don't|must not|boundar|ask before/i.test(text)) earned += 3;
      else findings.push('Instructions state no boundaries (what the agent must never do).');
      if (text.length >= 300) earned += 2;
      else findings.push('Instructions are very short; add project structure and conventions.');
    } else {
      findings.push('No AGENTS.md / CLAUDE.md / equivalent agent instruction file.');
    }
    checks.push(check('instructions', 'Agent instructions', 16, earned, findings,
      'Add AGENTS.md with stack, exact commands, structure and boundaries. `ae9 fix` drafts one.'));
  }

  // 2. README
  {
    const readmePath = findPath(files, ['README.md', 'README.rst', 'README.txt', 'README']);
    const findings = [];
    let earned = 0;
    if (readmePath) {
      earned += 4;
      const text = files.get(readmePath);
      if (/^#{1,3}\s*(install|setup|getting started|quick ?start)/im.test(text)) earned += 3;
      else findings.push('README has no install / quick-start section.');
      if (/^#{1,3}\s*(usage|use|example|api|cli)/im.test(text)) earned += 3;
      else findings.push('README has no usage or example section.');
      if (/```/.test(text)) earned += 2;
      else findings.push('README shows no runnable code block.');
      if (text.length >= 600) earned += 2;
      else findings.push('README is under 600 characters; agents will guess the rest.');
    } else findings.push('No README found.');
    checks.push(check('readme', 'README', 14, earned, findings,
      'Write a README with install, usage and a runnable example.'));
  }

  // 3. Tests
  {
    const testFiles = pathsMatching(files, /(^|\/)(test|tests|spec|__tests__)(\/|$)|(\.test|\.spec|_test|test_)[^/]*$/i)
      .filter((p) => !GENERATED_DIRS.some((d) => p.includes(d)));
    const findings = [];
    let earned = 0;
    if (testFiles.length) earned += 8;
    else findings.push('No test files found — an agent cannot verify its own change.');
    if (commands.test) earned += 6;
    else findings.push('No declared test command (package.json scripts, Makefile, Cargo, go.mod, pytest).');
    checks.push(check('tests', 'Tests an agent can run', 14, earned, findings,
      'Add tests and declare one test command an agent can run unchanged.'));
  }

  // 4. CI
  {
    const workflows = pathsMatching(files, /^\.github\/workflows\/[^/]+\.ya?ml$/);
    const otherCi = ['.gitlab-ci.yml', '.circleci/config.yml', 'azure-pipelines.yml', '.travis.yml']
      .filter((f) => has(files, f));
    const findings = [];
    let earned = 0;
    if (workflows.length || otherCi.length) {
      earned += 6;
      const text = [...workflows, ...otherCi].map((f) => files.get(f)).join('\n');
      if (/test|pytest|cargo test|go test/i.test(text)) earned += 4;
      else findings.push('CI exists but never runs the tests.');
    } else findings.push('No CI workflow; nothing re-checks an agent change after merge.');
    checks.push(check('ci', 'Continuous integration', 10, earned, findings,
      'Add a CI workflow that installs nothing extra and runs the test command.'));
  }

  // 5. Hygiene and secrets
  {
    const findings = [];
    let earned = 0;
    const gitignore = files.get('.gitignore') || '';
    if (gitignore) {
      earned += 3;
      if (/(^|\n)\.env(\*|\s|$)/.test(gitignore) || gitignore.includes('.env')) earned += 2;
      else findings.push('.gitignore does not cover .env files.');
      if (/node_modules|__pycache__|\.venv|target\/|dist\//.test(gitignore)) earned += 2;
      else findings.push('.gitignore does not cover dependency/build output.');
    } else findings.push('No .gitignore.');
    const envFiles = pathsMatching(files, /(^|\/)\.env(\.[^/]+)?$/)
      .filter((p) => !/example|sample|template/.test(p));
    if (!envFiles.length) earned += 3;
    else findings.push(`Environment file in the project: ${envFiles.join(', ')} (keep only .env.example).`);
    const secrets = secretScan(files);
    if (!secrets.length) earned += 3;
    else findings.push(`${secrets.length} possible committed secret(s): ${secrets.map((s) => `${s.path}:${s.line} (${s.kind})`).join(', ')}. Rotate them; deleting the line is not enough.`);
    const generated = [...files.keys()].filter((p) => GENERATED_DIRS.some((d) => p.startsWith(d) || p.includes(`/${d}`)));
    if (!generated.length) earned += 1;
    else findings.push(`Generated/dependency files in the list: ${generated.slice(0, 3).join(', ')}${generated.length > 3 ? '…' : ''}`);
    checks.push(check('hygiene', 'Hygiene and secrets', 14, earned, findings,
      'Ignore .env and build output, remove committed env files, rotate any exposed secret.'));
  }

  // 6. Licence and metadata
  {
    const findings = [];
    let earned = 0;
    if (findPath(files, ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'COPYING'])) earned += 5;
    else findings.push('No LICENSE file; reuse rights are unclear.');
    const pkg = parseJsonSafe(files.get('package.json') || '');
    const pyproject = files.get('pyproject.toml') || '';
    if ((pkg && pkg.description) || /description\s*=/.test(pyproject)) earned += 3;
    else if (stack.length) findings.push('Package metadata has no description.');
    else earned += 3;
    checks.push(check('licence', 'Licence and metadata', 8, earned, findings,
      'Add a licence you chose deliberately and a one-line package description.'));
  }

  // 7. Skills
  {
    const skillFiles = pathsMatching(files, /(^|\/)SKILL\.md$/);
    const findings = [];
    let earned = 0;
    if (!skillFiles.length) {
      earned = 2;
      findings.push('No SKILL.md; optional, but a skill is how repeatable agent workflows get reused.');
    } else {
      const valid = skillFiles.filter((p) => {
        const fm = parseFrontmatter(files.get(p));
        return fm && fm.name && fm.description;
      });
      earned = Math.round(8 * (valid.length / skillFiles.length));
      if (valid.length < skillFiles.length) {
        findings.push(`${skillFiles.length - valid.length} SKILL.md file(s) lack name/description frontmatter, so agents cannot discover them.`);
      }
    }
    checks.push(check('skills', 'Reusable agent skills', 8, earned, findings,
      'Add skills/<name>/SKILL.md with name and description frontmatter for repeatable work.'));
  }

  // 8. Context cost
  {
    const budget = contextBudget(files, options);
    const findings = [...budget.suggestions];
    let earned = 8;
    if (budget.percentOfLimit > 100) earned = 1;
    else if (budget.percentOfLimit > 60) earned = 3;
    else if (budget.percentOfLimit > 35) earned = 5;
    else if (budget.percentOfLimit > 20) earned = 7;
    const huge = budget.largest.filter((r) => r.tokens > 20000);
    if (huge.length) findings.push(`Very large text file(s): ${huge.map((r) => `${r.path} (~${r.tokens} tokens)`).join(', ')}.`);
    checks.push(check('context', 'Context cost', 8, earned, findings,
      'Keep generated output out, split huge files, and give agents a map instead of the whole tree.'));
  }

  // 9. Workflow surface
  {
    const findings = [];
    let earned = 0;
    if (findPath(files, ['CONTRIBUTING.md', '.github/CONTRIBUTING.md'])) earned += 2;
    else findings.push('No CONTRIBUTING guide.');
    if (pathsMatching(files, /pull_request_template/i).length) earned += 2;
    else findings.push('No pull-request template (what changed, how it was tested).');
    if (pathsMatching(files, /ISSUE_TEMPLATE/i).length) earned += 1;
    else findings.push('No issue templates.');
    if (findPath(files, ['CHANGELOG.md', 'HISTORY.md', 'NEWS.md'])) earned += 2;
    else findings.push('No changelog; agents and users cannot see what changed between versions.');
    if (pathsMatching(files, /^docs\//).length || findPath(files, ['ROADMAP.md', 'PLAN.md'])) earned += 1;
    else findings.push('No docs/ folder or roadmap/plan document.');
    checks.push(check('workflow', 'Workflow surface', 8, earned, findings,
      'Add CONTRIBUTING, a PR template and a changelog so review has a shape. `ae9 fix` drafts them.'));
  }

  const score = checks.reduce((sum, c) => sum + c.earned, 0);
  const grade = score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 65 ? 'C' : score >= 50 ? 'D' : 'F';
  const topFixes = checks
    .filter((c) => c.earned < c.max)
    .map((c) => ({ id: c.id, title: c.title, points: c.max - c.earned, fix: c.fix }))
    .sort((a, b) => b.points - a.points);
  return {
    score, grade, stack, commands,
    files: files.size,
    checks, topFixes,
    context: contextBudget(files, options),
    secrets: secretScan(files),
  };
}

const GITIGNORE_BY_STACK = {
  node: ['node_modules/', 'dist/', 'coverage/', '*.log'],
  python: ['__pycache__/', '.venv/', '*.pyc', '.pytest_cache/', 'dist/', '*.egg-info/'],
  go: ['bin/', '*.test', 'coverage.out'],
  rust: ['target/'],
  php: ['vendor/'],
  ruby: ['vendor/bundle/', '.bundle/'],
  java: ['target/', 'build/', '.gradle/'],
  dotnet: ['bin/', 'obj/'],
  'static-web': [],
};

/**
 * Draft the missing agent-readiness files. Existing files are never
 * included, so writing the result cannot overwrite anything.
 * A licence is deliberately not generated: choosing one is the owner's call.
 */
function generateFixes(input, options = {}) {
  const files = normalizeFiles(input);
  const stack = detectStack(files);
  const commands = detectCommands(files);
  const name = options.name || 'this project';
  const out = {};

  if (!INSTRUCTION_FILES.some((f) => has(files, f))) {
    const commandLines = Object.entries(commands)
      .map(([key, cmd]) => `- ${key}: \`${cmd}\``).join('\n')
      || '- test: (add the exact command here)';
    out['AGENTS.md'] = `# Agent instructions — ${name}

## Stack
${stack.length ? stack.join(', ') : 'Describe the stack and runtime versions here.'}

## Commands
${commandLines}

Run the test command before and after every change. A change is not done
until it passes.

## Structure
- List the main directories and what belongs in each.
- Keep generated output and dependencies out of commits.

## Boundaries
- Never commit secrets, tokens or .env files. If one was exposed, say so
  plainly; rotation is required, deleting the line is not enough.
- Do not change public APIs, data formats or pricing without asking first.
- Do not claim a feature works unless you ran it or its tests.
- Prefer small, reviewable changes over broad rewrites.

## Workflow
Research the relevant code first, state a short plan, implement, run the
tests, then summarise what changed and how it was verified.
`;
  }

  if (!has(files, '.gitignore')) {
    const lines = ['.env', '.env.*', '!.env.example', '.DS_Store'];
    for (const s of stack) lines.push(...(GITIGNORE_BY_STACK[s] || []));
    out['.gitignore'] = `${[...new Set(lines)].join('\n')}\n`;
  }

  if (!findPath(files, ['CONTRIBUTING.md', '.github/CONTRIBUTING.md'])) {
    out['CONTRIBUTING.md'] = `# Contributing to ${name}

## Before you start
- Read AGENTS.md (or the equivalent instruction file) if present.
- Open an issue for anything larger than a small fix, so the approach is
  agreed before code is written.

## Making a change
${commands.test ? `1. Run \`${commands.test}\` and confirm it passes before you change anything.` : '1. Confirm the test suite passes before you change anything.'}
2. Make one focused change.
3. Add or update tests for the behaviour you changed.
${commands.test ? `4. Run \`${commands.test}\` again.` : '4. Run the tests again.'}

## Pull requests
State what changed, why, and exactly how it was tested. Claims without a
test run will be sent back.
`;
  }

  if (!pathsMatching(files, /pull_request_template/i).length) {
    out['.github/pull_request_template.md'] = `## What changed

## Why

## How it was tested
- [ ] Test command run, result:
- [ ] Manual check (what, where):

## Risk
What could this break, and how would we notice?
`;
  }

  if (!findPath(files, ['CHANGELOG.md', 'HISTORY.md', 'NEWS.md'])) {
    out['CHANGELOG.md'] = `# Changelog

All notable changes to ${name} are recorded here, newest first.

## Unreleased
- Agent-readiness files added (instructions, contributing guide, PR template).
`;
  }

  if (options.skillName) {
    const skillName = String(options.skillName).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '');
    const skillPath = `skills/${skillName}/SKILL.md`;
    if (skillName && !has(files, skillPath)) {
      out[skillPath] = `---
name: ${skillName}
description: Describe when an agent should use this skill, in one sentence.
---

# ${skillName}

## When to use
The situation this skill covers, and when not to use it.

## Steps
1. First concrete step, with the exact command or file involved.
2. How to verify the result.
3. What to report back.

## Limits
What this skill cannot do, stated plainly.
`;
    }
  }

  return out;
}

const TASK_TYPES = [
  { type: 'bug', re: /\b(fix|bug|crash|error|broken|fails?|regression)\b/i },
  { type: 'refactor', re: /\b(refactor|clean ?up|rename|migrate|upgrade|modernise|modernize)\b/i },
  { type: 'docs', re: /\b(document|docs|readme|guide|tutorial)\b/i },
  { type: 'release', re: /\b(release|publish|deploy|ship|launch)\b/i },
  { type: 'research', re: /\b(research|investigate|compare|evaluate|explore|spike)\b/i },
  { type: 'feature', re: /.*/ },
];

/**
 * Turn a task into a staged agentic-engineering plan:
 * research, plan, execute, review, ship — with gates between stages.
 */
function planWorkflow(task, options = {}) {
  const text = String(task || '').trim();
  if (!text) throw new Error('a task description is required');
  const type = TASK_TYPES.find((t) => t.re.test(text)).type;
  const words = text.split(/\s+/).length;
  const size = options.size || (words > 40 ? 'large' : words > 15 ? 'medium' : 'small');
  const risky = /\b(auth|login|session|permission|payment|billing|delete|migration|database|security|password|production|deploy)\b/i.test(text);

  const research = {
    bug: ['Reproduce the failure first; record the exact command and output.', 'Find the smallest input that triggers it.', 'Read the code path and its existing tests before changing anything.'],
    feature: ['Read the nearest existing feature end to end; match its patterns.', 'List the files the change will touch and the public surface it adds.', 'Check for an existing helper before writing a new one.'],
    refactor: ['Map every caller of the code being changed.', 'Confirm test coverage exists; add characterisation tests where it does not.', 'Note the public behaviour that must not change.'],
    docs: ['Run every command the docs will claim; copy real output.', 'Check the current docs for statements that are already wrong.'],
    release: ['List what changed since the last release, from the changelog and commits.', 'Confirm version, licence and install instructions are current.'],
    research: ['State the question and what evidence would settle it.', 'Prefer primary sources; record where each claim came from.'],
  }[type];

  const stages = [
    { name: 'Research', steps: research, gate: 'You can explain the current behaviour and name the files involved.' },
    {
      name: 'Plan',
      steps: [
        size === 'small' ? 'Write a three-line plan: change, test, risk.' : 'Write the plan as numbered steps, each independently verifiable.',
        risky ? 'This touches a risky area: name the rollback before starting.' : 'Name what is explicitly out of scope.',
        ...(size === 'large' ? ['Split independent parts so they can run in parallel and merge separately.'] : []),
      ],
      gate: 'The plan names how success will be proven, not just what will be built.',
    },
    {
      name: 'Execute',
      steps: [
        'Make the smallest change that satisfies the plan.',
        'Add or update tests for the new behaviour in the same change.',
        'Keep secrets, generated files and unrelated formatting out of the diff.',
      ],
      gate: 'The diff is small enough to review in one sitting.',
    },
    {
      name: 'Review',
      steps: [
        'Read the full diff yourself before asking anyone else to.',
        'Run the whole test command, not only the new tests.',
        risky ? 'Re-check the risky path by hand: auth, money, deletion or data loss.' : 'Check error paths and empty-input behaviour, not only the happy path.',
      ],
      gate: 'Tests pass and every claim in the summary was actually run.',
    },
    {
      name: 'Ship',
      steps: [
        'Update the changelog and any docs the change makes stale.',
        'Summarise: what changed, how it was tested, what is still unverified.',
      ],
      gate: 'A reader can tell what shipped and how it was verified without asking.',
    },
  ];

  return {
    task: text,
    type,
    size,
    risky,
    contextAdvice: size === 'large'
      ? 'Large task: give the agent a map (AGENTS.md) and the named files, not the whole tree; keep working context well under the window so quality does not rot.'
      : 'Keep the agent pointed at the named files; paste failing output, not whole logs.',
    parallel: size === 'large'
      ? ['Research and test-writing can run in parallel.', 'Independent modules can be implemented in parallel, merged one at a time.']
      : [],
    stages,
    definitionOfDone: [
      'Behaviour change is covered by a test that fails without it.',
      'Full test command passes.',
      'No secrets or generated files in the diff.',
      'Changelog/docs updated where the change makes them stale.',
    ],
  };
}

function auditToMarkdown(report, title = 'Agent-readiness audit') {
  const lines = [
    `# ${title}`, '',
    `**Score: ${report.score}/100 (${report.grade})** · ${report.files} files` +
      (report.stack.length ? ` · stack: ${report.stack.join(', ')}` : ''),
    '',
    '| Check | Score | Status |', '|---|---:|---|',
    ...report.checks.map((c) => `| ${c.title} | ${c.earned}/${c.max} | ${c.status} |`),
    '',
  ];
  for (const c of report.checks) {
    if (!c.findings.length) continue;
    lines.push(`## ${c.title} (${c.earned}/${c.max})`, '');
    for (const f of c.findings) lines.push(`- ${f}`);
    lines.push('', `Fix: ${c.fix}`, '');
  }
  if (report.topFixes.length) {
    lines.push('## Biggest wins first', '');
    for (const f of report.topFixes) lines.push(`- **${f.title}** (+${f.points}): ${f.fix}`);
    lines.push('');
  }
  return lines.join('\n');
}

function planToMarkdown(plan) {
  const lines = [
    `# Plan: ${plan.task}`, '',
    `Type: ${plan.type} · size: ${plan.size}${plan.risky ? ' · risky area' : ''}`, '',
    plan.contextAdvice, '',
  ];
  plan.stages.forEach((stage, i) => {
    lines.push(`## ${i + 1}. ${stage.name}`, '');
    for (const step of stage.steps) lines.push(`- ${step}`);
    lines.push('', `Gate: ${stage.gate}`, '');
  });
  if (plan.parallel.length) {
    lines.push('## Parallel work', '', ...plan.parallel.map((p) => `- ${p}`), '');
  }
  lines.push('## Definition of done', '', ...plan.definitionOfDone.map((d) => `- ${d}`), '');
  return lines.join('\n');
}

/**
 * Read a directory into the file-map shape. Dependency and VCS directories
 * are skipped (their presence on disk says nothing about what is committed),
 * binary files keep their path with empty content, and very large text
 * files are truncated so one data dump cannot dominate the audit.
 */
function scanDirectory(dir, options = {}) {
  const maxFiles = options.maxFiles || 2000;
  const maxBytes = options.maxBytes || 512 * 1024;
  const files = {};
  const skipped = [];
  let truncated = 0;

  function walk(current, rel) {
    if (Object.keys(files).length >= maxFiles) return;
    let entries;
    try { entries = fs.readdirSync(current, { withFileTypes: true }); }
    catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) { skipped.push(relPath); continue; }
        walk(path.join(current, entry.name), relPath);
      } else if (entry.isFile()) {
        if (BINARY_EXT.has(extName(entry.name))) { files[relPath] = ''; continue; }
        try {
          const stat = fs.statSync(path.join(current, entry.name));
          if (stat.size > maxBytes) {
            const fd = fs.openSync(path.join(current, entry.name), 'r');
            const buffer = Buffer.alloc(maxBytes);
            fs.readSync(fd, buffer, 0, maxBytes, 0);
            fs.closeSync(fd);
            files[relPath] = buffer.toString('utf8');
            truncated += 1;
          } else {
            files[relPath] = fs.readFileSync(path.join(current, entry.name), 'utf8');
          }
        } catch { files[relPath] = ''; }
      }
      if (Object.keys(files).length >= maxFiles) return;
    }
  }

  walk(dir, '');
  return { files, skipped, truncated };
}

module.exports = {
  normalizeFiles, parseFrontmatter, estimateTokens, detectStack, detectCommands,
  secretScan, contextBudget, audit, generateFixes, planWorkflow,
  auditToMarkdown, planToMarkdown, scanDirectory, INSTRUCTION_FILES,
};
