import {
  mkdtemp,
  readFile,
  realpath,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import type { S3Client } from "@aws-sdk/client-s3";
import { S3Store } from "../src/storage/s3.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WorkspaceRun } from "../src/cli/data-contract.js";
import { DataOperations } from "../src/cli/data-operations.js";
import { withWorkspace } from "../src/cli/data-workspace.js";
import { MemoryStore } from "../src/storage/memory.js";

let root: string, store: MemoryStore, ops: DataOperations;
const run: WorkspaceRun = (operation) => withWorkspace(root, operation);
const inspect = (path: string) => run((ws) => ws.inspect(path));
const yes = async () => {};
const attributes = {
  cacheControl: "no-cache",
  metadata: { author: "Alice" },
  expires: new Date("2030-01-01T00:00:00Z"),
  contentType: "application/octet-stream",
  contentEncoding: undefined,
};

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "bbs-operations-")));
  store = new MemoryStore();
  ops = new DataOperations(store, run);
});
afterEach(async () => rm(root, { recursive: true, force: true }));

async function put(path: string, value = "initial\n") {
  const previous = await store.headData(path);
  const data = Buffer.from(value);
  expect(
    await store.writeData(
      path,
      Readable.from(data),
      data.length,
      attributes,
      previous?.etag,
    ),
  ).toBeTruthy();
}

async function read(path: string) {
  const remote = await store.readData(path);
  return remote && (await buffer(remote.body));
}

it("lists local and remote states without remote reads by default", async () => {
  for (const name of [
    "clean",
    "conflict",
    "deleted",
    "missing",
    "modified",
    "stale",
  ]) {
    await put(name);
    await ops.checkout(name);
  }
  await ops.checkout("new");
  for (const name of ["modified", "conflict", "untracked"])
    await writeFile((await inspect(name)).absolutePath, "local");
  await unlink((await inspect("missing")).absolutePath);
  await put("conflict", "remote");
  await put("stale", "remote");
  await store.removeData("deleted", (await store.headData("deleted"))!.etag);
  const head = vi.spyOn(store, "headData");
  const local = await ops.status();
  expect(head).not.toHaveBeenCalled();
  expect(local.map((row) => row.state)).toEqual([
    "clean",
    "modified",
    "clean",
    "missing",
    "modified",
    "new",
    "clean",
    "untracked",
  ]);
  expect(
    local.every((row) => !row.remoteChecked && row.localState === row.state),
  ).toBe(true);
  const checked = await ops.status(true);
  expect(checked.map((row) => row.state)).toEqual([
    "clean",
    "conflict",
    "remote-deleted",
    "missing",
    "modified",
    "new",
    "remote-changed",
    "untracked",
  ]);
  expect(checked.every((row) => row.remoteChecked)).toBe(true);
  expect(checked.map((row) => row.localState)).toEqual(
    local.map((row) => row.state),
  );
  await expect(ops.commit("missing")).rejects.toThrow(/Missing/);
  await expect(ops.checkout("deleted")).rejects.toThrow(/conflict/);
  expect(
    await readFile((await ops.checkout("stale")).absolutePath, "utf8"),
  ).toBe("remote");
});

it("reuses dirty, new and untracked edits but never overwrites on checkout or remote conflict", async () => {
  await put("dirty");
  await ops.checkout("dirty");
  await ops.checkout("new");
  for (const path of ["dirty", "new", "untracked"]) {
    const file = await inspect(path);
    await writeFile(file.absolutePath, "draft");
    await put(path, "theirs");
    await expect(ops.checkout(path)).rejects.toThrow(/overwritten/);
    expect(await ops.checkout(path, "edit")).toEqual(await inspect(path));
    await expect(ops.commit(path)).rejects.toMatchObject({ status: 409 });
    expect(await readFile(file.absolutePath, "utf8")).toBe("draft");
    expect((await read(path))?.toString()).toBe("theirs");
    expect((await inspect(path)).baseline).toEqual(file.baseline);
  }
});

it("refuses editable checkout when S3 withheld some user metadata", async () => {
  const body = Readable.from("original");
  const send = vi
    .fn()
    .mockResolvedValue({ Body: body, ETag: '"tag"', MissingMeta: 1 });
  const s3 = new S3Store({ send } as unknown as S3Client, "private");
  const commands = new DataOperations(s3, run);
  await expect(commands.checkout("note")).rejects.toThrow(/metadata/);
  expect(body.destroyed).toBe(true);
  expect(await commands.tracked()).toEqual([]);
  await expect(commands.commit("note")).rejects.toThrow(/Missing local/);
  expect(send).toHaveBeenCalledOnce();
});

it("commits binary staged bytes and original attributes even if a local editor keeps writing", async () => {
  await put("dir/object");
  const file = await ops.checkout("dir/object");
  const send = store.writeData.bind(store);
  const spy = vi
    .spyOn(store, "writeData")
    .mockImplementationOnce(async (...args) => {
      await writeFile(file.absolutePath, "further changes");
      return send(...args);
    });
  expect(await ops.commit(file.path, file)).toBe("unchanged");
  expect(spy).not.toHaveBeenCalled();
  const binary = Buffer.from([0, 255, 254, 10]);
  await writeFile(file.absolutePath, binary);
  const expected = await inspect(file.path);
  expect(await ops.commit(file.path, expected)).toBe("committed");
  expect(await read(file.path)).toEqual(binary);
  const remote = await store.readData(file.path);
  expect(remote?.attributes).toEqual(attributes);
  remote?.body.destroy();
  expect((await ops.status(true))[0]?.state).toBe("modified");
  await ops.revert(file.path, yes);
  expect(await readFile(file.absolutePath)).toEqual(binary);
});

it("requires explicit untracked creates and rechecks tracking after bulk enumeration", async () => {
  const empty = await ops.checkout("new");
  expect(await ops.commit(empty.path)).toBe("committed");
  expect(await read(empty.path)).toEqual(Buffer.alloc(0));
  await ops.checkout("later");
  await writeFile((await inspect("manual")).absolutePath, "mine");
  expect(await ops.tracked()).toEqual(["later", "new"]);
  await run((ws) => ws.record("later", undefined));
  await expect(ops.commit("later", undefined, true)).rejects.toThrow(
    /no longer tracked/,
  );
  expect(await read("later")).toBeUndefined();
  expect(await ops.commit("manual")).toBe("committed");
  expect((await read("manual"))?.toString()).toBe("mine");
});

it("rechecks the complete baseline as well as local bytes after an unlocked editor", async () => {
  await put("base");
  const original = await ops.checkout("base");
  await writeFile(original.absolutePath, "changed");
  await expect(ops.commit("base", original)).rejects.toThrow(
    /baseline changed/,
  );
  const expected = await inspect("base");
  await run((ws) =>
    ws.record("base", {
      ...expected.baseline!,
      attributes: { contentType: "text/plain" },
    }),
  );
  await expect(ops.commit("base", expected)).rejects.toThrow(
    /baseline changed/,
  );
  expect((await read("base"))?.toString()).toBe("initial\n");
});

it("renders local unified diffs with escaped terminal controls and bounded binary/large/complex fallbacks", async () => {
  await put("text");
  const file = await ops.checkout("text");
  const reader = vi.spyOn(store, "readData");
  expect(await ops.diff()).toBe("");
  await writeFile(file.absolutePath, "changed\x1b[31m\r\u009b\u202e\n");
  const patch = await ops.diff("text");
  expect(patch).toContain("@@");
  expect(patch).toContain("-initial");
  expect(patch).toContain("+changed");
  expect(patch).not.toMatch(/[\r\u009b\u202e]/);
  expect(patch).not.toContain("\x1b");
  await unlink(file.absolutePath);
  expect(await ops.diff("text")).toContain("-initial");
  for (const [name, bytes] of [
    ["invalid", Buffer.from([255])],
    ["zero", Buffer.from([0])],
    ["large", Buffer.alloc(300000)],
    ["complex", Buffer.from("line\n".repeat(2000))],
  ] as const)
    await writeFile((await inspect(name)).absolutePath, bytes);
  const output = await ops.diff();
  expect(output.match(/binary/g)).toHaveLength(2);
  expect(output).toContain("too large");
  expect(output).toContain("too complex");
  expect(reader).not.toHaveBeenCalled();
});

it("reverts from local snapshots only, asks before discarding edits and rejects newer changes", async () => {
  await put("base");
  const file = await ops.checkout("base");
  await put("base", "new remote");
  await writeFile(file.absolutePath, "edited");
  await expect(
    ops.revert("base", async () => {
      throw new Error("cancel");
    }),
  ).rejects.toThrow("cancel");
  expect(await readFile(file.absolutePath, "utf8")).toBe("edited");
  await expect(
    ops.revert("base", () => writeFile(file.absolutePath, "later")),
  ).rejects.toThrow(/changed/);
  expect(await readFile(file.absolutePath, "utf8")).toBe("later");
  await ops.revert("base", yes);
  expect(await readFile(file.absolutePath, "utf8")).toBe("initial\n");
  await ops.checkout("new");
  await ops.revert("new", yes);
  expect(await ops.tracked()).toEqual(["base"]);
  expect((await inspect("new")).local).toBeUndefined();
  await expect(ops.revert("untracked", yes)).rejects.toThrow(/tracked/);
});

it("deletes against the recorded revision or pre-confirmation HEAD, never a newer object", async () => {
  await put("remote");
  await expect(
    ops.delete("remote", () => put("remote", "newer")),
  ).rejects.toThrow(/conflict/);
  expect((await read("remote"))?.toString()).toBe("newer");
  const file = await ops.checkout("remote");
  await put("remote", "newer still");
  await expect(ops.delete("remote", yes)).rejects.toThrow(/conflict/);
  expect(await readFile(file.absolutePath, "utf8")).toBe("newer");
  await ops.checkout("remote");
  await expect(
    ops.delete("remote", () => writeFile(file.absolutePath, "local")),
  ).rejects.toThrow(/changed/);
  const confirm = vi.fn(yes);
  await expect(ops.delete("remote", confirm)).rejects.toThrow(/Local changes/);
  expect(confirm).not.toHaveBeenCalled();
  expect((await read("remote"))?.toString()).toBe("newer still");
  await ops.revert("remote", yes);
  expect(await ops.delete("remote", confirm)).toContain("retained");
  expect(await readFile(file.absolutePath, "utf8")).toBe("newer still");
  expect(await ops.status(true)).toMatchObject([{ state: "remote-deleted" }]);
  expect(await read("remote")).toBeUndefined();
});

it("reports successful remote mutations separately from failed local bookkeeping", async () => {
  const file = await ops.checkout("new");
  const broken = new DataOperations(store, (operation) =>
    run((ws) =>
      operation({
        ...ws,
        async record() {
          throw new Error("disk full");
        },
      }),
    ),
  );
  await expect(broken.commit(file.path)).rejects.toThrow(/Remote committed/);
  expect(await read(file.path)).toEqual(Buffer.alloc(0));
  expect((await ops.status(true))[0]?.state).toBe("conflict");

  await put("existing");
  const checked = await ops.checkout("existing");
  const remove = store.removeData.bind(store);
  vi.spyOn(store, "removeData").mockImplementationOnce(async (...args) => {
    await writeFile(checked.absolutePath, "keep this");
    return remove(...args);
  });
  await expect(ops.delete(checked.path, yes)).resolves.toContain("retained");
  expect(await read(checked.path)).toBeUndefined();
  expect(await readFile(checked.absolutePath, "utf8")).toBe("keep this");
});
