# Changelog

All notable changes to AE-9 are recorded here, newest first.

## 1.0.0 — 2026-12-17
- Agent-readiness audit: nine checks, 100 points, specific findings and
  fixes ranked by points available.
- Fix drafting for missing `AGENTS.md`, `.gitignore`, `CONTRIBUTING.md`,
  PR template, changelog and skill skeletons; dry run by default, never
  overwrites, never generates a licence.
- Task planner: research → plan → execute → review → ship with gates,
  risk detection and a definition of done.
- Context budget estimator with largest-file ranking.
- Pattern-based secret scan that reports path/line/kind only.
- CLI, local web studio and MCP stdio server (4 tools), zero dependencies.
- Bundled messy (20/100) and tidy (100/100) example projects.
