import { nightwireConfig } from "./config-fixture.js";
import { probeData } from "./data-probe.js";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { S3Client } from "@aws-sdk/client-s3";
import { expect, it } from "vitest";
import { S3Store } from "../src/storage/s3.js";
import { ConfigService } from "../src/core/config.js";
import { AuthService } from "../src/core/auth.js";
import { MessageService } from "../src/core/messages.js";
import { FileService } from "../src/core/files.js";

const {
  BBS_TEST_AWS_BUCKET: bucket,
  AWS_REGION: region,
  BBS_TEST_AWS_WRITES,
} = process.env;

it.skipIf(BBS_TEST_AWS_WRITES !== "approved" || !bucket || !region)(
  "real AWS: isolated conditional create, replacement, deletion and binary publication",
  async () => {
    const root = `bbs-test/${randomUUID()}`;
    const clients = [0, 1].map(
      () =>
        new S3Client({
          region,
          ignoreConfiguredEndpointUrls: true,
          requestChecksumCalculation: "WHEN_REQUIRED",
          maxAttempts: 1,
        }),
    );
    const stores = clients.map((client) => new S3Store(client, bucket!, root));
    const first = stores[0]!;
    try {
      await probeData(first);
      const creates = await Promise.all(
        stores.map((s, i) => s.put("record", i)),
      );
      expect(creates.filter(Boolean)).toHaveLength(1);
      const old = (await first.get<number>("record"))!;
      const updates = await Promise.all(
        stores.map((s, i) => s.put("record", 2 + i, old.etag)),
      );
      expect(updates.filter(Boolean)).toHaveLength(1);
      expect(await first.remove("record", old.etag)).toBe(false);
      expect((await first.get<number>("record"))?.value).toBe(
        2 + updates.indexOf(true),
      );
      const uploads = await Promise.all(
        stores.map((s, i) => s.upload("blob", Readable.from(String(i)), 1)),
      );
      expect(uploads.filter(Boolean)).toHaveLength(1);
      expect(await text((await first.download("blob"))!)).toBe(
        String(uploads.indexOf(true)),
      );
      const services = clients.map(
        (client) => new S3Store(client, bucket!, root + "/app"),
      );
      const config = new ConfigService(services[0]!);
      await config.init(nightwireConfig());
      const settings = await config.read();
      const nick = "TestCaller";
      const created = await Promise.allSettled(
        services.map((s, i) =>
          new AuthService(s).register(
            i ? nick : nick.toLowerCase(),
            "Integration Test",
            randomUUID(),
          ),
        ),
      );
      expect(
        created.filter((result) => result.status === "fulfilled"),
      ).toHaveLength(1);
      expect(created).toContainEqual({
        status: "rejected",
        reason: expect.objectContaining({ status: 409 }),
      });
      const actor = await new AuthService(services[0]!).show(nick);
      const boards = services.map((s) => new MessageService(s));
      const area = settings.messageAreas[0]!.id;
      const posted = await Promise.all(
        boards.map((b) =>
          b.post(area, actor, {
            to: "All",
            subject: "Concurrency",
            body: "Test",
          }),
        ),
      );
      expect(posted.map((p) => p.number).sort()).toEqual([1, 2]);
      await Promise.all(boards.map((b, i) => b.read(area, actor, i + 1)));
      expect(await boards[0]!.firstUnread(area, actor)).toBeNull();
      const files = settings.fileAreas[0]!.id;
      const saved = await Promise.allSettled(
        services.map((s, i) =>
          new FileService(s).upload(
            files,
            actor,
            i ? "TEST.txt" : "test.txt",
            "Test",
            1,
            Readable.from("x"),
          ),
        ),
      );
      expect(
        saved.filter((result) => result.status === "fulfilled"),
      ).toHaveLength(1);
      expect(saved).toContainEqual({
        status: "rejected",
        reason: expect.objectContaining({ status: 409 }),
      });
    } finally {
      try {
        for await (const item of first.list("")) {
          if (
            item.key === "record" ||
            item.key === "blob" ||
            item.key.startsWith("app/")
          )
            expect(await first.remove(item.key, item.etag)).toBe(true);
        }
      } finally {
        clients.forEach((client) => client.destroy());
      }
    }
  },
  60000,
);
