import { createHash } from "node:crypto";
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  readdir,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { afterEach, beforeEach, expect, it } from "vitest";
import { withWorkspace } from "../src/cli/data-workspace.js";
import { changeWorkFile, temporary } from "../src/cli/data-fs.js";
import type { Workspace } from "../src/cli/data-contract.js";

let dir: string, root: string, work: string, objects: string, index: string;
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "bbs-data-")));
  root = join(dir, ".bbs", "data-workspace", "a".repeat(64));
  work = join(root, "work");
  objects = join(root, "snapshots");
  index = join(root, "index.json");
});
afterEach(async () => rm(dir, { recursive: true, force: true }));

const bytes = Buffer.from([0, 255, 42]);
const revision = { etag: '"abc-2"', versionId: "123" };
const attributes = {
  metadata: { author: "editor" },
  expires: new Date("2028-01-01T00:00:00Z"),
};

async function seed(ws: Workspace, path = "base") {
  const snapshot = await ws.stage(
    Readable.from([bytes.subarray(0, 1), bytes.subarray(1)]),
  );
  await ws.restore(await ws.inspect(path), snapshot);
  await ws.record(path, { ...snapshot, attributes, revision });
  return snapshot;
}

it("round trips binary data and typed metadata, unions missing tracked and untracked paths", async () => {
  const snapshot = await withWorkspace(root, (ws) => seed(ws, "tree/base"));
  expect(snapshot).toEqual({
    sha256: createHash("sha256").update(bytes).digest("hex"),
    size: 3,
  });
  await unlink(join(work, "tree/base"));
  await writeFile(join(work, "other"), "new");
  await withWorkspace(root, async (ws) => {
    expect(await ws.paths()).toEqual(["other", "tree/base"]);
    const file = await ws.inspect("tree/base");
    expect(file.local).toBeUndefined();
    expect(file.baseline).toEqual({ ...snapshot, revision, attributes });
    await ws.restore(file, snapshot);
    expect(await readFile(file.absolutePath)).toEqual(bytes);
    await ws.discard(await ws.inspect(file.path));
    expect(await ws.paths()).toContain(file.path);
    await ws.record(file.path, undefined);
    expect(await ws.paths()).toEqual(["other"]);
  });
  expect(await readdir(objects)).toEqual([]);
  expect(await readdir(join(work, "tree"))).toEqual([]);
});

it("captures independent bytes, drops unused snapshots and retains shared baselines", async () => {
  const base = await withWorkspace(root, async (ws) => {
    const value = await seed(ws);
    await ws.record("second", { ...value, attributes: {} });
    await ws.record("base", undefined);
    const file = await ws.inspect("base");
    await writeFile(file.absolutePath, "draft");
    const copy = await ws.capture(await ws.inspect("base"));
    await writeFile(file.absolutePath, "again");
    expect((await buffer(await ws.open(copy))).toString()).toBe("draft");
    expect(await buffer(await ws.open(value))).toEqual(bytes);
    return value;
  });
  expect(await readdir(objects)).toEqual([base.sha256]);
  await withWorkspace(root, async (ws) => {
    expect((await ws.inspect("base")).baseline).toBeUndefined();
    expect((await ws.inspect("second")).baseline).toEqual({
      ...base,
      attributes: {},
    });
  });
});

it("refuses changes since inspection, even absent-to-present, and detects corrupt snapshots", async () => {
  await withWorkspace(root, async (ws) => {
    const missing = await ws.inspect("base");
    const value = await seed(ws);
    await expect(ws.restore(missing, value)).rejects.toThrow(/changed/);
    const file = await ws.inspect("base");
    await writeFile(file.absolutePath, "new");
    await expect(ws.capture(file)).rejects.toThrow(/changed/);
    await expect(ws.restore(file, value)).rejects.toThrow(/changed/);
    await expect(ws.discard(file)).rejects.toThrow(/changed/);
    await writeFile(join(objects, value.sha256), "bad");
    await expect(ws.open(value)).rejects.toThrow(/corrupt/);
    await expect(ws.restore(await ws.inspect("base"), value)).rejects.toThrow(
      /corrupt/,
    );
    await expect(ws.stage(Readable.from(bytes))).rejects.toThrow(/corrupt/);
    expect(await readFile(file.absolutePath, "utf8")).toBe("new");
  });
});

it("rejects case, normalization and directory/file collisions, even without local copies", async () => {
  await withWorkspace(root, async (ws) => {
    const value = await ws.stage(Readable.from(bytes));
    await ws.record("Café/x", { ...value, attributes: {} });
    await ws.record("Straße", { ...value, attributes: {} });
    await expect(ws.inspect("STRAẞE")).rejects.toThrow(/collision/);
    for (const path of [
      "Café",
      "café/y",
      "Cafe\u0301/x",
      "Café/X",
      "Café/x/y",
      "../outside",
      "dir/NUL",
    ]) {
      await expect(ws.inspect(path)).rejects.toThrow();
    }
    await mkdir(join(work, "Folder"));
    await expect(ws.inspect("folder/no-file")).rejects.toThrow();
    await mkdir(join(work, "café"));
    await expect(ws.paths()).rejects.toThrow(/collision/);
  });
});

it("reserves only the edited path across workspace callbacks, without blocking inspection", async () => {
  const release = await withWorkspace(root, async (ws) => {
    await seed(ws);
    return ws.reserveEdit("base");
  });
  await withWorkspace(root, async (ws) => {
    expect(await ws.paths()).toEqual(["base"]);
    const file = await ws.inspect("base");
    expect(file.local?.size).toBe(bytes.length);
    await expect(ws.reserveEdit(file.path)).rejects.toThrow(/reserved/);
    await expect(ws.discard(file)).rejects.toThrow(/reserved/);
    await expect(ws.restore(file, file.baseline!)).rejects.toThrow(/reserved/);
    await seed(ws, "another");
  });
  await release();
  await release();
  await withWorkspace(root, async (ws) => {
    await ws.discard(await ws.inspect("base"));
    expect((await ws.inspect("base")).local).toBeUndefined();
  });
});

it("never breaks abandoned reservations or lets a stale release clear a newer one", async () => {
  const acquire = () => withWorkspace(root, (ws) => ws.reserveEdit("base"));
  const stale = await acquire();
  const marker = (await readdir(root)).find((name) =>
    name.startsWith(".edit-"),
  )!;
  await expect(acquire()).rejects.toThrow(/reserved/);
  // Simulate manual recovery of an abandoned reservation.
  await rm(join(root, marker), { recursive: true });
  const active = await acquire();
  await expect(stale()).rejects.toThrow(/Unsafe/);
  await expect(acquire()).rejects.toThrow(/reserved/);
  await active();
  await symlink(dir, join(root, marker), "junction");
  await expect(acquire()).rejects.toThrow(/reserved/);
});

it("installs absent working files exclusively even after the last preflight check", async () => {
  await withWorkspace(root, async (ws) => {
    const file = await ws.inspect("raced");
    await expect(
      temporary(root, async (handle, install) => {
        await handle.writeFile(bytes);
        await handle.close();
        return changeWorkFile(root, file.absolutePath, file.local, async () => {
          await writeFile(file.absolutePath, "racer");
          await install(file.absolutePath, true);
        });
      }),
    ).rejects.toThrow(/exists/);
    expect(await readFile(file.absolutePath, "utf8")).toBe("racer");
  });
});

it("verifies the moved file before discard or replacement and restores it on failure", async () => {
  await withWorkspace(root, async (ws) => {
    await seed(ws);
    const file = await ws.inspect("base");
    await writeFile(file.absolutePath, "changed just before move");
    await expect(
      changeWorkFile(root, file.absolutePath, file.local),
    ).rejects.toThrow(/changed/);
    const updated = await ws.inspect("base");
    await expect(
      changeWorkFile(root, file.absolutePath, updated.local, async () => {
        throw new Error("install failed");
      }),
    ).rejects.toThrow(/install failed/);
    expect(await readFile(file.absolutePath, "utf8")).toBe(
      "changed just before move",
    );
    expect(
      (await readdir(root)).some((name) => name.startsWith(".recovery-")),
    ).toBe(false);
  });
});

it("retains both versions with recovery instructions if the destination is recreated during replacement", async () => {
  await withWorkspace(root, async (ws) => {
    await seed(ws);
    const file = await ws.inspect("base");
    await expect(
      temporary(root, async (handle, install) => {
        await handle.writeFile("replacement");
        await handle.close();
        return changeWorkFile(root, file.absolutePath, file.local, async () => {
          await writeFile(file.absolutePath, "racer", { flag: "wx" });
          await install(file.absolutePath, true);
        });
      }),
    ).rejects.toThrow(/\.recovery-.*original/);
    expect(await readFile(file.absolutePath, "utf8")).toBe("racer");
  });
  const recovery = (await readdir(root)).find((name) =>
    name.startsWith(".recovery-"),
  )!;
  expect(await readFile(join(root, recovery, "original"))).toEqual(bytes);
  expect(await readFile(join(root, recovery, "path.txt"), "utf8")).toBe(
    join("work", "base"),
  );
});

it("retains late writes to the displaced inode during successful installation", async () => {
  await withWorkspace(root, async (ws) => {
    await seed(ws);
    const file = await ws.inspect("base");
    await expect(
      changeWorkFile(root, file.absolutePath, file.local, async () => {
        const recovery = (await readdir(root)).find((name) =>
          name.startsWith(".recovery-"),
        )!;
        await writeFile(join(root, recovery, "original"), "late save");
        await writeFile(file.absolutePath, "installed", { flag: "wx" });
      }),
    ).rejects.toThrow(/manual recovery/);
    const recovery = (await readdir(root)).find((name) =>
      name.startsWith(".recovery-"),
    )!;
    expect(await readFile(join(root, recovery, "original"), "utf8")).toBe(
      "late save",
    );
    expect(await readFile(file.absolutePath, "utf8")).toBe("installed");
  });
});

it("refuses a manifest moved to another storage location", async () => {
  await withWorkspace(root, seed);
  const other = join(dir, "other");
  await mkdir(other);
  await writeFile(join(other, "index.json"), await readFile(index));
  await expect(withWorkspace(other, seed)).rejects.toThrow(/another storage/);
});

it("holds the exclusive lock, releases on failure but never breaks abandoned locks", async () => {
  await expect(
    withWorkspace(root, async (ws) => {
      await expect(withWorkspace(root, seed)).rejects.toThrow(/locked/);
      await ws.stage(Readable.from(bytes));
      async function* broken() {
        yield bytes;
        throw new Error("interrupted");
      }
      await ws.stage(Readable.from(broken()));
    }),
  ).rejects.toThrow(/interrupted/);
  expect(await readdir(objects)).toEqual([]);
  expect((await readdir(root)).sort()).toEqual(["snapshots", "work"]);
  await mkdir(join(root, "lock"));
  await expect(withWorkspace(root, seed)).rejects.toThrow(/locked/);
});

it.each([".bbs", "work", "snapshots", "index.json", "lock"])(
  "refuses links at %s",
  async (name) => {
    const target = join(dir, "outside");
    await mkdir(target);
    if (name !== ".bbs") await mkdir(root, { recursive: true });
    await symlink(target, join(name === ".bbs" ? dir : root, name), "junction");
    await expect(withWorkspace(root, seed)).rejects.toThrow();
    expect(await readdir(target)).toEqual([]);
  },
);

it("rechecks links during operations, including hardlinks, rather than trusting absolutePath", async () => {
  const outside = join(dir, "outside");
  await writeFile(outside, bytes);
  await withWorkspace(root, async (ws) => {
    const value = await seed(ws);
    const file = await ws.inspect("base");
    const missing = await ws.inspect("alias/other");
    await symlink(dir, join(work, "alias"), "junction");
    await expect(ws.restore(missing, value)).rejects.toThrow();
    await expect(ws.paths()).rejects.toThrow();
    await unlink(file.absolutePath);
    await link(outside, file.absolutePath);
    await expect(ws.capture(file)).rejects.toThrow();
    await expect(ws.discard(file)).rejects.toThrow();
    await expect(ws.restore(file, value)).rejects.toThrow();
    await unlink(join(objects, value.sha256));
    await link(outside, join(objects, value.sha256));
    await expect(ws.open(value)).rejects.toThrow();
    await unlink(index);
    await link(outside, index);
    await expect(ws.record("other", undefined)).rejects.toThrow();
    await unlink(index);
  });
  expect(await readFile(outside)).toEqual(bytes);
});

it("fails closed on invalid metadata and preserves previous bytes on rejected writes", async () => {
  const snapshot = await withWorkspace(root, seed);
  const original = await readFile(index, "utf8");
  await withWorkspace(root, async (ws) => {
    await expect(
      ws.record("base", { ...snapshot, attributes, revision: { etag: "*" } }),
    ).rejects.toThrow();
    await expect(
      ws.open({ ...snapshot, sha256: "../index.json" }),
    ).rejects.toThrow();
  });
  expect(await readFile(index, "utf8")).toBe(original);
  for (const [from, to] of [
    [attributes.expires.toISOString(), "2028-02-31T00:00:00Z"],
    [snapshot.sha256, "../work"],
    ["abc-2", "*"],
  ] as const) {
    await writeFile(index, original.replace(from, to));
    await expect(withWorkspace(root, seed)).rejects.toThrow(/metadata/);
  }
});
