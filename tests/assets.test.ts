import { it, expect } from "vitest";
import { resolve } from "node:path";
import { http } from "../src/server/http.js";
import { serveWeb } from "../src/server/assets.js";

it("serves a browser entry point separately from JSON endpoints", async () => {
  const app = await http(false);
  await serveWeb(app, resolve("web"));
  const home = await app.inject("/");
  expect(home.statusCode).toBe(200);
  expect(home.headers["content-type"]).toMatch(/^text\/html/);
  expect(home.body).toContain("<title>Community BBS</title>");
  expect(home.body).not.toContain("<title>Nightwire BBS</title>");
  expect((await app.inject("/api/unknown")).json()).toEqual({
    error: "Not found",
  });
  await app.close();
});
