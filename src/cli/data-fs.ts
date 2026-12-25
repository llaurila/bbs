import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  link,
  lstat,
  mkdir,
  open,
  rename,
  rmdir,
  unlink,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Fault } from "../core/store.js";
import type { Snapshot } from "./data-contract.js";

export function unsafe(): never {
  throw new Fault(409, "Unsafe or changed data workspace entry");
}

export async function lookup(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

// Never use recursive mkdir: it follows links (including Windows junctions).
export async function directory(
  path: string,
  create = false,
): Promise<boolean> {
  const parent = dirname(path);
  if (parent !== path && !(await directory(parent, create))) return false;
  let stat = await lookup(path);
  if (!stat && create) {
    try {
      await mkdir(path, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    stat = await lstat(path);
  }
  if (stat && !stat.isDirectory()) unsafe();
  return !!stat;
}

export async function regular(path: string) {
  if (!(await directory(dirname(path)))) return;
  const stat = await lookup(path);
  if (stat && (!stat.isFile() || stat.nlink !== 1)) unsafe();
  return stat;
}

export async function reader(path: string) {
  const before = await regular(path);
  if (!before) return;
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const now = await handle.stat();
    if (
      !now.isFile() ||
      now.nlink !== 1 ||
      now.dev !== before.dev ||
      now.ino !== before.ino
    )
      unsafe();
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export async function digest(
  handle: FileHandle,
  path: string,
): Promise<Snapshot> {
  const before = await handle.stat();
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(64 * 1024);
  let size = 0;
  for (;;) {
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, size);
    if (!bytesRead) break;
    hash.update(buffer.subarray(0, bytesRead));
    size += bytesRead;
  }
  const now = await regular(path);
  if (
    !now ||
    now.dev !== before.dev ||
    now.ino !== before.ino ||
    now.ctimeMs !== before.ctimeMs ||
    now.size !== size
  )
    unsafe();
  return { size, sha256: hash.digest("hex") };
}

export function check(
  actual: Snapshot | undefined,
  expected: Snapshot | undefined,
) {
  if (actual?.sha256 !== expected?.sha256 || actual?.size !== expected?.size)
    throw new Fault(
      409,
      "Local data changed or snapshot corrupt; inspect again",
    );
}

// Only link within the same filesystem. The short-lived second name lets us
// publish a complete file without ever replacing an intervening creation.
async function createOnly(source: string, destination: string) {
  if (!(await directory(dirname(destination)))) unsafe();
  try {
    await link(source, destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new Fault(409, "Local data changed; destination already exists");
    throw error;
  }
  await unlink(source);
}

async function verifyDisplaced(path: string, expected: Snapshot) {
  const handle = await reader(path);
  if (!handle) unsafe();
  try {
    check(await digest(handle, path), expected);
  } finally {
    await handle.close();
  }
}

// The preliminary inspect is not a CAS: an external editor can save again
// immediately afterwards. Move first, then validate what was actually moved.
// Never recursively remove a recovery directory, even on an error path.
export async function changeWorkFile(
  root: string,
  path: string,
  expected: Snapshot | undefined,
  publish?: () => Promise<void>,
) {
  if (!expected) return publish?.();
  if (!(await directory(root))) unsafe();
  const name = `.recovery-${randomUUID()}`;
  const recovery = join(root, name);
  const saved = join(recovery, "original");
  const note = join(recovery, "path.txt");
  await mkdir(recovery, { mode: 0o700 });
  await writeFile(note, relative(root, path), { flag: "wx", mode: 0o600 });
  try {
    if (!(await regular(path))) unsafe();
    await rename(path, saved);
    try {
      await verifyDisplaced(saved, expected);
      if (publish) {
        await publish();
        // An editor with a previously open descriptor may have written
        // during publication, even though the old name no longer exists.
        await verifyDisplaced(saved, expected);
      } else if (await lookup(path)) unsafe();
      await unlink(saved);
    } catch (error) {
      try {
        if (!(await regular(saved))) unsafe();
        await createOnly(saved, path);
      } catch {
        throw new Fault(
          409,
          `Local data changed; inspect workspace ${name}/original and path.txt before manual recovery`,
        );
      }
      throw error;
    }
  } finally {
    if ((await directory(recovery)) && !(await lookup(saved))) {
      await unlink(note);
      await rmdir(recovery);
    }
  }
}

// Temp files live outside the editable tree, on the same filesystem. A
// failed publication never truncates an existing file or leaves a partial one.
export async function temporary<T>(
  root: string,
  publish: (
    handle: FileHandle,
    install: (destination: string, exclusive?: boolean) => Promise<void>,
  ) => Promise<T>,
) {
  if (!(await directory(root))) unsafe();
  const path = join(root, `.tmp-${randomUUID()}`);
  const handle = await open(path, "wx", 0o600);
  try {
    const created = await handle.stat();
    return await publish(handle, async (destination, exclusive = false) => {
      const now = await regular(path);
      if (!now || now.dev !== created.dev || now.ino !== created.ino) unsafe();
      if (exclusive) await createOnly(path, destination);
      else await rename(path, destination);
    });
  } finally {
    await handle.close();
    if (await regular(path)) await unlink(path);
  }
}

export async function writeStream(
  handle: FileHandle,
  body: Readable,
): Promise<Snapshot> {
  const hash = createHash("sha256");
  let size = 0;
  const measure = new Transform({
    transform(chunk: Buffer, _, done) {
      hash.update(chunk);
      size += chunk.length;
      done(null, chunk);
    },
  });
  await pipeline(body, measure, handle.createWriteStream());
  return { size, sha256: hash.digest("hex") };
}
