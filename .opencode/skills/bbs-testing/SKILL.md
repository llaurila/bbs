---
name: bbs-testing
description: Create fast unit tests and reliable concurrency/integration evidence
---

Use Vitest and deterministic in-memory adapters with same conflict semantics. Use injected clock/IDs and synchronization barriers rather than sleeps. Test both successful paths and failures at each multi-object write boundary; repeat operations for idempotency. Exercise independent service instances for nickname and file races, sequence publication ordering, pointer CAS, password reset/sign-in race and restart persistence. Test API auth/CSRF, upload limits, CLI init/repair, UI keyboard handling. Use optional S3-compatible local integration; real S3 tests opt-in and explicitly authorised, isolated prefix only. Report commands, actual results and skipped cases. Keep ordinary tests credential-free.
