import { nightwireConfig } from "./config-fixture.js";
import { expect, it } from "vitest";
import { AuthService } from "../src/core/auth.js";
import { ConfigService } from "../src/core/config.js";
import { MessageService } from "../src/core/messages.js";
import { reply } from "../src/core/reply.js";
import { MemoryStore } from "../src/storage/memory.js";

const user = { id: "alice", nickname: "Alice", lastLogin: null };
const reader = { id: "bob", nickname: "Bob", lastLogin: null };
const draft = {
  to: "all",
  subject: "Topic",
  body: "  <b>test</b>\n\n   text  ",
};
class Controlled extends MemoryStore {
  beforePut?: (key: string) => Promise<void>;
  afterPut?: (key: string) => Promise<void>;
  failDelete = false;
  override async put<T>(key: string, value: T, etag?: string) {
    await this.beforePut?.(key);
    const committed = await super.put(key, value, etag);
    if (committed) await this.afterPut?.(key);
    return committed;
  }
  override async remove(key: string, etag: string) {
    if (this.failDelete) throw Error("offline");
    return super.remove(key, etag);
  }
}
async function setup() {
  const store = new Controlled();
  const config = new ConfigService(store);
  await config.init(nightwireConfig());
  const areas = (await config.read()).messageAreas;
  let now = Date.UTC(2026, 0, 1);
  const service = () => new MessageService(store, () => now);
  return {
    store,
    config,
    area: areas[0]!.id,
    other: areas[1]!.id,
    a: service(),
    b: service(),
    expire: () => (now += 3600000),
  };
}

it("recognizes Unicode line separators in quotes but not subjects", async () => {
  const { a, area } = await setup();
  for (const separator of ["\u2028", "\u2029"]) {
    const body = `first${separator}second`;
    await expect(
      a.post(area, user, { ...draft, subject: body }),
    ).rejects.toMatchObject({ status: 400 });
    expect(reply(await a.post(area, user, { ...draft, body })).body).toBe(
      "> first\n> second\n\n",
    );
  }
});

it("derives public headers, preserves text and resolves an existing recipient", async () => {
  const { a, b, area, store } = await setup();
  const alice = await new AuthService(store).register(
    "Alice",
    "Private Name",
    "example password",
  );
  const post = await a.post(area, alice, draft);
  expect(post).toEqual({
    ...draft,
    from: "Alice",
    to: "All",
    date: "2026-01-01T00:00:00.000Z",
    number: 1,
  });
  const response = await a.post(area, reader, {
    ...reply(post),
    to: "aLiCe",
    body: "Edited",
  });
  expect(response).toMatchObject({
    from: "Bob",
    to: "Alice",
    subject: "Re: Topic",
    replyTo: 1,
    body: "Edited",
  });
  expect(await b.read(area, { ...user, id: "third" }, 2)).toEqual(response);
  expect((await b.list(area))[1]).not.toHaveProperty("body");
  expect(
    reply({ ...response, body: "\r\na\rb\n", subject: "re: Topic" }),
  ).toEqual({
    to: "Bob",
    subject: "re: Topic",
    body: "> \n> a\n> b\n> \n\n",
    replyTo: 2,
  });
});

it("rejects spoofed headers, invalid recipients, references, fields and archived areas", async () => {
  const { config, a, area, other } = await setup();
  await a.post(other, user, draft);
  for (const change of [
    { from: "Mallory" },
    { to: "Missing" },
    { to: "../" },
    { replyTo: 1 },
    { replyTo: 1.2 },
    { subject: "a\nb" },
    { subject: "  " },
    { body: "\t" },
    { body: "a".repeat(10001) },
  ]) {
    await expect(
      a.post(area, user, { ...draft, ...change }),
    ).rejects.toMatchObject({ status: expect.any(Number) });
  }
  expect(await a.list(area)).toEqual([]);
  await config.update((c) => {
    c.messageAreas[0]!.archived = true;
    return c;
  });
  await expect(a.post(area, user, draft)).rejects.toMatchObject({
    status: 404,
  });
  await expect(a.list(area)).rejects.toMatchObject({ status: 404 });
  expect((await a.boards(user)).some((x) => x.id === area)).toBe(false);
});

it("counts committed headers across gaps, jumps and deletion of the highest number", async () => {
  const { a, b, area, other } = await setup();
  await a.mark(area, user);
  expect(await a.firstUnread(area, user)).toBeNull();
  for (let i = 1; i <= 5; i++) await a.post(area, user, draft);
  await a.delete(area, 2);
  await a.delete(area, 5);
  await expect(b.read(area, user, 5)).rejects.toMatchObject({ status: 404 });
  expect(await b.firstUnread(area, user)).toBe(1);
  expect((await b.boards(user))[0]).toMatchObject({ total: 3, unread: 3 });
  await b.read(area, user, 3);
  await a.read(area, user, 1);
  expect(await a.firstUnread(area, user)).toBe(4);
  expect((await b.boards(user))[0]?.unread).toBe(1);
  await a.mark(area, user);
  expect(await a.firstUnread(area, user)).toBeNull();
  expect(await a.firstUnread(area, reader)).toBe(1);
  expect((await b.post(other, user, draft)).number).toBe(1);
  expect(await b.firstUnread(other, user)).toBe(1);
  await a.post(area, user, draft);
  expect((await a.list(area)).map((h) => h.number)).toEqual([1, 3, 4, 6]);
  expect(await b.firstUnread(area, user)).toBe(6);
});

it("orders concurrent posts by publication, not reservation or body creation", async () => {
  const { store, a, b, area } = await setup();
  let writes = 0;
  store.beforePut = async (key) => {
    if (!key.endsWith("manifest.json") || ++writes !== 2) return;
    store.beforePut = undefined;
    expect(await b.list(area)).toEqual([]);
    expect(await b.repair(true)).toEqual([]);
    expect((await b.post(area, user, draft)).number).toBe(1);
    await b.mark(area, user);
  };
  const delayed = await a.post(area, reader, draft);
  expect(delayed.number).toBe(2);
  expect(await b.firstUnread(area, user)).toBe(2);
  const posts = await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      (i % 2 ? a : b).post(area, user, draft),
    ),
  );
  expect(posts.map((p) => p.number).sort((x, y) => x - y)).toEqual([
    3, 4, 5, 6, 7, 8, 9, 10,
  ]);
});

it("rechecks max on CAS conflict and does not mark concurrent new posts", async () => {
  const { store, a, b, area } = await setup();
  for (let i = 0; i < 3; i++) await a.post(area, user, draft);
  await a.read(area, user, 1);
  store.beforePut = async (key) => {
    if (!key.startsWith("user-state/")) return;
    store.beforePut = undefined;
    await b.read(area, user, 3);
  };
  await a.read(area, user, 2);
  expect(await b.firstUnread(area, user)).toBeNull();
  store.beforePut = async (key) => {
    if (!key.startsWith("user-state/")) return;
    store.beforePut = undefined;
    await b.post(area, user, draft);
  };
  await a.mark(area, reader);
  expect(await b.firstUnread(area, reader)).toBe(4);
});

it.each([1, 2, 3])(
  "recovers a lost acknowledgement at post write %i",
  async (failure) => {
    const { store, a, b, area, expire } = await setup();
    let writes = 0;
    store.afterPut = async () => {
      if (++writes === failure) throw Error("offline");
    };
    await expect(a.post(area, user, draft)).rejects.toThrow("offline");
    expire();
    const findings = await b.repair();
    expect(findings).toHaveLength(failure === 3 ? 0 : failure);
    expect(await b.repair()).toEqual(findings);
    expect(await b.repair(true)).toEqual(findings);
    expect(await b.repair(true)).toEqual([]);
    if (failure === 3)
      expect((await b.read(area, user, 1)).body).toBe(draft.body);
    expect((await b.post(area, user, draft)).number).toBe(
      failure === 3 ? 2 : 1,
    );
  },
);

it("fences a stalled writer and sweeps its late orphan without publishing it", async () => {
  const { a, b, area, store, expire } = await setup();
  store.beforePut = async (key) => {
    if (!key.includes("/bodies/")) return;
    store.beforePut = undefined;
    expire();
    expect(await b.repair(true)).toHaveLength(1);
    await b.post(area, user, draft);
  };
  await expect(a.post(area, reader, draft)).rejects.toMatchObject({
    status: 409,
  });
  expect(await b.repair(true)).toHaveLength(1);
  expect(await b.repair()).toEqual([]);
  expect((await b.read(area, user, 1)).from).toBe(user.nickname);
});

it("revalidates the parent when deletion races reply publication", async () => {
  const { a, b, area, store, expire } = await setup();
  await a.post(area, user, draft);
  store.afterPut = async (key) => {
    if (key.includes("/bodies/")) await b.delete(area, 1);
  };
  await expect(
    a.post(area, reader, { ...draft, replyTo: 1 }),
  ).rejects.toMatchObject({ status: 404 });
  expect(await b.list(area)).toEqual([]);
  expire();
  expect(await b.repair(true)).toHaveLength(2);
});

it("reports missing published bodies without advancing the reader", async () => {
  const { a, b, area, store } = await setup();
  await a.post(area, user, draft);
  for await (const item of store.list(`messages/${area}/bodies/`)) {
    await store.remove(item.key, item.etag);
  }
  await expect(a.read(area, reader, 1)).rejects.toMatchObject({ status: 503 });
  expect(await b.repair(true)).toEqual([`Missing body ${area}/#1`]);
  expect(await b.firstUnread(area, reader)).toBe(1);
});

it("hides deleted posts before cleanup and never reuses the number", async () => {
  const { a, b, area, store } = await setup();
  await a.post(area, user, draft);
  store.failDelete = true;
  await expect(a.delete(area, 1)).rejects.toThrow("offline");
  expect(await b.list(area)).toEqual([]);
  expect(await b.repair()).toHaveLength(1);
  store.failDelete = false;
  expect(await b.repair(true)).toHaveLength(1);
  expect(await b.repair()).toEqual([]);
  expect((await b.post(area, user, draft)).number).toBe(2);
});
