import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { confirm } from "@inquirer/prompts";
import { Command } from "commander";
import { S3Client } from "@aws-sdk/client-s3";
import type { Store } from "../core/store.js";
import { S3Store } from "../storage/s3.js";
import { bucketPattern, checkEnvironment, stackPattern } from "./aws-setup.js";

export async function probe(store: Store, report: (message: string) => void) {
  const root = "bbs-check/" + randomUUID() + "/";
  const record = root + "record.json";
  const binary = root + "binary";
  report("Checking " + root);
  function check(condition: unknown, label: string): asserts condition {
    if (!condition) throw Error("Failed: " + label);
    report("✓ " + label);
  }
  async function entries() {
    const rows = [];
    for await (const row of store.list(root)) rows.push(row);
    return rows;
  }
  check((await entries()).length === 0, "List empty diagnostic prefix");
  check((await store.get(record)) === undefined, "Missing object recognised");
  try {
    check(await store.put(record, { n: 1 }), "Create");
    check(!(await store.put(record, { n: 2 })), "Reject duplicate");
    const first = await store.get<{ n: number }>(record);
    check(first?.value.n === 1, "Read");
    check(await store.put(record, { n: 2 }, first.etag), "Conditional update");
    check(
      !(await store.put(record, { n: 3 }, first.etag)),
      "Reject stale update",
    );
    check(!(await store.remove(record, first.etag)), "Reject stale delete");
    const current = await store.get<{ n: number }>(record);
    check(current?.value.n === 2, "Read updated value");
    check(
      (await store.remove(record, current.etag)) &&
        (await store.get(record)) === undefined,
      "Conditional delete",
    );
    const bytes = Buffer.from([0, 255, 1, 128]);
    check(
      await store.upload(binary, Readable.from([bytes]), bytes.length),
      "Binary upload",
    );
    const stream = await store.download(binary);
    check(stream && (await buffer(stream)).equals(bytes), "Binary download");
  } finally {
    for (const row of await entries()) {
      if (row.key === binary || row.key === record)
        await store.remove(row.key, row.etag);
    }
    check(
      (await entries()).length === 0,
      "No current diagnostic objects remain",
    );
  }
}

async function verify() {
  const { stack } = new Command()
    .description("Verify using your BBS runtime credentials")
    .option("--stack <name>", "read .env.<name>", "bbs-storage")
    .parse()
    .opts();
  checkEnvironment();
  if (!stackPattern.test(stack)) throw Error("Invalid stack name");
  const file = readFileSync(".env." + stack, "utf8");
  const match =
    /^AWS_REGION=([a-z]{2}(?:-[a-z0-9]+)+-\d+)\r?\nBBS_S3_BUCKET=([^\r\n]+)\r?\n$/.exec(
      file,
    );
  if (!match || !bucketPattern.test(match[2]!))
    throw Error("Invalid configuration");
  const [, region, bucket] = match;
  if (
    (process.env.AWS_REGION && process.env.AWS_REGION !== region) ||
    (process.env.BBS_S3_BUCKET && process.env.BBS_S3_BUCKET !== bucket)
  )
    throw Error(
      "Conflicting AWS_REGION or BBS_S3_BUCKET. Clear these variables before verification and init.",
    );
  console.log(`Target ${bucket} in ${region}. Use the runtime identity and wait 15 minutes after initial stack creation.
This writes and deletes disposable objects. Requests cost money and old versions may remain.`);
  if (
    !(await confirm({
      message: "Ready to run the write check?",
      default: false,
    }))
  )
    return;
  const client = new S3Client({
    region,
    maxAttempts: 1,
    requestChecksumCalculation: "WHEN_REQUIRED",
  });
  try {
    await probe(new S3Store(client, bucket!), console.log);
    console.log(`Storage checks passed. For a new installation run pnpm build, then
node --env-file=.env.${stack} dist/cli/main.js init --template ./templates/midnightsun
Choose your own template directory as needed. See docs/AWS.md before starting.`);
  } finally {
    client.destroy();
  }
}

if (import.meta.main)
  verify().catch((error) => {
    console.error(
      "Verification failed.",
      error.name === "Error"
        ? error.message
        : "Check the configuration file, region and runtime permissions.",
      "If writes started, inspect the printed diagnostic prefix for leftovers.",
    );
    process.exitCode = 1;
  });
