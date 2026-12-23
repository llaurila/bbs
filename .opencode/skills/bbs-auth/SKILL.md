---
name: bbs-auth
description: Implement local authentication, Argon2id and session revocation
---

Use established Argon2id library, benchmark reasonable resource parameters, bound input length and concurrent hashing. Canonicalize nicknames consistently, preserve display nick, keep real name private. Atomic nickname reservation via storage. Use random opaque session tokens, store hashes, secure HttpOnly SameSite cookies, HTTPS production, CSRF controls and session rotation. Check current account status and credential version on authenticated requests; reset/change/disable invalidates sessions without enumerating every session. Handle race between sign-in and reset using version binding. Rate-limit sign-in by relevant identifiers, document instance-local limitation. Avoid account enumeration and secrets in logs; CLI password input hidden. Test expiry, fixation, CSRF, revocation, duplicate nick and restart persistence.
