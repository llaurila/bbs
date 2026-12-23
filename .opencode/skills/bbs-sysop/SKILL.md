---
name: bbs-sysop
description: Implement safe CLI administration and S3 bootstrap/configuration
---

CLI uses core services directly, not HTTP. Bootstrap env: bucket, prefix, region, port and optional test endpoint; use standard credentials. Store system settings and named area config in S3, validate schema/version, CAS edits, bounded cache refresh; security-sensitive state must not be stale. Init conditional and repeatable without overwriting an installation. Password prompt no echo; no plaintext argv. Destructive commands explicit confirmation, dry-run repair, meaningful exit codes. Populated area removal cannot silently erase content. Repair must detect stale state safely using ownership/version guards and grace periods. Document IAM, backup, restore and recovery.
