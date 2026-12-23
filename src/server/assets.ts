import type { FastifyInstance } from "fastify";
import files from "@fastify/static";
import { fileURLToPath } from "node:url";

export async function serveWeb(
  app: FastifyInstance,
  root = fileURLToPath(new URL("../public/", import.meta.url)),
) {
  // Register only the built assets; no catchall path supporting arbitrary files.
  await app.register(files, {
    root,
    wildcard: false,
    index: "index.html",
    cacheControl: false,
  });
  app.setNotFoundHandler((_req, res) =>
    res.code(404).send({ error: "Not found" }),
  );
}
