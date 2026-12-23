import { createServer, type RequestListener } from "node:http";
import { once } from "node:events";
import { Readable } from "node:stream";
import { buffer, text } from "node:stream/consumers";
import { afterEach, expect, it, vi } from "vitest";
import { retry, type Store } from "../src/core/store.js";
import { MemoryStore } from "../src/storage/memory.js";
import { fromEnv } from "../src/storage/s3.js";

afterEach(() => vi.unstubAllEnvs());

async function collect<T>(items: AsyncIterable<T>) {
  const result: T[] = [];
  for await (const item of items) result.push(item);
  return result;
}

// Exercise the actual v3 serializer and HTTP stream handling, not AWS.
async function local(
  handler: RequestListener,
  run: (store: Store) => Promise<void>,
) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Expected local port");
    vi.stubEnv("AWS_REGION", "us-east-1")
      .stubEnv("AWS_ACCESS_KEY_ID", "test")
      .stubEnv("AWS_SECRET_ACCESS_KEY", "test")
      .stubEnv("AWS_PROFILE", undefined)
      .stubEnv("AWS_SESSION_TOKEN", undefined)
      .stubEnv("BBS_S3_ENDPOINT", `http://127.0.0.1:${address.port}`)
      .stubEnv("BBS_S3_BUCKET", "test-bucket")
      .stubEnv("BBS_S3_PREFIX", "test/root/");
    await run(fromEnv());
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

it("serializes independent creates and recomputes losing CAS updates", async () => {
  const store = new MemoryStore();
  expect(
    await Promise.all([store.put("area", 0), store.put("area", 0)]),
  ).toEqual([true, false]);
  const old = await store.get<number>("area");
  let attempts = 0;
  await Promise.all(
    [1, 2].map(() =>
      retry(async () => {
        attempts++;
        const current = (await store.get<number>("area"))!;
        return (
          (await store.put("area", current.value + 1, current.etag)) ||
          undefined
        );
      }),
    ),
  );
  expect(attempts).toBe(3);
  expect(await store.remove("area", old!.etag)).toBe(false);
  expect((await store.get<number>("area"))?.value).toBe(2);
  expect(await collect(store.list(""))).toHaveLength(1);
});

it("does not publish partial, oversized or failed streams and permits retry", async () => {
  const store = new MemoryStore();
  for (const size of [-1, 0, 1, 3, 1.5, 2 ** 30 + 1]) {
    await expect(
      store.upload("blob", Readable.from("ok"), size),
    ).rejects.toThrow();
  }
  const broken = Readable.from(
    (async function* () {
      yield "ok";
      throw new Error("disconnected");
    })(),
  );
  await expect(store.upload("blob", broken, 2)).rejects.toThrow("disconnected");
  expect(await store.download("blob")).toBeUndefined();
  expect(await store.upload("blob", Readable.from("ok"), 2)).toBe(true);
  expect(await store.upload("blob", Readable.from("no"), 2)).toBe(false);
  expect(await text((await store.download("blob"))!)).toBe("ok");
});

it("validates relative keys, prefixes and preconditions before I/O", async () => {
  await local(
    (_, res) => res.writeHead(500).end(),
    async (store) => {
      for (const key of [
        "",
        "/",
        "../escape",
        "a/./b",
        "/b",
        "a//b",
        "a%2fb",
        "a\\b",
        "a\nb",
        "a".repeat(1024),
      ]) {
        await expect(store.get(key)).rejects.toThrow("Invalid storage key");
      }
      await expect(collect(store.list("../"))).rejects.toThrow(
        "Invalid storage key",
      );
      await expect(store.remove("a", "*")).rejects.toThrow(
        "Invalid storage revision",
      );
    },
  );
});

it("paginates using opaque tokens and removes only the configured root", async () => {
  const requests: (string | null)[][] = [];
  await local(
    (req, res) => {
      const query = new URL(req.url!, "http://localhost").searchParams;
      requests.push([query.get("prefix"), query.get("continuation-token")]);
      const first = requests.length === 1;
      res.end(`<ListBucketResult><IsTruncated>${first}</IsTruncated>${first ? "<NextContinuationToken>a+/=</NextContinuationToken>" : ""}
    <Contents><Key>test/root/${requests.length}</Key><ETag>"tag"</ETag><LastModified>2026-01-01T00:00:00Z</LastModified></Contents></ListBucketResult>`);
    },
    async (store) => {
      const entries = await collect(store.list(""));
      expect(entries.map((item) => item.key)).toEqual(["1", "2"]);
      expect(entries[0]?.modified).toEqual(new Date("2026-01-01"));
      expect(requests).toEqual([
        ["test/root/", null],
        ["test/root/", "a+/="],
      ]);
    },
  );
});

it("sends conditional headers, returns conflicts and distinguishes missing from inaccessible", async () => {
  const requests: unknown[] = [];
  const responses = [
    [200, '{"v":1}'],
    [412, "PreconditionFailed"],
    [409, "ConditionalRequestConflict"],
    [204, ""],
    [404, "NoSuchKey"],
    [403, "AccessDenied"],
    [500, "InternalError"],
  ] as const;
  await local(
    (req, res) => {
      const [status, message] = responses[requests.length] ?? [
        500,
        "Unexpected",
      ];
      requests.push([
        req.method,
        req.url?.split("?")[0],
        req.headers["if-match"] ?? req.headers["if-none-match"],
      ]);
      req.resume();
      res
        .writeHead(status, { ETag: '"rev"' })
        .end(
          status >= 400 ? `<Error><Code>${message}</Code></Error>` : message,
        );
    },
    async (store) => {
      expect(await store.get("a")).toEqual({ value: { v: 1 }, etag: '"rev"' });
      expect(await store.put("a", {})).toBe(false);
      expect(await store.put("a", {}, '"rev"')).toBe(false);
      expect(await store.remove("a", '"rev"')).toBe(true);
      expect(await store.get("a")).toBeUndefined();
      await expect(store.get("a")).rejects.toMatchObject({
        name: "AccessDenied",
      });
      await expect(store.put("a", {})).rejects.toMatchObject({
        name: "InternalError",
      });
      expect(requests).toHaveLength(7);
      expect(requests.slice(1, 4)).toEqual([
        ["PUT", "/test-bucket/test/root/a", "*"],
        ["PUT", "/test-bucket/test/root/a", '"rev"'],
        ["DELETE", "/test-bucket/test/root/a", '"rev"'],
      ]);
    },
  );
});

it("surfaces a lost response without replaying a committed write", async () => {
  let writes = 0;
  let persisted = "";
  await local(
    async (req, res) => {
      if (req.method === "PUT") {
        writes++;
        persisted = await text(req);
        res.destroy();
      } else {
        res.writeHead(200, { ETag: '"stored"' }).end(persisted);
      }
    },
    async (store) => {
      await expect(store.put("record", { operation: 42 })).rejects.toThrow();
      expect(writes).toBe(1);
      expect((await store.get("record"))?.value).toEqual({ operation: 42 });
    },
  );
});

it("streams fixed lengths without aws-chunked and supports empty objects", async () => {
  const requests: unknown[] = [];
  await local(
    async (req, res) => {
      if (req.method === "GET") return res.end("download");
      requests.push([
        req.headers["if-none-match"],
        req.headers["content-length"],
        req.headers["content-encoding"],
        (await buffer(req)).toString(),
      ]);
      res.end();
    },
    async (store) => {
      expect(
        await store.upload("blob", Readable.from(["a", "b", "c"]), 3),
      ).toBe(true);
      expect(await store.upload("zero", Readable.from([]), 0)).toBe(true);
      expect(requests).toEqual([
        ["*", "3", undefined, "abc"],
        ["*", "0", undefined, ""],
      ]);
      expect(await text((await store.download("blob"))!)).toBe("download");
    },
  );
});

it("cancels a partial request when the producer fails after declared length", async () => {
  let completed = false;
  let notify!: () => void;
  const received = new Promise<void>((resolve) => {
    notify = resolve;
  });
  await local(
    (req, res) => {
      req.on("data", notify);
      req.on("end", () => {
        completed = true;
        res.end();
      });
    },
    async (store) => {
      const body = Readable.from(
        (async function* () {
          yield "abc";
          await received;
          throw new Error("late failure");
        })(),
      );
      await expect(store.upload("blob", body, 3)).rejects.toThrow(
        "late failure",
      );
      expect(completed).toBe(false);
    },
  );
});
