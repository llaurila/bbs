import { nightwireConfig } from "./config-fixture.js";
// pnpm build && BBS_UI=1 pnpm test tests/ui.test.ts (Playwright Chromium)
import { expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { resolve } from "node:path";
import { BrandingService } from "../src/core/branding.js";

const built = (module: string) => import(resolve(`dist/${module}.js`));

it.skipIf(process.env.BBS_UI !== "1").each([
  ["desktop", 1440, 900],
  ["mobile", 390, 844],
] as const)(
  "keyboard BBS session on %s",
  async (name, width, height) => {
    const { buildApp }: typeof import("../src/server/app.js") =
      await built("server/app");
    const { MemoryStore }: typeof import("../src/storage/memory.js") =
      await built("storage/memory");
    const { ConfigService }: typeof import("../src/core/config.js") =
      await built("core/config");
    const { MessageService }: typeof import("../src/core/messages.js") =
      await built("core/messages");
    const { AuthService }: typeof import("../src/core/auth.js") =
      await built("core/auth");
    const store = new MemoryStore();
    const config = new ConfigService(store);
    await config.init(nightwireConfig());
    await new BrandingService(store).seed(
      await readFile(
        new URL("../templates/nightwire/theme.json", import.meta.url),
      ),
      await readFile(
        new URL("../templates/nightwire/banner.svg", import.meta.url),
      ),
    );
    const sender = await new AuthService(store).register(
      "NightOwl",
      "Sample User",
      "testing-123",
    );
    const post = (subject: string, body: string) =>
      new MessageService(store).post(area, sender, {
        to: "All",
        subject,
        body,
      });
    const area = (await config.read()).messageAreas[0]!.id;
    const content = "<b>text only</b>\n   " + "X".repeat(150);
    await post("First", content);
    await post("Second", "Another message");
    const app = await buildApp(store, { web: true });
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({ viewport: { width, height } });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.name));
      page.setDefaultTimeout(3000);
      const boardActors: string[] = [];
      await page.route("**/api/boards", async (route) => {
        boardActors.push(route.request().headers()["x-bbs-actor"] ?? "");
        await route.continue();
      });
      const key = (k: string) => page.keyboard.press(k);
      const type = (value: string) => page.keyboard.type(value);
      const focused = () =>
        page.evaluate(() => document.activeElement?.getAttribute("name"));
      const expectPage = async (title: string) => {
        await page
          .getByRole("heading", { level: 1, name: title, exact: true })
          .waitFor();
        await page.locator("section[aria-busy=false]").waitFor();
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(width);
      };
      const go = async (k: string, title: string) => {
        await key(k);
        await expectPage(title);
      };
      await page.goto(await app.listen({ host: "127.0.0.1", port: 0 }));
      await expectPage("System access");
      if (process.env.BBS_UI_SHOTS) {
        await page.waitForFunction(() => {
          const image = document.querySelector<HTMLImageElement>(".banner img");
          return image?.complete && image.naturalWidth > 0;
        });
        await page.screenshot({
          path: resolve(process.env.BBS_UI_SHOTS, `nightwire-${name}.png`),
        });
      }
      await key("a");
      await expectPage("About");
      await key("q");
      await expectPage("System access");
      await key("Shift+r");
      await expectPage("System access");
      await key("ArrowDown");
      await key("ArrowDown");
      expect(
        await page
          .getByRole("button", { name: "Register" })
          .evaluate((el) => el === document.activeElement),
      ).toBe(true);
      await go("Enter", "Register");
      expect(await focused()).toBe("nickname");
      await type("quiet");
      await key("Tab");
      await type("Test User");
      await key("Tab");
      await type("test-pass");
      await go("Enter", "Sign in");
      expect(await focused()).toBe("password");
      await type("incorrect");
      await key("Enter");
      await page
        .getByRole("alert")
        .getByText("Invalid nickname or password")
        .waitFor();
      expect(await focused()).toBe("password");
      await key("Control+a");
      await type("test-pass");
      await go("Enter", "Main menu");
      expect(boardActors[0]).toBeTruthy();
      expect(new Set(boardActors).size).toBe(1);
      expect(
        await page
          .locator("h1 span")
          .evaluate((el) => getComputedStyle(el).textDecorationLine),
      ).toBe("underline");
      await go("s", "New messages");
      await go("1", "Reader");
      expect(await page.locator("pre").textContent()).toBe(content);
      expect(await page.locator("pre b").count()).toBe(0);
      await key("n");
      await page.locator("pre").getByText("Another message").waitFor();
      await key("p");
      await page.locator("pre").getByText("text only").waitFor();
      await go("r", "Reply");
      expect(await focused()).toBe("body");
      expect(await page.locator("textarea").inputValue()).toMatch(
        /^> <b>text only/,
      );
      await type("qrpm");
      await key("Tab");
      await go("Enter", "Reader");
      expect(await page.locator("pre").textContent()).toContain("qrpm");
      await go("l", "Message list");
      await go("g", "Go to message");
      await type("2");
      await go("Enter", "Reader");
      await go("q", "New messages");
      await page.getByText("No new messages.").waitFor();
      await go("q", "Main menu");
      await go("m", "Message boards");
      await go("2", "Message list");
      await go("g", "Go to message");
      await type("1");
      const emptyArea = (await config.read()).messageAreas[1]!.id;
      await page.route(
        `**/api/boards/${emptyArea}/read`,
        async (route) => {
          await new MessageService(store).post(emptyArea, sender, {
            subject: "Late arrival",
            to: "All",
            body: "Just published",
          });
          await route.continue();
        },
        { times: 1 },
      );
      await go("Enter", "Reader");
      expect(await page.locator("pre").textContent()).toBe("Just published");
      await go("q", "Message boards");
      await go("1", "Message list");
      await go("f", "Reader");
      await go("w", "New message");
      await key("Tab");
      await type("Subject");
      await key("Tab");
      await type("Post");
      await key("Tab");
      await go("Enter", "Reader");
      await go("a", "Message list");
      await go("q", "Message boards");
      await go("q", "Main menu");
      await go("f", "File areas");
      await go("1", "Files");
      await go("u", "Upload file");
      await page.locator("[type=file]").setInputFiles({
        name: "notes.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("Notes"),
      });
      await page.getByLabel("Description").fill("Testing");
      await go("Enter", "File details");
      const download = page.waitForEvent("download");
      await key("d");
      expect((await download).suggestedFilename()).toBe("notes.txt");
      await go("q", "Files");
      await go("q", "File areas");
      await go("q", "Main menu");
      await go("u", "User settings");
      await go("p", "Change password");
      await type("test-pass");
      await key("Tab");
      await type("changed-pass");
      await go("Enter", "Sign in");
      await type("quiet");
      await key("Tab");
      await type("changed-pass");
      await go("Enter", "Main menu");
      expect(await page.locator("section").textContent()).not.toContain(
        "First visit",
      );
      const other = await page.context().newPage();
      await other.goto(page.url());
      await other
        .getByRole("heading", { name: "Main menu", exact: true })
        .waitFor();
      await other.keyboard.press("g");
      await other
        .getByRole("heading", { name: "Goodbye", exact: true })
        .waitFor();
      await expectPage("System access");
      await other.close();
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
      await app.close();
    }
  },
  30000,
);
