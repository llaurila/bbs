# BBS

A keyboard-first, browser-based bulletin board for a small community. Register a nickname, read and reply to plain-text messages, track unread posts and exchange files in flat areas. Use the displayed shortcuts or tap menu items. **All messages are public to members**, even when addressed to one nickname.

![Nightwire welcome screen with pixel skyline and keyboard shortcuts for login, registration and help](docs/welcome.png)

One stateless Node 24 or 26 process serves the React/Vite build and Fastify API. A standalone SysOp CLI shares the TypeScript services, not the HTTP layer. Private S3 objects hold all durable state, including sessions. Conditional writes coordinate web and CLI operations; no database, volume or background worker is required. See [architecture](docs/ARCHITECTURE.md), [API contracts](docs/CONTRACTS.md) and [storage and recovery](docs/STORAGE.md).

## Local development without AWS

Use Node 24 or 26 and the exact pnpm version in `package.json` (e.g. `corepack enable` with Corepack installed, or `npm install --global pnpm@10.34.10` in a supported Node environment). From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm build
```

### Windows PowerShell

Install Node 24 or 26. Choose one way to get the pinned pnpm version (`10.34.10`):

- If Corepack is installed, enable it and activate pnpm. Some Node versions or distributions do not bundle Corepack; install Corepack separately if needed.

  ```powershell
  corepack enable
  corepack prepare pnpm@10.34.10 --activate
  ```

- Alternatively, install pnpm globally with npm:

  ```powershell
  npm install --global pnpm@10.34.10
  ```

Then, from the repository root, run:

```powershell
pnpm install --frozen-lockfile
pnpm build
pnpm preflight
```

If PowerShell blocks the `pnpm.ps1` shim because of the current execution policy, use `pnpm.cmd` for these commands (for example, `pnpm.cmd install --frozen-lockfile`) rather than changing security policies.

`pnpm preflight` runs lint, strict typecheck, production build and the ordinary test suite; it does not need AWS, Docker or a writable persistent volume. The build includes `dist/templates/nightwire`, `dist/templates/midnightsun` and `dist/public`. Optional browser UI tests require Playwright Chromium; install it with `pnpm exec playwright install chromium`, then set `$env:BBS_UI = '1'` before running `pnpm preflight`. Clear that opt-in afterward with `Remove-Item Env:BBS_UI`. CI runs the UI-enabled preflight and container checks on Linux; its Windows job checks the normal preflight.

For a disposable S3 endpoint, start Moto in a separate terminal using Python with venv support. Keep it on loopback and use only test data. Stopping Moto loses this board. The commands below show the Unix shell form; Windows Python environments and virtual-environment activation paths differ.

```sh
python3 -m venv /tmp/bbs-moto
/tmp/bbs-moto/bin/pip install 'moto[server]==5.2.7'
/tmp/bbs-moto/bin/moto_server -H 127.0.0.1 -p 18903
```

In a fresh development shell without an AWS profile or production credentials:

```sh
export AWS_ACCESS_KEY_ID=testing AWS_SECRET_ACCESS_KEY=testing AWS_REGION=us-east-1
export BBS_S3_ENDPOINT=http://127.0.0.1:18903 BBS_S3_BUCKET=bbs-local
/tmp/bbs-moto/bin/python -c 'import boto3,os; boto3.client("s3", endpoint_url=os.environ["BBS_S3_ENDPOINT"]).create_bucket(Bucket=os.environ["BBS_S3_BUCKET"])'
pnpm bbs init --template ./templates/midnightsun
pnpm bbs config show
pnpm start
```

Open <http://127.0.0.1:3000/> and register. Rebuild and restart after editing sources. Use the same environment for CLI commands. Close this shell before working with AWS.

## Checks

```sh
pnpm preflight                            # lint, strict typecheck, build, Vitest
pnpm exec playwright install --with-deps chromium
BBS_UI=1 pnpm preflight                   # also exercise desktop and mobile in CI
```

Ordinary tests use memory or loopback, not AWS. With Moto and the bucket above, run `BBS_TEST_LOCAL_ENDPOINT=http://127.0.0.1:18903 pnpm test tests/local-s3.test.ts`. Moto is not proof of AWS concurrency semantics. The [adapter guide](docs/ADAPTER.md) describes the separately authorized, opt-in real AWS test and its costs. Never enable it against live data.

## Guided AWS setup

Ask OpenCode to “use bbs-install to set up my BBS” or use `bbs-aws-setup` for storage alone. The [AWS walkthrough](docs/AWS.md) covers browser sign-in, `pnpm setup:aws`, runtime access and `pnpm verify:aws`. Setup creates a private versioned bucket and a scoped IAM policy after approval. AWS charges apply.

## Production bootstrap

1. Create an empty, dedicated **private general-purpose S3 bucket**. Enable Block Public Access, encryption and versioning. Replace both example bucket names in [the IAM policy](docs/iam-policy.json) and attach to a workload role, not a browser user. See [security and proxy requirements](docs/SECURITY.md) before giving the process access or opening traffic.
2. Set the same bootstrap values for both entry points. Use the standard AWS SDK credential chain, preferably temporary role credentials. Do not bake credentials into the image.

| Variable | Meaning |
| --- | --- |
| `AWS_REGION` | Required bucket region |
| `BBS_S3_BUCKET` | Required bucket name, not a URL |
| `BBS_S3_PREFIX` | Optional relative root, e.g. `bbs/`; default entire bucket |
| `BBS_S3_ENDPOINT` | Trusted path-style emulator override only; leave unset on AWS |
| `PORT` | HTTP listener, default `3000` |
| `NODE_ENV` | `production` in the image: listen on all interfaces behind one trusted HTTPS proxy. Otherwise loopback HTTP for development only. |

3. After building, initialize once with no other writers, review the defaults, then start the origin. With Node directly:

```sh
export NODE_ENV=production AWS_REGION=us-east-1 BBS_S3_BUCKET=example-bbs-private
node dist/cli/main.js init --template ./dist/templates/midnightsun
node dist/cli/main.js config show
node dist/server/main.js
```

`init` creates settings and sample areas, not the bucket or an admin account. Repeating it does not overwrite an installation. **Registration starts open.** To close it before launch, run `node dist/cli/main.js config set registration false`. Settings live in S3 and take effect on the next service read. Visible tabs refresh display settings every minute; re-enter areas to refresh their lists. See the [SysOp manual](docs/SYSOP.md) for user management, moderation, area archival and maintenance. Run `node dist/cli/main.js --help` independently of the server; use an interactive terminal for password prompts.

`init` requires `--template <directory>` with no default. Choose `./templates/midnightsun`, `./templates/nightwire` or your own directory containing `system.json`, `theme.json` and `banner.svg`. The build and container include both examples under `dist/templates/`. Existing installations are not changed by upgrades: from the repository root, an operator may explicitly import missing defaults with `pnpm bbs theme import ./templates/midnightsun/theme.json` and `pnpm bbs banner import ./templates/midnightsun/banner.svg`. The configured board name is separate from the artwork, so changing it does not edit the lettering in the image. See [installation branding](docs/BRANDING.md) for customisation and SVG compatibility.

**Design your own template:** After installing dependencies, open OpenCode in
the repository root, select **bbs-theme** and try:

> Create Harbour Lights BBS. SysOp: Mira. Time zone: Europe/Helsinki.
> Use amber on deep blue and draw a pixel lighthouse in the banner.

The [authoring skill](.opencode/skills/bbs-theme/SKILL.md) creates a local
directory under `templates/` and checks it in memory without AWS credentials.
Open its `banner.svg` to preview. To recheck by hand, run `pnpm build` then
`node .opencode/skills/bbs-theme/scripts/check.mjs templates/harbour-lights`
using your actual folder name. Use that folder with `init --template` for a new
board. For an existing board use [SysOp commands](docs/SYSOP.md) instead. MOTDs
are separate from configuration: publish one candidate per line at `data/motd.txt`
with `bbs data` commands. No file or no non-empty lines means no MOTD.

### Docker alternative

Use the same image for one-off administration and the long-running server. Example with a host-based TLS proxy, a dedicated bucket, role credentials available inside the containers and the required variables exported above:

```sh
docker build -t bbs:local .
docker run --rm --read-only -e AWS_REGION -e BBS_S3_BUCKET bbs:local node dist/cli/main.js init --template ./dist/templates/midnightsun
docker run --rm --read-only -e AWS_REGION -e BBS_S3_BUCKET bbs:local node dist/cli/main.js config show
docker run -d --name bbs --read-only --stop-timeout 330 \
  -p 127.0.0.1:3000:3000 -e AWS_REGION -e BBS_S3_BUCKET bbs:local
```

Pass `-e BBS_S3_PREFIX` to **every** invocation if configured. Docker does not automatically forward host AWS profiles or attach a role. Supply the platform's role integration at runtime. Add `-it` for interactive CLI work. The non-root image has no persistent writable state. Do not expose port 3000 publicly. The server checks S3 settings before listening; the image health check tests only HTTP and built assets. Monitor `GET /api/home` through HTTPS separately for S3 availability. Drain traffic before stopping; SIGTERM/SIGINT initiate Fastify close. Allow time for active transfers to finish.

## Recovery and limits

Keep independent private backups of a consistent, quiescent prefix including version IDs. With all writers stopped, restore to an isolated prefix **without sessions**, reconcile account revocations and preserve message high-water marks. Verify content, run `node dist/cli/main.js maintenance check` and review dry-runs before applying repairs. Follow the [full recovery procedure](docs/STORAGE.md) before resuming traffic. Versioning alone is not a backup.

Each post rewrites a board's header index; file lists read individual metadata records. Budget for S3 latency and requests. Rate limits are per process. Schedule maintenance yourself. Downloads are attachments, **not malware-scanned**. There is no private messaging or browser administration. See [accounts](docs/ACCOUNTS.md), [messages](docs/MESSAGES.md) and [files](docs/FILES.md) for detailed limits and failure handling.
