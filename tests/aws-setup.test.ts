import { expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { MemoryStore } from "../src/storage/memory.js";
import {
  configuration,
  createArgs,
  checkEnvironment,
} from "../src/cli/aws-setup.js";
import { probe } from "../src/cli/aws-verify.js";

const region = "eu-north-1";
const account = "123456789012";
const policy = "arn:aws:iam::123456789012:policy/Bbs";
const stack = {
  StackId:
    "arn:aws:cloudformation:eu-north-1:123456789012:stack/bbs-storage/id",
  StackStatus: "CREATE_COMPLETE",
  Outputs: [
    { OutputKey: "Region", OutputValue: region },
    { OutputKey: "PolicyArn", OutputValue: policy },
    { OutputKey: "Bucket", OutputValue: "bbs-data-example" },
  ],
};

it("creates only a new stack with structured role and retention parameters", () => {
  const args = createArgs({
    region,
    stack: "bbs-storage",
    role: "Bbs,Server",
    days: 14,
    resume: false,
  });
  expect(args.slice(0, 4)).toEqual([
    "cloudformation",
    "create-stack",
    "--stack-name",
    "bbs-storage",
  ]);
  expect(JSON.parse(args.at(-1)!)).toEqual([
    { ParameterKey: "RetentionDays", ParameterValue: "14" },
    { ParameterKey: "RuntimeRole", ParameterValue: "Bbs,Server" },
  ]);
});
it("exports only matching completed stack settings and rejects injected environment variables", () => {
  expect(configuration(stack, region, account)).toEqual({
    policy,
    body: "AWS_REGION=eu-north-1\nBBS_S3_BUCKET=bbs-data-example\n",
  });
  expect(() => configuration(stack, region, "000000000000")).toThrow();
  expect(() => configuration(stack, "us-east-1", account)).toThrow();
  expect(() =>
    configuration(
      { ...stack, StackStatus: "ROLLBACK_COMPLETE" },
      region,
      account,
    ),
  ).toThrow();
  expect(() =>
    configuration(
      {
        ...stack,
        Outputs: [
          ...stack.Outputs,
          { OutputKey: "Bucket", OutputValue: "bbs\nNODE_OPTIONS=test" },
        ],
      },
      region,
      account,
    ),
  ).toThrow();
});
it("refuses endpoint overrides", () => {
  vi.stubEnv("AWS_ENDPOINT_URL_S3", "http://127.0.0.1:1234");
  try {
    expect(checkEnvironment).toThrow(/endpoint/);
  } finally {
    vi.unstubAllEnvs();
  }
});
it("keeps the runtime actions in sync with the example identity policy", () => {
  const template = readFileSync(
    "infrastructure/aws/storage.yaml",
    "utf8",
  ).split("  RuntimePolicy:")[1]!;
  const sample = JSON.parse(readFileSync("docs/iam-policy.json", "utf8"));
  expect(template.match(/s3:[\w*]+/g)).toEqual(
    sample.Statement.flatMap((s: { Action: string | string[] }) => s.Action),
  );
});
it.each([true, false])(
  "isolates and cleans probe objects even on partial failure (%s)",
  async (fail) => {
    const store = new MemoryStore();
    await store.put("bbs-check/unrelated", { n: 4 });
    if (fail)
      vi.spyOn(store, "download").mockRejectedValueOnce(Error("interrupted"));
    const result = probe(store, vi.fn());
    if (fail) await expect(result).rejects.toThrow("interrupted");
    else await result;
    const keys = [];
    for await (const row of store.list("")) keys.push(row.key);
    expect(keys).toEqual(["bbs-check/unrelated"]);
  },
);
it("detects unconditional deletes", async () => {
  const store = new MemoryStore();
  vi.spyOn(store, "remove").mockResolvedValueOnce(true);
  await expect(probe(store, vi.fn())).rejects.toThrow(/stale delete/);
});
