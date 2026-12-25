// BBS_UI=1 BBS_UI_SHOTS=/tmp/opencode/branding-final pnpm test tests/branding-ui.test.ts
import { expect, it } from "vitest";
import { chromium } from "playwright";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { AddressInfo } from "node:net";
import { createServer } from "vite";

const nightwireTheme = {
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
};

const config = (name: string, revision: string, theme = nightwireTheme) => ({
  name,
  description: "A bulletin board for the night shift.",
  sysop: "SysOp",
  welcome: "Welcome to Nightwire.",
  motd: "",
  timezone: "UTC",
  registration: true,
  maintenance: false,
  maxMessageLength: 100000,
  maxUploadBytes: 1024,
  theme,
  bannerRevision: revision,
});

it.skipIf(process.env.BBS_UI !== "1").each([
  ["desktop", 1440, 900],
  ["mobile", 390, 844],
] as const)(
  "keeps branding and keyboard flow intact on %s",
  async (size, width, height) => {
    const banner = await readFile(
      resolve("templates/nightwire/banner.svg"),
      "utf8",
    );
    const vite = await createServer({
      configFile: false,
      root: resolve("web"),
      logLevel: "error",
      server: { host: "127.0.0.1", port: 0 },
    });
    await vite.listen();
    const address = vite.httpServer?.address() as AddressInfo;
    const browser = await chromium.launch();
    let homeRequests = 0;
    let failingBannerRequests = 0;
    const bannerRevisions: string[] = [];
    try {
      const page = await browser.newPage({ viewport: { width, height } });
      page.setDefaultTimeout(5000);
      const longName =
        "A Very Long Community BBS Name That Must Wrap Safely";
      const changedTheme = {
        ...nightwireTheme,
        colors: { ...nightwireTheme.colors, primary: "#ffcc88" },
      };
      const refreshedTheme = {
        ...changedTheme,
        colors: { ...changedTheme.colors, highlight: "#123456" },
      };
      await page.route("**/api/home", async (route) => {
        homeRequests += 1;
        const updatedConfig =
          homeRequests === 1
            ? config("Nightwire BBS", "nightwire_one")
            : homeRequests === 2
              ? config("Nightwire BBS refreshed", "nightwire_one")
              : homeRequests === 3
                ? config(longName, "nightwire_one")
                : homeRequests === 4
                  ? config(longName, "nightwire_one", changedTheme)
                  : config(longName, "opaque-two", refreshedTheme);
        await route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({ config: updatedConfig, user: null }),
        });
      });
      await page.route("**/api/branding/banner*", async (route) => {
        const url = new URL(route.request().url());
        const revision = url.searchParams.get("revision") ?? "";
        bannerRevisions.push(revision);
        if (revision === "opaque-two" && failingBannerRequests === 0) {
          failingBannerRequests += 1;
          await route.fulfill({ status: 503, body: "Unavailable" });
        } else {
          await route.fulfill({
            contentType: "image/svg+xml",
            body: banner,
          });
        }
      });
      await page.goto(`http://127.0.0.1:${address.port}/`);
      await page.getByRole("heading", { level: 1, name: "System access" }).waitFor();
      await page.waitForFunction(
        () => document.querySelector<HTMLImageElement>(".banner img")?.naturalWidth,
      );
      const image = page.locator(".banner img");
      expect(await image.getAttribute("src")).toBe(
        "/api/branding/banner?revision=nightwire_one",
      );
      expect(await image.getAttribute("alt")).toBe("");
      expect(await page.locator(".banner").textContent()).toBe("");
      expect(
        await image.evaluate((img: HTMLImageElement) =>
          img.naturalWidth / img.naturalHeight,
        ),
      ).toBeCloseTo(2.5, 2);
      expect(await page.locator("header").textContent()).toContain(
        "Nightwire BBS",
      );
      await expect.poll(() => page.title()).toBe("Welcome • Nightwire BBS");
      expect(
        await page.evaluate(() =>
          getComputedStyle(document.documentElement).getPropertyValue("--primary").trim(),
        ),
      ).toBe("#6dfaff");
      if (process.env.BBS_UI_SHOTS)
        await page.screenshot({
          path: resolve(process.env.BBS_UI_SHOTS, `nightwire-${size}.png`),
        });

      await page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
      await expect.poll(() => homeRequests).toBe(2);
      // A distinct visible name proves this refresh was applied before another
      // visibility event; request arrival alone does not mean fulfillment.
      await expect.poll(() => page.title()).toBe("Welcome • Nightwire BBS refreshed");
      expect(await page.locator("header").textContent()).toContain(
        "Nightwire BBS refreshed",
      );
      await expect.poll(() => bannerRevisions.length).toBe(1);

      await page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
      await expect.poll(() => homeRequests).toBe(3);
      await expect.poll(() => page.title()).toBe(`Welcome • ${longName}`);
      expect(await page.locator("header").textContent()).toContain(longName);
      expect(
        await page.evaluate(() =>
          getComputedStyle(document.documentElement).getPropertyValue("--primary").trim(),
        ),
      ).toBe("#6dfaff");
      expect(await image.getAttribute("src")).toBe(
        "/api/branding/banner?revision=nightwire_one",
      );
      expect(bannerRevisions).toEqual(["nightwire_one"]);

      await page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
      await expect.poll(() => homeRequests).toBe(4);
      expect(await page.title()).toBe(`Welcome • ${longName}`);
      await expect.poll(() =>
        page.evaluate(() =>
          getComputedStyle(document.documentElement).getPropertyValue("--primary").trim(),
        ),
      ).toBe("#ffcc88");
      expect(await image.getAttribute("src")).toBe(
        "/api/branding/banner?revision=nightwire_one",
      );
      expect(bannerRevisions).toEqual(["nightwire_one"]);

      await page.keyboard.press("r");
      const nickname = page.getByLabel("Nickname");
      await nickname.waitFor();
      await nickname.fill("draft-name");
      await expect.poll(() => page.title()).toBe(`Register • ${longName}`);
      await page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
      await expect.poll(() => homeRequests).toBe(5);
      // The changed highlight is visible on the editor even though its banner
      // is not mounted, proving the new revision was applied before leaving it.
      await expect.poll(() =>
        page.evaluate(() =>
          getComputedStyle(document.documentElement).getPropertyValue("--highlight").trim(),
        ),
      ).toBe("#123456");
      await page.getByRole("heading", { level: 1, name: "Register" }).waitFor();
      expect(await nickname.inputValue()).toBe("draft-name");
      expect(
        await nickname.evaluate((element) => element === document.activeElement),
      ).toBe(true);
      expect(await page.title()).toBe(`Register • ${longName}`);
      expect(
        await page.evaluate(() =>
          getComputedStyle(document.documentElement).getPropertyValue("--primary").trim(),
        ),
      ).toBe("#ffcc88");

      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await page.keyboard.press("q");
      await page.getByRole("heading", { level: 1, name: "System access" }).waitFor();
      await page.getByRole("heading", { level: 2, name: longName }).waitFor();
      await expect.poll(() => failingBannerRequests).toBe(1);
      expect(await page.locator(".banner img").count()).toBe(0);
      expect(bannerRevisions).toEqual(["nightwire_one", "opaque-two"]);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);

      await page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
      await expect.poll(() => homeRequests).toBe(6);
      await expect.poll(() => bannerRevisions.length).toBe(3);
      await page.waitForFunction(() => {
        const img = document.querySelector<HTMLImageElement>(".banner img");
        return img?.complete && img.naturalWidth > 0;
      });
      expect(failingBannerRequests).toBe(1);
      expect(bannerRevisions).toEqual([
        "nightwire_one",
        "opaque-two",
        "opaque-two",
      ]);
      expect(await page.locator(".banner img").getAttribute("src")).toBe(
        "/api/branding/banner?revision=opaque-two",
      );
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
    } finally {
      await browser.close();
      await vite.close();
    }
  },
  30000,
);
