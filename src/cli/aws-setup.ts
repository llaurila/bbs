import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { input, confirm } from "@inquirer/prompts";
import { Command } from "commander";
import { z } from "zod";

export function checkEnvironment() {
  if (
    Object.keys(process.env).some(
      (k) =>
        (k.startsWith("AWS_ENDPOINT_URL") ||
          ["BBS_S3_ENDPOINT", "BBS_S3_PREFIX"].includes(k)) &&
        process.env[k],
    )
  )
    throw Error(
      "Use a fresh shell without endpoint overrides or a bucket prefix.",
    );
  process.env.AWS_IGNORE_CONFIGURED_ENDPOINT_URLS = "true";
}

function aws(region: string, ...args: string[]) {
  const result = spawnSync(
    "aws",
    [...args, "--region", region, "--output", "json", "--no-cli-pager"],
    {
      encoding: "utf8",
      env: { ...process.env, AWS_CLI_AUTO_PROMPT: "off" },
      timeout: 35 * 60_000,
    },
  );
  if (result.error || result.status !== 0) {
    if (args[0] === "sts")
      throw Error(
        "Install AWS CLI v2 and sign in with aws login or aws sso login using your provisioning profile.",
      );
    const code = result.stderr?.match(/\(([A-Za-z0-9.]+)\) when calling/)?.[1];
    throw Error(
      `AWS ${args[0]} ${args[1]} failed (${code ?? "check profile and permissions"}). Check CloudFormation events before retrying. Use --resume for an existing stack.`,
    );
  }
  return result.stdout.trim() ? JSON.parse(result.stdout) : undefined;
}

const regionPattern = /^[a-z]{2}(-[a-z0-9]+)+-\d+$/;
export const bucketPattern = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
export const stackPattern = /^[a-zA-Z][a-zA-Z0-9-]{0,127}$/;
const optionsSchema = z.object({
  region: z.string().regex(regionPattern),
  stack: z.string().regex(stackPattern),
  days: z.coerce.number().int().min(1).max(3650),
  role: z.string().regex(/^[\w+=,.@-]{0,64}$/),
  resume: z.boolean().default(false),
});
type Options = z.infer<typeof optionsSchema>;

export function createArgs(o: Options) {
  return [
    "cloudformation",
    "create-stack",
    "--stack-name",
    o.stack,
    "--template-body",
    "file://infrastructure/aws/storage.yaml",
    "--capabilities",
    "CAPABILITY_IAM",
    "--parameters",
    JSON.stringify([
      { ParameterKey: "RetentionDays", ParameterValue: String(o.days) },
      { ParameterKey: "RuntimeRole", ParameterValue: o.role },
    ]),
  ];
}

export function configuration(
  stack: Record<string, unknown>,
  region: string,
  account: string,
) {
  const info = z
    .object({
      StackStatus: z.literal("CREATE_COMPLETE"),
      StackId: z.string(),

      Outputs: z.array(
        z.object({ OutputKey: z.string(), OutputValue: z.string() }),
      ),
    })
    .parse(stack);
  const values = Object.fromEntries(
    info.Outputs.map((x) => [x.OutputKey, x.OutputValue]),
  );
  const bucket = values.Bucket;
  const policy = values.PolicyArn;
  if (
    !info.StackId.includes(`:${region}:${account}:stack/`) ||
    values.Region !== region ||
    !bucket ||
    !bucketPattern.test(bucket) ||
    !policy ||
    !/^arn:[\w-]+:iam::\d{12}:policy\/[\w+=,.@-]+$/.test(policy) ||
    !policy.includes(":" + account + ":")
  )
    throw Error(
      "Unexpected stack outputs. Check your account, stack and region.",
    );
  return { policy, body: `AWS_REGION=${region}\nBBS_S3_BUCKET=${bucket}\n` };
}

async function setup() {
  const raw = new Command()
    .description("Create dedicated BBS storage with AWS CLI v2")
    .option("--region <region>", "AWS region")
    .option("--stack <name>", "new stack name", "bbs-storage")
    .option("--role <name>", "attach policy to an existing dedicated role", "")
    .option("--days <days>", "retain old versions for 1–3650 days", "30")
    .option("--resume", "retrieve an existing installation without changes")
    .parse()
    .opts();
  checkEnvironment();
  raw.region ??= await input({
    message: "AWS region (e.g. eu-north-1)",
    default: process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION,
  });
  const parsed = optionsSchema.safeParse(raw);
  if (!parsed.success)
    throw Error("Check --region, --stack, --role and --days. See --help.");
  const o = parsed.data;
  const call = (...args: string[]) => aws(o.region, ...args);
  const { Account, Arn } = call("sts", "get-caller-identity");
  if (!/^\d{12}$/.test(Account) || !Arn || Arn.endsWith(":root"))
    throw Error("Use a non-root provisioning identity.");
  console.log(`Signed in as ${Arn}\nStack ${o.stack} in ${o.region}`);
  const path = ".env." + o.stack;
  if (!o.resume && existsSync(path))
    throw Error(
      "Configuration already exists. Use --resume or choose another --stack name.",
    );
  let stackId = o.stack;
  if (!o.resume) {
    console.log(`New private versioned bucket, HTTPS only, SSE-S3. Old versions expire after ${o.days} days. Bucket retained on stack deletion.
New IAM policy for BBS data access. ${o.role ? "Attach to role " + o.role : "No role attached."}
Storage, requests and transfer may incur charges.`);
    if (
      !(await confirm({
        message: "Create these AWS resources?",
        default: false,
      }))
    )
      return;
    stackId = call(...createArgs(o)).StackId;
  }
  console.log(
    "Waiting for stack creation. If interrupted, repeat with --resume.",
  );
  call(
    "cloudformation",
    "wait",
    "stack-create-complete",
    "--stack-name",
    stackId,
  );
  const stack = call(
    "cloudformation",
    "describe-stacks",
    "--stack-name",
    stackId,
  ).Stacks[0];
  const { policy, body } = configuration(stack, o.region, Account);
  try {
    writeFileSync(path, body, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code !== "EEXIST" ||
      readFileSync(path, "utf8") !== body
    )
      throw Error(
        "Cannot safely save " +
          path +
          ". Preserve any existing file and retry with --resume.",
      );
  }
  console.log(`Saved ${path}\n${body}Runtime policy: ${policy}
Ensure the dedicated application identity has this policy. Switch to that identity before verification.
Allow 15 minutes after initial stack completion before writing. You can prepare your theme now.
Run pnpm verify:aws --stack ${o.stack} (see docs/AWS.md).`);
}

if (import.meta.main)
  setup().catch((error) => {
    console.error(
      error instanceof z.ZodError
        ? "Unexpected stack response."
        : error.message,
    );
    process.exitCode = 1;
  });
