import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createProgram } from "../src/cli/program.js";
import { MemoryStore } from "../src/storage/memory.js";

// Never open an interactive prompt, even when Vitest inherits a TTY.
vi.mock("@inquirer/prompts", () => ({ confirm: async () => false }));

beforeEach(async () => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "bbs-data-")));
  vi.spyOn(process, "cwd").mockReturnValue(cwd);
  return () => rm(cwd, { recursive: true, force: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function fixture() {
  const store = new MemoryStore();
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});

  // Each command must rediscover its baseline on disk, not in the parser.
  async function run(...args: string[]) {
    log.mockClear();
    await createProgram(() => store).parseAsync(["data", ...args], {
      from: "user",
    });
  }
  function output(): unknown {
    expect(log).toHaveBeenCalledTimes(1);
    return JSON.parse(log.mock.calls[0]![0]);
  }
  async function json(...args: string[]) {
    await run(...args);
    return output();
  }
  async function checkout(path: string, state = "clean") {
    const row = await json("checkout", path, "--json");
    expect(row).toEqual({ path, state, absolutePath: expect.any(String) });
    const { absolutePath } = row as { absolutePath: string };
    expect(isAbsolute(absolutePath)).toBe(true);
    return absolutePath;
  }
  async function put(path: string, value: string) {
    const bytes = Buffer.from(value);
    const previous = await store.headData(path);
    const saved = await store.writeData(
      path,
      Readable.from(bytes),
      bytes.length,
      {},
      previous?.etag,
    );
    expect(saved).toBeTruthy();
  }
  async function remote(path: string) {
    const file = await store.readData(path);
    return file && text(file.body);
  }
  return { store, run, json, output, checkout, put, remote, error };
}

it.each(["checkout", "commit"])(
  "requires exactly one selection for %s",
  async (command) => {
    const { run } = fixture();
    await expect(run(command)).rejects.toThrow(/one data path or --all/);
    await expect(run(command, "note", "--all")).rejects.toThrow(
      /one data path or --all/,
    );
  },
);

it("lists by prefix, streams exact bytes and checks out nested paths", async () => {
  const { json, run, put } = fixture();
  await put("notes/a b", "π\0\n");
  await put("other", "outside");
  expect(await json("list", "notes/", "--json")).toEqual([
    { path: "notes/a b", size: 4, modified: expect.any(String) },
  ]);
  const stdout = new PassThrough();
  const io: { readonly stdout: NodeJS.WritableStream } = process;
  const capture = vi.spyOn(io, "stdout", "get").mockReturnValue(stdout);
  await run("show", "notes/a b");
  capture.mockRestore();
  expect(stdout.read()).toEqual(Buffer.from("π\0\n"));
  expect(stdout.writableEnded).toBe(false);
  stdout.destroy();

  const rows = (await json("checkout", "--all", "--json")) as {
    absolutePath: string;
  }[];
  expect(rows).toEqual([
    { path: "notes/a b", state: "clean", absolutePath: expect.any(String) },
    { path: "other", state: "clean", absolutePath: expect.any(String) },
  ]);
  expect(await readFile(rows[0]!.absolutePath, "utf8")).toBe("π\0\n");
  expect(await json("status", "--json")).toEqual(
    ["notes/a b", "other"].map((path) => ({
      path,
      state: "clean",
      localState: "clean",
      remoteChecked: false,
    })),
  );
});

it("preserves dirty files and continues a bulk commit after a stale revision", async () => {
  const { put, checkout, run, output, error, json, remote } = fixture();
  await put("a", "base");
  await put("b", "base");
  const a = await checkout("a");
  const b = await checkout("b");
  await writeFile(a, "mine");
  await writeFile(b, "also mine");
  await writeFile(join(dirname(a), "extra"), "not tracked");
  await put("a", "theirs");

  await expect(run("checkout", "a")).rejects.toThrow(/overwritten/);
  await expect(run("delete", "a", "--yes")).rejects.toThrow(/Local changes/);
  await expect(run("commit", "--all")).rejects.toMatchObject({ status: 409 });
  expect(output()).toEqual([
    { path: "a", result: "failed" },
    { path: "b", result: "committed" },
  ]);
  expect(error).toHaveBeenCalledWith(expect.stringMatching(/"a": .*conflict/));
  expect(await remote("a")).toBe("theirs");
  expect(await remote("b")).toBe("also mine");
  expect(await remote("extra")).toBeUndefined();
  expect(await readFile(a, "utf8")).toBe("mine");
  expect(await json("status", "--json", "--remote")).toEqual([
    {
      path: "a",
      localState: "modified",
      state: "conflict",
      remoteChecked: true,
    },
    { path: "b", localState: "clean", state: "clean", remoteChecked: true },
    {
      path: "extra",
      localState: "untracked",
      state: "untracked",
      remoteChecked: true,
    },
  ]);
});

it("only creates explicitly named untracked files and never adopts a remote revision", async () => {
  const { put, checkout, run, json, remote } = fixture();
  const dir = dirname(await checkout("draft", "new"));
  await writeFile(join(dir, "taken"), "local");
  await writeFile(join(dir, "free"), "created");
  await put("taken", "existing");
  await expect(run("commit", "taken")).rejects.toThrow(/conflict/);
  expect(await remote("taken")).toBe("existing");
  expect(await readFile(join(dir, "taken"), "utf8")).toBe("local");
  expect(await json("commit", "free")).toEqual({
    path: "free",
    result: "committed",
  });
  expect(await remote("free")).toBe("created");
  expect(await json("commit", "free")).toEqual({
    path: "free",
    result: "unchanged",
  });
});

it("keeps status, diff and confirmed revert offline even when the remote has changed", async () => {
  const { store, put, checkout, run, json } = fixture();
  await put("note", "original\n");
  const path = await checkout("note");
  const draft = await checkout("draft", "new");
  await writeFile(path, "changed\n");
  await put("note", "newer\n");
  const requests = [
    vi.spyOn(store, "listData"),
    vi.spyOn(store, "headData"),
    vi.spyOn(store, "readData"),
    vi.spyOn(store, "writeData"),
    vi.spyOn(store, "removeData"),
  ];
  expect(await json("status")).toEqual([
    expect.objectContaining({
      path: "draft",
      state: "new",
      remoteChecked: false,
    }),
    expect.objectContaining({
      path: "note",
      state: "modified",
      remoteChecked: false,
    }),
  ]);
  const diff = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  await run("diff", "note");
  expect(diff).toHaveBeenCalledWith(
    expect.stringContaining("-original\n+changed\n"),
  );
  diff.mockRestore();
  await expect(run("revert", "note")).rejects.toThrow(/Not confirmed/);
  expect(await readFile(path, "utf8")).toBe("changed\n");
  await run("revert", "note", "--yes");
  expect(await readFile(path, "utf8")).toBe("original\n");
  await run("revert", "draft", "--yes");
  await expect(readFile(draft)).rejects.toMatchObject({ code: "ENOENT" });
  for (const request of requests) expect(request).not.toHaveBeenCalled();
});

it("requires confirmation and a matching baseline to delete, and retains the local copy", async () => {
  const { checkout, put, run, json, remote } = fixture();
  await put("note", "original");
  const path = await checkout("note");
  await expect(run("delete", "note")).rejects.toThrow(/Not confirmed/);
  expect(await remote("note")).toBe("original");
  await put("note", "updated");
  await expect(run("delete", "note", "--yes")).rejects.toThrow(/conflict/);
  expect(await remote("note")).toBe("updated");
  await checkout("note");
  await run("delete", "note", "--yes");
  expect(await remote("note")).toBeUndefined();
  expect(await readFile(path, "utf8")).toBe("updated");
  expect(await json("status", "--remote")).toEqual([
    expect.objectContaining({ path: "note", state: "remote-deleted" }),
  ]);
});

it("passes --editor through the parser and keeps unconfirmed changes locally", async () => {
  const { run, json, remote } = fixture();
  const script = join(process.cwd(), "editor script.cjs");
  await writeFile(
    script,
    `require('node:fs').writeFileSync(process.argv[2], 'draft')`,
  );
  await run(
    "edit",
    "notes/today",
    "--editor",
    `"${process.execPath}" "${script}"`,
  );
  expect(await remote("notes/today")).toBeUndefined();
  expect(await json("status")).toMatchObject([
    { path: "notes/today", state: "new" },
  ]);
  await run("commit", "notes/today");
  expect(await remote("notes/today")).toBe("draft");
});

it("never turns a LIST/GET deletion race into a new empty tracked upload", async () => {
  const { store, put, run, json } = fixture();
  await put("vanished", "original");
  const get = store.readData.bind(store);
  vi.spyOn(store, "readData").mockImplementationOnce(async (path) => {
    await store.removeData(path, (await store.headData(path))!.etag);
    return get(path);
  });
  await expect(run("checkout", "--all")).rejects.toMatchObject({ status: 409 });
  expect(await json("status")).toEqual([]);
  expect(await json("commit", "--all")).toEqual([]);
  expect(await get("vanished")).toBeUndefined();
});

it("does not interpret missing local files as remote delete requests", async () => {
  const { checkout, put, run, remote, json } = fixture();
  await put("note", "keep");
  await rm(await checkout("note"));
  await expect(run("commit", "note")).rejects.toThrow(/Missing local/);
  await expect(run("commit", "--all")).rejects.toMatchObject({ status: 409 });
  expect(await remote("note")).toBe("keep");
  expect(await json("status")).toEqual([
    expect.objectContaining({ path: "note", state: "missing" }),
  ]);
});

it("preserves working bytes and the prior baseline after storage failures", async () => {
  const { store, put, checkout, run, remote } = fixture();
  await put("note", "base");
  const path = await checkout("note");
  vi.spyOn(store, "readData").mockRejectedValueOnce(
    new Error("download failed"),
  );
  await expect(run("checkout", "note")).rejects.toThrow("download failed");
  expect(await readFile(path, "utf8")).toBe("base");
  await writeFile(path, "draft");
  vi.spyOn(store, "writeData").mockRejectedValueOnce(
    new Error("upload failed"),
  );
  await expect(run("commit", "note")).rejects.toThrow("upload failed");
  expect(await readFile(path, "utf8")).toBe("draft");
  expect(await remote("note")).toBe("base");
  await run("revert", "note", "--yes");
  expect(await readFile(path, "utf8")).toBe("base");
});

it("isolates two instances using the same cwd and data path", async () => {
  const first = fixture();
  await first.put("note", "first");
  const a = await first.checkout("note");
  await writeFile(a, "private draft");
  const second = fixture();
  expect(await second.json("status")).toEqual([]);
  await second.put("note", "second");
  const b = await second.checkout("note");
  expect(b).not.toBe(a);
  expect(await readFile(b, "utf8")).toBe("second");
  expect(await readFile(a, "utf8")).toBe("private draft");
});
