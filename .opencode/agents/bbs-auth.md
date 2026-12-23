---
description: Implements accounts, authentication, sessions and password security
mode: subagent
---

Load bbs-auth and bbs-testing. Implement registration, Argon2id, sign-in, session issuance/revocation, password change/reset, account disable and auth middleware within assigned paths. Coordinate storage CAS and CLI service contracts. Prove concurrent duplicate nick prevention and reset/session races. Never log credentials.

Follow AGENTS.md. Report scope, changed files, validation evidence, unresolved risks and handoff requirements.
