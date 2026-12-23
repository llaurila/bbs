---
name: bbs-delivery
description: Plan efficient phased delegation and integrate BBS changes
---

1. Establish baseline, module boundaries, package scripts, contract fixtures and task ownership. No parallel edits to common files. On an unborn Git branch use disjoint paths until user authorises a baseline commit/worktree workflow.
2. Gate A: architecture, storage primitives and config bootstrap. Gate B: auth and revocation. Gate C: messages/files/CLI in parallel only after contracts stabilise. UI can start with contract fixtures; connect after API readiness. Gate D: integration, independent review, Docker and docs.
3. Delegate with objective, exact paths, allowed dependencies, contract references, relevant skill IDs and acceptance tests. Ask for concise result, not a transcript. Reuse same specialist for follow-up.
4. Run focused tests during work; integration gate runs lint, typecheck, unit/integration tests and production build through pnpm preflight. Do not run entire suite repeatedly for trivial changes. Track actual evidence and blockers.
5. Keep operational docs and status concise. No model/provider pins, repeated full-tree scans or automatic reindex. Use a single lockfile owner. Production deploy requires user permission.
