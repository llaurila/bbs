# Implementation status

Node 24.24 / pnpm 10.34.10. Node 26 support enabled; local validation uses isolated storage, not AWS.

## Gates
- A: reviewed, preflight passed (20 passed / 2 opt-in skipped). Moto binary and CAS test passed separately; CLI init preserved a changed timezone across processes.
- B: reviewed, fixed cookie rotation and bulk expiry policy, preflight passed (33 passed / 2 opt-in skipped).
- C: API, CLI and UI reviewed; fixed inconsistent-claim recovery, Unicode line handling, cross-tab actor checks, keyboard focus and concurrent reader navigation. Chromium desktop and mobile passed, including tab synchronization.
- D: independent delivery review complete. Local S3 smoke confirmed read state, session and binary after process replacement, CLI deletes and maintenance. Combined preflight (BBS_UI=1, Moto) 69 passed / 1 live AWS skipped. Podman built Dockerfile; non-root read-only web/auth checks and separate CLI containers using Moto passed.
- E (installation branding): `pnpm preflight` passed (100 passed / 6 skipped); Chromium UI flows passed desktop/mobile for branding and existing keyboard sessions. Visual baseline and final captures are in `/tmp/opencode/branding-baseline/` and `/tmp/opencode/branding-final/`; renders closely match. Independent review findings for exact-byte import reconciliation and namespace-aware SVG validation were fixed and retested. Built CLI from an unrelated CWD and read-only packaged container init plus S3-backed home/banner delivery passed against loopback Moto. Host Node 26 emitted the expected engine warning; the packaged image built on Node 24. No live AWS used.

## Configuration-defaults maintenance
- Contract: the CLI loads the system template; `ConfigService.init` requires an explicit validated configuration and S3 remains authoritative after initialization.
- Ownership: coordinator — contracts, docs and integration; sysop — core initialization and branding bounds; terminal UI — exhaustive palette mapping; QA — test callers and fixtures; independent review — branding duplication and release gate. Review identified shared limits and palette-field drift; boundary checks and CSS mapping remain separate.
- Independent production and test reviews found no confirmed blockers. Node 24.24 / pnpm 10.34.10 preflight passed (105 tests passed, 6 opt-in skipped); separate desktop/mobile branding and keyboard browser tests passed (4). No AWS tests or deployment.

## Branding traffic optimization
- Ownership: coordinator — storage contract, docs and integration; storage — conditional adapters; architecture — per-service cache; QA — HTTP coverage; independent reviewers — storage and cache.
- Contract: 30-second per-asset freshness, ETag conditional reads and coalescing; any storage-read failure may use last valid branding for at most five minutes after the last successful check. No security-sensitive cache. Healthy visible-tab propagation is approximately 90 seconds plus latency.
- Measured with Node 24 and MemoryStore: 60 home-plus-banner service call pairs within one freshness interval required 180 branding reads and body transfers before, versus 2 of each after. Node 24 adapter tests include a real SDK against loopback 304.
- Independent reviews completed; a finding about serving stale data on processing errors was fixed and re-reviewed. Node 24.24 / pnpm 10.34.10 preflight passed (130 tests passed, 6 opt-in skipped). Browser, local emulator and live AWS opt-ins were not run for this change; no AWS writes or deployment.

## Decisions and blockers
- Source: SPECIFICATION.md. Conditional single-record publication, fresh config reads, same-origin API. Docker socket unavailable; rootless Podman used. Chromium only.
- Handoff: review private-bucket policy, versioning and HTTPS ingress. Real AWS concurrency/IAM, remote CI and deployment not exercised. No AWS writes or commits authorized.

## Ownership
Coordinator: contracts, tooling, HTTP integration, gates. Isolated worktrees: storage → sysop bootstrap → auth → messages and files → sysop commands → terminal UI → QA → delivery. Independent review at each gate.

## Complexity refactor
- Baseline: four frontend functions exceed the new ESLint limit; the user-owned ESLint configuration is unchanged.
- Before refactoring: characterization tests passed (7 unit tests and 2 desktop/mobile browser tests); implementation files were unchanged.
- Refactors complete in banner, message-page, system-page and dispatch code; interfaces and configuration unchanged.
- Node 24.24: preflight passed (73 tests passed, 4 opt-in skipped); separate desktop/mobile browser tests passed (2). Independent diff review found no issues.
- Follow-up: system screens split into `web/system-pages/` modules. Component AST comparison with HEAD, cookie-policy browser tests (6), and Windows `pnpm preflight` passed (227 tests passed, 12 skipped). Independent review found no confirmed issues.

## AWS onboarding
- Separate create-only CloudFormation setup and runtime adapter check. Guided installation reuses the existing theme validator and CLI.
- Node 24.24 preflight passed (141 tests, 6 opt-in skips). Template lint, simulated CLI creation/resume and local Moto verification passed. Live AWS provisioning and IAM remain untested.

## SysOp data management
- Storage: streaming conditional `data/` access and runtime reader. SysOp: per-instance workspace, byte snapshots, commands and editor. QA: CLI integration. Coordinator: contracts, identity, integration and release checks. No migration, startup reads or IAM changes.
- Independent review and recheck complete: fixed disappearing bulk items, concurrent local saves, incomplete S3 metadata and Unicode collisions. Node 24.24.0 / pnpm 10.34.10 `pnpm preflight` with Chromium and Moto 5.2.7 passed (206 passed, 1 live AWS skipped). Built CLI pseudo-TTY edit and separate-process conflict, revert, refresh and delete passed on Linux.
- Pending: Windows/macOS CI and explicitly authorised isolated AWS verification. See [data management](DATA.md) for filesystem requirements and recovery.

## MOTD data-file change
- Contract: select one non-empty line from S3 `data/motd.txt` for each home response; missing or blank content displays nothing. Legacy system settings are ignored, not migrated.
- Ownership: sysop — implementation and focused tests; delivery — docs; coordinator — contracts, UI checks and integration. Independent review identified scan amplification and stalled reads; process-local coalescing, rate limits and timeouts were added and re-reviewed.
- Node 26.15.1 / pnpm 10.34.10 `pnpm preflight` passed (219 tests, 6 opt-in skips). No live AWS used. Outstanding: ingress throttling across instances and transport cancellation for storage opens that never settle; see [data management](DATA.md).

## Data-list output
- Contract: default byte-size/UTC/path table; `--json` preserves the previous array. Paths are terminal-safe and quoted; no storage or domain changes.
- Ownership: sysop — CLI; QA — focused tests; coordinator — documentation and integration; independent review — Unicode display safety finding fixed and re-reviewed.
- Node 26.15.1 / pnpm 10.34.10 `pnpm preflight` passed after the fix (204 tests passed, 6 opt-in skipped). No live AWS used.

## Windows build portability
- Contract: unchanged build outputs, no domain or storage changes; Node-based template copying and cross-shell lint globs replace Unix-only commands.
- Ownership: coordinator — tooling and integration; delivery — Windows CI and docs; QA — portability tests; independent review — release gate.
- Windows Node 24.18.0 and Linux Node 26.15.1 container `pnpm preflight` each passed (223 tests, 6 opt-in skips); template bytes matched on Windows. Linux Docker image built and read-only CLI help ran. Independent review and recheck completed with no remaining build blockers; byte-preservation regression coverage added. Remote CI and opt-in UI/local-S3/AWS tests not run.
- Existing limitation outside the build fix: branding recovery commands use POSIX shell quoting, which may not work in Windows shells.

## Windows local Moto
- Ownership: delivery — README; coordinator — isolated Windows validation and integration; independent review — safety.
- Windows Node 24.18.0 / Python 3.14.6 / Moto 5.2.7: preflight passed (223 tests, 6 skipped); loopback bucket creation, CLI initialization and configuration, local S3 test (1 passed) and HTTP startup (200) passed. Bucket creation, init and local S3 test also passed in Windows PowerShell 5.1. Explicit boto3 region fixed a locally observed region mismatch.
- Review found inherited production mode could expose the development server and an inherited S3 prefix could alter the namespace; documentation adds environment guards. No AWS or deployment used. Moto does not prove AWS concurrency semantics.

## Branding UI test synchronization
- Contract unchanged; QA owned the browser test, coordinator integration, and independent review checked refresh completion and unchanged-response coverage.
- Windows Node 24.18.0 / pnpm 10.34.10: `BBS_UI=1 pnpm preflight` passed (227 tests, 2 skipped). Remote Ubuntu CI remains to be verified; no AWS or deployment used.

## Cookie notice
- Contract: anonymous welcome remains accessible; sign-in signals consent to the existing session cookie, with an accessible cookie policy. No additional consent cookie or authentication API changes.
- Ownership: terminal UI — policy and navigation; QA — HTTP and browser coverage; coordinator — integration and status. Independent review identified a cookie-removal clarification, confirmed the fix and requested a regression assertion.
- Windows Node 24.18.0 / pnpm 10.34.10: `BBS_UI=1 pnpm preflight` passed (237 tests passed, 2 opt-in skipped). Browser checks cover desktop and 320px keyboard flows. No live AWS or deployment used.
