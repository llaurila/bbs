import { nightwireConfig } from "./config-fixture.js";
import { it, expect } from "vitest";
import { http } from "../src/server/http.js";
import { access } from "../src/server/access.js";
import { ConfigService } from "../src/core/config.js";
import { BrandingService } from "../src/core/branding.js";
import { MemoryStore } from "../src/storage/memory.js";
import { home } from "./fixtures.js";
import { buildApp } from "../src/server/app.js";

it("rotates the cookie, survives restart and rejects sessions after a password change", async () => {
  const store = new MemoryStore();
  await new ConfigService(store).init(nightwireConfig());
  let app = await buildApp(store);
  const post = (url: string, payload: object, cookie = "") =>
    app.inject({
      url: "/api/" + url,
      method: "POST",
      payload,
      headers: { "x-bbs": "1", cookie },
    });
  const user = (cookie: string) =>
    app
      .inject({ url: "/api/home", headers: { cookie } })
      .then((r) => r.json().user);
  const account = { nickname: "Caller", password: "local test phrase" };
  expect(
    (await post("register", { ...account, realName: "Not Public" })).statusCode,
  ).toBe(200);
  const login = async (cookie = "") => {
    const response = await post("login", account, cookie);
    expect(response.statusCode).toBe(200);
    return "nightwire=" + response.cookies[0]!.value;
  };
  expect((await post("logout", {}, "nightwire=malformed")).statusCode).toBe(
    200,
  );
  const first = await login("nightwire=malformed");
  expect((await user(first)).lastLogin).toBeNull();
  const second = await login(first);
  expect((await user(second)).lastLogin).toMatch(/^\d{4}-.*Z$/);
  expect(await user(first)).toBeNull();
  await app.close();
  app = await buildApp(store);
  expect((await user(second)).nickname).toBe(account.nickname);
  const mismatch = await app.inject({
    method: "POST",
    url: "/api/logout",
    headers: { cookie: second, "x-bbs": "1", "x-bbs-actor": "another-account" },
    payload: {},
  });
  expect(mismatch.statusCode).toBe(409);
  expect((await user(second)).nickname).toBe(account.nickname);
  expect(
    (
      await post(
        "password",
        { current: account.password, password: "another test phrase" },
        second,
      )
    ).statusCode,
  ).toBe(200);
  expect(await user(second)).toBeNull();
  await app.close();
}, 15000);

it("sets secure host-only session cookies, filters private data and observes CLI policy changes", async () => {
  const store = new MemoryStore();
  const settings = new ConfigService(store);
  await settings.init(nightwireConfig());
  const app = await http(true);
  const user = { ...home.user!, realName: "Private Name" };
  access(
    app,
    settings,
    {
      register: async () => user,
      login: async () => ({ user, token: "opaque" }),
      authenticate: async () => user,
      change: async () => {},
      logout: async () => {},
    },
    new BrandingService(store),
    true,
  );
  const headers = {
    "x-bbs": "1",
    "x-forwarded-proto": "https",
    host: "board.example",
    origin: "https://board.example",
  };
  const login = () =>
    app.inject({
      method: "POST",
      url: "/api/login",
      headers,
      payload: { nickname: "Caller", password: "placeholder" },
    });
  const first = await login();
  expect(first.json()).toEqual(home.user);
  expect(first.cookies[0]).toMatchObject({
    name: "__Host-nightwire",
    secure: true,
    httpOnly: true,
    path: "/",
    sameSite: "Strict",
  });
  expect(first.body).not.toContain("opaque");
  await settings.update((c) => ({ ...c, registration: false }));
  expect(
    (
      await app.inject({
        method: "POST",
        url: "/api/register",
        headers,
        payload: {},
      })
    ).statusCode,
  ).toBe(403);
  await settings.update((c) => ({ ...c, maintenance: true }));
  expect((await login()).statusCode).toBe(503);
  await app.close();
});
