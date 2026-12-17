#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const ae9 = require('./ae9');
const { createServer } = require('./server');

const ROOT = path.join(__dirname, '..');

function usage() {
  return `AE-9 — agent-readiness audit, fixes and workflow plans

Usage:
  ae9 audit [dir] [--json] [--md] [--min <score>]
  ae9 fix [dir] [--write] [--skill <name>]
  ae9 plan "<task>" [--size small|medium|large] [--json]
  ae9 context [dir] [--limit <tokens>]
  ae9 demo
  ae9 serve [--port <port>]

audit   Score how safely an AI coding agent can work in a project (0-100).
        --min exits non-zero below the score, for CI.
fix     Draft the missing AGENTS.md, .gitignore, CONTRIBUTING, PR template
        and changelog. Dry run by default; --write writes them and never
        overwrites an existing file.
plan    Research -> plan -> execute -> review -> ship, with gates.
context Estimate the token cost of the project and what dominates it.
demo    Audit the bundled messy and tidy example projects.
serve   Local web studio on http://127.0.0.1:4189
`;
}

function flag(args, name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}
function positional(args) {
  return args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
}

function loadProject(dir) {
  const resolved = path.resolve(dir || '.');
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`not a directory: ${resolved}`);
  }
  return { dir: resolved, ...ae9.scanDirectory(resolved) };
}

function printAudit(report, label) {
  console.log(`${label}: ${report.score}/100 (${report.grade}) · ${report.files} files` +
    (report.stack.length ? ` · ${report.stack.join(', ')}` : ''));
  for (const c of report.checks) {
    const mark = c.status === 'pass' ? 'ok  ' : c.status === 'warn' ? 'warn' : 'FAIL';
    console.log(`  [${mark}] ${c.title} ${c.earned}/${c.max}`);
    for (const f of c.findings) console.log(`         - ${f}`);
  }
  if (report.topFixes.length) {
    console.log('Biggest wins first:');
    for (const f of report.topFixes.slice(0, 3)) console.log(`  +${f.points} ${f.title}: ${f.fix}`);
  }
}

function main(argv) {
  const [command, ...args] = argv;
  try {
    switch (command) {
      case 'audit': {
        const { dir, files } = loadProject(positional(args)[0]);
        const report = ae9.audit(files);
        if (args.includes('--json')) console.log(JSON.stringify(report, null, 2));
        else if (args.includes('--md')) console.log(ae9.auditToMarkdown(report, `Agent-readiness audit — ${path.basename(dir)}`));
        else printAudit(report, path.basename(dir));
        const min = Number(flag(args, '--min'));
        if (Number.isFinite(min) && report.score < min) process.exitCode = 1;
        break;
      }
      case 'fix': {
        const { dir, files } = loadProject(positional(args)[0]);
        const fixes = ae9.generateFixes(files, {
          name: path.basename(dir),
          skillName: flag(args, '--skill'),
        });
        const names = Object.keys(fixes);
        if (!names.length) { console.log('Nothing to draft: the standard files already exist.'); break; }
        if (!args.includes('--write')) {
          for (const name of names) console.log(`--- ${name} ---\n${fixes[name]}`);
          console.log(`Dry run: ${names.length} file(s) drafted, nothing written. Re-run with --write to create them.`);
          break;
        }
        for (const name of names) {
          const target = path.join(dir, name);
          if (fs.existsSync(target)) { console.log(`skip (exists): ${name}`); continue; }
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(target, fixes[name]);
          console.log(`wrote: ${name}`);
        }
        break;
      }
      case 'plan': {
        const task = positional(args).join(' ');
        const plan = ae9.planWorkflow(task, { size: flag(args, '--size') });
        console.log(args.includes('--json') ? JSON.stringify(plan, null, 2) : ae9.planToMarkdown(plan));
        break;
      }
      case 'context': {
        const { files } = loadProject(positional(args)[0]);
        const budget = ae9.contextBudget(files, { limit: Number(flag(args, '--limit')) || undefined });
        console.log(`${budget.files} files · ~${budget.totalTokens} tokens · ${budget.percentOfLimit}% of a ${budget.limit}-token window`);
        for (const r of budget.largest) console.log(`  ~${r.tokens}\t${r.path}`);
        for (const s of budget.suggestions) console.log(`- ${s}`);
        break;
      }
      case 'demo': {
        for (const name of ['messy', 'tidy']) {
          const files = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', `${name}.json`), 'utf8'));
          printAudit(ae9.audit(files), `${name} example`);
          console.log('');
        }
        break;
      }
      case 'serve': {
        const port = Number(flag(args, '--port')) || 4189;
        createServer().listen(port, '127.0.0.1', () => {
          console.log(`AE-9 studio at http://127.0.0.1:${port}`);
        });
        break;
      }
      case undefined:
      case 'help':
      case '--help':
      case '-h':
        console.log(usage());
        break;
      default:
        console.error(`unknown command: ${command}\n\n${usage()}`);
        process.exitCode = 2;
    }
  } catch (err) {
    console.error(`error: ${err.message}`);
    process.exitCode = 1;
  }
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { main };
