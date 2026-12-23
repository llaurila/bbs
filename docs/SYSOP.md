# SysOp administration

Build with `pnpm build`, then run `pnpm bbs --help` or `node dist/cli/main.js --help`. Commands use shared services directly; no web process is needed. List, show, get and maintenance results are JSON. Keep administrative output private. For automation invoke `node dist/cli/main.js` directly to avoid package manager output. Exit codes: 0 success, 1 usage/validation/storage failure or declined confirmation, 2 outstanding maintenance findings, 130 interrupted prompt.

## Bootstrap and configuration

Set `AWS_REGION`, `BBS_S3_BUCKET` and preferably a dedicated `BBS_S3_PREFIX` using the same values as the server. Use standard AWS credentials or a role. See [adapter requirements](ADAPTER.md) for IAM, private bucket and endpoint details. Use an existing empty, dedicated prefix without other writers for first setup. Init does not create a bucket.

```sh
pnpm bbs init
pnpm bbs config show
pnpm bbs config get registration
pnpm bbs config set registration false
pnpm bbs config set timezone Europe/Helsinki
pnpm bbs config set allowedExtensions zip,txt
pnpm bbs config set blockedExtensions ''
pnpm bbs welcome edit 'Welcome to our board!'
pnpm bbs motd edit
```

Init creates `config/system.json` only if absent, with Nightwire BBS, open registration and UTC. The five message areas are General Discussion, Computers & Technology, Programming, Games and Off Topic. The five file areas are Utilities, Games, Programming, Documents and Miscellaneous. Review settings before opening network access. Repeating init verifies existing settings without writing. A nonempty prefix missing its settings or an invalid schema stops initialization. Do not delete the settings to reset the system: the area IDs connect content to its area. Enable versioning, back up the entire prefix and restore consistent versions with writers stopped; verify with `config show` before restart.

`config set` takes one value. `name` and `sysop` are nonempty labels up to 120 characters; `description` permits 1000, `welcome` and `motd` 10000. Omit the argument to `welcome edit` or `motd edit` for an interactive editor. Use a supported timezone, `true` or `false` for `maintenance` and `registration`, positive integers for `sessionHours` (≤8760), `maxUploadBytes` (≤1073741824) and `maxMessageLength` (≤100000). Extensions are comma-separated and saved lowercase without leading dots; use an empty string to clear. `version` and area arrays cannot be set directly.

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
