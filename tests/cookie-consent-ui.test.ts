// Run with: pnpm build; then set BBS_UI=1 and run pnpm test tests/cookie-consent-ui.test.ts.
import { resolve } from "node:path";
import { chromium, type Page } from "playwright";
import { expect, it } from "vitest";
import { AuthService } from "../src/core/auth.js";
import { ConfigService } from "../src/core/config.js";
import { buildApp } from "../src/server/app.js";
import { MemoryStore } from "../src/storage/memory.js";
import { nightwireConfig } from "./config-fixture.js";

const sizes = [
  ["desktop", 1440, 900],
  ["narrow", 320, 700],
] as const;

async function scenario(
  width: number,
  height: number,
  run: (page: Page) => Promise<void>,
) {
  const store = new MemoryStore();
  await new ConfigService(store).init(nightwireConfig());
  await new AuthService(store).register(
    "PolicyCaller",
    "Local Test",
    "local test phrase",
  );
  const app = await buildApp(store, {
    web: true,
    root: resolve("dist/public"),
  });
  try {
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width, height } });
      page.setDefaultTimeout(5000);
      await page.goto(address);
      await heading(page, "System access").waitFor();
      await page.locator("section[aria-busy=false]").waitFor();
      await run(page);
    } finally {
      await browser.close();
    }
  } finally {
    await app.close();
  }
}

const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });
const policy = (page: Page) => page.locator("details");
const summary = (page: Page) =>
  page.getByText("Cookie policy", { exact: true }).first();
const focused = (locator: ReturnType<Page["locator"]>) =>
  locator.evaluate((element) => element === document.activeElement);

async function fits(page: Page, width: number) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(width);
}

async function policyContent(page: Page, width: number) {
  await page
    .getByRole("heading", { level: 2, name: "Cookie policy" })
    .waitFor();
  const content = await policy(page).innerText();
  expect(content).toContain("Registration does not create a session");
  expect(content).toContain("__Host-bbs");
  expect(content).toContain("HTTP-only");
  expect(content).toContain("SameSite Strict");
  expect(content).toContain("session duration configured by the SysOp");
  expect(content).toContain(
    "Signing out or changing your password clears the cookie",
  );
  expect(content).toMatch(
    /Removing the cookie in your browser stops that browser sending it,\s*but does not immediately revoke the server-side session\./,
  );
  await fits(page, width);
}

async function noClientState(page: Page) {
  expect(await page.context().cookies()).toEqual([]);
  expect(
    await page.evaluate(async () => ({
      cookie: document.cookie,
      local: Object.keys(localStorage),
      session: Object.keys(sessionStorage),
      databases: await indexedDB.databases(),
      caches: await caches.keys(),
    })),
  ).toEqual({ cookie: "", local: [], session: [], databases: [], caches: [] });
}

async function openSignInPolicy(page: Page, width: number) {
  await page.keyboard.press("l");
  await heading(page, "Sign in").waitFor();
  expect(
    await page
      .getByText(
        /By signing in, you consent to this BBS setting and using its session cookie\./,
      )
      .isVisible(),
  ).toBe(true);
  expect(await focused(page.getByLabel("Nickname"))).toBe(true);
  await page.keyboard.type("PolicyCaller");
  await page.keyboard.press("Tab");
  await page.keyboard.type("local test phrase");
  await page.keyboard.press("Tab");
  expect(await focused(summary(page))).toBe(true);
  await page.keyboard.press("Enter");
  await policyContent(page, width);
  await expect
    .poll(() =>
      page.getByRole("button", { name: "Back to sign in" }).isEnabled(),
    )
    .toBe(true);
}

async function draftIntact(page: Page) {
  expect(await page.getByLabel("Nickname").inputValue()).toBe("PolicyCaller");
  expect(await page.getByLabel("Password", { exact: true }).inputValue()).toBe(
    "local test phrase",
  );
}

it.skipIf(process.env.BBS_UI !== "1").each(sizes)(
  "welcome policy can be opened and closed by keyboard on %s",
  async (_size, width, height) => {
    await scenario(width, height, async (page) => {
      await noClientState(page);
      await fits(page, width);
      // Tab from the automatically focused heading through the welcome menu.
      for (const name of ["Login", "Register", "About"]) {
        await page.keyboard.press("Tab");
        expect(await focused(page.getByRole("button", { name }))).toBe(true);
      }
      await page.keyboard.press("Tab");
      expect(await focused(summary(page))).toBe(true);
      await page.keyboard.press("Enter");
      await policyContent(page, width);
      await noClientState(page);
      await expect
        .poll(() =>
          page.getByRole("button", { name: "Back to welcome" }).isEnabled(),
        )
        .toBe(true);
      await page.keyboard.press("Tab");
      expect(
        await focused(page.getByRole("button", { name: "Back to welcome" })),
      ).toBe(true);
      await page.keyboard.press("Enter");
      await expect
        .poll(() => policy(page).evaluate((el: HTMLDetailsElement) => el.open))
        .toBe(false);
      expect(await focused(summary(page))).toBe(true);
      await noClientState(page);
    });
  },
  30000,
);

it.skipIf(process.env.BBS_UI !== "1").each(sizes)(
  "sign-in policy back button preserves the draft using a keyboard on %s",
  async (_size, width, height) => {
    await scenario(width, height, async (page) => {
      let loginRequests = 0;
      page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/api/login") loginRequests++;
      });
      await openSignInPolicy(page, width);
      await noClientState(page);
      expect(loginRequests).toBe(0);
      await page.keyboard.press("Tab");
      expect(
        await focused(page.getByRole("button", { name: "Back to sign in" })),
      ).toBe(true);
      await page.keyboard.press("Enter");
      await expect
        .poll(() => policy(page).evaluate((el: HTMLDetailsElement) => el.open))
        .toBe(false);
      expect(await focused(summary(page))).toBe(true);
      await draftIntact(page);
      await noClientState(page);
      expect(loginRequests).toBe(0);
    });
  },
  30000,
);

it.skipIf(process.env.BBS_UI !== "1").each(sizes)(
  "sign-in after reviewing policy creates the essential session on %s",
  async (_size, width, height) => {
    await scenario(width, height, async (page) => {
      let loginRequests = 0;
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.name));
      page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/api/login") loginRequests++;
      });
      await openSignInPolicy(page, width);
      await noClientState(page);
      expect(loginRequests).toBe(0);
      // The summary is a second native keyboard method of returning to the form.
      await page.keyboard.press("Enter");
      await expect
        .poll(() => policy(page).evaluate((el: HTMLDetailsElement) => el.open))
        .toBe(false);
      await draftIntact(page);
      await noClientState(page);
      expect(loginRequests).toBe(0);
      await page.keyboard.press("Shift+Tab");
      expect(await focused(page.getByLabel("Password", { exact: true }))).toBe(
        true,
      );
      await page.keyboard.press("Enter");
      await heading(page, "Main menu").waitFor();
      await page.locator("section[aria-busy=false]").waitFor();
      expect(loginRequests).toBe(1);
      const cookies = await page.context().cookies();
      expect(cookies).toHaveLength(1);
      expect(cookies[0]).toMatchObject({
        name: "bbs",
        httpOnly: true,
        sameSite: "Strict",
        path: "/",
      });
      expect(await page.evaluate(() => document.cookie)).toBe("");
      await fits(page, width);
      expect(errors).toEqual([]);
    });
  },
  30000,
);
