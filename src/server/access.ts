import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { ConfigService } from "../core/config.js";
import { BrandingService } from "../core/branding.js";
import { MotdService } from "../core/motd.js";
import { Fault } from "../core/store.js";
import type { User } from "../core/types.js";
import { publicConfig, publicUser } from "./public.js";
import { perMinute, loginWindow } from "./limits.js";

import type { AuthService } from "../core/auth.js";
type Accounts = Pick<
  AuthService,
  "register" | "login" | "authenticate" | "change" | "logout"
>;

const secret = z.string().min(1).max(1024);
const credentials = z.strictObject({
  nickname: z.string().min(1).max(128),
  password: secret,
});
const registration = credentials.extend({
  realName: z.string().min(1).max(256),
});
const passwordChange = z.strictObject({ current: secret, password: secret });

export function access(
  app: FastifyInstance,
  settings: ConfigService,
  auth: Accounts,
  branding: Pick<BrandingService, "readTheme" | "readBanner">,
  production: boolean,
  motd: Pick<MotdService, "read"> = { read: async () => "" },
) {
  const cookie = production ? "__Host-bbs" : "bbs";
  const options = {
    httpOnly: true,
    sameSite: "strict" as const,
    secure: production,
    path: "/",
  };
  const attempt = loginWindow();
  const active = async () => {
    const config = await settings.read();
    if (config.maintenance) throw new Fault(503, "Maintenance in progress");
    return config;
  };
  app.get("/api/branding/banner", async (req, res) => {
    const { revision } = z
      .strictObject({
        revision: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).optional(),
      })
      .parse(req.query);
    const banner = await branding.readBanner();
    if (!banner) throw new Fault(404, "Banner unavailable");
    if (revision !== undefined && revision !== banner.revision)
      throw new Fault(404, "Banner revision unavailable");
    return res
      .type("image/svg+xml; charset=utf-8")
      .header("X-Content-Type-Options", "nosniff")
      .header(
        "Content-Security-Policy",
        "default-src 'none'; script-src 'none'; style-src 'none'; img-src 'none'; connect-src 'none'; font-src 'none'; object-src 'none'; media-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox",
      )
      .header(
        "Cache-Control",
        revision === undefined
          ? "no-store"
          : "private, max-age=31536000, immutable",
      )
      .send(Buffer.from(banner.bytes));
  });
  async function identify(req: FastifyRequest) {
    const token = req.cookies[cookie];
    if (!token) throw new Fault(401, "Sign in required");
    const actor = await auth.authenticate(token);
    const expected = req.headers["x-bbs-actor"];
    if (expected !== undefined && expected !== actor.id)
      throw new Fault(
        409,
        "Account changed in another tab. Reload before continuing.",
      );
    return actor;
  }
  app.get("/api/home", perMinute(120), async (req, res) => {
    const [stored, motdText, themeResult, bannerResult] = await Promise.all([
      settings.read(),
      motd.read(),
      branding
        .readTheme()
        .then((theme) => ({ theme }))
        .catch(() => ({ theme: null })),
      branding
        .readBanner()
        .then((banner) => ({ banner }))
        .catch(() => ({ banner: null })),
    ]);
    const config = publicConfig(stored, {
      motd: motdText,
      theme: themeResult.theme,
      bannerRevision: bannerResult.banner?.revision ?? null,
    });
    let user: User | null = null;
    if (!config.maintenance && req.cookies[cookie]) {
      try {
        user = publicUser(await identify(req));
      } catch (error) {
        if (!(error instanceof Fault && error.status === 401)) throw error;
        res.clearCookie(cookie, options);
      }
    }
    return { config, user };
  });
  app.post("/api/register", perMinute(5), async (req) => {
    if (!(await active()).registration)
      throw new Fault(403, "Registration closed");
    const { nickname, realName, password } = registration.parse(req.body);
    await auth.register(nickname, realName, password);
    return { ok: true };
  });
  app.post("/api/login", perMinute(15), async (req, res) => {
    const { nickname, password } = credentials.parse(req.body);
    attempt(nickname);
    const config = await active();
    const { user, token } = await auth.login(nickname, password);
    const previous = req.cookies[cookie];
    if (previous && previous !== token) await auth.logout(previous);
    res.setCookie(cookie, token, {
      ...options,
      maxAge: config.sessionHours * 3600,
    });
    return publicUser(user);
  });
  app.post("/api/logout", async (req, res) => {
    const token = req.cookies[cookie];
    if (token && req.headers["x-bbs-actor"]) await identify(req);
    if (token) await auth.logout(token);
    res.clearCookie(cookie, options);
    return { ok: true };
  });
  app.post("/api/password", perMinute(5), async (req, res) => {
    const { current, password } = passwordChange.parse(req.body);
    await active();
    const actor = await identify(req);
    attempt(actor.nickname);
    await auth.change(actor, current, password);
    res.clearCookie(cookie, options);
    return { ok: true };
  });
  return async (req: FastifyRequest) => {
    await active();
    return identify(req);
  };
}
