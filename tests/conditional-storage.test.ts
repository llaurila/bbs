import { describe, expect, it, vi } from "vitest";
import { S3Client } from "@aws-sdk/client-s3";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { MemoryStore } from "../src/storage/memory.js";
import { S3Store } from "../src/storage/s3.js";

describe("conditional raw object reads", () => {
  it("detects unchanged, replaced, and deleted MemoryStore objects", async () => {
    const store = new MemoryStore();
    const bytes = new TextEncoder().encode("branding");
    await store.putBytes("config/theme.json", bytes, "application/json");
    const first = await store.readBytes("config/theme.json", 32);
    if (first?.kind !== "value") throw new Error("missing object");

    expect(
      await store.readBytesIfChanged("config/theme.json", 32, first.etag),
    ).toEqual({ kind: "not-modified" });
    expect(
      await store.readBytesIfChanged("config/theme.json", 4, '"old-etag"'),
    ).toMatchObject({ kind: "too-large" });
    await store.putBytes(
      "config/theme.json",
      bytes,
      "application/json",
      first.etag,
    );
    const replaced = await store.readBytesIfChanged(
      "config/theme.json",
      32,
      first.etag,
    );
    expect(replaced).toMatchObject({ kind: "value", bytes });
    if (replaced?.kind !== "value") throw new Error("expected replacement");

    expect(await store.remove("config/theme.json", replaced.etag)).toBe(true);
    expect(
      await store.readBytesIfChanged(
        "config/theme.json",
        32,
        replaced.etag,
      ),
    ).toBeUndefined();
    await expect(
      store.readBytesIfChanged("config/theme.json", 32, "*"),
    ).rejects.toThrow();
  });

  it("conditionally transfers bounded bytes, handles 304, 404, and failures", async () => {
    const inputs: Record<string, unknown>[] = [];
    let current: { bytes: Uint8Array; etag: string } | undefined = {
      bytes: new TextEncoder().encode("branding"),
      etag: '"opaque-current"',
    };
    let fail = false;
    const client = {
      async send(command: {
        input: Record<string, unknown>;
      }) {
        inputs.push(command.input);
        if (fail)
          throw Object.assign(new Error("injected S3 read failure"), {
            $metadata: { httpStatusCode: 500 },
          });
        if (!current)
          throw Object.assign(new Error("deleted"), {
            $metadata: { httpStatusCode: 404 },
          });
        if (command.input.IfNoneMatch === current.etag)
          return { $metadata: { httpStatusCode: 304 } };
        return { ETag: current.etag, Body: Readable.from([current.bytes]) };
      },
    };
    const store = new S3Store(client as unknown as S3Client, "private-bucket");

    expect(
      await store.readBytesIfChanged(
        "config/theme.json",
        32,
        '"opaque-current"',
      ),
    ).toEqual({ kind: "not-modified" });
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toMatchObject({
      Range: "bytes=0-32",
      IfNoneMatch: '"opaque-current"',
    });
    expect(
      await store.readBytesIfChanged(
        "config/theme.json",
        3,
        '"older-opaque-etag"',
      ),
    ).toMatchObject({ kind: "too-large", etag: '"opaque-current"' });
    expect(
      await store.readBytesIfChanged(
        "config/theme.json",
        32,
        '"older-opaque-etag"',
      ),
    ).toEqual({
      kind: "value",
      bytes: new TextEncoder().encode("branding"),
      etag: '"opaque-current"',
    });

    current = undefined;
    expect(
      await store.readBytesIfChanged(
        "config/theme.json",
        32,
        '"opaque-current"',
      ),
    ).toBeUndefined();
    fail = true;
    await expect(
      store.readBytesIfChanged("config/theme.json", 32),
    ).rejects.toThrow("injected S3 read failure");
  });

  it("propagates conditional 403 responses rather than reporting missing", async () => {
    const denied = Object.assign(new Error("access denied"), {
      name: "AccessDenied",
      $metadata: { httpStatusCode: 403 },
    });
    const store = new S3Store(
      {
        async send() {
          throw denied;
        },
      } as unknown as S3Client,
      "private-bucket",
    );
    await expect(
      store.readBytesIfChanged("config/theme.json", 64, '"old-etag"'),
    ).rejects.toBe(denied);
  });

  it("rejects a successful conditional response without an ETag", async () => {
    const store = new S3Store(
      {
        async send() {
          return { Body: Readable.from([Uint8Array.of(1)]) };
        },
      } as unknown as S3Client,
      "private-bucket",
    );
    await expect(
      store.readBytesIfChanged("config/theme.json", 64, '"old-etag"'),
    ).rejects.toThrow("Invalid storage revision");
  });

  it("destroys a failed body stream and rejects without partial bytes", async () => {
    const streamFailure = new Error("injected body stream failure");
    const body = Readable.from(
      (async function* () {
        yield Uint8Array.of(1, 2, 3);
        throw streamFailure;
      })(),
    );
    const destroy = vi.spyOn(body, "destroy");
    const store = new S3Store(
      {
        async send() {
          return { ETag: '"stream-etag"', Body: body };
        },
      } as unknown as S3Client,
      "private-bucket",
    );

    await expect(
      store.readBytesIfChanged("config/theme.json", 64, '"old-etag"'),
    ).rejects.toBe(streamFailure);
    expect(destroy).toHaveBeenCalled();
  });

  it("retains IfNoneMatch when retrying an empty-object range", async () => {
    const inputs: Record<string, unknown>[] = [];
    const client = {
      async send(command: { input: Record<string, unknown> }) {
        inputs.push(command.input);
        if (command.input.Range)
          throw Object.assign(new Error("empty range"), {
            name: "InvalidRange",
            $metadata: { httpStatusCode: 416 },
          });
        return { ETag: '"empty-etag"', Body: Readable.from([]) };
      },
    };
    const store = new S3Store(client as unknown as S3Client, "private-bucket");

    expect(
      await store.readBytesIfChanged(
        "config/theme.json",
        8,
        '"previous-etag"',
      ),
    ).toEqual({
      kind: "value",
      bytes: new Uint8Array(),
      etag: '"empty-etag"',
    });
    expect(inputs).toHaveLength(2);
    expect(inputs[0]).toMatchObject({
      Range: "bytes=0-8",
      IfNoneMatch: '"previous-etag"',
    });
    expect(inputs[1]).toMatchObject({ IfNoneMatch: '"previous-etag"' });
    expect(inputs[1]).not.toHaveProperty("Range");
  });

  it("sends If-None-Match and deserializes a loopback S3 304 response", async () => {
    let receivedIfNoneMatch: string | undefined;
    const server = createServer((request, response) => {
      receivedIfNoneMatch = request.headers["if-none-match"];
      response.writeHead(304);
      response.end();
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const { port } = server.address() as AddressInfo;
    const client = new S3Client({
      region: "us-east-1",
      endpoint: `http://127.0.0.1:${port}`,
      forcePathStyle: true,
      credentials: { accessKeyId: "loopback-test", secretAccessKey: "loopback-test" },
      maxAttempts: 1,
    });

    try {
      const store = new S3Store(client, "private-bucket");
      expect(
        await store.readBytesIfChanged(
          "config/theme.json",
          64,
          '"loopback-etag"',
        ),
      ).toEqual({ kind: "not-modified" });
      expect(receivedIfNoneMatch).toBe('"loopback-etag"');
    } finally {
      client.destroy();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });

  it("keeps NoSuchBucket as an error while treating NoSuchKey as missing", async () => {
    let failure: Error = Object.assign(new Error("missing bucket"), {
      name: "NoSuchBucket",
      $metadata: { httpStatusCode: 404 },
    });
    const client = {
      async send() {
        throw failure;
      },
    };
    const store = new S3Store(client as unknown as S3Client, "private-bucket");

    await expect(store.get("config/system.json")).rejects.toBe(failure);
    await expect(store.download("config/banner.svg")).rejects.toBe(failure);
    await expect(store.readBytes("config/theme.json", 64)).rejects.toBe(failure);
    await expect(
      store.readBytesIfChanged("config/theme.json", 64, '"old-etag"'),
    ).rejects.toBe(failure);

    failure = Object.assign(new Error("missing key"), {
      name: "NoSuchKey",
      $metadata: { httpStatusCode: 404 },
    });
    expect(await store.get("config/system.json")).toBeUndefined();
    expect(await store.download("config/banner.svg")).toBeUndefined();
    expect(await store.readBytes("config/theme.json", 64)).toBeUndefined();
    expect(
      await store.readBytesIfChanged(
        "config/theme.json",
        64,
        '"old-etag"',
      ),
    ).toBeUndefined();
  });
});
