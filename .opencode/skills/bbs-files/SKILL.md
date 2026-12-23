---
name: bbs-files
description: Implement flat file areas with safe streaming and recoverable publication
---

Treat filenames and content as untrusted. Flat namespace; normalize consistently and reject duplicate names per area atomically. Reject separators/control characters and unsafe names; use generated object keys. Enforce size during streaming, not just Content-Length; abort incomplete multipart uploads. Store checksum separately; reserve name, upload, publish metadata with recoverable transitions. Never expose pending uploads or delete a concurrent uploader's data. Authorize download before returning short-lived signed URL or stream; force attachment with safe Content-Disposition, no inline active content. Document lack of malware scanning. Test duplicate races, interrupted upload, oversized data, traversal and unauthorized download.
