# SysOp administration

Build with `pnpm build`, then run `pnpm bbs --help` or `node dist/cli/main.js --help`. Commands use shared services directly; no web process is needed. List, show, get and maintenance results are JSON. Keep administrative output private. For automation invoke `node dist/cli/main.js` directly to avoid package manager output. Exit codes: 0 success, 1 usage/validation/storage failure or declined confirmation, 2 outstanding maintenance findings, 130 interrupted prompt.

## Private files

Use [`data` commands](DATA.md) for arbitrary private files, separately from validated configuration, theme/banner assets and user file areas. `data show` emits raw bytes, not JSON. Use `node dist/cli/main.js` directly for pipes and scripts. No server restart or migration is required.

## Message of the day

Store the MOTD candidates at the private installation-data object `data/motd.txt`. Use `bbs data edit motd.txt` for an interactive editor workflow, or `checkout`, `commit`, `show`, `status` and `delete` as described in [data management](DATA.md). If the object is absent, empty or contains no non-empty lines, the BBS shows no MOTD. Each `/home` response randomly selects one non-empty line and returns it as plain text. A line exceeding 64 KiB of UTF-8 bytes causes home requests to fail; see [data management](DATA.md) for the limit and recovery. Existing `system.json` legacy `motd` values are accepted for compatibility and ignored; they are not migrated. There is no template default or automatic seeding.

## Bootstrap and configuration

Set `AWS_REGION`, `BBS_S3_BUCKET` and preferably a dedicated `BBS_S3_PREFIX` using the same values as the server. Use standard AWS credentials or a role. See [adapter requirements](ADAPTER.md) for IAM, private bucket and endpoint details. Use an existing empty, dedicated prefix without other writers for first setup. Init does not create a bucket.

Templates can live outside the repository. For example, use `pnpm bbs init --template "$HOME/My Board"`. In Docker, mount the directory read-only and pass its path inside the container.

```sh
pnpm bbs init --template ./templates/midnightsun
pnpm bbs config show
pnpm bbs config get registration
pnpm bbs config set registration false
pnpm bbs config set timezone Europe/Helsinki
pnpm bbs config set allowedExtensions zip,txt
pnpm bbs config set blockedExtensions ''
pnpm bbs welcome edit 'Welcome to our board!'
```

`--template` is required on every init. Supply an absolute path or a directory relative to the working directory. Init validates `system.json`, `theme.json` and `banner.svg` from that directory before writing. `system.json` defines the initial settings and example areas. The CLI loads it and conditionally creates `config/system.json` first, assigning fresh immutable IDs to its areas; the core validates and persists the resulting configuration without reading local files. The running server reads configuration from S3, not from the template. Only the invocation that confirms it created the system record seeds theme and artwork, create-only; successful assets are never rolled back. If an asset seed is missing or uncertain, init exits non-zero and prints recovery commands. Repeating init on a valid installation is read-only and reports missing assets rather than restoring them. A nonempty prefix missing its settings or an invalid schema stops initialization. Do not delete the settings to reset the system: area IDs connect content to its messages and files. Enable versioning, back up the entire prefix and restore consistent versions with writers stopped; verify with `config show` before restart.

## Site branding

```sh
pnpm bbs theme import ./templates/nightwire/theme.json
pnpm bbs banner import ./templates/nightwire/banner.svg
```

These independent commands work without the HTTP server and require an initialized, valid installation. After upgrading an existing BBS prefix, run the two commands above to apply the bundled appearance. Customize by editing local copies and importing them; imports validate the complete bounded input before publication and change only that one asset. A concurrent change is reported as a conflict; inspect the current installation and rerun explicitly to retry. Invalid files do not replace the published asset. Never paste asset contents into support logs.

The build and container include `dist/templates/midnightsun/` and `dist/templates/nightwire/`. For example, run `node dist/cli/main.js init --template ./dist/templates/nightwire` from the application root. Init recovery messages print shell-quoted absolute `node <cli> <asset> import <template>` commands, so they also work outside the repository and from the runtime image. The CLI needs local filesystem access for templates and import paths; the server does not.

Theme JSON is version 1 with exactly the documented `colors` keys and `#RRGGBB` values (maximum 8 KiB). Check text, focus, disabled and error contrast in every screen after import; preserve clear visible focus. Banner artwork is UTF-8 static SVG up to 512 KiB with a positive finite viewBox. Supported artwork uses basic shapes, text, paths, groups, transforms and local gradients. Scripts, event handlers, animation, stylesheets, arbitrary font-family values, style attributes, embedded HTML, DTD/entities and external or data URL references are rejected. Only the validator's fixed font-family allowlist (including `monospace`) and supported text metrics are accepted. Prompt for compatible artwork: “Create a static SVG banner, 320×128 viewBox, using only paths, groups, basic shapes, local gradients and allowlisted static text metrics (use `font-family=\"monospace\"` if needed). No CSS, style attributes, scripts, animation, external/data URLs, embedded HTML, DTDs or entities. Keep all content inside the viewBox and use crisp pixel edges.”

`config set` takes one value. `name` and `sysop` are nonempty labels up to 120 characters; `description` permits 1000 and `welcome` 10000. Omit the argument to `welcome edit` for an interactive editor. The MOTD is not a configuration setting or `config`/`welcome` workflow: manage it only as private data at `data/motd.txt` using `bbs data` commands. Use a supported timezone, `true` or `false` for `maintenance` and `registration`, positive integers for `sessionHours` (≤8760), `maxUploadBytes` (≤1073741824) and `maxMessageLength` (≤100000). Extensions are comma-separated and saved lowercase without leading dots; use an empty string to clear. `version` and area arrays cannot be set directly.

```sh
pnpm bbs message-areas list
pnpm bbs message-areas add 'Community' --description 'Local events' --order 6
pnpm bbs message-areas edit "$AREA_ID" --name 'Social'
pnpm bbs message-areas remove "$AREA_ID"
pnpm bbs message-areas edit "$AREA_ID" --restore
```

Use the ID printed by `add` or `list`. `file-areas` supports the same commands. Lower nonnegative orders appear first. Remove always requires confirmation (explicit `--yes` for automation), archives without deleting content, and leaves the ID in the administrative list. Restore exposes that content again.

There is **no settings cache**: changes are visible on the next service read after a successful write, not retroactively to in-flight requests. Each edit validates the complete record and conditionally replaces its observed revision, reapplying the edit to fresh data on contention. If an editor's original text changed, review and retry instead. After an ambiguous transport failure check `config show` or the area list before repeating a change, especially `add` which generates a new ID on each invocation.

## Accounts

```sh
pnpm bbs users list
pnpm bbs users show Alice
pnpm bbs users disable Alice
pnpm bbs users reset-password Alice
pnpm bbs users enable Alice
```

List and show include real names, never password hashes or session secrets. Disable and reset require confirmation and revoke existing sessions; enabling does not restore them. Reset preserves enabled/disabled status. Enter the password twice at the hidden terminal prompts (at least eight characters, at most 256 UTF-8 bytes). Never supply it in argv, an environment variable or a pipe. `--yes` skips confirmation only, not password entry. See [accounts](ACCOUNTS.md) for session semantics.

## Moderation

```sh
pnpm bbs messages list "$BOARD_ID"
pnpm bbs messages delete "$BOARD_ID" 42
pnpm bbs files list "$FILE_AREA_ID"
pnpm bbs files delete "$FILE_AREA_ID" 'Example.txt'
```

Use active area IDs from the area lists. Only headers or file metadata are listed. Confirm each deletion, or pass `--yes` after checking the target. Message numbers are never reused. File deletion targets the current case-insensitive filename, not a historical upload. For a name starting with a hyphen, place `--` before the filename and any options before `--`.

## Maintenance

```sh
pnpm bbs maintenance check
pnpm bbs maintenance repair --dry-run
pnpm bbs maintenance cleanup-sessions
# After reviewing findings and confirming backups:
pnpm bbs maintenance repair --apply
pnpm bbs maintenance cleanup-sessions --apply --yes
```

`check` is read-only: it validates settings and combines both scans. `repair` covers [messages](MESSAGES.md) and [files](FILES.md), including abandoned reservations and orphan content. `cleanup-sessions` covers permanently expired or revoked sessions. Both default to dry-run even with `--yes`. Writes require `--apply` and explicit confirmation (add `--yes` without a terminal). Review backups first; these commands can delete data.

An apply run reports `attempted` findings, then repeats the same scan read-only. Inspect `findings` for remaining work; exit 2 means this array data is nonempty in at least one category, including in dry-run mode. Grace periods, concurrent writers and interrupted runs may require a later retry. These scans are not a full integrity audit. They cannot reconstruct missing message bodies or correct malformed sessions. Investigate persistent findings and restore from trusted backups rather than repeatedly forcing writes.
