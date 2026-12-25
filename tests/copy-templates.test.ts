import { access, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, expect, it } from "vitest";

const bundledScript = new URL("../scripts/copy-templates.mjs", import.meta.url);

let root: string;
let templates: string;
let destination: string;
let script: string;
let unrelatedCwd: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bbs template-copy fixture with spaces-"));
  templates = join(root, "templates");
  destination = join(root, "dist", "templates");
  script = join(root, "scripts", "copy-templates.mjs");
  unrelatedCwd = join(root, "unrelated working directory with spaces");

  await mkdir(join(root, "scripts"), { recursive: true });
  await mkdir(templates, { recursive: true });
  await mkdir(unrelatedCwd, { recursive: true });
  await writeFile(script, await readFile(bundledScript));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function sourceFile(
  template: string,
  relativePath: string,
  contents: string | Uint8Array,
) {
  const path = join(templates, template, relativePath);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
  return path;
}

function runCopyScript() {
  return spawnSync(process.execPath, [script], {
    cwd: unrelatedCwd,
    encoding: "utf8",
    windowsHide: true,
  });
}

it("copies both bundled trees relative to the script, not the working directory", async () => {
  await sourceFile("nightwire", "nested/theme.json", "nightwire theme");
  await sourceFile("midnightsun", "banner.svg", "midnightsun banner");
  await sourceFile("nightwire", "decoy.txt", "source tree wins");
  const decoy = join(unrelatedCwd, "templates", "nightwire", "nested", "theme.json");
  await mkdir(dirname(decoy), { recursive: true });
  await writeFile(decoy, "working-directory decoy");

  const result = runCopyScript();

  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  expect(await readFile(join(destination, "nightwire", "nested", "theme.json"), "utf8")).toBe(
    "nightwire theme",
  );
  expect(await readFile(join(destination, "midnightsun", "banner.svg"), "utf8")).toBe(
    "midnightsun banner",
  );
  expect(await readFile(join(destination, "nightwire", "decoy.txt"), "utf8")).toBe(
    "source tree wins",
  );
  await expect(access(join(unrelatedCwd, "dist"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("preserves CRLF and non-UTF-8 binary bytes exactly", async () => {
  const crlf = Buffer.from("first line\r\nsecond line\r\n", "utf8");
  const binary = Buffer.from([0x00, 0xff, 0x80, 0x0d, 0x0a, 0x41]);
  await sourceFile("nightwire", "line-endings.txt", crlf);
  await sourceFile("midnightsun", "assets/payload.bin", binary);

  const result = runCopyScript();

  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  expect(await readFile(join(destination, "nightwire", "line-endings.txt"))).toEqual(
    crlf,
  );
  expect(await readFile(join(destination, "midnightsun", "assets", "payload.bin"))).toEqual(
    binary,
  );
});

it("overwrites changed source files on a repeated run", async () => {
  const nightwire = await sourceFile("nightwire", "theme.json", "initial nightwire");
  const midnightsun = await sourceFile("midnightsun", "banner.svg", "initial midnightsun");

  const first = runCopyScript();
  expect(first.error).toBeUndefined();
  expect(first.status).toBe(0);

  await writeFile(nightwire, "updated nightwire");
  await writeFile(midnightsun, "updated midnightsun");
  const second = runCopyScript();

  expect(second.error).toBeUndefined();
  expect(second.status).toBe(0);
  expect(await readFile(join(destination, "nightwire", "theme.json"), "utf8")).toBe(
    "updated nightwire",
  );
  expect(await readFile(join(destination, "midnightsun", "banner.svg"), "utf8")).toBe(
    "updated midnightsun",
  );
});

it("exits nonzero when a bundled template source is missing", async () => {
  await sourceFile("nightwire", "theme.json", "nightwire theme");
  await mkdir(join(templates, "midnightsun"), { recursive: true });
  await rm(join(templates, "midnightsun"), { recursive: true, force: true });

  const result = runCopyScript();

  expect(result.error).toBeUndefined();
  expect(result.status).not.toBe(0);
});
