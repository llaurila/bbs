import Fastify from "fastify";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import limit from "@fastify/rate-limit";
import { ZodError } from "zod";
import { Fault } from "../core/store.js";

// Production traffic must arrive through exactly one trusted TLS terminator.
export async function http(production: boolean) {
  const app = Fastify({
    trustProxy: production
      ? (_address: string, hop: number) => hop === 0
      : false,
    bodyLimit: 1024 * 1024,
    requestTimeout: 300000,
    logger: false,
    routerOptions: { maxParamLength: 128 },
  });
  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
      },
    },
    strictTransportSecurity: production,
  });
  await app.register(cookie);
  await app.register(limit, { global: false, timeWindow: "1 minute" });
  app.setErrorHandler((error, _, reply) => {
    if (error instanceof Fault)
      return reply.code(error.status).send({ error: error.message });
    if (error instanceof ZodError)
      return reply.code(400).send({ error: "Invalid input" });
    const status = (error as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500)
      return reply.code(status).send({
        error:
          status === 429
            ? "Too many requests; try again later"
            : "Request rejected",
      });
    return reply.code(500).send({ error: "System unavailable" });
  });
  app.addHook("onRequest", async (req, res) => {
    res.header("Cache-Control", "no-store");
    if (production && req.headers["x-forwarded-proto"] !== "https")
      throw new Fault(403, "HTTPS required");
    // No CORS. Cross-origin forms cannot attach this header; reject foreign Origins too.
    if (!["GET", "HEAD"].includes(req.method)) {
      const origin = req.headers.origin;
      if (
        req.headers["x-bbs"] !== "1" ||
        (origin !== undefined &&
          origin !== `${production ? "https" : "http"}://${req.headers.host}`)
      )
        throw new Fault(403, "Invalid request origin");
    }
  });
  return app;
}
