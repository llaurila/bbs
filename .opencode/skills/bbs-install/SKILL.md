---
name: bbs-install
description: Set up a new BBS from a clone, guide AWS storage and theme selection, initialise after approval and check a local server.
---

1. Gather missing details together. Ask about existing data, hosting, AWS
   region, and a bundled or custom theme. Preserve the user's choices. For
   existing boards use docs/SYSOP.md instead of a fresh installation.
2. Check Node 24 or 26 and the packageManager version in package.json. Run
   pnpm install --frozen-lockfile if needed and pnpm build. For a disposable
   offline trial follow the README loopback Moto instructions in an isolated
   shell using dummy credentials. Never carry emulator variables into AWS.
3. For AWS load bbs-aws-setup and follow docs/AWS.md. While versioning
   propagates offer nightwire, midnightsun or bbs-theme. Validate the selected
   folder in memory with node .opencode/skills/bbs-theme/scripts/check.mjs
   templates/<slug>. Resume the storage checks with the runtime identity.
   Never assume success from an interrupted or declined prompt.
4. Only after a successful check and explicit approval for live initialisation,
   confirm the intended empty dedicated bucket and no other writers. Explain
   open registration. Run the init command from docs/AWS.md with the selected
   folder and matching stack file. Use the README commands for Moto.
5. For a requested local preview use development mode on loopback with the
   same settings and runtime identity. Check GET /api/home without logging its
   contents. Give the local URL and how to stop the server. For public hosting
   hand off the README proxy, registration and Docker instructions. Do not
   deploy or expose ports. Summarise created resources, configuration path,
   actual checks and any remaining steps without credentials.
