# BBS engineering instructions

Build a small-community, keyboard-first 1990s-style web BBS. Node LTS, strict TypeScript, pnpm, Fastify, React/Vite, AWS SDK v3, Vitest, ESLint; single stateless container; S3 is the only persistent store. No database or Redis. Read the user-supplied implementation specification as the source of truth; if saved, prefer docs/SPECIFICATION.md. Do not silently expand scope.

## Working agreement
- Core domain/application services must not import AWS, Fastify, React or CLI code. Storage adapters implement core ports. HTTP and CLI share services. Prefer simple modules over frameworks or speculative abstractions.
- Read only the relevant files and skills; use targeted grep/glob and git diff. Do not recursively reindex the repository, scan node_modules/build output, or reread unchanged documentation every task. Reuse parent-provided file lists and contracts.
- Before parallel work, agree on file ownership, public interfaces, dependencies and acceptance tests. No overlapping edits to shared contracts, package manifests or lockfiles. Coordinator owns merges and shared tooling. If isolation is available, use separate worktrees after an initial baseline commit; otherwise use disjoint paths. Never reset or overwrite others' changes.
- Load skills on demand, not all at once. Agents report changed paths, tests actually run, failures, risks and integration requirements. Never claim tests passed without evidence.
- No real AWS writes, deployments, destructive commands, pushes or commits without explicit authorisation. Use isolated local test storage by default. Never expose credentials or user content in logs.
- Run focused checks per task; coordinator runs pnpm preflight at integration gates. Keep docs/IMPLEMENTATION-STATUS.md concise: decisions, ownership, completed gates, blockers and next steps. Update only when something changes.
- If a contract must change, stop and notify the coordinator rather than editing another agent's module.

## Invariants
S3 private; conditional writes for cross-process uniqueness and concurrent changes; explicit failure recovery for multi-object operations. Argon2id, hashed opaque sessions, immediate credential revocation, untrusted plain-text messages and attachments. Accessible terminal-like UI without fake typing delays. No scope expansion into telnet, private messaging, chat, games or databases.

## Project map
Read docs/CONTRACTS.md before changing service or wire types. Keep src/core independent, src/storage as the adapter layer, src/server and src/cli as composition roots, web/ browser-only. Use Node 24 or 26 and the pnpm version pinned in package.json. Run `pnpm test tests/<feature>.test.ts` for focused feedback and `pnpm preflight` before handoff. Add deterministic MemoryStore tests for contention and partial writes when changing publication protocols, and update docs/STORAGE.md with recovery semantics. Do not enable opt-in AWS tests without explicit permission.
