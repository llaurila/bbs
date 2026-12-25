---
name: bbs-theme
description: Create or revise a local BBS installation template, including board name, SysOp display name, time zone, terminal palette and a generated SVG welcome banner.
---

## Get the brief

Use supplied details first. For a new board ask together for missing board name,
SysOp display name and IANA time zone (e.g. Europe/Helsinki). Invite a motif,
colours or slogan; invent a coherent retro direction if unspecified. For a revision
read the target first and retain unspecified settings. No credentials are needed.

## Create the files

- From the repo root, choose a short lowercase ASCII hyphenated slug under
  `templates/`. Use a fresh directory, not a symlink. If occupied, choose a new
  slug unless explicitly revising that template. Leave the bundled examples intact.
- For new work copy only system.json and theme.json from templates/nightwire
  or templates/midnightsun. Edit as JSON, not by shell substitution. Set
  `name` and `sysop` (nonempty, up to 120 characters each) and `timezone`.
  Rewrite description and welcome to match the board. Preserve policy,
  limits and ID-free areas unless asked otherwise. Do not set a MOTD in
  `system.json`: MOTD content belongs only at private `data/motd.txt` and
  templates must not seed it. SysOp here is not an account.
- Design theme.json as a complete version 1 palette. Keep exactly the example
  keys with #RRGGBB values. Check legibility of text, muted, hotkey and error
  against background and surface, barText against bar, and text on input and
  highlight. Aim for at least 4.5:1 for normal text. Keep focus distinct.
- Write original banner.svg artwork, not a renamed example. Compose a recognisable
  motif with the palette, a clear focal point and margins. Use a self-contained
  SVG with xmlns="http://www.w3.org/2000/svg" and viewBox="0 0 320 128".
  Prefer pixel paths and rectangles. For lettering use paths or escaped text
  with font-family="monospace"; wrap long names or use a symbol instead of
  clipping. The header already displays the name. On rename check old lettering.
  Follow docs/SYSOP.md: no styles, scripts, external resources or animation.
  System, theme and SVG limits are 64, 8 and 512 KiB respectively.

## Verify and hand off

With Node 24 or 26 and pinned pnpm dependencies installed, run `pnpm build`, then
`node .opencode/skills/bbs-theme/scripts/check.mjs templates/<slug>`.
This runs the real CLI init in memory. Fix validation failures locally and retry.
Inspect the validated SVG at normal and narrow widths if a viewer is available;
otherwise say visual review is pending. Report the three paths and actual checks.

Give the operator `pnpm bbs init --template ./templates/<slug>` for an empty
prefix only. Custom templates are not bundled automatically. For existing boards,
show only relevant commands from docs/SYSOP.md: config set name/sysop/timezone
individually, theme import and banner import. Quote values safely. Re-running
init does not update a board. Do not execute live commands.
