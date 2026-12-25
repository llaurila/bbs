import { PassThrough, Readable } from "node:stream";
import { it, expect, vi } from "vitest";
import { ConfigService } from "../src/core/config.js";
import { MotdService } from "../src/core/motd.js";
import { MemoryStore } from "../src/storage/memory.js";
import { buildApp } from "../src/server/app.js";
import { nightwireConfig } from "./config-fixture.js";

type DataEntry = NonNullable<Awaited<ReturnType<MemoryStore["readData"]>>>;

async function writeMotd(store: MemoryStore, text: string) {
  const body = Buffer.from(text, "utf8");
  const current = await store.headData("motd.txt");
  const result = await store.writeData(
    "motd.txt",
    Readable.from([body]),
    body.byteLength,
    { contentType: "text/plain; charset=utf-8" },
    current?.etag,
  );
  expect(result).not.toBe(false);
}

it("returns no display text for a missing, empty, or whitespace-only MOTD", async () => {
  const store = new MemoryStore();
  const motd = new MotdService(store);
  expect(await motd.read()).toBe("");

  await writeMotd(store, "");
  expect(await motd.read()).toBe("");
  await writeMotd(store, "  \r\n\t\n \r");
  expect(await motd.read()).toBe("");
});

it("chooses among non-empty lines and observes file updates", async () => {
  const store = new MemoryStore();
  await writeMotd(store, "\nFirst\r\n  \t\nSecond\nThird\n");
  const chooseSecond = [0n, 0n, 1n];
  const selectedSecond = new MotdService(
    store,
    () => chooseSecond.shift() ?? 0n,
  );
  expect(await selectedSecond.read()).toBe("Second");

  const selectedFirst = new MotdService(store, (max) => max - 1n);
  expect(await selectedFirst.read()).toBe("First");

  await writeMotd(store, "Updated message");
  expect(await selectedSecond.read()).toBe("Updated message");
});

it("coalesces concurrent reads, then samples again after success", async () => {
  const store = new MemoryStore();
  await writeMotd(store, "First\nSecond");
  const readData = vi.spyOn(store, "readData");
  let firstRead = true;
  const chooseIndex = vi.fn((max: bigint) => (firstRead ? 0n : max - 1n));
  const motd = new MotdService(store, chooseIndex);

  const first = motd.read();
  const concurrent = motd.read();
  expect(concurrent).toBe(first);
  expect(await Promise.all([first, concurrent])).toEqual(["Second", "Second"]);
  expect(readData).toHaveBeenCalledTimes(1);
  expect(chooseIndex).toHaveBeenCalledTimes(2);

  firstRead = false;
  expect(await motd.read()).toBe("First");
  expect(readData).toHaveBeenCalledTimes(2);
  expect(chooseIndex).toHaveBeenCalledTimes(4);
});

it("times out stalled opens, destroys late bodies, and permits a fresh retry", async () => {
  vi.useFakeTimers();
  const store = new MemoryStore();
  let resolveOpen!: (entry: DataEntry) => void;
  const opening = new Promise<DataEntry>((resolve) => {
    resolveOpen = resolve;
  });
  const lateBody = Readable.from([Buffer.from("late")]);
  const readData = vi
    .spyOn(store, "readData")
    .mockImplementationOnce(() => opening)
    .mockResolvedValueOnce({
      etag: "retry",
      body: Readable.from([Buffer.from("Fresh")]),
      attributes: {},
    });
  const motd = new MotdService(store, () => 0n);

  try {
    const first = motd.read();
    const concurrent = motd.read();
    expect(concurrent).toBe(first);
    const firstFailure = expect(first).rejects.toMatchObject({ status: 503 });
    const concurrentFailure = expect(concurrent).rejects.toMatchObject({
      status: 503,
    });
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(30_000);
    await Promise.all([firstFailure, concurrentFailure]);
    expect(vi.getTimerCount()).toBe(0);
    expect(readData).toHaveBeenCalledTimes(1);

    resolveOpen({ etag: "late", body: lateBody, attributes: {} });
    await vi.advanceTimersByTimeAsync(0);
    expect(lateBody.destroyed).toBe(true);

    expect(await motd.read()).toBe("Fresh");
    expect(readData).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    resolveOpen({ etag: "late", body: lateBody, attributes: {} });
    vi.useRealTimers();
  }
});

it("times out stalled streams for all callers, destroys them, and retries", async () => {
  vi.useFakeTimers();
  const store = new MemoryStore();
  const stalled = new PassThrough();
  const readData = vi
    .spyOn(store, "readData")
    .mockResolvedValueOnce({ etag: "stalled", body: stalled, attributes: {} })
    .mockResolvedValueOnce({
      etag: "retry",
      body: Readable.from([Buffer.from("Recovered")]),
      attributes: {},
    });
  const motd = new MotdService(store, () => 0n);

  try {
    const first = motd.read();
    const concurrent = motd.read();
    expect(concurrent).toBe(first);
    const firstFailure = expect(first).rejects.toMatchObject({ status: 503 });
    const concurrentFailure = expect(concurrent).rejects.toMatchObject({
      status: 503,
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(30_000);
    await Promise.all([firstFailure, concurrentFailure]);
    expect(stalled.destroyed).toBe(true);
    expect(readData).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    expect(await motd.read()).toBe("Recovered");
    expect(readData).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    stalled.destroy();
    vi.useRealTimers();
  }
});

it("resets stream inactivity timeout whenever a chunk arrives", async () => {
  vi.useFakeTimers();
  const store = new MemoryStore();
  const stream = new PassThrough();
  vi.spyOn(store, "readData").mockResolvedValue({
    etag: "active",
    body: stream,
    attributes: {},
  });
  const motd = new MotdService(store, () => 0n);

  try {
    const reading = motd.read();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(20_000);
    stream.write("First\n");
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(20_000);
    stream.write("Second\n");
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(20_000);
    stream.end("Third");
    await vi.advanceTimersByTimeAsync(0);

    expect(await reading).toBe("Third");
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    stream.destroy();
    vi.useRealTimers();
  }
});

it("clears a failed in-flight read so a later request can recover", async () => {
  const store = new MemoryStore();
  const failure = new Error("temporary storage failure");
  const readData = vi
    .spyOn(store, "readData")
    .mockRejectedValueOnce(failure)
    .mockResolvedValueOnce({
      etag: "recovered",
      body: Readable.from([Buffer.from("Recovered")]),
      attributes: {},
    });
  const motd = new MotdService(store, () => 0n);

  const first = motd.read();
  const concurrent = motd.read();
  expect(concurrent).toBe(first);
  await expect(first).rejects.toBe(failure);
  expect(readData).toHaveBeenCalledTimes(1);

  expect(await motd.read()).toBe("Recovered");
  expect(readData).toHaveBeenCalledTimes(2);
});

it("streams files larger than 1 MiB while reservoir-selecting across all lines", async () => {
  const store = new MemoryStore();
  const line = "x".repeat(60 * 1024);
  const text = `${`${line}\n`.repeat(17)}${"y".repeat(60 * 1024 - 4)}last`;
  expect(Buffer.byteLength(text)).toBeGreaterThan(1024 * 1024);
  await writeMotd(store, text);

  const selected = await new MotdService(store, () => 0n).read();
  expect(selected).toBe(`${"y".repeat(60 * 1024 - 4)}last`);
});

it("handles UTF-8 characters split across stream chunks", async () => {
  const store = new MemoryStore();
  const data = Buffer.from("Snowman ☃\r\nSecond é", "utf8");
  const chunks = Array.from(data, (byte) => Buffer.from([byte]));
  const stream = Readable.from(chunks);
  vi.spyOn(store, "readData").mockResolvedValue({
    etag: "revision",
    body: stream,
    attributes: {},
  });

  expect(await new MotdService(store, (max) => max - 1n).read()).toBe(
    "Snowman ☃",
  );
  expect(stream.destroyed).toBe(true);
});

it("propagates storage read failures instead of presenting the MOTD as absent", async () => {
  const store = new MemoryStore();
  const failure = new Error("storage unavailable");
  vi.spyOn(store, "readData").mockRejectedValue(failure);

  await expect(new MotdService(store).read()).rejects.toBe(failure);
});

it("bounds pending line data and destroys the stream on an oversized line", async () => {
  const store = new MemoryStore();
  const stream = Readable.from([
    Buffer.alloc(64 * 1024, 0x61),
    Buffer.from([0x62]),
  ]);
  vi.spyOn(store, "readData").mockResolvedValue({
    etag: "revision",
    body: stream,
    attributes: {},
  });

  await expect(new MotdService(store).read()).rejects.toMatchObject({
    status: 503,
  });
  expect(stream.destroyed).toBe(true);
});

it("limits /api/home to 120 requests per minute from one IP", async () => {
  const store = new MemoryStore();
  await new ConfigService(store).init(nightwireConfig());
  const readData = vi.spyOn(store, "readData");
  const app = await buildApp(store);
  try {
    for (let count = 0; count < 120; count++) {
      const response = await app.inject({ url: "/api/home" });
      expect(response.statusCode).toBe(200);
    }

    const limited = await app.inject({ url: "/api/home" });
    expect(limited.statusCode).toBe(429);
    expect(readData).toHaveBeenCalledTimes(120);
  } finally {
    await app.close();
  }
});

it("uses only data/motd.txt for home text and returns it as plain data", async () => {
  const store = new MemoryStore();
  const config = { ...nightwireConfig(), motd: "Must never be used" };
  await store.put("config/system.json", config);
  const app = await buildApp(store);
  try {
    const empty = await app.inject({ url: "/api/home" });
    expect(empty.statusCode).toBe(200);
    expect(empty.json().config.motd).toBe("");

    await writeMotd(store, "<script>alert(1)</script>");
    const updated = await app.inject({ url: "/api/home" });
    expect(updated.headers["content-type"]).toContain("application/json");
    expect(updated.json().config.motd).toBe("<script>alert(1)</script>");
  } finally {
    await app.close();
  }
});
