---
name: bbs-contracts
description: Design domain boundaries, typed contracts and dependency rules
---

Define domain entities and storage ports before adapters. Core is independent of AWS, HTTP, React and CLI. Use explicit conflict/not-found/validation/unauthenticated errors, schema-validated inputs, DTOs separate from password/session records. Agree on stable IDs, UTC timestamps, normalisation, pagination, read/write semantics and error codes. Keep CLI and HTTP using identical services. Document message ordering and upload publication contracts. Prefer narrowly scoped interfaces; prevent circular dependencies via architecture tests. Own shared files only by assignment.
