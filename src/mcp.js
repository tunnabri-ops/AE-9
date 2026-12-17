#!/usr/bin/env node
'use strict';
/**
 * Minimal MCP stdio server (JSON-RPC over newline-delimited JSON).
 * Lets an AI agent audit a project file list, draft the missing
 * agent-readiness files, and plan a task before touching code.
 * Nothing leaves the machine and no file is written.
 */
const readline = require('node:readline');
const ae9 = require('./ae9');

const filesProp = {
  type: 'object',
  description: 'Project files as { "relative/path": "text content" }',
  additionalProperties: { type: 'string' },
};

const TOOLS = [
  {
    name: 'ae9_audit',
    description: 'Score a project 0-100 for AI-agent readiness across nine checks, with findings and biggest-win fixes.',
    inputSchema: { type: 'object', properties: { files: filesProp }, required: ['files'] },
    run: (a) => ae9.audit(a.files),
  },
  {
    name: 'ae9_fix',
    description: 'Draft missing AGENTS.md, .gitignore, CONTRIBUTING, PR template, changelog and optionally a SKILL.md. Returns file contents; writes nothing.',
    inputSchema: {
      type: 'object',
      properties: { files: filesProp, name: { type: 'string' }, skillName: { type: 'string' } },
      required: ['files'],
    },
    run: (a) => ae9.generateFixes(a.files, { name: a.name, skillName: a.skillName }),
  },
  {
    name: 'ae9_plan',
    description: 'Turn a task into a research/plan/execute/review/ship workflow with gates and a definition of done.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string' },
        size: { type: 'string', enum: ['small', 'medium', 'large'] },
      },
      required: ['task'],
    },
    run: (a) => ae9.planWorkflow(a.task, { size: a.size }),
  },
  {
    name: 'ae9_context',
    description: 'Estimate the token cost of a project file list and name what dominates it.',
    inputSchema: {
      type: 'object',
      properties: { files: filesProp, limit: { type: 'number' } },
      required: ['files'],
    },
    run: (a) => ae9.contextBudget(a.files, { limit: a.limit }),
  },
];

function reply(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
}
function replyError(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`);
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params = {} } = msg;
  if (method === 'initialize') {
    reply(id, {
      protocolVersion: params.protocolVersion || '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'ae-9', version: '1.0.0' },
    });
  } else if (method === 'notifications/initialized') {
    // no reply
  } else if (method === 'tools/list') {
    reply(id, { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
  } else if (method === 'tools/call') {
    const tool = TOOLS.find((t) => t.name === params.name);
    if (!tool) { replyError(id, -32602, `unknown tool: ${params.name}`); return; }
    try {
      const result = tool.run(params.arguments || {});
      reply(id, { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] });
    } catch (err) {
      reply(id, { isError: true, content: [{ type: 'text', text: err.message }] });
    }
  } else if (method === 'ping') {
    reply(id, {});
  } else if (id !== undefined) {
    replyError(id, -32601, `method not found: ${method}`);
  }
});
