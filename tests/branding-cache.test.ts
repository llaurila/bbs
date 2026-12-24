import { describe, expect, it, vi } from "vitest";
import * as brandingSvg from "../src/core/branding-svg.js";
import { BrandingService } from "../src/core/branding.js";
import { MemoryStore } from "../src/storage/memory.js";

const hashProbe = vi.hoisted(() => ({ createHash: vi.fn() }));
vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  hashProbe.createHash.mockImplementation(actual.createHash);
  return { ...actual, createHash: hashProbe.createHash };
});

const theme = (color = "#123456") =>
  new TextEncoder().encode(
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
        ].map((key) => [key, color]),
      ),
    }),
  );
const banner = (label = "banner") =>
  new TextEncoder().encode(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 128"><text>${label}</text></svg>`,
  );

class CountingStore extends MemoryStore {
  readonly conditionalReads: { key: string; etag?: string }[] = [];
  readonly ordinaryReads: string[] = [];
  failures = new Set<string>();
  gate?: Promise<void>;

  override async readBytes(key: string, maxBytes: number) {
    this.ordinaryReads.push(key);
    if (this.failures.has(key)) throw new Error(`read failed: ${key}`);
    return super.readBytes(key, maxBytes);
  }

  override async readBytesIfChanged(key: string, maxBytes: number, etag?: string) {
    this.conditionalReads.push({ key, etag });
    if (this.failures.has(key)) throw new Error(`read failed: ${key}`);
    const result = await super.readBytesIfChanged(key, maxBytes, etag);
    if (this.gate) await this.gate;
    return result;
  }
}

const install = async (store: MemoryStore) => {
  await store.put("config/system.json", {
    version: 1,
    name: "Cache test",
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
};

const save = async (store: MemoryStore, key: string, bytes: Uint8Array) => {
  const type = key.endsWith(".svg") ? "image/svg+xml" : "application/json";
  const current = await store.readBytes(key, 1024 * 1024);
  expect(
    await store.putBytes(
      key,
      bytes,
      type,
      current?.etag,
    ),
  ).toBe(true);
};

describe("branding per-instance cache", () => {
  it("caches cold and warm reads, uses conditional reads, and tracks assets independently", async () => {
    const store = new CountingStore();
    const now = { value: 1_000 };
    const service = new BrandingService(store, () => now.value);
    await save(store, "config/theme.json", theme());
    await save(store, "config/banner.svg", banner());

    const firstTheme = await service.readTheme();
    const firstBanner = await service.readBanner();
    expect(firstTheme?.version).toBe(1);
    expect(firstBanner?.revision).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(store.conditionalReads).toHaveLength(2);
    expect(store.conditionalReads.map((read) => read.etag)).toEqual([
      undefined,
      undefined,
    ]);

    await service.readTheme();
    await service.readBanner();
    expect(store.conditionalReads).toHaveLength(2);

    now.value += 30_000;
    expect((await service.readTheme())?.colors.background).toBe("#123456");
    expect(store.conditionalReads).toHaveLength(3);
    expect(store.conditionalReads[2]).toMatchObject({
      key: "config/theme.json",
      etag: expect.any(String),
    });
    // The theme's refresh did not invalidate or refresh the banner.
    expect(store.conditionalReads[2]?.key).toBe("config/theme.json");

    now.value += 30_000;
    await save(store, "config/theme.json", theme("#abcdef"));
    expect((await service.readTheme())?.colors.background).toBe("#abcdef");
    expect((await service.readBanner())?.revision).toBe(firstBanner?.revision);
    expect(store.conditionalReads).toHaveLength(5);
  });

  it("coalesces concurrent cold reads into one conditional storage read", async () => {
    const store = new CountingStore();
    await save(store, "config/theme.json", theme());
    let release!: () => void;
    store.gate = new Promise<void>((resolve) => (release = resolve));
    const service = new BrandingService(store, () => 10_000);

    const callers = Array.from({ length: 20 }, () => service.readTheme());
    await Promise.resolve();
    expect(store.conditionalReads).toHaveLength(1);
    release();
    const results = await Promise.all(callers);
    expect(results.every((result) => result?.version === 1)).toBe(true);
    expect(store.conditionalReads).toHaveLength(1);
  });

  it("coalesces concurrent expired refreshes into one conditional read", async () => {
    const store = new CountingStore();
    const now = { value: 0 };
    await save(store, "config/theme.json", theme());
    const service = new BrandingService(store, () => now.value);
    await service.readTheme();

    now.value += 30_000;
    let release!: () => void;
    store.gate = new Promise<void>((resolve) => (release = resolve));
    const callers = Array.from({ length: 20 }, () => service.readTheme());
    await Promise.resolve();
    expect(store.conditionalReads).toHaveLength(2);
    expect(store.conditionalReads[1]).toMatchObject({
      key: "config/theme.json",
      etag: expect.any(String),
    });
    release();
    const results = await Promise.all(callers);
    expect(results.every((result) => result?.version === 1)).toBe(true);
    expect(store.conditionalReads).toHaveLength(2);
  });

  it("lets separate instances converge on updates at their own expiry times", async () => {
    const store = new CountingStore();
    const firstClock = { value: 0 };
    const secondClock = { value: 500 };
    await save(store, "config/theme.json", theme());
    const first = new BrandingService(store, () => firstClock.value);
    const second = new BrandingService(store, () => secondClock.value);
    expect((await first.readTheme())?.colors.background).toBe("#123456");
    expect((await second.readTheme())?.colors.background).toBe("#123456");

    await save(store, "config/theme.json", theme("#abcdef"));
    firstClock.value = 30_000;
    expect((await first.readTheme())?.colors.background).toBe("#abcdef");
    // The second instance is still fresh until its own 30-second deadline.
    expect((await second.readTheme())?.colors.background).toBe("#123456");
    secondClock.value = 30_500;
    expect((await second.readTheme())?.colors.background).toBe("#abcdef");
    expect(store.conditionalReads).toHaveLength(4);
  });

  it("does not revalidate SVG or rehash its revision on warm or 304 reads", async () => {
    const store = new CountingStore();
    const now = { value: 0 };
    await save(store, "config/banner.svg", banner());
    const validate = vi.spyOn(brandingSvg, "validateBannerBytes");
    const createHash = hashProbe.createHash;
    createHash.mockClear();
    try {
      const service = new BrandingService(store, () => now.value);
      const initial = await service.readBanner();
      expect(initial?.revision).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(validate).toHaveBeenCalledTimes(1);
      expect(createHash).toHaveBeenCalledTimes(1);

      await service.readBanner();
      expect(validate).toHaveBeenCalledTimes(1);
      expect(createHash).toHaveBeenCalledTimes(1);

      now.value += 30_000;
      expect((await service.readBanner())?.revision).toBe(initial?.revision);
      expect(store.conditionalReads).toHaveLength(2);
      expect(store.conditionalReads[1]?.etag).toEqual(expect.any(String));
      expect(validate).toHaveBeenCalledTimes(1);
      expect(createHash).toHaveBeenCalledTimes(1);
    } finally {
      vi.restoreAllMocks();
      createHash.mockClear();
    }
  });

  it("propagates a revision-hash failure after a changed banner instead of serving stale data", async () => {
    const store = new CountingStore();
    const now = { value: 0 };
    await save(store, "config/banner.svg", banner("before"));
    const service = new BrandingService(store, () => now.value);
    const before = await service.readBanner();
    expect(before?.bytes).toEqual(banner("before"));

    now.value += 30_000;
    await save(store, "config/banner.svg", banner("after"));
    hashProbe.createHash.mockImplementationOnce(() => {
      throw new Error("injected revision hash failure");
    });
    await expect(service.readBanner()).rejects.toThrow(
      "injected revision hash failure",
    );

    const recovered = await service.readBanner();
    expect(recovered?.bytes).toEqual(banner("after"));
    expect(recovered?.revision).not.toBe(before?.revision);
    expect(store.conditionalReads).toHaveLength(3);
  });

  it("negative-caches missing and invalid assets, then replaces them after a confirmed change", async () => {
    const store = new CountingStore();
    const now = { value: 0 };
    const service = new BrandingService(store, () => now.value);
    expect(await service.readTheme()).toBeNull();
    expect(await service.readTheme()).toBeNull();
    expect(store.conditionalReads).toHaveLength(1);

    now.value += 30_000;
    await save(store, "config/theme.json", new TextEncoder().encode("not json"));
    expect(await service.readTheme()).toBeNull();
    expect(store.conditionalReads).toHaveLength(2);
    await service.readTheme();
    expect(store.conditionalReads).toHaveLength(2);

    now.value += 30_000;
    await save(store, "config/theme.json", theme());
    expect((await service.readTheme())?.version).toBe(1);
    expect(store.conditionalReads).toHaveLength(3);
  });

  it("refreshes deletion and caches invalid replacements rather than serving an old valid value", async () => {
    const store = new CountingStore();
    const now = { value: 0 };
    await save(store, "config/theme.json", theme());
    const service = new BrandingService(store, () => now.value);
    expect((await service.readTheme())?.version).toBe(1);

    now.value += 30_000;
    await save(store, "config/theme.json", new TextEncoder().encode("{}"));
    expect(await service.readTheme()).toBeNull();
    expect(await service.readTheme()).toBeNull();

    now.value += 30_000;
    const current = await store.readBytes("config/theme.json", 1024);
    if (!current) throw new Error("expected invalid theme object");
    expect(await store.remove("config/theme.json", current.etag)).toBe(true);
    expect(await service.readTheme()).toBeNull();
    expect(store.conditionalReads).toHaveLength(3);
  });

  it("serves bounded stale valid data only on transient failures and retries without extending its age", async () => {
    const store = new CountingStore();
    const now = { value: 5_000 };
    await save(store, "config/theme.json", theme());
    const service = new BrandingService(store, () => now.value);
    const initial = await service.readTheme();
    expect(initial?.version).toBe(1);
    const initialReads = store.conditionalReads.length;

    now.value += 30_000;
    store.failures.add("config/theme.json");
    expect(await service.readTheme()).toEqual(initial);
    const afterFailure = store.conditionalReads.length;
    expect(afterFailure).toBe(initialReads + 1);
    expect(await service.readTheme()).toEqual(initial);
    expect(store.conditionalReads).toHaveLength(afterFailure);

    now.value += 30_000;
    expect(await service.readTheme()).toEqual(initial);
    expect(store.conditionalReads).toHaveLength(afterFailure + 1);

    now.value = 5_000 + 5 * 60_000 + 1;
    await expect(service.readTheme()).rejects.toThrow("read failed");
    await expect(service.readTheme()).rejects.toThrow("read failed");
    expect(await service.readTheme().catch(() => null)).toBeNull();
    expect(store.conditionalReads.length).toBeGreaterThan(afterFailure + 1);
  });

  it("forces reads and forbids stale fallback after an injected clock moves backwards", async () => {
    const store = new CountingStore();
    const now = { value: 100_000 };
    await save(store, "config/theme.json", theme());
    const service = new BrandingService(store, () => now.value);
    expect((await service.readTheme())?.version).toBe(1);

    now.value = 0;
    store.failures.add("config/theme.json");
    await expect(service.readTheme()).rejects.toThrow("read failed");
    expect(store.conditionalReads).toHaveLength(2);

    store.failures.clear();
    expect((await service.readTheme())?.version).toBe(1);
    expect((await service.readTheme())?.version).toBe(1);
    // Results observed while regressed are returned to callers, not cached.
    expect(store.conditionalReads).toHaveLength(4);

    now.value = 100_000;
    expect((await service.readTheme())?.version).toBe(1);
    expect(store.conditionalReads).toHaveLength(5);
    await service.readTheme();
    expect(store.conditionalReads).toHaveLength(5);
  });

  it("throws cold failures, clears failed refreshes, and keeps instances isolated", async () => {
    const store = new CountingStore();
    const now = () => 0;
    const first = new BrandingService(store, now);
    const second = new BrandingService(store, now);
    store.failures.add("config/theme.json");
    const coldFailures = await Promise.allSettled([
      first.readTheme(),
      first.readTheme(),
    ]);
    expect(coldFailures.map((result) => result.status)).toEqual([
      "rejected",
      "rejected",
    ]);
    expect(store.conditionalReads).toHaveLength(1);

    store.failures.clear();
    expect(await first.readTheme()).toBeNull();
    expect(await second.readTheme()).toBeNull();
    expect(store.conditionalReads).toHaveLength(3);
  });

  it("protects cached values from caller mutation and lets inspect bypass cache", async () => {
    const store = new CountingStore();
    const now = { value: 0 };
    await save(store, "config/theme.json", theme());
    await save(store, "config/banner.svg", banner());
    const service = new BrandingService(store, () => now.value);
    const firstTheme = await service.readTheme();
    const firstBanner = await service.readBanner();
    if (!firstTheme || !firstBanner) throw new Error("expected valid assets");
    firstTheme.colors.background = "#ffffff";
    firstBanner.bytes.fill(0);
    expect((await service.readTheme())?.colors.background).toBe("#123456");
    expect((await service.readBanner())?.bytes).toEqual(banner());

    await save(store, "config/theme.json", theme("#abcdef"));
    expect((await service.inspect()).theme).toBe("valid");
    expect(store.ordinaryReads).toContain("config/theme.json");
    // The following read cannot reuse an obsolete pre-inspection entry.
    expect((await service.readTheme())?.colors.background).toBe("#abcdef");
  });

  it("does not let an in-flight pre-import read repopulate the invalidated cache", async () => {
    const store = new CountingStore();
    await install(store);
    await save(store, "config/theme.json", theme());
    const now = { value: 0 };
    const service = new BrandingService(store, () => now.value);
    await service.readTheme();

    now.value += 30_000;
    let release!: () => void;
    store.gate = new Promise<void>((resolve) => (release = resolve));
    const oldRead = service.readTheme();
    await Promise.resolve();
    expect(store.conditionalReads).toHaveLength(2);

    await service.importTheme(theme("#abcdef"));
    store.gate = undefined;
    expect((await service.readTheme())?.colors.background).toBe("#abcdef");
    release();
    // The older operation may return its own snapshot, but it cannot poison
    // cache state after the import invalidated that generation.
    expect((await oldRead)?.colors.background).toBe("#123456");
    expect((await service.readTheme())?.colors.background).toBe("#abcdef");
  });

  it("invalidates a cached asset after an import", async () => {
    const store = new CountingStore();
    await install(store);
    await save(store, "config/theme.json", theme());
    const now = { value: 0 };
    const service = new BrandingService(store, () => now.value);
    expect((await service.readTheme())?.colors.background).toBe("#123456");
    await service.importTheme(theme("#abcdef"));
    expect((await service.readTheme())?.colors.background).toBe("#abcdef");
  });
});
