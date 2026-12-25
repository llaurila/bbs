import { describe, expect, it } from "vitest";
import {
  BrandingService,
  validateBannerBytes,
  validateThemeBytes,
} from "../src/core/branding.js";
import { Fault, type Store } from "../src/core/store.js";
import { MemoryStore } from "../src/storage/memory.js";
import { S3Store } from "../src/storage/s3.js";
import type { S3Client } from "@aws-sdk/client-s3";
import { Readable } from "node:stream";

const theme = new TextEncoder().encode(
  JSON.stringify({
    version: 1,
    colors: Object.fromEntries(
      [
        "background",
        "surface",
        "text",
        "border",
        "primary",
        "hotkey",
        "bar",
        "barText",
        "footerText",
        "bright",
        "success",
        "greeting",
        "action",
        "highlight",
        "muted",
        "input",
        "separator",
        "error",
      ].map((key) => [key, "#123456"]),
    ),
  }),
);
const banner = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 128"><defs><linearGradient id="g"><stop offset="0" stop-color="#123456"/></linearGradient></defs><path d="M0 0 L10 10" fill="url(#g)"/></svg>',
);

async function install(store: MemoryStore) {
  await store.put("config/system.json", {
    version: 1,
    name: "Test BBS",
    description: "",
    sysop: "SysOp",
    welcome: "",
    motd: "",
    timezone: "UTC",
    registration: true,
    maintenance: false,
    maxMessageLength: 10000,
    maxUploadBytes: 1024,
    sessionHours: 24,
    allowedExtensions: [],
    blockedExtensions: [],
    messageAreas: [],
    fileAreas: [],
  });
}

describe("raw object storage", () => {
  it("bounds reads and preserves the oversized object's ETag for replacement", async () => {
    const store = new MemoryStore();
    expect(await store.readBytes("config/theme.json", 8)).toBeUndefined();
    expect(
      await store.putBytes(
        "config/theme.json",
        new Uint8Array(9),
        "application/json",
      ),
    ).toBe(true);
    const large = await store.readBytes("config/theme.json", 8);
    expect(large?.kind).toBe("too-large");
    if (large?.kind !== "too-large")
      throw new Error("expected oversized object");
    expect(
      await store.putBytes(
        "config/theme.json",
        new Uint8Array([1]),
        "application/json",
      ),
    ).toBe(false);
    expect(
      await store.putBytes(
        "config/theme.json",
        new Uint8Array([1]),
        "application/json",
        large.etag,
      ),
    ).toBe(true);
    expect(await store.readBytes("config/theme.json", 1)).toMatchObject({
      kind: "value",
      bytes: new Uint8Array([1]),
    });
  });

  it("uses atomic create and observed-ETag update semantics", async () => {
    const store = new MemoryStore();
    const outcomes = await Promise.all([
      store.putBytes("config/banner.svg", banner, "image/svg+xml"),
      store.putBytes("config/banner.svg", banner, "image/svg+xml"),
    ]);
    expect(outcomes.sort()).toEqual([false, true]);
    const first = await store.readBytes("config/banner.svg", 1024);
    if (first?.kind !== "value") throw new Error("missing object");
    expect(
      await store.putBytes(
        "config/banner.svg",
        banner,
        "image/svg+xml",
        first.etag,
      ),
    ).toBe(true);
    expect(
      await store.putBytes(
        "config/banner.svg",
        banner,
        "image/svg+xml",
        first.etag,
      ),
    ).toBe(false);
  });

  it("bounds S3 stream consumption and sends create/update preconditions", async () => {
    const commands: { name: string; input: Record<string, unknown> }[] = [];
    let consumed = 0;
    const client = {
      async send(command: {
        constructor: { name: string };
        input: Record<string, unknown>;
      }) {
        commands.push({ name: command.constructor.name, input: command.input });
        if (command.constructor.name === "GetObjectCommand") {
          return {
            ETag: '"raw-etag"',
            Body: Readable.from(
              (async function* () {
                for (let i = 0; i < 10; i++) {
                  consumed++;
                  yield Uint8Array.of(i);
                }
              })(),
            ),
          };
        }
        return {};
      },
    };
    const store = new S3Store(
      client as unknown as S3Client,
      "private-bucket",
      "prefix",
    );
    expect(await store.readBytes("config/banner.svg", 3)).toEqual({
      kind: "too-large",
      etag: '"raw-etag"',
    });
    // Node streams may have one additional chunk buffered before destroy().
    expect(consumed).toBeLessThan(10);
    expect(commands[0]?.input).toMatchObject({
      Bucket: "private-bucket",
      Key: "prefix/config/banner.svg",
      Range: "bytes=0-3",
    });
    await store.putBytes("config/theme.json", theme, "application/json");
    await store.putBytes(
      "config/banner.svg",
      banner,
      "image/svg+xml",
      '"raw-etag"',
    );
    expect(commands.slice(1).map(({ input }) => input)).toEqual([
      expect.objectContaining({
        IfNoneMatch: "*",
        ContentType: "application/json",
      }),
      expect.objectContaining({
        IfMatch: '"raw-etag"',
        ContentType: "image/svg+xml",
      }),
    ]);
  });

  it("falls back safely when an empty object cannot satisfy a byte range", async () => {
    const inputs: Record<string, unknown>[] = [];
    const client = {
      async send(command: {
        constructor: { name: string };
        input: Record<string, unknown>;
      }) {
        inputs.push(command.input);
        if (command.input.Range) {
          throw Object.assign(new Error("empty range"), {
            name: "InvalidRange",
            $metadata: { httpStatusCode: 416 },
          });
        }
        return { ETag: '"empty"', Body: Readable.from([]) };
      },
    };
    const store = new S3Store(client as unknown as S3Client, "private-bucket");
    expect(await store.readBytes("config/theme.json", 8)).toEqual({
      kind: "value",
      bytes: new Uint8Array(),
      etag: '"empty"',
    });
    expect(inputs).toHaveLength(2);
    expect(inputs[0]).toHaveProperty("Range", "bytes=0-8");
    expect(inputs[1]).not.toHaveProperty("Range");
  });

  it("rejects unsafe keys and invalid read limits", async () => {
    const store = new MemoryStore();
    await expect(store.readBytes("../config/theme.json", 4)).rejects.toThrow();
    await expect(
      store.putBytes("config//theme.json", theme, "application/json"),
    ).rejects.toThrow();
    await expect(store.readBytes("config/theme.json", -1)).rejects.toThrow();
  });
});

describe("branding validation and service", () => {
  it("accepts the exact theme palette and rejects oversized, malformed and extra data", () => {
    expect(validateThemeBytes(theme).version).toBe(1);
    const maxTheme = new Uint8Array(8 * 1024).fill(0x20);
    maxTheme.set(theme);
    expect(validateThemeBytes(maxTheme).version).toBe(1);
    expect(() => validateThemeBytes(new Uint8Array(8 * 1024 + 1))).toThrow(
      Fault,
    );
    expect(() => validateThemeBytes(new Uint8Array([0xff]))).toThrow(/UTF-8/);
    expect(() =>
      validateThemeBytes(
        new TextEncoder().encode('{"version":1,"colors":{},"extra":true}'),
      ),
    ).toThrow();
    const badColor = JSON.parse(new TextDecoder().decode(theme));
    badColor.colors.background = "url(https://attacker.invalid/x)";
    expect(() =>
      validateThemeBytes(new TextEncoder().encode(JSON.stringify(badColor))),
    ).toThrow();
  });

  it("validates XML structure and rejects active, external, CSS and unsupported SVG", () => {
    expect(() => validateBannerBytes(banner)).not.toThrow();
    const maxBanner = new Uint8Array(512 * 1024).fill(0x20);
    maxBanner.set(banner);
    expect(() => validateBannerBytes(maxBanner)).not.toThrow();
    const payloads = [
      '<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1">&x;</svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><script>alert(1)</script></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1" onload="alert(1)"/>',
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:alias="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><alias:script>alert(1)</alias:script></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><g xmlns="urn:unsupported"><path d="M0 0h1v1z"/></g></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><path style="fill:red"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><image href="https://attacker.invalid/a"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 0 1"/>',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><path fill="url(https://attacker.invalid)"/></svg>',
    ];
    for (const payload of payloads)
      expect(() =>
        validateBannerBytes(new TextEncoder().encode(payload)),
      ).toThrow(Fault);
    expect(() => validateBannerBytes(new Uint8Array(512 * 1024 + 1))).toThrow(
      /limit/,
    );
    expect(() => validateBannerBytes(new Uint8Array([0xc3, 0x28]))).toThrow(
      /UTF-8/,
    );
  });

  it("reads valid assets independently and returns a content-bound opaque revision", async () => {
    const store = new MemoryStore();
    await install(store);
    let now = 0;
    const service = new BrandingService(store, () => now);
    expect(await service.inspect()).toEqual({
      theme: "missing",
      banner: "missing",
    });
    await store.putBytes(
      "config/theme.json",
      new TextEncoder().encode("{}"),
      "application/json",
    );
    now += 30_001;
    expect(await service.inspect()).toEqual({
      theme: "invalid",
      banner: "missing",
    });
    await store.putBytes("config/banner.svg", banner, "image/svg+xml");
    now += 30_001;
    expect(await service.readTheme()).toBeNull();
    const first = await service.readBanner();
    expect(first?.revision).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first?.bytes).toEqual(banner);
    expect(await service.inspect()).toEqual({
      theme: "invalid",
      banner: "valid",
    });
    const existingTheme = await store.readBytes("config/theme.json", 1024);
    if (existingTheme?.kind !== "value")
      throw new Error("missing invalid theme");
    await store.putBytes(
      "config/theme.json",
      theme,
      "application/json",
      existingTheme.etag,
    );
    now += 30_001;
    expect((await service.readTheme())?.version).toBe(1);
    expect((await service.readBanner())?.revision).toBe(first?.revision);
  });

  it("imports with observed ETags and reports conditional conflicts", async () => {
    const store = new MemoryStore();
    await install(store);
    await store.putBytes(
      "config/theme.json",
      new Uint8Array(8 * 1024 + 17),
      "application/json",
    );
    const service = new BrandingService(store);
    await service.importTheme(theme);
    await service.importBanner(banner);
    expect((await service.inspect()).theme).toBe("valid");
    await expect(
      service.importTheme(new TextEncoder().encode("{}")),
    ).rejects.toThrow(Fault);

    const raceStore = new MemoryStore();
    await install(raceStore);
    const racing = new BrandingService(new RacedStore(raceStore));
    await expect(racing.importTheme(theme)).rejects.toMatchObject({
      status: 409,
    });
  });

  it("validates both seed assets before writes and never replaces an existing asset", async () => {
    const store = new MemoryStore();
    await install(store);
    const service = new BrandingService(store);
    await expect(
      service.seed(theme, new TextEncoder().encode("<svg/>")),
    ).rejects.toThrow();
    expect(
      await store.readBytes("config/theme.json", 8 * 1024),
    ).toBeUndefined();
    expect(await service.seed(theme, banner)).toEqual({
      theme: "created",
      banner: "created",
    });
    expect(await service.seed(theme, banner)).toEqual({
      theme: "exists",
      banner: "exists",
    });
  });

  it("preserves a partial seed and recovers on an idempotent retry", async () => {
    const store = new MemoryStore();
    await install(store);
    const service = new BrandingService(new FailOnceBannerStore(store));
    await expect(service.seed(theme, banner)).rejects.toThrow(
      "injected banner failure",
    );
    expect(await service.readTheme()).toEqual(validateThemeBytes(theme));
    expect(await service.readBanner()).toBeNull();
    expect(await service.seed(theme, banner)).toEqual({
      theme: "exists",
      banner: "created",
    });
  });

  it("reconciles an ambiguous seed write when the exact bytes were committed", async () => {
    const store = new MemoryStore();
    await install(store);
    const service = new BrandingService(new AmbiguousStore(store));
    expect(await service.seed(theme, banner)).toEqual({
      theme: "exists",
      banner: "created",
    });
  });

  it("propagates unexpected storage failures", async () => {
    const store = new MemoryStore();
    await install(store);
    await expect(
      new BrandingService(new FailingReadStore(store)).readTheme(),
    ).rejects.toThrow("injected read failure");
  });
});

class RacedStore implements Store {
  listData: Store["listData"] = (...args) => this.inner.listData(...args);
  readData: Store["readData"] = (...args) => this.inner.readData(...args);
  headData: Store["headData"] = (...args) => this.inner.headData(...args);
  writeData: Store["writeData"] = (...args) => this.inner.writeData(...args);
  removeData: Store["removeData"] = (...args) => this.inner.removeData(...args);
  constructor(protected readonly inner: Store) {}
  get<T>(key: string) {
    return this.inner.get<T>(key);
  }
  readBytes(key: string, maxBytes: number) {
    return this.inner.readBytes(key, maxBytes);
  }
  readBytesIfChanged(key: string, maxBytes: number, ifNoneMatch?: string) {
    return this.inner.readBytesIfChanged(key, maxBytes, ifNoneMatch);
  }
  async putBytes(
    key: string,
    bytes: Uint8Array,
    contentType: "application/json" | "image/svg+xml",
    etag?: string,
  ) {
    if (key === "config/theme.json" && etag === undefined) {
      await this.inner.putBytes(
        key,
        new TextEncoder().encode("other"),
        contentType,
      );
      return false;
    }
    return this.inner.putBytes(key, bytes, contentType, etag);
  }
  put<T>(key: string, value: T, etag?: string) {
    return this.inner.put(key, value, etag);
  }
  remove(key: string, etag: string) {
    return this.inner.remove(key, etag);
  }
  list(prefix: string) {
    return this.inner.list(prefix);
  }
  upload(key: string, body: import("node:stream").Readable, size: number) {
    return this.inner.upload(key, body, size);
  }
  download(key: string) {
    return this.inner.download(key);
  }
}

class FailOnceBannerStore extends RacedStore {
  private didFail = false;
  async putBytes(
    key: string,
    bytes: Uint8Array,
    contentType: "application/json" | "image/svg+xml",
    etag?: string,
  ) {
    if (key === "config/banner.svg" && !this.didFail) {
      this.didFail = true;
      throw new Error("injected banner failure");
    }
    return this.inner.putBytes(key, bytes, contentType, etag);
  }
}

class AmbiguousStore extends RacedStore {
  private didFail = false;
  async putBytes(
    key: string,
    bytes: Uint8Array,
    contentType: "application/json" | "image/svg+xml",
    etag?: string,
  ) {
    const result = await this.inner.putBytes(key, bytes, contentType, etag);
    if (key === "config/theme.json" && result && !this.didFail) {
      this.didFail = true;
      throw new Error("injected lost response");
    }
    return result;
  }
}

class FailingReadStore extends RacedStore {
  async readBytes(key: string, maxBytes: number) {
    if (key === "config/theme.json") throw new Error("injected read failure");
    return super.readBytes(key, maxBytes);
  }
  async readBytesIfChanged(key: string, maxBytes: number, ifNoneMatch?: string) {
    if (key === "config/theme.json") throw new Error("injected read failure");
    return super.readBytesIfChanged(key, maxBytes, ifNoneMatch);
  }
}
