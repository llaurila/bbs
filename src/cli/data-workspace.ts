import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, rmdir, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { Readable } from "node:stream";
import { z } from "zod";
import { collisionKey, dataPath } from "../core/data-path.js";
import { Fault } from "../core/store.js";
import type {
  Baseline,
  LocalFile,
  Snapshot,
  Workspace,
} from "./data-contract.js";
import {
  changeWorkFile,
  check,
  digest,
  directory,
  lookup,
  reader,
  regular,
  temporary,
  unsafe,
  writeStream,
} from "./data-fs.js";

const snapshot = z.object({
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  size: z.int().nonnegative(),
});
const header = z.string().regex(/^[^\p{Cc}\p{Cs}]*$/u);
const baseline = snapshot
  .extend({
    revision: z
      .strictObject({
        etag: z
          .string()
          .regex(/^(?:"[^"*,\s\p{Cc}\p{Cs}]+"|[^"*,\s\p{Cc}\p{Cs}]+)$/u),
        versionId: header.min(1).optional(),
      })
      .optional(),
    attributes: z.strictObject({
      contentType: header.optional(),
      cacheControl: header.optional(),
      contentDisposition: header.optional(),
      contentEncoding: header.optional(),
      contentLanguage: header.optional(),
      metadata: z
        .record(z.string().regex(/^[a-zA-Z0-9!#$%&'*+.^_`|~-]+$/), header)
        .optional(),
      expires: z
        .codec(z.iso.datetime(), z.date(), {
          decode: (value) => new Date(value),
          encode: (date) => date.toISOString(),
        })
        .optional(),
    }),
  })
  .strict();
const manifest = z.strictObject({
  version: z.literal(1),
  instance: z.string(),
  entries: z.array(z.tuple([z.string(), baseline])),
});

function valid<T>(result: z.ZodSafeParseResult<T>): T {
  if (!result.success) throw new Fault(409, "Invalid data workspace metadata");
  return result.data;
}

async function metadata(path: string) {
  const handle = await reader(path);
  if (!handle) return;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(
      await handle.readFile(),
    );
  } finally {
    await handle.close();
  }
}

// Index directory components, not just leaves. Missing tracked files still
// reserve both their spelling and their file/directory shape.
export class WorkspaceNames {
  private seen = new Map<string, string>();
  add(path: string, directory = false, reserve = true) {
    let current = "";
    for (const part of dataPath(path).split("/")) {
      current = current ? `${current}/${part}` : part;
      const key = collisionKey(current);
      const spelling = current + (directory || current !== path ? "/" : "");
      if (this.seen.has(key) && this.seen.get(key) !== spelling)
        throw new Fault(409, "Data path collision in workspace");
      if (reserve) this.seen.set(key, spelling);
    }
  }
}

async function children(parent: string) {
  if (!(await directory(parent))) return [];
  const names = await readdir(parent, { encoding: "buffer" });
  return names.map((bytes) => {
    const name = bytes.toString();
    if (!Buffer.from(name).equals(bytes)) unsafe();
    return dataPath(name);
  });
}

async function workspace(root: string) {
  const work = join(root, "work");
  const objects = join(root, "snapshots");
  const index = join(root, "index.json");
  await directory(work, true);
  await directory(objects, true);
  let raw = await metadata(index);
  const tracked = new Map<string, Baseline>();
  if (raw !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      unsafe();
    }
    const saved = valid(manifest.safeParse(parsed));
    if (saved.instance !== basename(root))
      throw new Fault(
        409,
        "Data workspace belongs to another storage location",
      );
    for (const [path, entry] of saved.entries) {
      if (tracked.has(path)) unsafe();
      tracked.set(dataPath(path), entry);
    }
  }
  const pending = new Set<string>();
  function reserved() {
    const names = new WorkspaceNames();
    for (const path of tracked.keys()) names.add(path);
    return names;
  }
  let names = reserved();

  async function paths() {
    const all = new Set(tracked.keys());
    const unique = reserved();
    async function visit(prefix: string) {
      const parent = join(work, prefix);
      for (const name of await children(parent)) {
        const path = prefix + name;
        const stat = await lstat(join(work, path));
        unique.add(path, stat.isDirectory());
        if (stat.isDirectory()) await visit(path + "/");
        else if (stat.isFile() && stat.nlink === 1) all.add(path);
        else unsafe();
      }
    }
    await visit("");
    return [...all].sort();
  }

  async function location(path: string) {
    names.add(path, false, false);
    let parent = work;
    for (const part of path.split("/")) {
      const entries = await children(parent);
      if (
        entries.some(
          (name) => name !== part && collisionKey(name) === collisionKey(part),
        )
      )
        throw new Fault(409, "Data path collision in workspace");
      parent = join(parent, part);
      // Also reject filesystem aliases not captured by Unicode folding.
      if (!entries.includes(part) && (await lookup(parent))) unsafe();
    }
    return parent;
  }

  async function inspect(path: string): Promise<LocalFile> {
    const absolutePath = await location(path);
    const handle = await reader(absolutePath);
    try {
      return {
        path,
        absolutePath,
        baseline: structuredClone(tracked.get(path)),
        local: handle && (await digest(handle, absolutePath)),
      };
    } finally {
      await handle?.close();
    }
  }

  async function unchanged(file: LocalFile) {
    const now = await inspect(file.path);
    check(now.local, file.local);
    return now.absolutePath;
  }

  async function editMarker(path: string) {
    const hash = createHash("sha256")
      .update(collisionKey(dataPath(path)))
      .digest("hex");
    const marker = join(root, `.edit-${hash}`);
    if (!(await directory(root))) unsafe();
    if (await lookup(marker))
      throw new Fault(
        409,
        `File reserved for editing; verify the editor has stopped before manually clearing .edit-${hash}`,
      );
    return marker;
  }

  async function reserveEdit(path: string) {
    await regular(await location(path));
    const marker = await editMarker(path);
    const token = join(marker, randomUUID());
    await mkdir(marker, { mode: 0o700 });
    await mkdir(token, { mode: 0o700 });
    // Release without reacquiring the workspace lock. Only our unique token
    // can be removed, so a late release cannot clear a newer editor's marker.
    async function release() {
      if (!(await directory(token))) unsafe();
      await rmdir(token);
      await rmdir(marker);
    }
    let releasing: Promise<void> | undefined;
    return () => (releasing ??= release());
  }

  function object(value: Snapshot) {
    return join(objects, valid(snapshot.safeParse(value)).sha256);
  }
  async function verified(value: Snapshot) {
    const path = object(value);
    const handle = await reader(path);
    if (!handle) throw new Fault(409, "Missing data workspace snapshot");
    try {
      check(await digest(handle, path), value);
      return handle;
    } catch (error) {
      await handle.close();
      throw error;
    }
  }
  async function open(value: Snapshot) {
    return (await verified(value)).createReadStream({ start: 0 });
  }

  async function stage(body: Readable) {
    try {
      return await temporary(root, async (handle, install) => {
        const value = await writeStream(handle, body);
        const path = object(value);
        if (await regular(path)) await (await verified(value)).close();
        else {
          await install(path);
          pending.add(value.sha256);
        }
        return value;
      });
    } finally {
      body.destroy();
    }
  }

  async function capture(file: LocalFile) {
    const handle = await reader(await location(file.path));
    if (!handle) throw new Fault(409, "Missing local data file");
    const value = await stage(handle.createReadStream());
    check(value, file.local);
    await unchanged(file);
    return value;
  }

  async function restore(file: LocalFile, value: Snapshot) {
    await editMarker(file.path);
    const path = await location(file.path);
    await directory(dirname(path), true);
    await temporary(root, async (handle, install) => {
      check(await writeStream(handle, await open(value)), value);
      await unchanged(file);
      await changeWorkFile(root, path, file.local, () => install(path, true));
    });
  }

  async function discard(file: LocalFile) {
    await editMarker(file.path);
    const path = await unchanged(file);
    await changeWorkFile(root, path, file.local);
  }

  async function record(path: string, entry?: Baseline) {
    await location(path);
    await regular(join(work, path));
    const next = new Map(tracked);
    if (entry) next.set(path, entry);
    else next.delete(path);
    const text = JSON.stringify(
      valid(
        manifest.safeEncode({
          version: 1,
          instance: basename(root),
          entries: [...next],
        }),
      ),
    );
    if (entry) await (await verified(entry)).close();
    await temporary(root, async (handle, install) => {
      await handle.writeFile(text);
      await handle.sync();
      await handle.close();
      if ((await metadata(index)) !== raw) unsafe();
      await install(index);
    });
    raw = text;
    const old = tracked.get(path);
    if (old) pending.add(old.sha256);
    if (entry) tracked.set(path, structuredClone(entry));
    else tracked.delete(path);
    names = reserved();
  }

  async function cleanup() {
    if (!pending.size || (await metadata(index)) !== raw) return;
    for (const entry of tracked.values()) pending.delete(entry.sha256);
    for (const hash of pending) {
      const path = join(objects, hash);
      if (await regular(path)) await unlink(path);
    }
  }
  return {
    api: {
      reserveEdit,
      tracked: () => [...tracked.keys()].sort(),
      paths,
      inspect,
      stage,
      open,
      capture,
      restore,
      discard,
      record,
    },
    cleanup,
  };
}

export async function withWorkspace<T>(
  root: string,
  operation: (workspace: Workspace) => Promise<T>,
): Promise<T> {
  if (!isAbsolute(root) || root !== resolve(root)) unsafe();
  await directory(root, true);
  const lock = join(root, "lock");
  try {
    await mkdir(lock, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new Fault(
        409,
        "Data workspace locked; check for another process before manually removing lock",
      );
    throw error;
  }
  const held = await lstat(lock);
  try {
    const { api, cleanup } = await workspace(root);
    try {
      return await operation(api);
    } finally {
      await cleanup();
    }
  } finally {
    if (!(await directory(lock))) unsafe();
    const current = await lstat(lock);
    if (current.dev !== held.dev || current.ino !== held.ino) unsafe();
    await rmdir(lock);
  }
}
