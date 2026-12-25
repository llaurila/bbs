# SysOp data files

Use `data` for private, arbitrary files under `<installation root>/data/`. S3 is authoritative. Configuration commands manage validated settings, theme and banner imports manage presentation, and file areas handle user attachments. Data files do not participate in those commands or replace their settings. The BBS does not execute arbitrary data, and it exposes only one selected line from the reserved MOTD file through the `/home` response as plain text—not the whole object or the other lines. It does not automatically synchronise arbitrary data files or other data paths. An empty prefix is valid.

Build with `pnpm build`. In the examples `bbs` means `node /absolute/path/to/dist/cli/main.js`, with the same region, bucket, optional prefix, endpoint and AWS credential provider as the installation. For scripts and binary output invoke Node directly, not a package manager that may print a header. Start from a private writable directory and keep using that directory. Use `/` between components on all platforms. Do not include the storage root or `data/` in a filename.

The reserved MOTD object is `motd.txt`. Publish one candidate per line with `bbs data edit motd.txt`; an absence, empty file or file containing only empty/whitespace-only lines gives no MOTD. Each `/home` response randomly selects one non-empty line and displays it as plain text. Lines are limited to 64 KiB of UTF-8 bytes, excluding LF but including a CR in CRLF; an overlong line or storage read failure causes `/home` to fail rather than silently ignoring content. Opening the object and waiting between stream chunks each time out after 30 seconds; the underlying storage open cannot be cancelled if it never resolves, although any late body is destroyed. Edit or delete the file to recover from an overlong line. There is no total file-size cap; larger files increase home-request latency and S3 traffic, so keep the file small. Concurrent home requests within one process share an in-flight read and selected line; later requests read again. Home requests are limited to 120 per IP per minute per process. These safeguards are not shared across instances; use ingress throttling for distributed traffic. This is a content publication mechanism, not an immediate browser-tab refresh: a tab retains already rendered content until it performs or returns to the applicable home request. The CLI does not create or seed `motd.txt`.

## Edit and publish

```sh
bbs data edit 'notes/Board News.txt' --editor 'code --wait'
```

This downloads a clean copy, creates an empty one if absent, or reuses an unpublished copy. Save and close the editor. Check the summary and confirm to publish. Declining, an editor failure or an unchanged edit does not upload. The file stays on disk. Use `status` and `diff` to inspect it, then `commit` when ready. Set `VISUAL` or `EDITOR` instead of passing `--editor` each time. For example, `export VISUAL='nano'` or `export EDITOR='"/opt/My Editor/bin/editor" --wait'`. The explicit option wins, then `VISUAL`, then `EDITOR`, then the platform fallback. Use a trusted executable, not shell syntax. Graphical editors **must wait** until editing is complete.

The platform fallback is `notepad.exe` on Windows and `vi` elsewhere. On Windows, point at the actual executable, not a `.cmd` shim, for example PowerShell `$env:VISUAL = '"C:\Program Files\Microsoft VS Code\Code.exe" --wait'`. The CLI appends the absolute filename as one argument and never invokes a shell.

## Checkout and commit

```sh
# POSIX shell; run from the same working directory throughout.
set -eu
bbs() { node /path/to/bbs/dist/cli/main.js "$@"; }
row=$(bbs data checkout notes/history.txt --json)
file=$(printf '%s' "$row" | node -pe 'JSON.parse(require("node:fs").readFileSync(0)).absolutePath')
printf '%s\n' 'Board opened in 1995.' >> "$file"
bbs data diff notes/history.txt
bbs data commit notes/history.txt
bbs data show notes/history.txt > copy.txt
```

Pass the **absolute working filename** to an editor, binary tool, script or AI agent. Give tools only the working files they need, not credentials or metadata. Review changes before publication. CLI commands take the **relative data path**, not the local filename. No extra tool integrations are required. An external program must finish writing before commit. Explicitly committing an untracked file under `work/` attempts a create only, never a replacement.

## Commands

| `bbs data …` | Effect |
| --- | --- |
| `list [prefix] [--json]` | All remote pages, optionally filtered by a literal prefix such as `artwork/`. By default, a table shows size in bytes, UTC modification time and escaped, quoted path. With `--json`, returns the existing array of `path`, `size` and `modified`. |
| `show <path>` | Remote bytes only on stdout, no local copy. Redirect untrusted data to a file rather than a terminal. |
| `checkout <path>` or `checkout --all` | JSON object or array with `path`, `absolutePath`, `state`; accepts `--json`. Clean copies may refresh. Never overwrites unpublished files or removes unrelated files. Bulk checkout first checks remote names for collisions. A listed object that disappears before download fails rather than becoming a pending create. |
| `edit <path> [--editor <command>]` | Interactive text workflow. Use checkout and commit for binary editors. |
| `status [--remote] [--json]` | JSON array. Local `clean` means equal to the saved baseline **only**; `remoteChecked` is false by default. Other local states: `modified`, `new`, `untracked`, `missing`. With one HEAD per path, `state` may be `remote-changed`, `remote-deleted` or `conflict`; `localState` remains visible. |
| `diff [path]` | Local only. Display escaped UTF-8 patches, binary or size summaries. Inputs over 256 KiB or expensive comparisons get summaries; output is bounded to 1 MiB plus a notice. No Git required. |
| `commit <path>` or `commit --all` | Publish a named file or tracked files only. Skips unchanged existing files. New files can be empty. Missing files never cause deletion. Bulk results are per file, not atomic. |
| `revert <path> [--yes]` | Confirm to restore the saved local baseline, **not** the latest S3 version. For a new tracked file, discard and untrack it. |
| `delete <path> [--yes]` | Confirm to conditionally delete exactly one remote object. Refuses unpublished local changes. Retains the local copy and baseline; `status --remote` shows the deletion. No wildcards or recursion. |

JSON is the default for status and checkout; use `list --json` for machine-readable listings. Use `--` before a name beginning with `-`. Errors go to stderr. Exit 0 indicates success; command errors, conflicts and any failed bulk item return non-zero. Inspect individual results before retrying. No command implicitly deletes a remote object.

## Workspace and recovery

Each working directory has `.bbs/data-workspace/<instance hash>/`: edit only `work/`. `index.json` stores file revisions, attributes and SHA-256 baselines referencing `snapshots/`. The instance hash distinguishes bucket, effective prefix, region, endpoint and addressing mode, not credentials. The workspace is ignored in this repository; also exclude it if you work in another repository. Keep it private, on a trusted local filesystem with space for copies and staging. In a container mount a persistent writable working directory for the **CLI only**. Removing a workspace never changes S3 but loses unpublished edits. Back them up first.

Operations take an exclusive local `lock/`, released while the editor is open. A per-file `.edit-<hash>/` marker prevents replacement, discard or a second interactive edit while allowing inspection. Do not modify metadata or run tools that swap directories during CLI operations. Finish and close external writers before checkout, revert or commit: portable filesystem APIs cannot exclude a late write through a previously opened descriptor. Use a local filesystem supporting hard links within the workspace (for example NTFS, APFS or ext4); no-overwrite installation depends on them.

After an interruption, verify that no CLI operation or editor is active. Back up the **entire instance directory** before clearing a stale empty `lock/` or abandoned `.edit-<hash>/` marker and its token directory. A replacement first moves the existing file aside and verifies its bytes. If a race prevents safe restoration, look for `.recovery-<uuid>/original` beside `index.json`; `path.txt` identifies the intended workspace destination. Save both this file and any newer working copy elsewhere and compare before restoring anything. Metadata is atomically replaced; interruptions can leave temporary files or unreferenced snapshots. Prefer a fresh workspace to manually repairing the index.

**On conflict, unexpected deletion or an uncertain upload:**

1. Stop automatic retries. Save the local file outside the workspace and keep the original workspace intact. Run `bbs data status --remote` and `bbs data diff <path>`; use `show` to inspect the current remote bytes. A transport failure can occur after S3 accepted a change.
2. From a **different empty working directory**, use the same absolute CLI and storage settings to check out the same relative path. This obtains a fresh baseline or a new empty working copy if the remote object is gone. Check whether the intended change is already present.
3. Reconcile the saved edits into the fresh working copy with external tools. Only recreate a deleted file deliberately. Review and commit from the fresh directory. If another writer wins, repeat with the saved files. There is no force or automatic merge. Retire old workspaces only after verifying all their edits.

## Storage and portability

Use a private general-purpose bucket with default encryption; versioning is recommended for recovery, not required. [Existing IAM grants](AWS.md) suffice: ListBucket for the prefix and GetObject, PutObject, DeleteObject on its objects. The adapter streams a single PUT up to the existing 1 GiB limit. Replacement carries forward content type, user metadata and applicable cache, disposition, encoding, language and expiry headers, not generated checksums. ETags are opaque: create uses `If-None-Match: *`, replace/delete use `If-Match`. Version IDs are recorded when available, but conditions compare ETags; S3 may reuse one for identical bytes, including metadata-only changes. No remote locks or unconditional fallback.

Use portable names: no absolute, drive, backslash, traversal, empty, device-name or trailing space/dot components, links, or case/Unicode-normalisation collisions. Maximum 255 UTF-8 bytes per component and 1,024 bytes for the full S3 key; OS path limits also apply. External nonportable names may appear in listings but cannot be checked out. Correct them outside this CLI; it never silently changes spelling.

If S3 reports omitted user metadata (`MissingMeta`), checkout refuses to create an editable baseline rather than risk losing those fields during replacement. `show` remains a read-only byte stream.

The installed AWS SDK v3 (`@aws-sdk/client-s3` 3.1197.0) and loopback Moto 5.2.7 support the sequential conditional and binary checks in the [adapter test procedure](ADAPTER.md). This does not demonstrate real AWS concurrency or verify your IAM, encryption or version recovery. Use the opt-in probe only with explicit approval in an isolated disposable test bucket.
