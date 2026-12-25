import {
  nightwireConfig,
  nightwireTemplate,
  sortedNightwireTemplate,
  withoutAreaIds,
} from "./config-fixture.js";
import { describe, it, expect, vi, afterEach } from "vitest";
import { ConfigService, configFromTemplate } from "../src/core/config.js";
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
    const candidates = [nightwireConfig(), nightwireConfig()];
    const created = await Promise.all([
      config.init(candidates[0]!),
      new ConfigService(store).init(candidates[1]!),
    ]);
    expect(created.filter(Boolean)).toHaveLength(1);
    expect(await config.read()).toEqual(candidates[created.indexOf(true)]);
    const saved = await config.update((c) => ({ ...c, name: "Local BBS" }));
    const put = vi.spyOn(store, "put");
    expect(await config.init(nightwireConfig())).toBe(false);
    expect(put).not.toHaveBeenCalled();
    expect(await config.read()).toEqual(saved);
  });

  it("accepts legacy stored MOTD but strips it only on an explicit update", async () => {
    const { store, config } = fixture();
    const current = nightwireConfig();
    await store.put("config/system.json", {
      ...current,
      motd: "Old inline text",
    });

    expect(await config.read()).toEqual(current);
    expect((await store.get("config/system.json"))?.value).toHaveProperty(
      "motd",
      "Old inline text",
    );
    expect(await config.init(nightwireConfig())).toBe(false);

    await config.update((c) => ({ ...c, name: "Updated BBS" }));
    expect(await config.read()).toMatchObject({ name: "Updated BBS" });
    expect((await store.get("config/system.json"))?.value).not.toHaveProperty(
      "motd",
    );
  });

  it("generates fresh area IDs while preserving every packaged template value", () => {
    const template = sortedNightwireTemplate();
    const first = nightwireConfig();
    const second = nightwireConfig();
    const ids = [...first.messageAreas, ...first.fileAreas].map(
      (area) => area.id,
    );
    const otherIds = [...second.messageAreas, ...second.fileAreas].map(
      (area) => area.id,
    );
    expect(ids).toHaveLength(
      template.messageAreas.length + template.fileAreas.length,
    );
    expect(new Set([...ids, ...otherIds]).size).toBe(
      ids.length + otherIds.length,
    );
    for (const id of [...ids, ...otherIds])
      expect(id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    expect(withoutAreaIds(first)).toEqual(template);
  });

  it("persists a supplied non-template configuration and ignores later candidates", async () => {
    const { config, store } = fixture();
    const initial = {
      ...nightwireConfig(),
      name: "Custom BBS",
      description: "Custom settings",
      timezone: "Europe/Helsinki",
      registration: false,
      maxMessageLength: 1234,
      messageAreas: [
        {
          id: "custom-board",
          name: "Local board",
          description: "Posts",
          order: 4,
        },
      ],
      fileAreas: [
        {
          id: "custom-files",
          name: "Local files",
          description: "Uploads",
          order: 2,
        },
      ],
    };
    expect(await config.init(initial)).toBe(true);
    expect(await config.read()).toEqual(initial);
    expect((await store.get("config/system.json"))?.value).toEqual(initial);
    const put = vi.spyOn(store, "put");
    expect(await new ConfigService(store).init(nightwireConfig())).toBe(false);
    expect(put).not.toHaveBeenCalled();
    expect(await config.read()).toEqual(initial);
  });

  it("rejects invalid initial configs without creating a system record", async () => {
    const { config, store } = fixture();
    const valid = nightwireConfig();
    const duplicate = {
      id: "duplicate",
      name: "Duplicate",
      description: "",
      order: 0,
    };
    const put = vi.spyOn(store, "put");
    for (const invalid of [
      { ...valid, name: " " },
      { ...valid, timezone: "Moon/Sea" },
      { ...valid, maxMessageLength: 100001 },
      { ...valid, messageAreas: [duplicate, duplicate] },
    ]) {
      await expect(config.init(invalid)).rejects.toMatchObject({ status: 400 });
      expect(await store.get("config/system.json")).toBeUndefined();
    }
    expect(put).not.toHaveBeenCalled();
    expect(await config.init(valid)).toBe(true);
  });

  it("rejects malformed or preassigned-ID templates", () => {
    const template = nightwireTemplate();
    expect(() => configFromTemplate({ ...template, version: 2 })).toThrow();
    expect(() =>
      configFromTemplate({
        ...template,
        messageAreas: [
          { name: "Board", description: "", order: 0, id: "preassigned" },
        ],
      }),
    ).toThrow();
  });

  it("does not bootstrap over unrelated objects, unsupported versions or malformed settings", async () => {
    const { store, config } = fixture();
    await store.put("users/record", {});
    await expect(config.init(nightwireConfig())).rejects.toMatchObject({
      status: 409,
    });
    await store.put("config/system.json", { version: 2 });
    await expect(config.init(nightwireConfig())).rejects.toMatchObject({
      status: 503,
    });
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
    await config.init(nightwireConfig());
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
    await config.init(nightwireConfig());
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
    await run("init", "--template", "./templates/nightwire");
    await run("welcome", "edit", "Hello\nthere");
    expect(
      program(new MemoryStore()).commands.map((command) => command.name()),
    ).not.toContain("motd");
    for (const [key, value] of Object.entries({
      registration: "false",
      sessionHours: "48",
      allowedExtensions: ".ZIP, txt",
    }))
      await run("config", "set", key, value);
    expect(await config.read()).toMatchObject({
      welcome: "Hello\nthere",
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
      "motd",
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
      await config.init(nightwireConfig());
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
