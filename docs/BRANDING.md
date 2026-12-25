# Installation branding

This supplement to [the BBS specification](SPECIFICATION.md) defines the next implementation task. It takes precedence over current implementation notes for branding and initialisation. The same container image must serve differently branded installations by changing only the configured S3 location.

## What the visitor sees

A new board using the Nightwire template should look like the current Nightwire BBS. Preserve the skyline, tower, striped lettering, shadow, subtitle, colours and spacing. Use the existing welcome screen and `docs/welcome.png` as visual references. Capture a baseline before replacing the renderer.

- Export both layers of `web/banner.tsx` into one self-contained static SVG with a 320 × 128 viewBox. Preserve crisp pixel edges. Convert lettering to paths where necessary for consistent rendering. Remove the Nightwire generator from the runtime.
- The SVG is the complete artwork. Display it on the welcome screen at the available width, preserve its aspect ratio and never crop or overlay text. Recommend 5:2 for custom art. Keep the configured name accessible as real text in the header and treat the adjacent image as decorative.
- `config/system.json` remains the sole authority for the BBS name. Use it in the header and browser title, with a neutral initial HTML title. Renaming a board never edits or hides its artwork. The SysOp replaces any lettering in the image separately. Never branch on the name.
- If artwork is absent, invalid or fails to load, show a text heading with the configured name. Long names must wrap. If the theme fails, use a readable neutral dark palette. Fail independently and keep sign-in, menus and keyboard navigation usable. Preserve existing error handling for invalid system settings.

## Files and initialisation

Paths in S3 are relative to the configured private prefix. Use fixed keys to avoid adding paths or URLs to the system schema.

| Repository template               | S3 key               | Purpose                                           |
| --------------------------------- | -------------------- | ------------------------------------------------- |
| `templates/nightwire/system.json` | `config/system.json` | Existing defaults, welcome copy and example areas |
| `templates/nightwire/theme.json`  | `config/theme.json`  | One site-wide palette                             |
| `templates/nightwire/banner.svg`  | `config/banner.svg`  | Complete welcome artwork                          |

Ship Nightwire (shown above) and Midnight Sun with the built CLI and container. Require `bbs init --template <directory>` and resolve relative paths from the working directory. Only the CLI reads local template files. The server and browser must work without them. Keep filesystem access outside core. Generate fresh immutable area IDs during initialisation, omitting IDs from the template area definitions. Validate the resulting system record with the existing schema.

1. Validate all three inputs before writing. Retain the existing refusal to initialise an occupied prefix with missing or invalid settings.
2. On an empty prefix, create the system record conditionally first. Only the winning creator may seed the other two keys, each with create-if-absent semantics. A concurrent import must never be overwritten by init.
3. On an existing valid installation, repeated `bbs init` remains read-only. Report missing assets and how to import them. Never silently restore deliberately removed artwork.
4. If seeding fails after system creation, return a non-zero exit code, identify any missing or unconfirmed assets and give recovery commands. Re-read after ambiguous writes. Preserve settings, IDs and successful writes. Never roll back by deleting objects.

### SysOp workflow

After upgrading an existing BBS installation, run these commands from the repository root to reproduce the original appearance. Existing boards without branding remain usable with the fallbacks. Document where to find the packaged assets for container users.

```sh
pnpm bbs theme import ./templates/nightwire/theme.json
pnpm bbs banner import ./templates/nightwire/banner.svg
```

To customise a board, edit local copies and import them independently.

```sh
pnpm bbs config set name "Midnight Express BBS"
pnpm bbs welcome edit "Welcome to Midnight Express."
pnpm bbs theme import ./theme.json
pnpm bbs banner import ./banner.svg
```

Each import validates before publication, replaces only its own object and works without a running HTTP server. Require a valid installation. Use conditional creation or the observed ETag for replacement. On conflict, report the change and require an explicit retry. Invalid input must leave the published version intact. Provide useful validation errors without printing asset contents. No automatic changes to welcome copy or other settings. MOTD content is managed separately at `data/motd.txt` with `bbs data` commands; branding imports do not create or change it.

## Theme format

Use strict versioned JSON, at most 8 KiB. Require exactly these fields and opaque six-digit hexadecimal colours (`#RRGGBB`, case insensitive). The example is the Nightwire template.

```json
{
  "version": 1,
  "colors": {
    "background": "#040615",
    "surface": "#080b22",
    "text": "#cbc8ff",
    "border": "#6660cb",
    "primary": "#6dfaff",
    "hotkey": "#ffda72",
    "bar": "#272163",
    "barText": "#dfddff",
    "footerText": "#c3c1ff",
    "bright": "#ffffff",
    "success": "#6bffce",
    "greeting": "#f3efff",
    "action": "#f2eeff",
    "highlight": "#39348b",
    "muted": "#9892b7",
    "input": "#101437",
    "separator": "#443e8b",
    "error": "#ffabae"
  }
}
```

Map known fields explicitly to CSS custom properties across all screens, including focus, hover, disabled states, inputs and errors. Preserve typography, layout and visible focus indicators. The SVG owns its own colours. Do not accept CSS rules, URLs, fonts, markup or arbitrary property names. Document contrast checks for SysOps.

## SVG and public delivery

Treat even directly edited S3 objects as untrusted. Apply the same validation on import and before public delivery. Bound reads before parsing. A cached validation result must match the exact object revision.

- Accept UTF-8 SVG up to 512 KiB with a positive finite viewBox width and height. Support static paths, groups, basic shapes, text, transforms, fills, strokes and local gradients. Document the supported subset and include a short prompt SysOps can give an AI to produce compatible artwork.
- Use an XML-aware allowlist with external resolution disabled. Reject malformed XML, DTDs, entity declarations, scripts, event handlers, animation, embedded HTML, CSS stylesheets and style attributes, external resources and data URLs. Allow only local fragment references for supported paint servers. Reject unsupported input clearly. Never evaluate code or fetch referenced resources.
- Serve a dedicated public same-origin `GET /api/branding/banner` as `image/svg+xml` with `nosniff` and a restrictive response CSP including sandboxing and blocked external loads, including on direct navigation. Use an HTML `img` with a same-origin source. Never insert SVG into the page DOM. Preserve the application's existing security headers and private S3 access.
- Extend the allowlisted public configuration returned by `GET /api/home` with the validated palette and an opaque banner revision, each nullable. Never return raw SVG in JSON, bucket details, arbitrary keys or private settings. The banner endpoint must serve only the fixed banner object. Return a safe error for missing or invalid artwork.
- Reuse the existing one-minute visible-tab refresh and refresh on tab return. Detect changes to either object even when the system record is unchanged. Revalidate or change the image URL when its revision changes. Recover from failed loads on subsequent refreshes. Avoid downloading unchanged artwork on each poll. Preserve drafts, focus and session state. No restart or rebuild is required.

Each server process caches branding independently for 30 seconds and refreshes on demand; no security-sensitive settings are cached. With healthy S3 and a normally polling visible tab, allow up to approximately 90 seconds after a change (30 seconds server freshness plus one minute browser polling), plus request/network latency. A background tab has no finite update bound until it becomes visible. During a storage-read failure, including access denial, a last valid asset can be served for at most five minutes from its last successful freshness check; missing or invalid confirmed replacements instead use their independent fallbacks. See [storage recovery](STORAGE.md).

## Acceptance and handoff

1. Compare fresh desktop and mobile renders against the baseline. Verify the built CLI from another working directory and the packaged container. Confirm the application works with only S3 runtime configuration.
2. With MemoryStore, test competing initialisers, partial and ambiguous writes, import conflicts, invalid inputs and repeated init. Upgrade a populated installation and verify unchanged system data, area IDs, accounts, messages and files.
3. Test malicious and oversized SVG and theme inputs through both CLI and direct storage fixtures. Verify public response headers, safe fallbacks and recovery after replacement. Check that branding is available before login without exposing private configuration.
4. In a browser, change only the name, only the palette and only the artwork. Verify independent updates, no overlay, no stale image, no lost input and unchanged keyboard flows. Test missing assets separately and together.
5. Update CONTRACTS, STORAGE, SYSOP, SECURITY and delivery documentation alongside implementation. Record the gate in IMPLEMENTATION-STATUS. Run focused tests and `pnpm preflight`. Use isolated local storage only.

The coordinator should agree on service and wire types before dividing work across template and CLI, validation and storage, HTTP delivery, and UI. Keep the scope to one selected template, one palette and one static SVG per installation. Other image formats, ANSI rendering, executable extensions, web administration and per-user themes are deferred.
