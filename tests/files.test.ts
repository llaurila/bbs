import { nightwireConfig } from "./config-fixture.js";
import { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { afterEach, expect, it, vi } from "vitest";
import { FileService } from "../src/core/files.js";
import { ConfigService } from "../src/core/config.js";
import { MemoryStore } from "../src/storage/memory.js";

const user = { id: "a", nickname: "Ada", lastLogin: null };
async function setup() {
  const store = new MemoryStore();
  const config = new ConfigService(store);
  await config.init(nightwireConfig());
  const areas = (await config.read()).fileAreas;
  const area = areas[0]!.id;
  const other = areas[1]!.id;
  const files = new FileService(store);
  const upload = (
    name = "Test.txt",
    size = 3,
    body = Readable.from(["a", "bc"]),
  ) => files.upload(area, user, name, "Hi", size, body);
  return { store, config, area, other, files, upload };
}
afterEach(() => vi.useRealTimers());

it("preserves a binary when its ready claim owner and metadata disagree", async () => {
  const { store, area, files, upload } = await setup();
  const { id } = await upload();
  const path = `files/${area}/names/${id.slice(0, 64)}.json`;
  const record = (await store.get<object>(path))!;
  const changed = id.slice(0, -1) + (id.endsWith("a") ? "b" : "a");
  await store.put(path, { ...record.value, id: changed }, record.etag);
  tomorrow();
  expect(await files.repair(true)).toEqual([
    expect.stringContaining("Inconsistent file claim"),
  ]);
  expect(
    await text((await store.download(`files/${area}/content/${id}`))!),
  ).toBe("abc");
});

it("does not serve or remove content through a mismatched metadata record", async () => {
  const { store, files, area, upload } = await setup();
  const first = await upload(),
    second = await upload("Second.txt");
  const path = (id: string) => `files/${area}/names/${id.slice(0, 64)}.json`;
  const original = await store.get(path(first.id)),
    replacement = await store.get(path(second.id));
  await store.put(path(first.id), replacement!.value, original!.etag);
  await expect(files.list(area)).rejects.toMatchObject({ status: 503 });
  await expect(files.delete(area, first.filename)).rejects.toMatchObject({
    status: 503,
  });
  expect(await text((await files.download(area, second.id)).body)).toBe("abc");
});
function tomorrow() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 25 * 3600000);
}

it("reserves case-insensitively across instances, scopes claims to an area, and serves only the published ID", async () => {
  const { store, area, other, upload, files } = await setup();
  const peer = new FileService(store);
  const results = await Promise.allSettled([
    upload(),
    peer.upload(area, user, "TEST.TXT", "Hi", 3, Readable.from("abc")),
  ]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(results).toContainEqual({
    status: "rejected",
    reason: expect.objectContaining({ status: 409 }),
  });
  const [file] = await peer.list(area);
  expect(file).toEqual({
    id: expect.any(String),
    filename: expect.any(String),
    size: 3,
    date: expect.any(String),
    description: "Hi",
    uploader: "Ada",
    checksum:
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  });
  expect(await text((await files.download(area, file!.id)).body)).toBe("abc");
  await peer.upload(other, user, "test.txt", "", 0, Readable.from([]));
  await expect(files.download(other, file!.id)).rejects.toMatchObject({
    status: 404,
  });
  await peer.delete(area, "test.TXT");
  const replacement = await upload();
  expect(replacement.id).not.toBe(file!.id);
  await expect(files.download(area, file!.id)).rejects.toMatchObject({
    status: 404,
  });
  tomorrow();
  expect(await files.repair()).toEqual([]);
});

it("rejects unsafe names, descriptions, invalid lengths and extension policy violations before storage", async () => {
  const { store, area, config, upload, files } = await setup();
  const put = vi.spyOn(store, "upload");
  for (const name of [
    "",
    "x\\y",
    "../a",
    "x\r\ny",
    "a/b",
    "a%2fb",
    ".htaccess",
    "a.",
    "nul.zip",
    'x"y',
    "x:ads",
    "a".repeat(129),
  ])
    await expect(upload(name)).rejects.toMatchObject({ status: 400 });
  for (const size of [-1, Infinity, 1.5])
    await expect(upload(undefined, size)).rejects.toMatchObject({
      status: 400,
    });
  await expect(
    files.upload(area, user, "x", "bad\n", 0, Readable.from([])),
  ).rejects.toMatchObject({ status: 400 });
  await config.update((c) => ({
    ...c,
    maxUploadBytes: 3,
    allowedExtensions: ["txt", "js"],
    blockedExtensions: ["js"],
  }));
  await expect(upload("big.txt", 4)).rejects.toMatchObject({ status: 413 });
  for (const name of ["a.TxT.Js", "a.exe", "README"])
    await expect(upload(name)).rejects.toMatchObject({ status: 400 });
  expect(put).not.toHaveBeenCalled();
  await upload("README.TXT");
});

it("checks actual bytes and clean EOF; failed streams release the reservation", async () => {
  const { upload, files, area } = await setup();
  await expect(upload(undefined, 2)).rejects.toMatchObject({ status: 413 });
  await expect(upload(undefined, 4)).rejects.toMatchObject({ status: 400 });
  await expect(upload(undefined, 0)).rejects.toMatchObject({ status: 413 });
  async function* broken() {
    yield "abc";
    throw new Error("disconnect");
  }
  await expect(upload(undefined, 3, Readable.from(broken()))).rejects.toThrow(
    "disconnect",
  );
  expect(await files.list(area)).toEqual([]);
  await upload();
});

it("checks policy again before publication and rejects archived access", async () => {
  const { upload, files, area, config } = await setup();
  const file = await upload();
  async function* changed() {
    yield "abc";
    await config.update((c) => ({ ...c, maxUploadBytes: 2 }));
  }
  await expect(
    upload("other.txt", 3, Readable.from(changed())),
  ).rejects.toMatchObject({ status: 413 });
  await config.update((c) => {
    c.fileAreas[0]!.archived = true;
    return c;
  });
  await expect(files.download(area, file.id)).rejects.toMatchObject({
    status: 404,
  });
  await expect(files.list(area)).rejects.toMatchObject({ status: 404 });
});

it("fences a stale paused publisher before releasing its name; later removes only its orphan", async () => {
  const { upload, files, area, store } = await setup();
  const peer = new FileService(store);
  let replacementId = "";
  async function* slow() {
    expect(await peer.list(area)).toEqual([]);
    expect(await peer.repair(true)).toEqual([]);
    tomorrow();
    expect(await peer.repair()).toHaveLength(1);
    await expect(upload()).rejects.toMatchObject({ status: 409 });
    expect(await peer.repair(true)).toHaveLength(1);
    replacementId = (await upload()).id;
    yield "abc";
  }
  const pending = upload(undefined, 3, Readable.from(slow()));
  await expect(pending).rejects.toMatchObject({ status: 409 });
  vi.setSystemTime(Date.now() + 25 * 3600000);
  expect(await files.repair()).toHaveLength(1);
  expect(await files.repair(true)).toHaveLength(1);
  expect(await files.repair(true)).toEqual([]);
  expect(await text((await files.download(area, replacementId)).body)).toEqual(
    "abc",
  );
});

it.each([false, true])(
  "handles publication failure (committed: %s) without deleting ready content",
  async (committed) => {
    const { upload, files, area, store } = await setup();
    const put = store.put.bind(store);
    vi.spyOn(store, "put").mockImplementation(async (key, value, etag) => {
      if (!etag) return put(key, value);
      if (committed) await put(key, value, etag);
      throw new Error("transport");
    });
    await expect(upload()).rejects.toThrow("transport");
    tomorrow();
    expect(await files.repair(true)).toHaveLength(committed ? 0 : 1);
    const listed = await files.list(area);
    expect(listed).toHaveLength(committed ? 1 : 0);
    if (committed)
      expect(
        await text((await files.download(area, listed[0]!.id)).body),
      ).toEqual("abc");
  },
);

it("repairs interrupted deletion without harming a replacement", async () => {
  const { upload, files, area, store } = await setup();
  await upload();
  const remove = store.remove.bind(store);
  vi.spyOn(store, "remove")
    .mockImplementationOnce(remove)
    .mockRejectedValueOnce(new Error("transport"));
  await expect(files.delete(area, "test.txt")).rejects.toThrow("transport");
  const replacement = await upload();
  tomorrow();
  expect(await files.repair(true)).toHaveLength(1);
  expect(await files.info(area, replacement.id)).toEqual(replacement);
});
it("recovers a reservation after its write acknowledgment was lost", async () => {
  const { upload, store, files } = await setup();
  const put = store.put.bind(store);
  vi.spyOn(store, "put").mockImplementationOnce(async (key, value) => {
    await put(key, value);
    throw new Error("transport");
  });
  await expect(upload()).rejects.toThrow("transport");
  await expect(upload()).rejects.toMatchObject({ status: 409 });
  tomorrow();
  expect(await files.repair(true)).toHaveLength(1);
  await upload();
});

it("does not delete a replacement when a stale admin command resumes", async () => {
  const { upload, store, files, area } = await setup();
  await upload();
  const remove = store.remove.bind(store);
  vi.spyOn(store, "remove").mockImplementationOnce(async (key, etag) => {
    await new FileService(store).delete(area, "test.txt");
    await upload();
    return remove(key, etag);
  });
  await expect(files.delete(area, "test.txt")).rejects.toMatchObject({
    status: 409,
  });
  expect(await files.list(area)).toHaveLength(1);
});
