'use strict';
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const ae9 = require('./ae9');

const ROOT = path.join(__dirname, '..');
const MAX_BODY = 2 * 1024 * 1024;

function sendJson(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let size = 0;
    req.on('data', (part) => {
      size += part.length;
      if (size > MAX_BODY) { reject(new Error('request body too large')); req.destroy(); return; }
      parts.push(part);
    });
    req.on('end', () => {
      try { resolve(parts.length ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {}); }
      catch { reject(new Error('request body must be JSON')); }
    });
    req.on('error', reject);
  });
}

function example(name) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', `${name}.json`), 'utf8'));
}

function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    try {
      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8'));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/demo') {
        sendJson(res, 200, { messy: example('messy'), tidy: example('tidy') });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/audit') {
        const body = await readBody(req);
        if (!body.files || typeof body.files !== 'object') {
          sendJson(res, 400, { error: 'files must be an object of path -> content' });
          return;
        }
        sendJson(res, 200, {
          report: ae9.audit(body.files),
          fixes: ae9.generateFixes(body.files, { name: body.name, skillName: body.skillName }),
        });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/plan') {
        const body = await readBody(req);
        const plan = ae9.planWorkflow(body.task, { size: body.size });
        sendJson(res, 200, { plan, markdown: ae9.planToMarkdown(plan) });
        return;
      }
      sendJson(res, 404, { error: 'not found' });
    } catch (err) {
      sendJson(res, 400, { error: err.message });
    }
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 4189;
  createServer().listen(port, '127.0.0.1', () => console.log(`AE-9 studio at http://127.0.0.1:${port}`));
}

module.exports = { createServer };
