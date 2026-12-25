import { nightwireConfig } from "./config-fixture.js";
import { probeData } from "./data-probe.js";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { S3Client } from "@aws-sdk/client-s3";
import { it, expect } from "vitest";
import { S3Store } from "../src/storage/s3.js";
import { buildApp } from "../src/server/app.js";
import { ConfigService } from "../src/core/config.js";

const endpoint = process.env.BBS_TEST_LOCAL_ENDPOINT;
it.skipIf(!endpoint)(
  "checks sequential S3 interoperability against a disposable loopback bucket",
  async () => {
    if (!endpoint || !/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint))
      throw Error("Local test requires http://127.0.0.1:PORT");
    const client = new S3Client({
      endpoint,
      region: "us-east-1",
      forcePathStyle: true,
      requestChecksumCalculation: "WHEN_REQUIRED",
      maxAttempts: 1,
      credentials: { accessKeyId: "local", secretAccessKey: "local" },
    });
    const root = randomUUID();
    const store = new S3Store(client, "bbs-local", root);
    try {
      await probeData(store);
      expect(await store.get("record.json")).toBeUndefined();
      expect(await store.put("record.json", { n: 1 })).toBe(true);
      expect(await store.put("record.json", { n: 2 })).toBe(false);
      const first = await store.get("record.json");
      expect(await store.put("record.json", { n: 2 }, first!.etag)).toBe(true);
      expect(await store.put("record.json", { n: 3 }, first!.etag)).toBe(false);
      const bytes = Buffer.alloc(131073, 0xab);
      expect(
        await store.upload(
          "content/test",
          Readable.from([bytes.subarray(0, 1), bytes.subarray(1)]),
          bytes.length,
        ),
      ).toBe(true);
      expect(
        (await buffer((await store.download("content/test"))!)).equals(bytes),
      ).toBe(true);
      const serviceStore = () =>
        new S3Store(client, "bbs-local", root + "/bbs");
      const settings = new ConfigService(serviceStore());
      await settings.init(nightwireConfig());
      const area = (await settings.read()).fileAreas[0]!.id;
      const app = await buildApp(serviceStore());
      const account = { nickname: "Caller", password: "temporary local test" };
      const headers = { "x-bbs": "1" };
      const registration = await app.inject({
        method: "POST",
        url: "/api/register",
        headers,
        payload: { ...account, realName: "Local test" },
      });
      expect(registration.statusCode).toBe(200);
      const login = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: account,
      });
      const cookie = "bbs=" + login.cookies[0]!.value;
      const uploaded = await app.inject({
        method: "POST",
        url: `/api/files/${area}?filename=TEST.BIN&description=sample`,
        headers: {
          ...headers,
          cookie,
          "content-type": "application/octet-stream",
        },
        payload: bytes,
      });
      expect(uploaded.statusCode).toBe(200);
      await app.close();
      const replacement = await buildApp(serviceStore());
      const download = await replacement.inject({
        url: `/api/files/${area}/${uploaded.json().id}`,
        headers: { cookie },
      });
      expect(download.rawPayload.equals(bytes)).toBe(true);
      await replacement.close();
    } finally {
      for await (const row of store.list(""))
        await store.remove(row.key, row.etag);
      client.destroy();
    }
  },
  30000,
);
