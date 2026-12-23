import { nightwireConfig } from "./config-fixture.js";
import { expect, it } from "vitest";
import { AuthService } from "../src/core/auth.js";
import { ConfigService } from "../src/core/config.js";
import { MemoryStore } from "../src/storage/memory.js";

class ControlledStore extends MemoryStore {
  afterPut?: (key: string) => Promise<void>;
  beforePut?: (key: string, etag?: string) => Promise<void>;
  override async put<T>(key: string, value: T, etag?: string) {
    await this.beforePut?.(key, etag);
    const committed = await super.put(key, value, etag);
    if (committed) await this.afterPut?.(key);
    return committed;
  }
}

const password = "sample password";
const next = "another password";
const name = "Sky_1";
const real = "Private Name";
const start = Date.UTC(2026, 1, 10);
const hour = 3600000;

async function setup() {
  const store = new ControlledStore();
  const config = new ConfigService(store);
  await config.init(nightwireConfig());
  let time = start;
  const instance = () => new AuthService(store, () => time);
  return {
    store,
    config,
    instance,
    auth: instance(),
    advance: (ms: number) => {
      time += ms;
    },
  };
}

it("a reset after login CAS but before token delivery makes the token unusable", async () => {
  const { auth, store, instance } = await setup();
  await auth.register(name, real, password);
  store.afterPut = async (key) => {
    if (key.startsWith("users/")) {
      store.afterPut = undefined;
      await instance().reset(name, next);
    }
  };
  const { token } = await auth.login(name, password);
  await expect(auth.authenticate(token)).rejects.toMatchObject({ status: 401 });
});

it("validates inputs and observes registration changes", async () => {
  const { auth, config } = await setup();
  for (const bad of [
    "",
    "ALL",
    " All ",
    "Åke",
    "Kevin",
    "a b",
    "a/b",
    "..",
    "x".repeat(33),
  ])
    await expect(auth.register(bad, real, password)).rejects.toMatchObject({
      status: 400,
    });
  for (const bad of ["", "a\nb", "x".repeat(121)])
    await expect(auth.register(name, bad, password)).rejects.toMatchObject({
      status: 400,
    });
  for (const bad of ["short", "é".repeat(129), "\ud800".repeat(8)])
    await expect(auth.register(name, real, bad)).rejects.toMatchObject({
      status: 400,
    });
  await config.update((c) => ({ ...c, registration: false }));
  await expect(auth.register(name, real, password)).rejects.toMatchObject({
    status: 403,
  });
});

it("admits exactly one canonical nickname across simultaneous creates", async () => {
  const { auth, instance, store } = await setup();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let arrivals = 0;
  store.beforePut = async (key, etag) => {
    expect(key).toBe("users/sky_1.json");
    expect(etag).toBeUndefined();
    if (++arrivals === 2) release();
    await gate;
  };
  const results = await Promise.allSettled([
    auth.register(name, real, password),
    instance().register(" SKY_1 ", real, next),
  ]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(results.find((r) => r.status === "rejected")?.reason).toMatchObject({
    status: 409,
  });
  expect(await auth.list()).toHaveLength(1);
});

it("persists only Argon2id and hashed session identifiers; prior visit survives restart, logout is scoped", async () => {
  const { auth, store, instance, advance } = await setup();
  const actor = await auth.register(name, real, password);
  expect(actor).toEqual({
    nickname: name,
    id: expect.any(String),
    lastLogin: null,
  });
  const record = await store.get<{ hash: string }>("users/sky_1.json");
  expect(record?.value.hash.startsWith("$argon2id$")).toBe(true);
  expect(JSON.stringify(record).includes(password)).toBe(false);
  const first = await auth.login("sky_1", password);
  advance(hour);
  const second = await instance().login(name, password);
  expect(first.token !== second.token).toBe(true);
  expect(second.user).toEqual({
    ...actor,
    lastLogin: new Date(start).toISOString(),
  });
  expect(await instance().authenticate(first.token)).toEqual(actor);
  expect(await instance().authenticate(second.token)).toEqual(second.user);
  for await (const { key } of store.list("sessions/")) {
    const session = JSON.stringify({ key, record: await store.get(key) });
    for (const secret of [first.token, second.token, real, "argon2"])
      expect(session.includes(secret)).toBe(false);
  }
  const safe = {
    ...actor,
    realName: real,
    enabled: true,
    created: new Date(start).toISOString(),
    lastLogin: new Date(start + hour).toISOString(),
  };
  expect(await auth.show(name)).toEqual(safe);
  expect(await auth.list()).toEqual([safe]);
  await auth.logout(first.token);
  await auth.logout(first.token);
  await expect(auth.authenticate(first.token)).rejects.toMatchObject({
    status: 401,
  });
  await expect(auth.authenticate("bad")).rejects.toMatchObject({ status: 401 });
  expect(await auth.authenticate(second.token)).toEqual(second.user);
});

it("checks current password, rotates on change/reset and never restores sessions on re-enable", async () => {
  const { auth, instance } = await setup();
  const cli = instance();
  const actor = await auth.register(name, real, password);
  const first = await auth.login(name, password);
  await expect(auth.change(actor, next, next)).rejects.toMatchObject({
    status: 401,
  });
  expect(await auth.authenticate(first.token)).toEqual(actor);
  await auth.change(actor, password, next);
  await expect(auth.authenticate(first.token)).rejects.toMatchObject({
    status: 401,
  });
  const second = await auth.login(name, next);
  await cli.reset(name, password);
  await expect(auth.authenticate(second.token)).rejects.toMatchObject({
    status: 401,
  });
  const third = await auth.login(name, password);
  await cli.enable(name, false);
  await expect(auth.login(name, password)).rejects.toThrow(
    "Invalid nickname or password",
  );
  await cli.enable(name, true);
  await expect(auth.authenticate(third.token)).rejects.toMatchObject({
    status: 401,
  });
  await expect(auth.login(name, next)).rejects.toThrow(
    "Invalid nickname or password",
  );
  await expect(auth.login("Absent", next)).rejects.toThrow(
    "Invalid nickname or password",
  );
});

it.each(["login", "change"])(
  "reset wins between verification and %s CAS",
  async (operation) => {
    const { auth, store, instance } = await setup();
    const actor = await auth.register(name, real, password);
    let raced = false;
    store.beforePut = async (key, etag) => {
      if (!raced && key.startsWith("users/") && etag) {
        raced = true;
        await instance().reset(name, next);
      }
    };
    await expect(
      operation === "login"
        ? auth.login(name, password)
        : auth.change(actor, password, "other password"),
    ).rejects.toMatchObject({ status: 401 });
    expect(raced).toBe(true);
    expect((await auth.show(name)).lastLogin).toBeNull();
    expect(await auth.cleanup()).toEqual([]);
    expect((await auth.login(name, next)).user).toEqual(actor);
  },
);

it("enforces the earlier of current policy and original deadline, with dry-run and idempotent cleanup", async () => {
  const { auth, instance, config, advance } = await setup();
  await auth.register(name, real, password);
  const first = await auth.login(name, password);
  advance(hour);
  await config.update((c) => ({ ...c, sessionHours: 1 }));
  expect(await auth.cleanup(true)).toEqual([]);
  await config.update((c) => ({ ...c, sessionHours: 24 }));
  expect(await auth.authenticate(first.token)).toEqual(first.user);
  await config.update((c) => ({ ...c, sessionHours: 1 }));
  await expect(auth.authenticate(first.token)).rejects.toMatchObject({
    status: 401,
  });
  const second = await auth.login(name, password);
  await config.update((c) => ({ ...c, sessionHours: 24 }));
  advance(hour - 1);
  expect(await auth.authenticate(second.token)).toEqual(second.user);
  advance(1);
  const third = await auth.login(name, password);
  expect(await auth.cleanup()).toHaveLength(1);
  expect(await instance().cleanup(true)).toHaveLength(1);
  expect(await auth.cleanup(true)).toEqual([]);
  expect(await auth.authenticate(third.token)).toEqual(third.user);
  await instance().enable(name, false);
  expect(await auth.cleanup(true)).toHaveLength(1);
});

it.each(["sessions/", "users/"])(
  "failed %s write does not advance prior visit; abandoned records expire",
  async (prefix) => {
    const { auth, store, advance } = await setup();
    await auth.register(name, real, password);
    store.beforePut = async (key) => {
      if (key.startsWith(prefix)) throw new Error("offline");
    };
    await expect(auth.login(name, password)).rejects.toThrow("offline");
    expect((await auth.show(name)).lastLogin).toBeNull();
    advance(24 * hour);
    expect(await auth.cleanup(true)).toHaveLength(prefix === "users/" ? 1 : 0);
  },
);
