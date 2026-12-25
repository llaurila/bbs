# Integration contracts

All modules use ESM `.js` imports, immutable opaque area IDs, UTC ISO dates, `src/core/types.ts` DTOs, `src/core/store.ts` storage and errors. Core service constructors take a Store. Methods are async; throw Fault with safe displayable message on domain errors. No public response may spread a persistent account/session/file record. Maintenance checks return string[] findings and accept a boolean `apply` default false. Use relative imports. Tests use new MemoryStore().

## Installation branding

Branding is installation-wide and stored only at fixed prefix-relative keys: `config/theme.json` (raw UTF-8 JSON) and `config/banner.svg` (raw UTF-8 SVG). The raw storage port is:

```ts
readBytes(key: string, maxBytes: number): Promise<
  | { kind: "value"; bytes: Uint8Array; etag: string }
  | { kind: "too-large"; etag: string }
  | undefined
>;
readBytesIfChanged(key: string, maxBytes: number, ifNoneMatch?: string): Promise<
  | { kind: "value"; bytes: Uint8Array; etag: string }
  | { kind: "too-large"; etag: string }
  | { kind: "not-modified" }
  | undefined
>;
putBytes(key: string, bytes: Uint8Array, contentType: "application/json" | "image/svg+xml", etag?: string): Promise<boolean>;
```

Adapters stop reading once the bound is exceeded and never parse branding data. `putBytes` creates when `etag` is omitted and replaces only the observed ETag otherwise. ETags are concurrency tokens, not public revisions or content hashes.

`src/core/types.ts` owns the shared theme color field tuple and derives the palette type from it; browser CSS mapping remains explicit and exhaustive. `src/core/branding-limits.ts` supplies shared byte limits, enforced independently at each relevant boundary. `BrandingService` owns format validation and fixed-key access. It exposes `readTheme(): Promise<Theme | null>`, `readBanner(): Promise<{ bytes: Uint8Array; revision: string } | null>`, and `inspect(): Promise<{ theme: "valid" | "missing" | "invalid"; banner: "valid" | "missing" | "invalid" }>`. `validateThemeBytes(bytes)` and `validateBannerBytes(bytes)` validate template/import bytes without storage access. `importTheme(bytes)` and `importBanner(bytes)` require a valid installation, validate before writing, and replace only the observed revision (or create if absent). `seed(themeBytes, bannerBytes)` validates both before any asset write and uses create-if-absent only; it returns `{ theme: "created" | "exists", banner: "created" | "exists" }` and never replaces concurrent imports. On any write error, callers reread `inspect()` to report missing or invalid assets; ambiguous successful writes are accepted only after an exact byte match. Missing/invalid assets independently produce `null`; storage failures remain errors except for the bounded stale-valid presentation behavior below. `BrandingService(store, clock?)` accepts an optional millisecond clock for deterministic tests and defaults to a monotonic clock. Presentation reads cache each validated or unavailable asset per service instance for 30 seconds; expired entries use conditional reads when an ETag is known, and concurrent reads coalesce. A successful not-modified response reuses the validation and banner revision. Storage-read errors may serve the last valid result for at most five minutes after the last successful freshness check; confirmed missing or invalid content invalidates it. CLI inspection and write decisions bypass this cache. Security-sensitive settings remain uncached. `Home.config.theme` and `Home.config.bannerRevision` extend the allowlisted public config. The banner revision is an opaque token tied to the exact validated bytes, never the S3 ETag. `GET /branding/banner` serves only the fixed banner object and may take an expected opaque `revision` query parameter to reject a stale URL. It returns no raw SVG in JSON.

CLI initialization reads and validates all three files in the required `--template <directory>` before any write, creates the system object conditionally first, and seeds theme/banner only when it confirms that it created that system record. Asset seeds are create-if-absent. Existing valid installations are read-only on repeated init and missing assets are reported with import commands. Theme/banner imports validate before writing, create if absent or replace only the observed ETag, and return a conflict instead of silently retrying an intervening edit.

- `core/config.ts` `configFromTemplate(template:unknown):Config` strictly validates ID-less area definitions, assigns fresh UUIDs and validates the resulting system record. ConfigService.init(initial:Config):Promise<boolean> validates a new system record and returns true only for the confirmed creator; read():Config, update(fn:(current:Config)=>Config):Config reapply pure changes to fresh snapshots on contention, area(kind:'message'|'file',id:string):Area (active only). Archive rather than erase. Extensions lowercase without dot. Installation defaults come from the CLI-loaded system template, not core. Max upload 1 GiB, max message 100000 characters.
- `core/auth.ts` AuthService.register(nickname,realName,password):User, login(nickname,password):{user:User,token:string}, authenticate(token):User, logout(token):void, change(user:User,current,password):void, reset(nickname,password):void, enable(nickname,enabled:boolean):void, show(nickname), list() (safe admin records), cleanup(apply):string[]. Account keyed by canonical nickname, stable random internal id. lastLogin in login/session DTO represents prior visit.
- `core/messages.ts` MessageService.boards(user:User):Board[], list(areaId):Header[] ascending, read(areaId,user,number):Message advances read pointer, post(areaId,user,draft:Draft):Message, mark(areaId,user):void, delete(areaId,number):void, repair(apply):string[]. Header lists for web include first unread number via firstUnread(areaId,user):number|null. Ordered CAS publication; no reuse. Browser-safe pure reply(message:Message):Draft in core/reply.ts.
- `core/files.ts` FileService.list(areaId):FileInfo[], info(areaId,id):FileInfo, download(areaId,id):{info:FileInfo,body:Readable}, upload(areaId,user,filename,description,size,body:Readable):FileInfo, delete(areaId,filename):void, repair(apply):string[]. Conditional filename claim, bounded stream, guarded repair.

## Private instance data

`Store` extends the streaming `DataStore` port. Its data methods take **relative** paths only; the adapter adds `data/` below the configured installation root. `readData` returns a stream and the revision and attributes of that same object, or `undefined` for absence. `writeData` creates without an ETag or replaces with one, returning the confirmed revision or `false` for conflict. `removeData` requires a revision. Never retry a failed condition with a fresher token. `core/data.ts` exposes only `new DataReader(store).read(path)`, `.exists(path)` and `.list(prefix?)` for runtime consumers. Consume or destroy the stream; listing is an async iterable of untrusted names, sizes and modification dates. No startup reads, implicit rendering, HTTP endpoints or caching.

`core/data-path.ts` validates portable paths without changing their spelling. `cli/data-contract.ts` defines the exclusive workspace callback and immutable snapshots. Only the CLI knows about the local workspace. No tokens, local filenames or bytes are added to public DTOs.

## HTTP

Same-origin `/api` prefix. GETs without body, POSTs require `X-BBS: 1`, JSON objects unless noted. Errors `{error:string}`. Void success `{ok:true}`. No CORS. Browser uses cookies automatically. Authenticated browser fetches include `X-BBS-Actor` with the current displayed account ID as a precondition, never a credential. A mismatch returns 409 rather than attributing a stale tab's action to the newly authenticated user. The cookie alone supplies the actor. Session changes notify other tabs to reload. Visible tabs refresh system display settings every minute and on return to the tab. Area listings refresh on entry; server policies take effect at the next read.

- GET `/home` → Home, with validated nullable `config.theme` and `config.bannerRevision`. GET `/branding/banner?revision=<opaque>` → validated fixed-key SVG as `image/svg+xml` (revision optional for direct navigation). POST `/register` {nickname,realName,password} → void then login separately. POST `/login` {nickname,password} → User. POST `/logout` {} or `/password` {current,password} → void, return to sign in.
- GET `/boards` → Board[]. GET `/boards/:area` → {headers:Header[],firstUnread:number|null}. POST `/boards/:area/read` {number} → Message. POST `/boards/:area/mark` {} → void. POST `/boards/:area` Draft → Message.
- GET `/files` → Area[]. GET `/files/:area` → FileInfo[]. GET `/files/:area/:id` → binary attachment. POST `/files/:area?filename=...&description=...` with URLSearchParams, raw File body, application/octet-stream, browser supplies Content-Length → FileInfo.
