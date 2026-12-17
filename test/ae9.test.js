'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ae9 = require('../src/ae9');
const { createServer } = require('../src/server');

const messy = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'examples', 'messy.json'), 'utf8'));
const tidy = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'examples', 'tidy.json'), 'utf8'));

test('normalizeFiles accepts maps, lists and Maps, and cleans paths', () => {
  assert.deepEqual([...ae9.normalizeFiles({ './a.js': 'x', '/b.js': 'y' }).keys()], ['a.js', 'b.js']);
  assert.deepEqual([...ae9.normalizeFiles([{ path: 'a.js', content: 'x' }]).keys()], ['a.js']);
  assert.deepEqual([...ae9.normalizeFiles(new Map([['a.js', 'x']])).keys()], ['a.js']);
  assert.equal(ae9.normalizeFiles(null).size, 0);
});

test('parseFrontmatter reads name and description', () => {
  const fm = ae9.parseFrontmatter('---\nname: release-check\ndescription: "Check a release"\n---\nbody');
  assert.deepEqual(fm, { name: 'release-check', description: 'Check a release' });
  assert.equal(ae9.parseFrontmatter('# no frontmatter'), null);
});

test('estimateTokens is roughly four characters per token', () => {
  assert.equal(ae9.estimateTokens(''), 0);
  assert.equal(ae9.estimateTokens('abcd'), 1);
  assert.equal(ae9.estimateTokens('abcde'), 2);
});

test('detectStack recognises common project shapes', () => {
  assert.deepEqual(ae9.detectStack({ 'package.json': '{}' }), ['node']);
  assert.deepEqual(ae9.detectStack({ 'go.mod': 'module x', 'Cargo.toml': '' }), ['go', 'rust']);
  assert.deepEqual(ae9.detectStack({ 'index.html': '<p>hi</p>' }), ['static-web']);
  assert.deepEqual(ae9.detectStack({ 'notes.txt': 'hi' }), []);
});

test('detectCommands reads package scripts, Makefile and language defaults', () => {
  const pkg = JSON.stringify({ scripts: { test: 'node --test', build: 'tsc', start: 'node index.js' } });
  assert.deepEqual(ae9.detectCommands({ 'package.json': pkg }), { test: 'npm test', build: 'npm run build', start: 'npm start' });
  assert.equal(ae9.detectCommands({ Makefile: 'test:\n\tgo test ./...\n' }).test, 'make test');
  assert.equal(ae9.detectCommands({ 'Cargo.toml': '' }).test, 'cargo test');
  assert.equal(ae9.detectCommands({ 'test_app.py': '' }).test, 'pytest');
});

test('secretScan finds kinds and lines but never returns the value', () => {
  // Built by concatenation so this test file contains no real-looking secret.
  const fakeAws = 'AKIA' + '1234567890ABCDEF';
  const fakeKey = 'sk-' + 'a'.repeat(30);
  const findings = ae9.secretScan({
    'src/config.js': `const a = "${fakeAws}";\nconst b = "${fakeKey}";\n`,
    'README.md': 'Set api_key = "your-example-key-here" in your env.\n',
  });
  assert.deepEqual(findings, [
    { path: 'src/config.js', line: 1, kind: 'aws-access-key' },
    { path: 'src/config.js', line: 2, kind: 'api-key' },
  ]);
  assert.ok(!JSON.stringify(findings).includes(fakeAws));
});

test('secretScan ignores placeholders and binary files', () => {
  assert.deepEqual(ae9.secretScan({ '.env.example': 'API_KEY=changeme-please\n' }), []);
  assert.deepEqual(ae9.secretScan({ 'logo.png': 'AKIA' + '1234567890ABCDEF' }), []);
});

test('contextBudget totals tokens and names the largest files', () => {
  const budget = ae9.contextBudget({ 'a.js': 'x'.repeat(400), 'b.md': 'y'.repeat(40) }, { limit: 1000 });
  assert.equal(budget.files, 2);
  assert.equal(budget.totalTokens, 110);
  assert.equal(budget.largest[0].path, 'a.js');
  assert.equal(budget.percentOfLimit, 11);
});

test('contextBudget warns when a project exceeds the window', () => {
  const budget = ae9.contextBudget({ 'big.txt': 'x'.repeat(8000) }, { limit: 1000 });
  assert.ok(budget.suggestions.some((s) => s.includes('over a 1000-token window')));
});

test('audit scores the tidy example at the top and messy at the bottom', () => {
  const tidyReport = ae9.audit(tidy);
  assert.equal(tidyReport.score, 100);
  assert.equal(tidyReport.grade, 'A');
  const messyReport = ae9.audit(messy);
  assert.ok(messyReport.score < 35, `messy scored ${messyReport.score}`);
  assert.equal(messyReport.grade, 'F');
  assert.equal(messyReport.checks.length, 9);
  assert.equal(messyReport.checks.reduce((s, c) => s + c.max, 0), 100);
});

test('audit flags a committed .env and generated directories', () => {
  const report = ae9.audit(messy);
  const hygiene = report.checks.find((c) => c.id === 'hygiene');
  assert.ok(hygiene.findings.some((f) => f.includes('.env')));
  assert.ok(hygiene.findings.some((f) => f.includes('node_modules')));
});

test('audit does not flag .env.example', () => {
  const report = ae9.audit({ '.env.example': 'EXAMPLE_ONLY=1\n', '.gitignore': '.env\nnode_modules/\n' });
  const hygiene = report.checks.find((c) => c.id === 'hygiene');
  assert.ok(!hygiene.findings.some((f) => f.includes('Environment file')));
});

test('audit gives partial credit for instructions without commands or boundaries', () => {
  const report = ae9.audit({ 'AGENTS.md': '# Notes\nBe careful and write good code. '.repeat(10) });
  const instructions = report.checks.find((c) => c.id === 'instructions');
  assert.ok(instructions.earned > 0 && instructions.earned < 16);
  assert.equal(instructions.findings.length, 2);
});

test('audit checks SKILL.md frontmatter validity', () => {
  const good = ae9.audit({ 'skills/x/SKILL.md': '---\nname: x\ndescription: Does x.\n---\nsteps' });
  assert.equal(good.checks.find((c) => c.id === 'skills').earned, 8);
  const bad = ae9.audit({ 'skills/x/SKILL.md': '# x\nno frontmatter' });
  assert.equal(bad.checks.find((c) => c.id === 'skills').earned, 0);
});

test('topFixes are ordered by points available', () => {
  const report = ae9.audit(messy);
  const points = report.topFixes.map((f) => f.points);
  assert.deepEqual(points, [...points].sort((a, b) => b - a));
  assert.equal(report.topFixes[0].id, 'instructions');
});

test('generateFixes drafts only missing files and never a licence', () => {
  const fixes = ae9.generateFixes(messy, { name: 'messy-app' });
  assert.ok(fixes['AGENTS.md'].includes('messy-app'));
  assert.ok(fixes['.gitignore'].includes('.env'));
  assert.ok(fixes['CONTRIBUTING.md']);
  assert.ok(fixes['.github/pull_request_template.md']);
  assert.ok(fixes['CHANGELOG.md']);
  assert.ok(!Object.keys(fixes).some((k) => /LICENSE/.test(k)));
  assert.deepEqual(ae9.generateFixes(tidy), {});
});

test('generateFixes uses detected commands and stack in AGENTS.md', () => {
  const fixes = ae9.generateFixes({
    'package.json': JSON.stringify({ scripts: { test: 'node --test' } }),
  });
  assert.ok(fixes['AGENTS.md'].includes('`npm test`'));
  assert.ok(fixes['.gitignore'].includes('node_modules/'));
});

test('generateFixes can draft a skill skeleton with a clean name', () => {
  const fixes = ae9.generateFixes({}, { skillName: 'Release Check!' });
  const skill = fixes['skills/release-check/SKILL.md'];
  assert.ok(skill.includes('name: release-check'));
  assert.ok(skill.includes('description:'));
});

test('applying the drafted fixes raises the messy score', () => {
  const before = ae9.audit(messy).score;
  const fixed = { ...messy, ...ae9.generateFixes(messy, { name: 'messy-app', skillName: 'release-check' }) };
  delete fixed['.env'];
  delete fixed['node_modules/left-pad/index.js'];
  assert.ok(ae9.audit(fixed).score > before + 25);
});

test('planWorkflow classifies tasks and always has five gated stages', () => {
  const bug = ae9.planWorkflow('fix the login crash');
  assert.equal(bug.type, 'bug');
  assert.equal(bug.risky, true);
  assert.deepEqual(bug.stages.map((s) => s.name), ['Research', 'Plan', 'Execute', 'Review', 'Ship']);
  assert.ok(bug.stages.every((s) => s.gate && s.steps.length));
  assert.equal(ae9.planWorkflow('add CSV export').type, 'feature');
  assert.equal(ae9.planWorkflow('refactor the parser').type, 'refactor');
  assert.throws(() => ae9.planWorkflow('  '), /required/);
});

test('planWorkflow scales with size and suggests parallel work when large', () => {
  const large = ae9.planWorkflow('build a new billing dashboard', { size: 'large' });
  assert.ok(large.parallel.length > 0);
  assert.ok(large.contextAdvice.includes('map'));
  assert.deepEqual(ae9.planWorkflow('fix a typo', { size: 'small' }).parallel, []);
});

test('markdown renderers include score, checks and stages', () => {
  const md = ae9.auditToMarkdown(ae9.audit(messy), 'Audit — messy');
  assert.ok(md.includes('# Audit — messy'));
  assert.ok(md.includes('Agent instructions'));
  assert.ok(md.includes('Biggest wins first'));
  const plan = ae9.planToMarkdown(ae9.planWorkflow('add CSV export'));
  assert.ok(plan.includes('## 1. Research'));
  assert.ok(plan.includes('Definition of done'));
});

test('scanDirectory skips dependency dirs and keeps binary paths', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ae9-'));
  try {
    fs.mkdirSync(path.join(dir, 'node_modules', 'x'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'node_modules', 'x', 'index.js'), 'module.exports = 1;');
    fs.writeFileSync(path.join(dir, 'README.md'), '# hi');
    fs.writeFileSync(path.join(dir, 'logo.png'), Buffer.from([0x89, 0x50]));
    const { files, skipped } = ae9.scanDirectory(dir);
    assert.deepEqual(Object.keys(files).sort(), ['README.md', 'logo.png']);
    assert.equal(files['logo.png'], '');
    assert.deepEqual(skipped, ['node_modules']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('server serves the studio and the audit/plan APIs', async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const home = await fetch(`${base}/`);
    assert.equal(home.status, 200);
    assert.ok((await home.text()).includes('AE-9'));

    const demo = await (await fetch(`${base}/api/demo`)).json();
    assert.ok(demo.messy && demo.tidy);

    const auditRes = await fetch(`${base}/api/audit`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ files: demo.tidy }),
    });
    const auditData = await auditRes.json();
    assert.equal(auditData.report.score, 100);
    assert.deepEqual(auditData.fixes, {});

    const badRes = await fetch(`${base}/api/audit`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ files: 'nope' }),
    });
    assert.equal(badRes.status, 400);

    const planRes = await fetch(`${base}/api/plan`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ task: 'fix the crash' }),
    });
    const planData = await planRes.json();
    assert.equal(planData.plan.type, 'bug');
    assert.ok(planData.markdown.includes('Research'));

    assert.equal((await fetch(`${base}/nope`)).status, 404);
  } finally {
    server.close();
  }
});

test('MCP server lists tools and runs an audit over stdio', async () => {
  const { spawn } = require('node:child_process');
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'mcp.js')], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const lines = [];
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => lines.push(...chunk.split('\n').filter(Boolean)));
  const send = (msg) => child.stdin.write(`${JSON.stringify(msg)}\n`);
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  send({
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'ae9_audit', arguments: { files: tidy } },
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  child.kill();
  const replies = lines.map((l) => JSON.parse(l));
  assert.equal(replies.find((r) => r.id === 1).result.serverInfo.name, 'ae-9');
  assert.deepEqual(
    replies.find((r) => r.id === 2).result.tools.map((t) => t.name),
    ['ae9_audit', 'ae9_fix', 'ae9_plan', 'ae9_context'],
  );
  const auditReply = JSON.parse(replies.find((r) => r.id === 3).result.content[0].text);
  assert.equal(auditReply.score, 100);
});
