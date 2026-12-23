import { nightwireConfig } from "./config-fixture.js";
import { createHash } from "node:crypto";
import { expect, it, onTestFinished } from "vitest";
import { program } from "../src/cli/program.js";
import { ConfigService } from "../src/core/config.js";
import type { Board, FileInfo, Message } from "../src/core/types.js";
import { buildApp } from "../src/server/app.js";
import { MemoryStore } from "../src/storage/memory.js";

const draft = { to: "All", subject: "News", body: "Hello!\n  <plain text>" };
const bytes = Buffer.from([0, 255, 128, 13, 10]);
const description = "Notes & data";

async function setup() {
  const store = new MemoryStore();
  const admin = (...args: string[]) =>
    program(store).parseAsync(args, { from: "user" });
  const settings = new ConfigService(store);
  await settings.init(nightwireConfig());
  const config = await settings.read();
  const board = config.messageAreas[0]!.id;
  const area = config.fileAreas[0]!.id;
  const messages = `/api/boards/${board}`;
  const files = `/api/files/${area}`;
  const app = await buildApp(store);
  onTestFinished(() => app.close());

  function client(cookie = "") {
    const get = (url: string) => app.inject({ url, headers: { cookie } });
    const post = (url: string, payload: object) =>
      app.inject({
        method: "POST",
        url,
        payload,
        headers: {
          cookie,
          "x-bbs": "1",
          ...(Buffer.isBuffer(payload)
            ? { "content-type": "application/octet-stream" }
            : {}),
        },
      });
    const upload = (filename: string, data = bytes) =>
      post(`${files}?${new URLSearchParams({ filename, description })}`, data);
    return { get, post, upload };
  }
  const guest = client();
  async function member(nickname: string) {
    const credentials = { nickname, password: "local test phrase" };
    const registration = await guest.post("/api/register", {
      ...credentials,
      realName: "Private Name",
    });
    expect(registration.statusCode).toBe(200);
    const login = await guest.post("/api/login", credentials);
    expect(login.statusCode).toBe(200);
    return client(`nightwire=${login.cookies[0]!.value}`);
  }
  return { admin, member, guest, board, area, messages, files };
}

it("publishes only server-authored headers, tracks reader progress and reflects CLI moderation", async () => {
  const { admin, member, messages, board } = await setup();
  const sender = await member("Alice");
  const reader = await member("Bob");
  const counts = async () =>
    (await reader.get("/api/boards"))
      .json<Board[]>()
      .find((b) => b.id === board);
  const overview = async () => (await reader.get(messages)).json();
  const read = () => reader.post(`${messages}/read`, { number: 1 });
  const forged = await sender.post(messages, { ...draft, from: "Bob" });
  expect(forged.statusCode).toBe(400);
  const posted = await sender.post(messages, draft);
  expect(posted.statusCode).toBe(200);
  const header = {
    number: 1,
    from: "Alice",
    to: draft.to,
    subject: draft.subject,
    date: posted.json<Message>().date,
  };
  expect(header.date).toMatch(/^\d{4}-.*Z$/);
  expect(posted.json()).toEqual({ ...header, body: draft.body });
  expect(await overview()).toEqual({ headers: [header], firstUnread: 1 });
  expect(await counts()).toMatchObject({ total: 1, unread: 1 });
  expect((await read()).json()).toEqual(posted.json());
  expect(await overview()).toEqual({ headers: [header], firstUnread: null });
  expect(await counts()).toMatchObject({ total: 1, unread: 0 });
  await admin("messages", "delete", board, "1", "--yes");
  expect((await read()).statusCode).toBe(404);
  expect(await overview()).toEqual({ headers: [], firstUnread: null });
  expect(await counts()).toMatchObject({ total: 0, unread: 0 });
});

it("round-trips a binary attachment, enforces live upload policy and withdraws deleted downloads", async () => {
  const { admin, member, guest, files, area } = await setup();
  const caller = await member("Alice");
  const filename = "Notes (1).txt";
  await admin("config", "set", "maxUploadBytes", String(bytes.length));
  expect((await caller.upload("large.txt", Buffer.alloc(6))).statusCode).toBe(
    413,
  );
  const upload = await caller.upload(filename);
  expect(upload.statusCode).toBe(200);
  const info = upload.json<FileInfo>();
  expect(info).toEqual({
    id: expect.any(String),
    date: expect.any(String),
    filename,
    description,
    uploader: "Alice",
    size: bytes.length,
    checksum: createHash("sha256").update(bytes).digest("hex"),
  });
  expect(
    (await caller.upload(filename.toLowerCase(), Buffer.from("new")))
      .statusCode,
  ).toBe(409);
  expect((await caller.get(files)).json()).toEqual([info]);
  const url = `${files}/${info.id}`;
  expect((await guest.get(url)).statusCode).toBe(401);
  const attachment = await caller.get(url);
  expect(attachment.statusCode).toBe(200);
  expect(attachment.headers).toMatchObject({
    "content-type": "application/octet-stream",
    "content-disposition": `attachment; filename="download"; filename*=UTF-8''Notes%20%281%29.txt`,
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
  });
  expect(Number(attachment.headers["content-length"])).toBe(bytes.length);
  expect(attachment.rawPayload).toEqual(bytes);
  await admin("files", "delete", area, filename, "--yes");
  expect((await caller.get(url)).statusCode).toBe(404);
  expect((await caller.get(files)).json()).toEqual([]);
});

it("requires login for content and applies CLI maintenance and account disable immediately", async () => {
  const { admin, member, guest, messages, files } = await setup();
  for (const url of ["/api/boards", messages, "/api/files", files])
    expect((await guest.get(url)).statusCode).toBe(401);
  expect((await guest.post(messages, draft)).statusCode).toBe(401);
  expect((await guest.upload("guest.txt")).statusCode).toBe(401);
  const caller = await member("Alice");
  await admin("config", "set", "maintenance", "true");
  expect((await caller.get("/api/home")).json()).toMatchObject({
    config: { maintenance: true },
    user: null,
  });
  expect((await caller.post(messages, draft)).statusCode).toBe(503);
  expect((await caller.get(files)).statusCode).toBe(503);
  await admin("config", "set", "maintenance", "false");
  expect((await caller.get(messages)).json()).toEqual({
    headers: [],
    firstUnread: null,
  });
  expect((await caller.get(files)).json()).toEqual([]);
  await admin("users", "disable", "Alice", "--yes");
  expect((await caller.get(messages)).statusCode).toBe(401);
  expect((await caller.upload("disabled.txt")).statusCode).toBe(401);
  expect((await caller.get("/api/home")).json().user).toBeNull();
});

it("enforces independent per-IP route limits through Fastify, including the upload plugin", async () => {
  const { member, messages, files } = await setup();
  const caller = await member("Alice");
  // One registration and login already used. Invalid input counts too, without hashing more passwords.
  for (const [route, remaining] of [
    ["register", 4],
    ["login", 14],
    ["password", 5],
  ] as const) {
    const attempt = () => caller.post(`/api/${route}`, {});
    for (let i = 0; i < remaining; i++)
      expect((await attempt()).statusCode).toBe(400);
    expect((await attempt()).statusCode).toBe(429);
  }
  for (let i = 0; i < 20; i++)
    expect((await caller.post(messages, draft)).statusCode).toBe(200);
  expect((await caller.post(messages, draft)).statusCode).toBe(429);
  expect((await caller.get(messages)).json().headers).toHaveLength(20);
  for (let i = 0; i < 8; i++)
    expect((await caller.upload(`${i}.txt`)).statusCode).toBe(200);
  expect((await caller.upload("extra.txt")).statusCode).toBe(429);
  expect((await caller.get(files)).json()).toHaveLength(8);
});
