import { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import { expect, it, vi } from "vitest";
import { MemoryStore } from "../src/storage/memory.js";
import { S3Store } from "../src/storage/s3.js";

const path = "notes/Café 100% #1.txt";
const location = { Bucket: "private", Key: `root/data/${path}` };
const attributes = {
  contentType: "text/plain; charset=utf-8",
  cacheControl: "private",
  contentDisposition: "attachment",
  contentLanguage: "fr",
  contentEncoding: "identity",
  expires: new Date("2030-01-01"),
  metadata: { owner: "sysop" },
};
const headers = {
  ContentType: attributes.contentType,
  CacheControl: attributes.cacheControl,
  ContentDisposition: attributes.contentDisposition,
  ContentLanguage: attributes.contentLanguage,
  ContentEncoding: attributes.contentEncoding,
  Expires: attributes.expires,
  Metadata: attributes.metadata,
};

async function collect<T>(items: AsyncIterable<T>) {
  const result: T[] = [];
  for await (const item of items) result.push(item);
  return result;
}

function mockS3() {
  const send = vi.fn();
  const store = new S3Store({ send } as unknown as S3Client, "private", "root");
  return { send, store };
}

it("atomically creates and replaces data, isolates metadata and survives late stream failure", async () => {
  const store = new MemoryStore();
  const source = structuredClone(attributes);
  const race = async (etag?: string) => {
    const results = await Promise.all(
      ["a", "b"].map((value) =>
        store.writeData(path, Readable.from(value), 1, source, etag),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    const current = (await store.headData(path))!;
    expect(current).toEqual(results.find(Boolean));
    return current.etag;
  };
  const first = await race();
  await race(first);
  source.metadata.owner = "other";
  const read = (await store.readData(path))!;
  expect(read.attributes).toEqual(attributes);
  read.attributes.metadata!.owner = "other";
  const broken = Readable.from(
    (async function* () {
      yield "x";
      throw new Error("disconnected");
    })(),
  );
  await expect(store.writeData(path, broken, 1, {}, read.etag)).rejects.toThrow(
    "disconnected",
  );
  expect(await store.removeData(path, first)).toBe(false);
  const intact = (await store.readData(path))!;
  expect(intact.attributes).toEqual(attributes);
  expect(await text(intact.body)).toBe(await text(read.body));
  expect(await collect(store.listData("notes/"))).toEqual([
    { path, size: 1, modified: expect.any(Date) },
  ]);
  expect(await collect(store.list(""))).toMatchObject([
    { key: `data/${path}` },
  ]);
  expect(await store.removeData(path, read.etag)).toBe(true);
  expect(await store.headData(path)).toBeUndefined();
  expect(await store.readData(path)).toBeUndefined();
});

it("rejects unsafe paths, wildcard revisions and oversized physical keys before I/O", async () => {
  const s3 = mockS3();
  for (const store of [s3.store, new MemoryStore()]) {
    await expect(store.readData("../config/system.json")).rejects.toThrow();
    await expect(store.headData("/escape")).rejects.toThrow();
    await expect(store.removeData("a/../b", '"a"')).rejects.toThrow();
    await expect(
      store.writeData("a\\b", Readable.from([]), 0, {}),
    ).rejects.toThrow();
    await expect(collect(store.listData("../"))).rejects.toThrow();
    await expect(store.removeData(path, "*")).rejects.toThrow();
    await expect(
      store.writeData(path, Readable.from([]), 0, {}, "*"),
    ).rejects.toThrow();
  }
  const large = Array(4).fill("é".repeat(127)).join("/");
  await expect(s3.store.headData(large)).rejects.toThrow("too long");
  expect(s3.send).not.toHaveBeenCalled();
});

it("lists data pages verbatim for diagnostics but skips markers and rejects out-of-prefix results", async () => {
  const { send, store } = mockS3();
  const modified = new Date();
  const item = {
    Key: location.Key,
    Size: 7,
    LastModified: modified,
    ETag: '"v"',
  };
  send
    .mockResolvedValueOnce({
      Contents: [{ ...item, Key: "root/data/notes/" }, item],
      IsTruncated: true,
      NextContinuationToken: "a+/=",
    })
    .mockResolvedValueOnce({
      Contents: [{ ...item, Key: "root/data/notes/CON" }],
    })
    .mockResolvedValueOnce({ Contents: [item] })
    .mockResolvedValueOnce({ Contents: [{ ...item, Key: "root/config/a" }] });
  expect(await collect(store.listData("notes/"))).toEqual([
    { path, size: 7, modified },
    { path: "notes/CON", size: 7, modified },
  ]);
  expect(send.mock.calls[0]![0]).toBeInstanceOf(ListObjectsV2Command);
  expect(send.mock.calls[1]![0].input).toEqual({
    Bucket: "private",
    Prefix: "root/data/notes/",
    ContinuationToken: "a+/=",
  });
  expect(await collect(store.list(""))).toEqual([
    { key: `data/${path}`, etag: item.ETag, modified },
  ]);
  await expect(collect(store.listData(""))).rejects.toThrow("Malformed");
});

it("round-trips attributes and version IDs, returning only the confirmed conditional PUT revision", async () => {
  const { send, store } = mockS3();
  const previous = { ETag: '"old"', VersionId: "one" };
  send
    .mockResolvedValueOnce(previous)
    .mockResolvedValueOnce({
      ...previous,
      ...headers,
      Body: Readable.from("ok"),
    })
    .mockImplementationOnce(async ({ input }) => {
      expect(await text(input.Body)).toBe("ok");
      return { ETag: '"new"', VersionId: "two" };
    })
    .mockResolvedValueOnce({});
  expect(await store.headData(path)).toEqual({
    etag: previous.ETag,
    versionId: "one",
  });
  const read = (await store.readData(path))!;
  expect(read).toMatchObject({
    etag: previous.ETag,
    versionId: "one",
    attributes,
  });
  expect(
    await store.writeData(path, read.body, 2, read.attributes, read.etag),
  ).toEqual({ etag: '"new"', versionId: "two" });
  expect(await store.removeData(path, '"new"')).toBe(true);
  const commands = send.mock.calls.map(([command]) => command);
  expect(commands.map((command) => command.constructor)).toEqual([
    HeadObjectCommand,
    GetObjectCommand,
    PutObjectCommand,
    DeleteObjectCommand,
  ]);
  expect(commands.map((command) => command.input)).toEqual([
    location,
    location,
    {
      ...location,
      ...headers,
      Body: expect.any(Readable),
      ContentLength: 2,
      IfMatch: previous.ETag,
    },
    { ...location, IfMatch: '"new"' },
  ]);
});

it("does not replay conflicts, missing confirmations or ambiguous failures", async () => {
  const { send, store } = mockS3();
  send
    .mockRejectedValueOnce({ $metadata: { httpStatusCode: 409 } })
    .mockRejectedValueOnce({ name: "PreconditionFailed" })
    .mockRejectedValueOnce({ $metadata: { httpStatusCode: 412 } })
    .mockResolvedValueOnce({ VersionId: "no-etag" })
    .mockRejectedValueOnce(new Error("lost response"));
  const write = (etag?: string) =>
    store.writeData(path, Readable.from([]), 0, {}, etag);
  expect(await write()).toBe(false);
  expect(send.mock.calls[0]![0].input).toMatchObject({
    ...location,
    IfNoneMatch: "*",
    ContentLength: 0,
  });
  expect(await write('"old"')).toBe(false);
  expect(await store.removeData(path, '"old"')).toBe(false);
  await expect(write()).rejects.toThrow("revision");
  await expect(write()).rejects.toThrow("lost response");
  expect(send).toHaveBeenCalledTimes(5);
});

it("distinguishes absent objects from missing buckets and access failures", async () => {
  const { send, store } = mockS3();
  for (const read of [() => store.readData(path), () => store.headData(path)]) {
    send
      .mockRejectedValueOnce({ name: "NoSuchKey" })
      .mockRejectedValueOnce({
        name: "NotFound",
        $metadata: { httpStatusCode: 404 },
      })
      .mockRejectedValueOnce({
        name: "NoSuchBucket",
        $metadata: { httpStatusCode: 404 },
      })
      .mockRejectedValueOnce({
        name: "AccessDenied",
        $metadata: { httpStatusCode: 403 },
      });
    expect(await read()).toBeUndefined();
    expect(await read()).toBeUndefined();
    await expect(read()).rejects.toMatchObject({ name: "NoSuchBucket" });
    await expect(read()).rejects.toMatchObject({ name: "AccessDenied" });
  }
});
