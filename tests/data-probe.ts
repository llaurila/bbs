import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { expect } from "vitest";
import type { DataStore } from "../src/core/store.js";

export async function collect<T>(entries: AsyncIterable<T>) {
  const result: T[] = [];
  for await (const entry of entries) result.push(entry);
  return result;
}

// Call only on a fresh, isolated test prefix. Never drop an object on cleanup
// unless this invocation received its current revision from a successful PUT.
export async function probeData(store: DataStore) {
  const path = "Artwork/café + 1.bin";
  const bytes = Buffer.from([0, 255, 13, 10, 239, 187, 191]);
  const attributes = {
    contentType: "application/x-test",
    metadata: { note: "test" },
  };
  const write = (data: Buffer, etag?: string) =>
    store.writeData(path, Readable.from(data), data.length, attributes, etag);
  expect(await collect(store.listData(""))).toEqual([]);
  expect(await store.readData(path)).toBeUndefined();
  const first = await write(bytes);
  if (!first) throw Error("Initial create failed");
  let current = first;
  try {
    expect(await write(bytes)).toBe(false);
    expect(await collect(store.listData("Artwork/"))).toMatchObject([
      { path, size: bytes.length },
    ]);
    const read = await store.readData(path);
    expect(await buffer(read!.body)).toEqual(bytes);
    expect(read).toMatchObject({ ...first, attributes });
    const second = await write(Buffer.alloc(0), first.etag);
    if (!second) throw Error("Replacement failed");
    current = second;
    expect(await write(bytes, first.etag)).toBe(false);
    expect(await store.removeData(path, first.etag)).toBe(false);
    expect(await store.headData(path)).toMatchObject(second);
  } finally {
    expect(await store.removeData(path, current.etag)).toBe(true);
  }
  expect(await store.headData(path)).toBeUndefined();
}
