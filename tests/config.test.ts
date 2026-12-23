import { describe, it, expect, vi, afterEach } from "vitest";
import { ConfigService } from "../src/core/config.js";
import { MemoryStore } from "../src/storage/memory.js";
import { program } from "../src/cli/program.js";

function fixture() {
  const store = new MemoryStore();
  const config = new ConfigService(store);
  const run = (...args: string[]) =>
    program(store).parseAsync(args, { from: "user" });
  return { store, config, run };
}

describe("configuration", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("initializes once under contention and never replaces custom settings", async () => {
    const { store, config } = fixture();
    await expect(config.read()).rejects.toMatchObject({ status: 503 });
    await Promise.all([config.init(), new ConfigService(store).init()]);
    const defaults = await config.read();
    expect(defaults.name).toBe("Nightwire BBS");
    expect(defaults.fileAreas.length).toBeGreaterThan(0);
    expect(defaults.messageAreas.length).toBeGreaterThan(0);
    const saved = await config.update((c) => ({ ...c, name: "Local BBS" }));
    const put = vi.spyOn(store, "put");
    await config.init();
    expect(put).not.toHaveBeenCalled();
    expect(await config.read()).toEqual(saved);
  });

  it("does not bootstrap over unrelated objects, unsupported versions or malformed settings", async () => {
    const { store, config } = fixture();
    await store.put("users/record", {});
    await expect(config.init()).rejects.toMatchObject({ status: 409 });
    await store.put("config/system.json", { version: 2 });
    await expect(config.init()).rejects.toMatchObject({ status: 503 });
    await expect(config.read()).rejects.toMatchObject({ status: 503 });
    await expect(config.update((c) => c)).rejects.toMatchObject({
      status: 503,
    });
    expect((await store.get("config/system.json"))?.value).toEqual({
      version: 2,
    });
  });

  it("reapplies pure edits after a lost CAS and immediately observes other writers", async () => {
    const { store, config } = fixture();
    await config.init();
    const other = new ConfigService(store);
    const put = store.put.bind(store);
    vi.spyOn(store, "put").mockImplementationOnce(async (key, value, etag) => {
      await other.update((c) => ({ ...c, registration: false }));
      return put(key, value, etag);
    });
    const edit = vi.fn((c: Awaited<ReturnType<typeof config.read>>) => ({
      ...c,
      maintenance: true,
    }));
    await config.update(edit);
    expect(edit).toHaveBeenCalledTimes(2);
    expect(await other.read()).toMatchObject({
      registration: false,
      maintenance: true,
    });
  });

  it("rejects invalid edits and area replacement without a write", async () => {
    const { store, config } = fixture();
    await config.init();
    const put = vi.spyOn(store, "put");
    for (const patch of [
      { timezone: "Moon/Sea" },
      { maxMessageLength: 100001 },
      { maxUploadBytes: 2 ** 30 + 1 },
      { sessionHours: 0 },
      { blockedExtensions: [".exe"] },
      { name: " " },
      { fileAreas: [] },
    ]) {
      await expect(
        config.update((c) => ({ ...c, ...patch })),
      ).rejects.toMatchObject({ status: 400 });
    }
    expect(put).not.toHaveBeenCalled();
  });

  it("supports typed CLI settings, text edits, get and show", async () => {
    const { run, config } = fixture();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await run("init");
    await run("welcome", "edit", "Hello\nthere");
    await run("motd", "edit", "News");
    for (const [key, value] of Object.entries({
      registration: "false",
      sessionHours: "48",
      allowedExtensions: ".ZIP, txt",
    }))
      await run("config", "set", key, value);
    expect(await config.read()).toMatchObject({
      welcome: "Hello\nthere",
      motd: "News",
      registration: false,
      sessionHours: 48,
      allowedExtensions: ["zip", "txt"],
    });
    await run("config", "get", "registration");
    expect(log).toHaveBeenLastCalledWith("false");
    await run("config", "show");
    expect(log).toHaveBeenLastCalledWith(
      JSON.stringify(await config.read(), null, 2),
    );
    for (const key of [
      "version",
      "fileAreas",
      "constructor",
      "__proto__",
      "registration",
      "maxUploadBytes",
    ])
      await expect(run("config", "set", key, "bad")).rejects.toMatchObject({
        status: 400,
      });
  });

  it.each(["message", "file"] as const)(
    "manages %s areas by stable ID with confirmed reversible archiving",
    async (kind) => {
      const { run, config, store } = fixture();
      vi.spyOn(console, "log").mockImplementation(() => {});
      const cmd = `${kind}-areas`;
      await config.init();
      await run(cmd, "add", "New", "--order", "0");
      const area = (await config.read())[`${kind}Areas`][0]!;
      expect(area.name).toBe("New");
      await run(
        cmd,
        "edit",
        area.id,
        "--name",
        "Updated",
        "--description",
        "A test",
      );
      expect(await config.area(kind, area.id)).toMatchObject({
        name: "Updated",
        description: "A test",
      });
      const remove = vi.spyOn(store, "remove");
      if (!process.stdin.isTTY)
        await expect(run(cmd, "remove", area.id)).rejects.toThrow(
          "Not confirmed",
        );
      await run(cmd, "remove", area.id, "--yes");
      await expect(config.area(kind, area.id)).rejects.toMatchObject({
        status: 404,
      });
      expect(remove).not.toHaveBeenCalled();
      await run(cmd, "edit", area.id, "--restore");
      expect((await config.area(kind, area.id)).name).toBe("Updated");
    },
  );
});
