import { it, expect } from "vitest";
import { http } from "../src/server/http.js";
import { loginWindow } from "../src/server/limits.js";

it("shares login limits across nickname spellings and resets after a minute", () => {
  let now = 0;
  const attempt = loginWindow(() => now);
  for (let i = 0; i < 10; i++) attempt("Caller");
  expect(() => attempt("caller")).toThrow("Too many attempts");
  attempt("Another");
  now += 60000;
  attempt("caller");
});
import { streamingParser, fileBody } from "../src/server/upload.js";
import { buffer } from "node:stream/consumers";

it("passes raw binary to stream handlers without JSON parsing or buffering", async () => {
  const app = await http(false);
  streamingParser(app);
  app.post("/", async (req) => {
    const { body, size } = fileBody(req);
    return { size, received: (await buffer(body)).length };
  });
  const headers = { "x-bbs": "1", "content-type": "application/octet-stream" };
  for (const size of [0, 1024 * 1024 + 1]) {
    const res = await app.inject({
      method: "POST",
      url: "/",
      headers,
      payload: Buffer.alloc(size),
    });
    expect(res.json()).toEqual({ size, received: size });
  }
  await app.close();
});
import { publicConfig, publicUser } from "../src/server/public.js";
import { home } from "./fixtures.js";

it("only publishes public fields from home records", () => {
  const account = { ...home.user!, realName: "Private", hash: "Private" };
  const settings = {
    ...home.config,
    motd: "Legacy private setting",
    version: 1 as const,
    sessionHours: 1,
    messageAreas: [],
    fileAreas: [],
    allowedExtensions: [],
    blockedExtensions: [],
    newSetting: "Private",
  };
  expect(publicUser(account)).toEqual(home.user);
  expect(
    publicConfig(settings, {
      motd: home.config.motd,
      theme: home.config.theme,
      bannerRevision: home.config.bannerRevision,
    }),
  ).toEqual(home.config);
});
it("requires TLS and same-origin custom headers; hides internal errors", async () => {
  const app = await http(true);
  app.post("/", async () => {
    throw Error("internal details");
  });
  const send = (headers: Record<string, string>) =>
    app.inject({ method: "POST", url: "/", headers });
  const https = { "x-forwarded-proto": "https" };
  expect((await send({ "x-bbs": "1" })).statusCode).toBe(403);
  expect((await send(https)).statusCode).toBe(403);
  expect(
    (
      await send({
        ...https,
        "x-bbs": "1",
        origin: "https://elsewhere.example",
      })
    ).statusCode,
  ).toBe(403);
  const response = await send({ ...https, "x-bbs": "1" });
  expect(response.statusCode).toBe(500);
  expect(response.body).not.toContain("details");
  expect(response.headers["content-security-policy"]).toContain(
    "frame-ancestors 'none'",
  );
  await app.close();
});
