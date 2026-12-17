# Agent instructions — AE-9

## Stack
Node.js 18+, zero dependencies, CommonJS. This file was drafted by
`ae9 fix` and then edited — the tool dogfoods its own audit (98/100).

## Commands
- test: `npm test`
- demo: `npm run demo`
- start: `npm start` (studio at http://127.0.0.1:4189)
- mcp: `npm run mcp`

Run the test command before and after every change. A change is not done
until it passes.

## Structure
- `src/ae9.js` — pure core: audit, fix drafting, planning, secret scan.
- `src/cli.js`, `src/server.js`, `src/mcp.js` — thin shells over the core.
- `public/index.html` — the local studio, no build step.
- `examples/` — messy and tidy project file maps used by demo and tests.
- `test/` — node:test suites; add a test with every behaviour change.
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
