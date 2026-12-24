# Nightwire

Node 24 runs two entry points: a Fastify origin serving a Vite-built React client and JSON API, and a standalone Commander CLI. Both construct the same core services with a Store. Only the adapter knows about AWS. Core uses Node streams, crypto, Zod and Argon2. Browser dependencies stop at public data types and pure presentation helpers. All times on disk and wire are UTC ISO strings.

Store.get returns a value and opaque revision or undefined. Creation requires absence; replacement and deletion require a matching revision. Contention returns false; infrastructure failures throw. Only retry decisions that can be recomputed safely. Reads follow authoritative publication records. Message visibility must be ordered per area; upload publication follows complete binary storage. The API translates expected Faults into status codes and withholds internal errors. No durable local queues or caches.

## Where to make changes

- `src/core/types.ts` contains wire-safe types and the private Config shape. `store.ts` defines the only persistence port. Services own key layout, authorization-dependent rules, validation and recovery. ESLint prevents core importing higher layers. See [storage protocols](STORAGE.md).
- `src/storage/s3.ts` maps relative keys and conditional operations to SDK commands. `shared.ts` checks keys, ETags, stream lengths and aborts. The memory adapter is for tests only. Neither runtime entry point falls back to memory on failure.
- `src/server/main.ts` connects via the standard AWS chain. `app.ts` verifies settings before listening, binds account and content services, and optionally serves the built `dist/public` files from the same origin. `http.ts` handles transport policy. `access.ts` turns a cookie into a current User; `content.ts` injects that actor, never an actor taken from the request. See [wire contracts](CONTRACTS.md).
- `src/cli/main.ts` is a separate process. `program.ts` assembles Commander actions over the same store and services. During initialization the CLI loads the bundled system template and supplies it to core; the server reads the persisted S3 configuration and does not load templates. Access to this process and its IAM role is administrative authority; there is no browser admin role.
- `web/` is a Vite entry point. It receives only public DTOs, never credentials for storage. Keep reusable logic such as `src/core/reply.ts` independent of Node modules. Navigational reads that advance pointers use POST; simply opening header lists never marks messages read.

## Trade-offs

Security-sensitive settings, accounts and sessions use fresh reads for configuration visibility and credential revocation. Only presentation branding has a bounded, request-driven, process-local cache; S3 remains authoritative and each process refreshes independently. In-flight work may complete after a change. Publication uses one authoritative record per consistency boundary, not distributed locking. Board headers fit a single area index; bodies stay separate. This is a small-community assumption, not a scheme for arbitrarily large archives. See the limits and recovery procedures in the linked protocols before changing concurrency behavior.
