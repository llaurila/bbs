import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { confirm } from "@inquirer/prompts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WorkspaceRun } from "../src/cli/data-contract.js";
import { editData } from "../src/cli/data-editor.js";
import { DataOperations } from "../src/cli/data-operations.js";
import { withWorkspace } from "../src/cli/data-workspace.js";
import { MemoryStore } from "../src/storage/memory.js";

vi.mock("@inquirer/prompts", () => ({ confirm: vi.fn() }));

let root: string, store: MemoryStore, ops: DataOperations, command: string;
const run: WorkspaceRun = (operation) => withWorkspace(root, operation);
const path = "draft";
const inspect = () => run((ws) => ws.inspect(path));

function tty(isTTY: boolean) {
  vi.spyOn(process, "stdin", "get").mockReturnValue(
    Object.assign(Object.create(process.stdin), { isTTY }),
  );
}

async function remote() {
  const object = await store.readData(path);
  return object && (await buffer(object.body)).toString();
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "bbs editor ")));
  store = new MemoryStore();
  ops = new DataOperations(store, run);
  const script = join(root, "simulated editor.cjs");
  // Use a real, cross-platform child process. Fail before touching the file
  // if the parent still holds the workspace lock or did not pass a full path.
  await writeFile(
    script,
    `
    const fs = require("node:fs");
    const path = require("node:path");
    const args = process.argv.slice(2);
    const file = args.pop();
    if (fs.existsSync(path.join(__dirname, "lock")) || !path.isAbsolute(file)) process.exit(2);
    fs.writeFileSync(path.join(__dirname, "argv"), JSON.stringify([...args, file]));
    if (args[0] === "remove") fs.unlinkSync(file);
    else if (args[0] !== "noop") fs.writeFileSync(file, args[0]);
    if (args[0] === "fail") process.exit(1);
  `,
  );
  command = `"${process.execPath}" "${script}"`;
  tty(true);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.stubEnv("VISUAL", `${command} visual`);
  vi.stubEnv("EDITOR", `${command} editor`);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  await rm(root, { recursive: true, force: true });
});

it("runs unlocked with explicit argv, preserving Windows paths, spaces and metacharacters", async () => {
  const special = "$(echo x); & name.txt";
  const setting = String.raw`${command} 'new text' "C:\Program Files\Tool\config" \\server\share '' $HOME 'a;b'`;
  vi.mocked(confirm).mockResolvedValue(false);
  await editData(ops, run, special, setting);
  const file = await run((ws) => ws.inspect(special));
  expect(JSON.parse(await readFile(join(root, "argv"), "utf8"))).toEqual([
    "new text",
    String.raw`C:\Program Files\Tool\config`,
    String.raw`\\server\share`,
    "",
    "$HOME",
    "a;b",
    file.absolutePath,
  ]);
  expect(await readFile(file.absolutePath, "utf8")).toBe("new text");
  expect(console.log).toHaveBeenCalledWith(
    expect.stringContaining(JSON.stringify(file.absolutePath)),
  );
  expect(console.log).toHaveBeenCalledWith(
    expect.stringContaining("0 -> 8 bytes"),
  );
  expect(confirm).toHaveBeenCalledWith(
    expect.objectContaining({ default: false }),
  );
  expect(await store.headData(special)).toBeUndefined();
});

it("prefers VISUAL then EDITOR; noninteractive sessions preserve edits for manual commit", async () => {
  tty(false);
  await editData(ops, run, path);
  const file = await inspect();
  expect(await readFile(file.absolutePath, "utf8")).toBe("visual");
  vi.stubEnv("VISUAL", "  ");
  await editData(ops, run, path);
  expect(await readFile(file.absolutePath, "utf8")).toBe("editor");
  expect(console.log).toHaveBeenCalledWith(
    expect.stringContaining("data commit"),
  );
  expect(confirm).not.toHaveBeenCalled();
  expect(await remote()).toBeUndefined();
});

it("does not prompt on unchanged dirty copies or when an edit returns to baseline", async () => {
  await store.writeData(path, Readable.from("original"), 8, {});
  const file = await ops.checkout(path);
  await writeFile(file.absolutePath, "unsaved");
  const upload = vi.spyOn(store, "writeData");
  await editData(ops, run, path, `${command} noop`);
  expect(await readFile(file.absolutePath, "utf8")).toBe("unsaved");
  await editData(ops, run, path, `${command} original`);
  expect(confirm).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
});

it("detects same-size changes by hash and commits only the confirmed post-edit snapshot", async () => {
  await store.writeData(path, Readable.from("before"), 6, {
    contentEncoding: undefined,
  });
  const commit = vi.spyOn(ops, "commit");
  vi.mocked(confirm).mockResolvedValue(true);
  await editData(ops, run, path, `${command} update`);
  expect(await remote()).toBe("update");
  expect(commit).toHaveBeenCalledWith(
    path,
    expect.objectContaining({ local: (await inspect()).local }),
  );
  expect(confirm).toHaveBeenCalledOnce();
});

it("preserves edits on nonzero exit or spawn failure and rejects malformed quoting", async () => {
  await expect(editData(ops, run, path, `${command} fail`)).rejects.toThrow(
    /Editor failed/,
  );
  await expect(
    editData(ops, run, path, `"${join(root, "does not exist")}"`),
  ).rejects.toThrow(/Editor failed/);
  await expect(editData(ops, run, path, `${command} "`)).rejects.toThrow(
    /Invalid editor/,
  );
  expect(await readFile((await inspect()).absolutePath, "utf8")).toBe("fail");
  expect(confirm).not.toHaveBeenCalled();
  expect(await remote()).toBeUndefined();
});

it("does not interpret a removed local file as a remote deletion", async () => {
  await store.writeData(path, Readable.from("remote"), 6, {});
  await expect(editData(ops, run, path, `${command} remove`)).rejects.toThrow(
    /missing/,
  );
  expect(await remote()).toBe("remote");
  expect(confirm).not.toHaveBeenCalled();
});

it("rejects even attribute-only baseline changes occurring while the lock is released", async () => {
  const changed: WorkspaceRun = async (operation) => {
    await run(async (ws) => {
      const file = await ws.inspect(path);
      await ws.record(path, {
        ...file.baseline!,
        attributes: { contentType: "text/plain" },
      });
    });
    return run(operation);
  };
  await expect(
    editData(ops, changed, path, `${command} changed`),
  ).rejects.toThrow(/Baseline changed/);
  expect(await readFile((await inspect()).absolutePath, "utf8")).toBe(
    "changed",
  );
  expect(confirm).not.toHaveBeenCalled();
  expect(await remote()).toBeUndefined();
});

it("rejects a later local edit during confirmation and preserves the latest bytes", async () => {
  const file = await ops.checkout(path);
  vi.mocked(confirm).mockImplementationOnce(async () => {
    await writeFile(file.absolutePath, "later");
    return true;
  });
  await expect(editData(ops, run, path, `${command} first`)).rejects.toThrow(
    /changed/,
  );
  expect(await readFile(file.absolutePath, "utf8")).toBe("later");
  expect(await remote()).toBeUndefined();
});

it("preserves both versions when another writer creates the remote during confirmation", async () => {
  vi.mocked(confirm).mockImplementationOnce(async () => {
    await store.writeData(path, Readable.from("theirs"), 6, {});
    return true;
  });
  await expect(
    editData(ops, run, path, `${command} mine`),
  ).rejects.toMatchObject({ status: 409 });
  expect(await readFile((await inspect()).absolutePath, "utf8")).toBe("mine");
  expect(await remote()).toBe("theirs");
});
