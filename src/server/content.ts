import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { ConfigService } from "../core/config.js";
import { MessageService } from "../core/messages.js";
import { FileService } from "../core/files.js";
import type { Store } from "../core/store.js";
import type { User } from "../core/types.js";
import { perMinute } from "./limits.js";
import { streamingParser, fileBody } from "./upload.js";

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const target = z.strictObject({ area: id });
const number = z.int().positive();
const location = target.extend({ id });
const post = z.strictObject({
  to: z.string(),
  subject: z.string(),
  body: z.string(),
  replyTo: number.optional(),
});
const file = z.strictObject({ filename: z.string(), description: z.string() });
type RequireUser = (req: FastifyRequest) => Promise<User>;

export function content(
  app: FastifyInstance,
  store: Store,
  identify: RequireUser,
) {
  const messages = new MessageService(store);
  app.get("/api/boards", async (req) => messages.boards(await identify(req)));
  app.get("/api/boards/:area", async (req) => {
    const user = await identify(req);
    const { area } = target.parse(req.params);
    return messages.overview(area, user);
  });
  app.post("/api/boards/:area/read", async (req) => {
    const user = await identify(req);
    const { area } = target.parse(req.params);
    const body = z.strictObject({ number }).parse(req.body);
    return messages.read(area, user, body.number);
  });
  app.post("/api/boards/:area/mark", async (req) => {
    const user = await identify(req);
    await messages.mark(target.parse(req.params).area, user);
    return { ok: true };
  });
  app.post("/api/boards/:area", perMinute(20), async (req) => {
    const user = await identify(req);
    return messages.post(
      target.parse(req.params).area,
      user,
      post.parse(req.body),
    );
  });
  const files = new FileService(store);
  const config = new ConfigService(store);
  app.get("/api/files", async (req) => {
    await identify(req);
    return (await config.read()).fileAreas.filter((area) => !area.archived);
  });
  app.get("/api/files/:area", async (req) => {
    await identify(req);
    return files.list(target.parse(req.params).area);
  });
  app.get(
    "/api/files/:area/:id",
    { exposeHeadRoute: false },
    async (req, res) => {
      await identify(req);
      const { area, id } = location.parse(req.params);
      const { info, body } = await files.download(area, id);
      const encoded = encodeURIComponent(info.filename).replace(
        /['()*]/g,
        (c) => "%" + c.charCodeAt(0).toString(16),
      );
      return res
        .header(
          "Content-Disposition",
          `attachment; filename="download"; filename*=UTF-8''${encoded}`,
        )
        .header("Content-Length", info.size)
        .header("Content-Security-Policy", "default-src 'none'; sandbox")
        .header("X-Content-Type-Options", "nosniff")
        .type("application/octet-stream")
        .send(body);
    },
  );
  app.register(async (uploads) => {
    streamingParser(uploads);
    uploads.post("/api/files/:area", perMinute(8), async (req) => {
      const user = await identify(req);
      const { area } = target.parse(req.params);
      const { filename, description } = file.parse(req.query);
      const { body, size } = fileBody(req);
      return files.upload(area, user, filename, description, size, body);
    });
  });
}
