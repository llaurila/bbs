import { nightwireConfig } from "./config-fixture.js";
import { expect, it } from "vitest";
import { BrandingService } from "../src/core/branding.js";
import { ConfigService } from "../src/core/config.js";
import { buildApp } from "../src/server/app.js";
import { MemoryStore } from "../src/storage/memory.js";

const theme = {
  version: 1,
  colors: {
    background: "#040615",
    surface: "#080b22",
    text: "#cbc8ff",
    border: "#6660cb",
    primary: "#6dfaff",
    hotkey: "#ffda72",
    bar: "#272163",
    barText: "#dfddff",
    footerText: "#c3c1ff",
    bright: "#ffffff",
    success: "#6bffce",
    greeting: "#f3efff",
    action: "#f2eeff",
    highlight: "#39348b",
    muted: "#9892b7",
    input: "#101437",
    separator: "#443e8b",
    error: "#ffabae",
  },
} as const;
const svg =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 128"><path d="M0 0h1v1z" fill="#040615"/></svg>';
const bytes = (value: string) => new TextEncoder().encode(value);

it("publishes only validated branding before sign-in and serves a fixed safe SVG URL", async () => {
  const store = new MemoryStore();
  await new ConfigService(store).init(nightwireConfig());
  const empty = await buildApp(store);
  try {
    const response = await empty.inject("/api/home");
    expect(response.json().config.theme).toBeNull();
    expect(response.json().config.bannerRevision).toBeNull();
    expect((await empty.inject("/api/branding/banner")).statusCode).toBe(404);
  } finally {
    await empty.close();
  }
  const branding = new BrandingService(store);
  await branding.importTheme(bytes(JSON.stringify(theme)));
  await branding.importBanner(bytes(svg));
  const app = await buildApp(store);
  try {
    const home = await app.inject("/api/home");
    const payload = home.json();
    expect(payload.config.theme).toEqual(theme);
    expect(payload.config.bannerRevision).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(JSON.stringify(payload)).not.toContain(svg);
    expect(JSON.stringify(payload)).not.toMatch(
      /etag|bucket|config\/banner\.svg/i,
    );

    const image = await app.inject(
      `/api/branding/banner?revision=${payload.config.bannerRevision}`,
    );
    expect(image.statusCode).toBe(200);
    expect(image.headers["content-type"]).toMatch(/^image\/svg\+xml/);
    expect(image.headers["x-content-type-options"]).toBe("nosniff");
    expect(image.headers["content-security-policy"]).toContain("sandbox");
    expect(image.headers["content-security-policy"]).toContain(
      "default-src 'none'",
    );
    expect(image.headers["content-security-policy"]).toContain(
      "img-src 'none'",
    );
    expect(image.headers["content-security-policy"]).toContain(
      "connect-src 'none'",
    );
    expect(image.headers["cache-control"]).toContain("immutable");
    expect(image.body).toBe(svg);

    const stale = await app.inject(
      "/api/branding/banner?revision=stale-revision",
    );
    expect(stale.statusCode).toBe(404);
    expect(stale.body).not.toContain("<svg");
    const keyed = await app.inject(
      "/api/branding/banner?revision=ignored&key=users%2Falice",
    );
    expect(keyed.statusCode).toBe(400);
    expect(keyed.body).not.toContain("users/alice");

    const replacement =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 128"><rect width="320" height="128" fill="#040615"/></svg>';
    await branding.importBanner(bytes(replacement));
    const updated = await app.inject("/api/home");
    const nextRevision = updated.json().config.bannerRevision as string;
    expect(nextRevision).not.toBe(payload.config.bannerRevision);
    expect(
      (
        await app.inject(
          `/api/branding/banner?revision=${payload.config.bannerRevision}`,
        )
      ).statusCode,
    ).toBe(404);
    const latestImage = await app.inject(
      `/api/branding/banner?revision=${nextRevision}`,
    );
    expect(latestImage.statusCode).toBe(200);
    expect(latestImage.body).toBe(replacement);
  } finally {
    await app.close();
  }
});

it("falls back independently when a stored theme or banner is directly corrupted", async () => {
  const store = new MemoryStore();
  await new ConfigService(store).init(nightwireConfig());
  const themeBytes = bytes(JSON.stringify(theme));
  const bannerBytes = bytes(svg);
  expect(
    await store.putBytes("config/theme.json", themeBytes, "application/json"),
  ).toBe(true);
  expect(
    await store.putBytes("config/banner.svg", bannerBytes, "image/svg+xml"),
  ).toBe(true);
  const valid = await new BrandingService(store).readBanner();
  expect(valid).not.toBeNull();

  const themeEntry = await store.readBytes("config/theme.json", 8192);
  expect(themeEntry?.kind).toBe("value");
  if (themeEntry?.kind !== "value") throw new Error("Theme fixture missing");
  expect(
    await store.putBytes(
      "config/theme.json",
      bytes('{"version":1,"colors":{"background":"red"}}'),
      "application/json",
      themeEntry.etag,
    ),
  ).toBe(true);

  let app = await buildApp(store);
  try {
    const home = await app.inject("/api/home");
    expect(home.json().config.theme).toBeNull();
    expect(home.json().config.bannerRevision).toMatch(/^[A-Za-z0-9_-]+$/);
    expect((await app.inject("/api/branding/banner")).statusCode).toBe(200);
  } finally {
    await app.close();
  }

  const bannerEntry = await store.readBytes("config/banner.svg", 512 * 1024);
  expect(bannerEntry?.kind).toBe("value");
  if (bannerEntry?.kind !== "value") throw new Error("Banner fixture missing");
  expect(
    await store.putBytes(
      "config/banner.svg",
      bytes("<svg><script>alert(1)</script></svg>"),
      "image/svg+xml",
      bannerEntry.etag,
    ),
  ).toBe(true);

  app = await buildApp(store);
  try {
    const home = await app.inject("/api/home");
    expect(home.json().config.theme).toBeNull();
    expect(home.json().config.bannerRevision).toBeNull();
    const image = await app.inject("/api/branding/banner");
    expect(image.statusCode).toBe(404);
    expect(image.body).not.toContain("script");
    const currentTheme = await store.readBytes("config/theme.json", 8192);
    expect(currentTheme?.kind).toBe("value");
    if (currentTheme?.kind !== "value")
      throw new Error("Corrupt theme fixture missing");
    expect(
      await store.putBytes(
        "config/theme.json",
        themeBytes,
        "application/json",
        currentTheme.etag,
      ),
    ).toBe(true);
    const bannerOnlyFailure = await app.inject("/api/home");
    expect(bannerOnlyFailure.json().config.theme).toEqual(theme);
    expect(bannerOnlyFailure.json().config.bannerRevision).toBeNull();
  } finally {
    await app.close();
  }
});
