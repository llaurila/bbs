# S3 schema and recovery

Use one private, versioned general-purpose S3 bucket or dedicated prefix per installation. All paths below are relative to that prefix. Structured objects are UTF-8 JSON with `version: 1`. Object ETags are opaque conditions, **not** file hashes, sequence numbers or transactions. See [adapter semantics](ADAPTER.md) for configuration, conditional requests, pagination, retry limits and the AWS test procedure.

| Key | Authority | Protocol |
| --- | --- | --- |
| `config/system.json` | Settings and ordered message/file areas, including archives | [Bootstrap and configuration](SYSOP.md) |
| `users/{canonicalNickname}.json` | Account, Argon2id hash and credential generation | [Accounts](ACCOUNTS.md) |
| `sessions/{tokenDigest}.json` | Session bound to user ID and generation | [Accounts](ACCOUNTS.md) |
| `messages/{area}/manifest.json` | Highest published number, ordered live headers and reservations | [Messages](MESSAGES.md) |
| `messages/{area}/bodies/{uuid}.json` | Immutable text body | [Messages](MESSAGES.md) |
| `user-state/{user}/message-areas/{area}.json` | Highest read number | [Messages](MESSAGES.md) |
| `files/{area}/names/{filenameDigest}.json` | Filename claim and, when ready, metadata and object reference | [Files](FILES.md) |
| `files/{area}/content/{id}` | Immutable bytes | [Files](FILES.md) |

The linked protocols describe write ordering, contention, ambiguous responses, idempotency, and repair. The layout deliberately combines each unique-name index with its authoritative record. Never infer publication from object existence alone. Area and user IDs do not change with display labels. A list is not a transaction; enforce conditional writes on every mutation. Administrators must not edit S3 objects outside the services during normal operation.

## Operations

1. Turn on bucket versioning before initialization. Plan lifecycle rules for noncurrent versions and delete markers, including private account and session data. Versioning is not an independent backup. Use a separate recovery role and, where required, protected backups in another private S3 bucket. Never expire current objects automatically.
2. For a consistent backup, stop web and CLI writers, record the exact set of current keys and version IDs (including absences/deletions) and copy the snapshot under a separate private recovery prefix. Verify restoration periodically. Do not use message timestamps to choose versions.
3. After an interrupted request, first reconcile the authoritative record. Use the CLI maintenance checks and dry-runs before applying repairs. They remove known abandoned state, not arbitrary unknown objects. A missing live binary/body or bad schema requires manual recovery. An absent message manifest is indistinguishable from a new area: stop writes immediately on suspected loss.
4. Restore with **all writers stopped**. Preserve IDs and the highest numbers ever published; do not roll an area back to an older counter. If the latest high-water mark cannot be recovered, retire that area ID. Reconcile account generations, disabled flags, passwords and read pointers; exclude sessions from the restore so old cookies do not regain access. Never restore an old account snapshot over newer revocations without reviewing it. Check configuration, content references, checksums, and maintenance output in isolation before switching prefixes and resuming traffic.

This design targets a small community: each board rewrites its header index, not its message bodies; file listing reads each published metadata record separately. Budget for those requests and for per-request authorization reads. There is no automatic background job or persistent process-local queue.
