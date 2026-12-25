# Set up S3 for a new BBS

From a fresh clone, ask OpenCode to **use bbs-install** for guided setup or
**bbs-aws-setup** for storage alone. The following steps also work without an
agent. For existing buckets or shared prefixes see [manual setup](../README.md#production-bootstrap).

## 1. Sign in

You need an [AWS account](https://aws.amazon.com/), a current
[AWS CLI v2](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html),
Node 24 or 26 and pnpm 10.34.10. Use a non-root identity authorised to create and
describe CloudFormation stacks, configure private S3 buckets and policies,
and create IAM managed policies. Attaching a role also requires permission
to attach and detach policies. If your organisation manages AWS, ask its
administrator to run the provisioning step.

From the repository root in a fresh shell, without emulator variables,
endpoint overrides or exported credentials, run the following Bash commands.

```sh
pnpm install --frozen-lockfile
aws login --profile bbs-setup
AWS_PROFILE=bbs-setup pnpm setup:aws --region eu-north-1
```

[Browser login](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sign-in.html)
opens AWS sign-in. Complete it yourself. Keep passwords, codes and keys out
of chat. For an existing IAM Identity Center profile use
`aws sso login --profile bbs-setup` instead. Substitute your own profile as
needed. Stockholm is an example. Pick a region close to the server.

## 2. Review and approve

The command shows your provisioning identity, region and plan before asking.
It uses [storage.yaml](../infrastructure/aws/storage.yaml) to create a dedicated
private general-purpose bucket with a generated name, public access blocked,
ACLs disabled, TLS required, SSE-S3 encryption and versioning. The managed
policy permits listing this bucket and reading, writing and deleting current
objects. No keys are created. The server needs no CloudFormation permissions.

| Option | Effect |
| --- | --- |
| `--region eu-north-1` | Select Stockholm or omit for a prompt |
| `--stack my-board` | Choose a unique stack name per board, default `bbs-storage` |
| `--role BbsTask` | Attach the policy to an existing dedicated role by name |
| `--days 30` | Keep old versions for 1–3650 days, default 30 |
| `--resume` | Recover outputs from the original stack without changing it |

[S3 charges](https://aws.amazon.com/s3/pricing/) include stored versions,
requests and applicable data transfers. Set a billing alert. Old versions
can contain deleted files and personal data. Lifecycle rules expire old
versions and clean up empty delete markers. Current objects never expire.
Deleting the stack retains the bucket, its lifecycle rules and TLS policy.
Charges can continue. Detach any manually attached IAM policy before stack
removal. Plan [backups](STORAGE.md) separately.

The command writes only AWS_REGION and BBS_S3_BUCKET to the Git-ignored
`.env.bbs-storage`. A custom stack uses `.env.<stack>` throughout and requires
the same `--stack` on verification. Preserve this file. If interrupted, repeat
the setup command with the same region and stack plus `--resume`. A conflicting
file is never overwritten. For failures inspect CloudFormation events and
retained resources before trying again.

## 3. Give the BBS access

Use the printed policy ARN to identify the managed policy in IAM. Anyone with
these permissions can change the whole board. Use a dedicated identity without
other permissions. A separate profile name alone does not restrict access.

- **EC2 or ECS** — Supply the instance role or ECS task role with `--role`
  during creation. Otherwise attach the policy under IAM → Roles → your role →
  Add permissions → Attach policies. Run the check with that role available.
- **Local development** — Have your administrator assign the policy to a
  dedicated runtime role or identity. Sign into that identity, for example
  with `aws login --profile bbs-runtime`, then `export AWS_PROFILE=bbs-runtime`.
  Browser sessions expire.
- **Home server** — Prefer renewable credentials such as
  [IAM Roles Anywhere](https://docs.aws.amazon.com/rolesanywhere/latest/userguide/introduction.html)
  with the runtime role. For a short trial use the local development flow.
  If a permanent key is unavoidable, create a dedicated IAM user without
  console access, attach only the generated policy and configure credentials
  privately on the host with `aws configure --profile bbs-runtime`. Restrict
  access to that service account, rotate keys and revoke unused keys. Never
  put them in the project, container image, command arguments or chat.
- **Other clouds** — Use workload federation into a dedicated IAM role where
  available. Attach the generated policy to that role.

## 4. Verify and initialise

[AWS recommends waiting 15 minutes](https://docs.aws.amazon.com/AmazonS3/latest/userguide/manage-versioning-examples.html)
after first enabling versioning before object writes. Count from initial stack
completion. Meanwhile run `pnpm build` and [choose a theme](../README.md#production-bootstrap).
Use the same runtime environment for verification, initialisation and startup.
Clear old AWS_REGION, BBS_S3_BUCKET, prefix and endpoint variables. Shell
variables take precedence over Node's environment file.

```sh
aws sts get-caller-identity
pnpm verify:aws
```

Check the identity and target before approving. The check uses the BBS adapter
under a fresh `bbs-check/<uuid>/` prefix. It tests missing keys, conditional
creation, updates and deletes, listing and a binary round trip. It attempts
conditional cleanup even on failure. Old versions may remain. If interrupted,
inspect only the printed prefix. A 403 on a missing object often indicates
missing ListBucket permission. Check the actual role, policy and region.
This checks sequential operations, not concurrency or the absence of excess
permissions. See [adapter tests](ADAPTER.md) for separate test infrastructure.

After the success message, with an empty board and no other writers, run
the following once. Substitute your chosen template directory.

```sh
node --env-file=.env.bbs-storage dist/cli/main.js init --template ./templates/midnightsun
node --env-file=.env.bbs-storage dist/server/main.js
```

In development mode visit <http://127.0.0.1:3000/>. Stop with Ctrl+C.
**Registration starts open.** Before public launch review
[security](SECURITY.md) and [production bootstrap](../README.md#production-bootstrap).
Containers need the same two settings and their own credential integration.

The provisioned policy and `docs/iam-policy.json` already cover [private data management](DATA.md). No stack change is needed. For narrower custom policies, allow listing the effective `data/` prefix on the bucket and GetObject, PutObject and DeleteObject on its objects for the SysOp. Read-only consumers do not need write or delete access to data. Keep the bucket private and prefer versioning for recovery. Initialise a fresh installation **before** publishing data; bootstrap refuses an occupied uninitialised prefix.
