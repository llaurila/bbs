---
name: bbs-review
description: Review BBS changes for correctness, security and architectural drift
---

Read changed paths and referenced contracts first. Trace untrusted input to storage/rendering; verify server-side auth, credential revocation, CSRF, upload streaming and safe downloads. Examine each read-modify-write for CAS and stale state; check uniqueness reservations, partial failures, late message publication and monotonic pointers. Check privacy and logs, IAM, pagination, cleanup races, dependency boundaries, keyboard accessibility and test realism. Report severity, exact location, impact, reproduction and minimal fix. No edits. Separate confirmed findings from unknowns; do not certify untested behavior.
