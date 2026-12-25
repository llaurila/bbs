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

### Disposable local S3 with Moto (Unix shells)

These commands are for a Unix shell (for example, bash), not PowerShell. Install Python 3.10+ with `venv` support. Keep Moto on loopback and use only test data; stopping Moto loses this board.

In one terminal, create an isolated Python environment and leave Moto running:

```sh
python3 -m venv /tmp/bbs-moto
/tmp/bbs-moto/bin/pip install 'moto[server]==5.2.7'
/tmp/bbs-moto/bin/moto_server -H 127.0.0.1 -p 18903
```

In a second, fresh development shell, stop rather than overriding any existing AWS, BBS S3, test or `NODE_ENV` setting. `BBS_TEST_AWS_BUCKET` and `BBS_TEST_AWS_WRITES` enable live-AWS tests; a shell with either set is not safe for Moto or a later full-suite run. This guard checks for set variables without displaying their values; if any are present, it skips the setup without closing the interactive shell. Use a clean shell to continue:

```sh
bbs_local_env_guard() {
  for name in NODE_ENV AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_PROFILE AWS_DEFAULT_PROFILE AWS_REGION AWS_DEFAULT_REGION AWS_EC2_METADATA_DISABLED AWS_WEB_IDENTITY_TOKEN_FILE AWS_ROLE_ARN AWS_CONTAINER_CREDENTIALS_RELATIVE_URI AWS_CONTAINER_CREDENTIALS_FULL_URI BBS_S3_ENDPOINT BBS_S3_BUCKET BBS_S3_PREFIX BBS_TEST_LOCAL_ENDPOINT BBS_TEST_AWS_BUCKET BBS_TEST_AWS_WRITES; do
    if printenv "$name" >/dev/null; then
      printf 'Stop: %s is already set; use a clean shell rather than overwriting it.\n' "$name" >&2
      return 1
    fi
  done
}
if bbs_local_env_guard; then
  export NODE_ENV=development
  export AWS_ACCESS_KEY_ID=testing AWS_SECRET_ACCESS_KEY=testing AWS_REGION=us-east-1
  export AWS_EC2_METADATA_DISABLED=true
  export BBS_S3_ENDPOINT=http://127.0.0.1:18903 BBS_S3_BUCKET=bbs-local
  /tmp/bbs-moto/bin/python -c 'import boto3,os; boto3.client("s3", endpoint_url=os.environ["BBS_S3_ENDPOINT"], region_name="us-east-1").create_bucket(Bucket=os.environ["BBS_S3_BUCKET"])'
  pnpm build
  pnpm bbs init --template ./templates/midnightsun
  pnpm bbs config show
  pnpm start
fi
unset -f bbs_local_env_guard
```

`NODE_ENV=development` keeps the local server bound to loopback; do not set it to `production` for this workflow. Open <http://127.0.0.1:3000/> and register. Rebuild and restart after editing sources. Use the same environment for CLI commands. After stopping `pnpm start` with Ctrl+C, while Moto is still running, run the opt-in test and clear it afterward:

```sh
export BBS_TEST_LOCAL_ENDPOINT=http://127.0.0.1:18903
pnpm test tests/local-s3.test.ts
unset BBS_TEST_LOCAL_ENDPOINT
```

Before using AWS or closing the development shell, stop Moto with Ctrl+C in its terminal and clear the disposable settings:

```sh
unset NODE_ENV AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_REGION AWS_EC2_METADATA_DISABLED BBS_S3_ENDPOINT BBS_S3_BUCKET BBS_TEST_LOCAL_ENDPOINT
```

### Disposable local S3 with Moto (Windows PowerShell)

Install Python 3.10+ from python.org with the Python Launcher (`py`) and `venv` support, as well as the Node/pnpm prerequisites above. These commands use PowerShell syntax. They invoke tools inside the virtual environment by full path, so there is no activation step and no execution-policy change is needed. Use two PowerShell terminals, both started in the repository root.

In the first terminal, create a new, uniquely named virtual environment and install Moto. The generated path is printed for use in the second terminal and cleanup. Keep the final command running here:

```powershell
$venv = Join-Path $env:TEMP ('bbs-moto-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $venv -ErrorAction Stop | Out-Null
Write-Host "Copy this exact venv path for the second terminal and cleanup: $venv"
py -3 -m venv $venv
& (Join-Path $venv 'Scripts\python.exe') -m pip install 'moto[server]==5.2.7'
& (Join-Path $venv 'Scripts\moto_server.exe') -H 127.0.0.1 -p 18903
```

In the second terminal, first guard against existing credential, region, endpoint, bucket, prefix or test settings. In particular, `BBS_TEST_AWS_BUCKET` and `BBS_TEST_AWS_WRITES` enable live-AWS tests, so a shell with either set is not safe for Moto or a later full-suite run. This stops rather than replacing any listed value; start a clean shell and check its inherited environment if it reports names. Then paste the exact venv path printed in the first terminal when prompted:

```powershell
$names = @('NODE_ENV', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_PROFILE', 'AWS_DEFAULT_PROFILE', 'AWS_REGION', 'AWS_DEFAULT_REGION', 'AWS_EC2_METADATA_DISABLED', 'AWS_WEB_IDENTITY_TOKEN_FILE', 'AWS_ROLE_ARN', 'AWS_CONTAINER_CREDENTIALS_RELATIVE_URI', 'AWS_CONTAINER_CREDENTIALS_FULL_URI', 'BBS_S3_ENDPOINT', 'BBS_S3_BUCKET', 'BBS_S3_PREFIX', 'BBS_TEST_LOCAL_ENDPOINT', 'BBS_TEST_AWS_BUCKET', 'BBS_TEST_AWS_WRITES')
$alreadySet = $names | Where-Object { Test-Path "Env:$_" }
if ($alreadySet) { throw "Stop: existing settings must not be overwritten or reused: $($alreadySet -join ', ')" }

$venv = Read-Host 'Paste the exact venv path printed by the first terminal'
if (-not (Test-Path (Join-Path $venv 'Scripts\python.exe'))) { throw 'Moto venv Python was not found at that path.' }
$env:NODE_ENV = 'development'
$env:AWS_ACCESS_KEY_ID = 'testing'
$env:AWS_SECRET_ACCESS_KEY = 'testing'
$env:AWS_REGION = 'us-east-1'
$env:AWS_EC2_METADATA_DISABLED = 'true'
$env:BBS_S3_ENDPOINT = 'http://127.0.0.1:18903'
$env:BBS_S3_BUCKET = 'bbs-local'
@'
import boto3, os
boto3.client("s3", endpoint_url=os.environ["BBS_S3_ENDPOINT"], region_name="us-east-1").create_bucket(Bucket=os.environ["BBS_S3_BUCKET"])
'@ | & (Join-Path $venv 'Scripts\python.exe') -
pnpm build
pnpm bbs init --template ./templates/midnightsun
pnpm bbs config show
pnpm start
```

The bucket-creation call names the loopback endpoint explicitly; the dummy credentials are only for Moto and are not AWS credentials. `NODE_ENV=development` keeps the local server bound to loopback. Keep this app shell pointed at `127.0.0.1:18903`, never switch it to AWS with the dummy credentials set. Open <http://127.0.0.1:3000/> and register. If PowerShell blocks the `pnpm.ps1` shim, use `pnpm.cmd` for each pnpm command instead. After checking the board, stop `pnpm start` with Ctrl+C. While Moto is still running and before clearing the environment, run the opt-in local S3 test in the returned app shell:

```powershell
$env:BBS_TEST_LOCAL_ENDPOINT = 'http://127.0.0.1:18903'
pnpm test tests/local-s3.test.ts
Remove-Item Env:BBS_TEST_LOCAL_ENDPOINT
```

When finished, remove the disposable variables in the app shell and stop Moto with Ctrl+C in its terminal. The Moto bucket is in-memory and is lost when its server stops:

```powershell
Remove-Item Env:NODE_ENV, Env:AWS_ACCESS_KEY_ID, Env:AWS_SECRET_ACCESS_KEY, Env:AWS_REGION, Env:AWS_EC2_METADATA_DISABLED, Env:BBS_S3_ENDPOINT, Env:BBS_S3_BUCKET, Env:BBS_TEST_LOCAL_ENDPOINT -ErrorAction SilentlyContinue
```

After Moto has stopped, you may remove its isolated Python environment. In either terminal, `$venv` should still be the exact unique path printed by the first terminal (and pasted into the second); verify it before deleting. The guard refuses to remove a generic temp directory or a path outside the temp root:

```powershell
$fullVenv = [System.IO.Path]::GetFullPath($venv)
$tempRoot = [System.IO.Path]::GetFullPath($env:TEMP)
if ([System.IO.Path]::GetDirectoryName($fullVenv) -ne $tempRoot -or [System.IO.Path]::GetFileName($fullVenv) -notmatch '^bbs-moto-[0-9a-f]{32}$') { throw 'Refusing to remove a path other than the generated Moto venv under TEMP.' }
Remove-Item -LiteralPath $fullVenv -Recurse -Force
```

## Checks

```sh
pnpm preflight                            # lint, strict typecheck, build, Vitest
pnpm exec playwright install --with-deps chromium
BBS_UI=1 pnpm preflight                   # also exercise desktop and mobile in CI
```

Ordinary tests use memory or loopback, not AWS. With Moto and the bucket above, Unix shells can run `BBS_TEST_LOCAL_ENDPOINT=http://127.0.0.1:18903 pnpm test tests/local-s3.test.ts`; the PowerShell equivalent is shown in the Windows steps above. Moto is not proof of AWS concurrency semantics. The [adapter guide](docs/ADAPTER.md) describes the separately authorized, opt-in real AWS test and its costs. Never enable it against live data.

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
