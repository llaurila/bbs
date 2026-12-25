# BBS security and deployment contract

## Trust boundary

Use a dedicated HTTPS origin at `/`. Production trusts **exactly one** forwarding hop. The process does not terminate TLS or authenticate its proxy. A client that can reach the HTTP port directly can supply trusted headers. Bind published ports to a trusted host's loopback only or use a private network with ingress restricted to the proxy. Do not place untrusted workloads on that network.

At the reverse proxy:

- Terminate TLS with a valid certificate. Reject unknown hosts and plaintext requests; redirect only safe HTTP navigation to HTTPS. Never forward cleartext client submissions.
- Preserve the validated public `Host` (including a nondefault port), `Origin` and `X-BBS` from the client. **Do not inject `X-BBS`**. Strip incoming forwarding headers and set `X-Forwarded-Proto: https` and `X-Forwarded-For` to the actual client address, not an appended list. The production server rejects a missing or different forwarded protocol.
- Keep API and UI same-origin. Do not add CORS, cache responses, rewrite cookies or remove security headers. Preserve the upload query string on the wire and stream bodies unchanged. Forward `Content-Length` and `application/octet-stream` without content encoding. Align proxy size and time limits with `maxUploadBytes` (at most 1 GiB) and the server's 300-second request timeout. Bound connections and slow requests at ingress.
- **Suppress URL queries in all logs and traces**, including error pages, proxy access/error logs, monitoring and upstream load balancers. Upload URLs contain user filenames and descriptions. Avoid raw request lines, bodies, headers, cookies, response payloads and object keys. Prefer method, route template, status, timing and request ID. Fastify logging is off. Protect CLI output, emulator logs and AWS audit data; even object paths can identify users. Do not enable SDK debug dumps.

Before going live verify that the origin is unreachable externally, HTTPS home and sign-in work, a direct internal HTTP request without proxy headers returns 403 and client-supplied forwarding headers are replaced. Check that a test upload's metadata does not appear in logs. The internal container probe supplies the protocol header locally and does not verify the public TLS path.

Preserve `X-BBS-Actor` when present. It checks the displayed identity against the authenticated account to prevent accidental posting after a different tab switches accounts. It never supplies authentication. A session change can reload other tabs and discard unsubmitted drafts.

## Accounts and browser controls

Passwords use salted Argon2id. A successful sign-in issues a fresh random opaque token in a host-only `__Host-bbs` cookie (`Secure`, `HttpOnly`, `SameSite=Strict`, path `/`); only its digest identifies the S3 session. Authentication rereads the session, account generation and expiry policy. Password changes, resets and disabling revoke prior sessions, not work already admitted. Keep clocks synchronized. See [account lifetimes and cleanup](ACCOUNTS.md).

The welcome screen links to the application's cookie policy; sign-in states that it consents to the session cookie. Anonymous visitors do not need to accept cookies to view the welcome screen. Operators must account separately for any cookies introduced by their own proxy, hosting or other integrations and ensure their notices and consent practices meet applicable requirements.

Mutations require `X-BBS: 1` and reject a supplied Origin that differs from the public origin. Cross-origin scripts cannot set this custom header without CORS approval. The server sets CSP, production HSTS and other Helmet protections. Use a domain suitable for HSTS including its subdomains. Never host user-controlled scripts on this origin. Messages are plain text; even named recipients are public to members. Real names are private administrative data. Registration discloses nickname availability.

Installation branding is untrusted even when edited directly in S3. Theme JSON and static SVG are read from fixed keys only, bounded before parsing, validated with strict allowlists, and never interpreted as page markup. The public banner route returns the exact validated SVG with `nosniff` and a restrictive CSP containing `sandbox` and blocked external loads; it serves no arbitrary key. The browser uses an `<img>` and never inserts SVG into the DOM. Keep the bucket private. See [branding format and authoring rules](BRANDING.md).

Per-IP route limits cover home, registration, sign-in, password changes, posts and uploads. Home permits 120 requests per IP per minute per process. Its optional MOTD scans the data file on each fresh read; concurrent scans in one process coalesce, but large files and traffic distributed across IPs or instances can still amplify S3 reads and CPU. Keep MOTD files small. A separate nickname window and bounded Argon2 work queue constrain password verification. These controls are in memory: restarting clears counters and replicas multiply limits. Use shared ingress throttling across instances and budget for S3 reads, egress and storage. Review registration and session policy before opening access.

Uploaded bytes are **not malware-scanned**. Extension filters and checksums do not establish safety. Authenticated downloads are streamed as opaque attachments with `nosniff` and a sandbox policy. Never execute, preview inline, serve from a public bucket or automatically unpack uploads. Treat filenames and descriptions as untrusted text. See [file handling](FILES.md).

## S3 and administration

The [example identity policy](iam-policy.json) assumes a bucket dedicated entirely to one installation with AWS-managed S3 encryption (SSE-S3). Replace `example-bbs-private` in both ARNs. It allows listing and current-object reads, writes and deletions, **not** bucket administration, ACLs, version recovery or permanent version removal. Keep Block Public Access on, ACLs disabled, TLS enforced and versioning enabled. Do not grant anonymous access or browser credentials. Use separate credentials for backups and recovery. Customer-managed KMS keys would need separate key permissions.

For a shared bucket, narrow the object ARN to e.g. `arn:aws:s3:::example-bbs-private/bbs/*` and restrict `s3:ListBucket` with `StringLike` on `s3:prefix` to `bbs/*` for `BBS_S3_PREFIX=bbs/`. Verify **missing** keys return 404, not 403, under the effective policy: conditional listing permissions may prevent S3 revealing absence. If this fails, use a dedicated bucket with the example policy rather than exposing unrelated keys or treating access denials as missing records. See [adapter assumptions](ADAPTER.md). Never point the SDK at an untrusted endpoint.

Role access to the prefix or execution inside the container is administrative authority. Restrict shell, orchestration and CLI access accordingly. Keep secrets out of source, image layers, command arguments and CI. Use temporary workload roles and separate environments; block untrusted access to credential endpoints. Restrict access to old versions, which can retain deleted content, hashes and personal data. Set retention for noncurrent versions without expiring live records. Test [backup and restore](STORAGE.md) before relying on the service.

If storage or role access is compromised, isolate the origin and stop all writers, revoke the affected access, preserve restricted audit evidence and check object integrity against trusted backups. Treat exposed password hashes as sensitive. Reconcile revocations and reset affected passwords through the [SysOp CLI](SYSOP.md); never resume with restored historical sessions. Review configuration and run maintenance checks before reopening.
