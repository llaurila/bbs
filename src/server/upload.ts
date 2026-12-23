import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Readable } from "node:stream";
import { Fault } from "../core/store.js";

// Register only in the upload route's scope. Never use parseAs: 'buffer'.
export function streamingParser(app: FastifyInstance) {
  app.addContentTypeParser("application/octet-stream", (req, body, done) => {
    const length = req.headers["content-length"];
    if (!length || !/^\d+$/.test(length) || req.headers["content-encoding"])
      return done(new Fault(400, "Expected a file with known length"));
    if (Number(length) > 2 ** 30) return done(new Fault(413, "File too large"));
    done(null, body);
  });
}

export function fileBody(req: FastifyRequest) {
  if (req.headers["content-type"] !== "application/octet-stream" || !req.body)
    throw new Fault(415, "Expected binary upload");
  return {
    body: req.body as Readable,
    size: Number(req.headers["content-length"]),
  };
}
