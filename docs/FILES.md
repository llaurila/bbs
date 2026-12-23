# File areas

Uploads are **not malware-scanned**. Keep storage private. The HTTP layer must authenticate all operations, protect writes against CSRF, and stream downloads as `application/octet-stream` with `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`. Render metadata as plain text. Never preview or execute files. Only the SysOp CLI should expose deletion or repair.

## Limits

- Flat, case-insensitive per area. Keep the original spelling; compare ASCII lowercase. Names are 1–128 ASCII characters, beginning with a letter, digit, `_` or `-`. The remaining characters may also include spaces, periods and parentheses. No trailing space or period, consecutive periods, space before a period, or reserved device stems (`CON`, `PRN`, `AUX`, `NUL`, `COM0`–`COM9`, `LPT0`–`LPT9`).
- Description: 0–500 UTF-16 code units, no control, formatting, line or paragraph separator characters. Size: known integer bytes, 0 through configured maximum (hard ceiling 1 GiB). Blocked final extensions win; a nonempty allowlist also excludes extensionless files. Config entries use lowercase without the dot.
- Upload checks active area, maintenance, extension and size before reservation and again before publication. A config change after the final read cannot recall an in-flight operation. Existing downloads require an active area but are not retroactively filtered by upload policy.

## Storage and recovery

Maintenance validates claim ownership before collecting binaries. If a claim is malformed or its ID, metadata and object path disagree, maintenance reports the inconsistency and skips binary collection for that area. Use private bucket versions for manual recovery; do not delete the suspect claim to clear a finding.

Under `files/{areaId}/`, let `h` be the lowercase hexadecimal SHA-256 of the canonical filename. The opaque file ID is `h_random`, where `random` is a fresh UUIDv4 without hyphens. Never reuse an ID. No original filename appears in a storage path.

1. Create `names/{h}.json` only if absent: `{version:1,id,state:"pending"}`. Read back the ID and revision. Contenders get 409; pending records are invisible.
2. Create `content/{id}` only if absent. Stream with backpressure, check exact length and SHA-256, and require clean EOF. The adapter uses one PUT, not multipart.
3. Replace the same claim only if its pending revision still matches: `{version:1,id,state:"ready",key,info}`. This is the sole publication point. `info` contains only ID, filename, description, size, ISO UTC date, uploader nickname and lowercase hex checksum. Readers require a ready claim and match the full ID before fetching the derived binary key.
4. On transfer/publication error, attempt to remove only the original pending revision. An ambiguous success may leave a ready file; check the listing and checksum before retrying. Never replay a consumed stream. A duplicate retry cannot overwrite the file.
5. Removal conditionally deletes the ready claim first, then deletes only the corresponding immutable binary by revision. A stale delete cannot affect a replacement. If interrupted, inspect the listing before issuing another filename-based command: a new command targets the current owner of that name.

`repair()` reports candidates without writes. `repair(true)` includes archived areas and conditionally removes pending claims older than 24 hours by matching the listed and freshly read revision. This fences delayed publishers, even if their PUT finishes later. Then, for each binary older than 24 hours, read its claim directly; remove by binary revision only when absent or owned by another ID. A pending upload may therefore yield a second finding during apply that dry-run did not classify as orphaned. Findings are candidates, not proof of deletion. Repeat after conflicts, interruptions or late uploads; clean runs are no-ops. Keep clocks synchronized. Recover externally lost data from bucket versions, not by publishing orphan binaries.
