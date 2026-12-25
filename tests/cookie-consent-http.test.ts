import { describe, expect, it } from "vitest";
import { ConfigService } from "../src/core/config.js";
import { buildApp } from "../src/server/app.js";
import { MemoryStore } from "../src/storage/memory.js";
import { nightwireConfig } from "./config-fixture.js";

// Check the complete Set-Cookie header, not just parsed cookies, so an added
// consent, tracking, Domain, or unexpected lifetime attribute cannot go unnoticed.
function attributes(header: string) {
  return header
    .split(";")
    .slice(1)
    .map((part) => part.trim().toLowerCase())
    .sort();
}

function oneCookie(headers: string | string[] | undefined) {
  const cookies = headers === undefined ? [] : [headers].flat();
  expect(cookies).toHaveLength(1);
  return cookies[0]!;
}

describe.each([
  { production: false, cookieName: "bbs" },
  { production: true, cookieName: "__Host-bbs" },
])(
  "cookie consent HTTP regression (production=$production)",
  ({ production, cookieName }) => {
    it("only creates an essential session cookie after successful sign-in and clears it on logout", async () => {
      const store = new MemoryStore();
      const config = { ...nightwireConfig(), sessionHours: 7 };
      await new ConfigService(store).init(config);
      const app = await buildApp(store, { production });
      const headers = production ? { "x-forwarded-proto": "https" } : {};
      const postHeaders = { ...headers, "x-bbs": "1" };
      const account = {
        nickname: "CookieCaller",
        password: "local test phrase",
      };
      try {
        const home = await app.inject({ url: "/api/home", headers });
        expect(home.statusCode).toBe(200);
        expect(home.json().user).toBeNull();
        expect(home.headers["set-cookie"]).toBeUndefined();

        const register = await app.inject({
          method: "POST",
          url: "/api/register",
          headers: postHeaders,
          payload: { ...account, realName: "Local Test" },
        });
        expect(register.statusCode).toBe(200);
        expect(register.json()).toEqual({ ok: true });
        expect(register.headers["set-cookie"]).toBeUndefined();

        const failed = await app.inject({
          method: "POST",
          url: "/api/login",
          headers: postHeaders,
          payload: { ...account, password: "wrong test phrase" },
        });
        expect(failed.statusCode).toBe(401);
        expect(failed.headers["set-cookie"]).toBeUndefined();

        const login = await app.inject({
          method: "POST",
          url: "/api/login",
          headers: postHeaders,
          payload: account,
        });
        expect(login.statusCode).toBe(200);
        const setCookie = oneCookie(login.headers["set-cookie"]);
        const cookie = login.cookies[0]!;
        expect(login.cookies).toHaveLength(1);
        expect(cookie.name).toBe(cookieName);
        expect(cookie.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(attributes(setCookie)).toEqual(
          [
            "httponly",
            `max-age=${config.sessionHours * 3600}`,
            "path=/",
            "samesite=strict",
            ...(production ? ["secure"] : []),
          ].sort(),
        );
        const session = `${cookieName}=${cookie.value}`;
        const signedInHome = await app.inject({
          url: "/api/home",
          headers: { ...headers, cookie: session },
        });
        expect(signedInHome.statusCode).toBe(200);
        expect(signedInHome.json().user.nickname).toBe(account.nickname);
        expect(signedInHome.headers["set-cookie"]).toBeUndefined();

        const logout = await app.inject({
          method: "POST",
          url: "/api/logout",
          headers: { ...postHeaders, cookie: session },
          payload: {},
        });
        expect(logout.statusCode).toBe(200);
        expect(logout.json()).toEqual({ ok: true });
        const cleared = oneCookie(logout.headers["set-cookie"]);
        expect(logout.cookies).toHaveLength(1);
        expect(logout.cookies[0]).toMatchObject({
          name: cookieName,
          value: "",
        });
        expect(attributes(cleared)).toEqual(
          [
            "expires=thu, 01 jan 1970 00:00:00 gmt",
            "max-age=0",
            "httponly",
            "path=/",
            "samesite=strict",
            ...(production ? ["secure"] : []),
          ].sort(),
        );
        const afterLogout = await app.inject({
          url: "/api/home",
          headers: { ...headers, cookie: session },
        });
        expect(afterLogout.statusCode).toBe(200);
        expect(afterLogout.json().user).toBeNull();
      } finally {
        await app.close();
      }
    });

    it("never creates a session on home with an invalid existing cookie", async () => {
      const store = new MemoryStore();
      await new ConfigService(store).init(nightwireConfig());
      const app = await buildApp(store, { production });
      try {
        const response = await app.inject({
          url: "/api/home",
          headers: {
            ...(production ? { "x-forwarded-proto": "https" } : {}),
            cookie: `${cookieName}=invalid`,
          },
        });
        expect(response.statusCode).toBe(200);
        expect(response.json().user).toBeNull();
        // Clearing an invalid cookie is allowed, but creating any cookie is not.
        if (response.headers["set-cookie"] !== undefined) {
          const cleared = oneCookie(response.headers["set-cookie"]);
          expect(response.cookies).toHaveLength(1);
          expect(response.cookies[0]).toMatchObject({
            name: cookieName,
            value: "",
          });
          expect(attributes(cleared)).toEqual(
            [
              "expires=thu, 01 jan 1970 00:00:00 gmt",
              "max-age=0",
              "httponly",
              "path=/",
              "samesite=strict",
              ...(production ? ["secure"] : []),
            ].sort(),
          );
        }
      } finally {
        await app.close();
      }
    });
  },
);
