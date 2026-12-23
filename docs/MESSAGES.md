# Public messages

All keys are relative to the private store prefix. Records use `version: 1`.

- `messages/{areaId}/manifest.json`: `high` (greatest number ever published), `pending` (`id` UUID and `since` epoch milliseconds), `entries` (in ascending order, each with a body `id` and public `header`: number, UTC ISO date, from, to, subject and optional replyTo).
- `messages/{areaId}/bodies/{id}.json`: immutable `body`, independent of the index. No body in the header list.
- `user-state/{userId}/message-areas/{areaId}.json`: `last`, the user's highest read number. Absent means zero.

## Publication and recovery

1. Validate an active area, draft and recipient (`All` or existing nickname; still public). CAS a fresh pending UUID into the area manifest, creating it conditionally if absent. No number is reserved.
2. Create the body conditionally. It is not yet visible.
3. In one manifest CAS, verify the reservation and any same-area reply target still exist, remove the reservation, increment `high` and append a header. This is the only point of publication. A delayed writer gets a **later** number, never a hole below another reader's pointer. The authenticated user and server supply From and date.

CAS conflicts re-read and recompute with bounded backoff (64 attempts). Do not unconditionally roll back on I/O errors: the write may have succeeded. An interrupted post is either visible or abandoned; repair never publishes it. A single reservation cannot publish twice. There is no client idempotency key: after an ambiguous response check the list before resubmitting; resubmission is a new post with a new number.

SysOp deletion removes the entry by CAS before conditional body removal. `high` remains even when empty. Existing replies retain the historical number. Repeating deletion returns not found, not a second deletion. A read concurrent with deletion can finish from its earlier snapshot or return not found.

`repair()` reports only. `repair(true)` includes archived areas, CAS-expires reservations aged at least one hour, then lists body keys and **after listing** reads the current manifest. Only unreferenced UUID bodies are deleted, conditional on listed ETags. A reservation always precedes body creation. Removing the reservation fences a resumed writer; if its body arrives after the sweep, run repair again. Retry after contention, interruption or concurrent activity. A missing committed body is reported, not silently removed or reconstructed. Restore from bucket versions. Never expire, erase or rewind manifests independently: absence means a new area; accidental loss of the high-water mark requires stopping writes and restoring the latest consistent versions.

## Reading and limits

Navigate by actual sorted headers, not arithmetic. Read fetches the selected body before CAS-max advancing `last`; jumping skips earlier messages by design. Mark-all targets the latest visible header at the start of the operation, never a future post. Empty lists have zero unread, null first unread and no mark operation. Deletion never rewinds a pointer; counts include only existing headers above it. Lists and counts are snapshots and may need refreshing after concurrent changes. Archived areas are excluded; an in-flight operation already admitted can finish.

Subjects are trimmed, nonempty, single-line (no control characters), up to 120 UTF-16 code units. Bodies must contain non-whitespace, are preserved verbatim, and are bounded by `maxMessageLength` (at most 100,000 UTF-16 units). Quoted drafts use LF; edit overlong replies before submitting. Numbers are positive JS safe integers. This is a small-community design: header reads and manifest rewrites scale linearly with live headers and pending posts per area; contention is per area, not per board system. Repair also lists body keys. Plan maintenance and an index migration before areas outgrow single-object reads. Keep clocks synchronized and enable bucket versioning.
