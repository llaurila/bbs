import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { afterEach, expect, it, vi } from "vitest";
import { createProgram } from "../src/cli/program.js";
import { AuthService } from "../src/core/auth.js";
import { BrandingService } from "../src/core/branding.js";
import { FileService } from "../src/core/files.js";
import { MessageService } from "../src/core/messages.js";
import { ConfigService, configFromTemplate } from "../src/core/config.js";
import { Fault } from "../src/core/store.js";
import { MemoryStore } from "../src/storage/memory.js";
import { sortedNightwireTemplate, withoutAreaIds } from "./config-fixture.js";

const temporaryDirectories: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

function run(store: MemoryStore, ...args: string[]) {
  return createProgram(() => store).parseAsync(args, { from: "user" });
}

async function temporaryFile(name: string, bytes: Uint8Array) {
  const directory = await mkdtemp(join(tmpdir(), "nightwire-branding-"));
  temporaryDirectories.push(directory);
  const path = join(directory, name);
  await writeFile(path, bytes);
  return path;
}

async function bundled(name: string) {
  return readFile(new URL(`../templates/nightwire/${name}`, import.meta.url));
}

it("exposes branding commands in default help and generates fresh IDs from strict templates", async () => {
  const program = createProgram(() => {
    throw new Error("help must not connect");
  });
  const help = program.helpInformation();
  expect(help).toContain("theme");
  expect(help).toContain("banner");
  expect(
    program.commands
      .find((command) => command.name() === "theme")
      ?.helpInformation(),
  ).toContain("import <file>");
  expect(
    program.commands
      .find((command) => command.name() === "banner")
      ?.helpInformation(),
  ).toContain("import <file>");

  const banner = (await bundled("banner.svg")).toString("utf8");
  expect(banner).toMatch(
    /^<svg[^>]*><rect width="320" height="128" fill="#080b22"\/><g>/,
  );
  expect(banner).toContain("BULLETIN BOARD SYSTEM");
  expect(banner).toContain('font-family="monospace"');
  expect(banner).toContain('shape-rendering="crispEdges"');
  const template = JSON.parse((await bundled("system.json")).toString("utf8"));
  const first = configFromTemplate(template);
  const second = configFromTemplate(template);
  expect(first.messageAreas.every((area) => Boolean(area.id))).toBe(true);
  expect(first.fileAreas.every((area) => Boolean(area.id))).toBe(true);
  expect(
    new Set([...first.messageAreas, ...first.fileAreas].map((area) => area.id))
      .size,
  ).toBe(template.messageAreas.length + template.fileAreas.length);
  expect(first.messageAreas.map((area) => area.id)).not.toEqual(
    second.messageAreas.map((area) => area.id),
  );
  expect(() =>
    configFromTemplate({
      ...template,
      messageAreas: template.messageAreas.map((area: object) => ({
        ...area,
        id: "fixed",
      })),
    }),
  ).toThrow("Invalid system template");
});

it("validates every bundled asset, contends safely, and seeds only from the system winner", async () => {
  const store = new MemoryStore();
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  const writeAssets = vi.spyOn(store, "putBytes");
  const originalCwd = process.cwd();
  const unrelatedCwd = await mkdtemp(join(tmpdir(), "nightwire-cwd-"));
  temporaryDirectories.push(unrelatedCwd);
  try {
    process.chdir(unrelatedCwd);
    await Promise.all([run(store, "init"), run(store, "init")]);
  } finally {
    process.chdir(originalCwd);
  }

  const config = await new ConfigService(store).read();
  const template = sortedNightwireTemplate();
  expect(withoutAreaIds(config)).toEqual(template);
  expect((await store.get("config/system.json"))?.value).toEqual(config);
  expect(config.messageAreas.map((area) => area.id)).toHaveLength(template.messageAreas.length);
  expect(config.fileAreas.map((area) => area.id)).toHaveLength(template.fileAreas.length);
  expect(
    new Set(
      [...config.messageAreas, ...config.fileAreas].map((area) => area.id),
    ).size,
  ).toBe(template.messageAreas.length + template.fileAreas.length);
  expect(writeAssets).toHaveBeenCalledTimes(2);
  expect(await new BrandingService(store).inspect()).toEqual({
    theme: "valid",
    banner: "valid",
  });
  expect(output).toHaveBeenCalled();
});

it("does not overwrite a theme imported between system creation and asset seeding", async () => {
  const theme = JSON.parse((await bundled("theme.json")).toString("utf8")) as {
    version: number;
    colors: Record<string, string>;
  };
  theme.colors.background = "#424242";
  const importedTheme = Buffer.from(JSON.stringify(theme));
  class ImportRaceStore extends MemoryStore {
    injected = false;

    override async put<T>(key: string, value: T, etag?: string) {
      const created = await super.put(key, value, etag);
      if (key === "config/system.json" && created && !this.injected) {
        this.injected = true;
        await super.putBytes(
          "config/theme.json",
          importedTheme,
          "application/json",
        );
      }
      return created;
    }
  }
  const store = new ImportRaceStore();
  await run(store, "init");
  expect(
    (await new BrandingService(store).readTheme())?.colors.background,
  ).toBe("#424242");
  expect((await new BrandingService(store).inspect()).banner).toBe("valid");
});

it("reconciles an ambiguous system create and asset write without rolling anything back", async () => {
  class AmbiguousStore extends MemoryStore {
    private system = true;
    private banner = true;

    override async put<T>(key: string, value: T, etag?: string) {
      const saved = await super.put(key, value, etag);
      if (key === "config/system.json" && this.system) {
        this.system = false;
        throw new Error("simulated response lost after system commit");
      }
      return saved;
    }

    override async putBytes(
      key: string,
      bytes: Uint8Array,
      contentType: "application/json" | "image/svg+xml",
      etag?: string,
    ) {
      const saved = await super.putBytes(key, bytes, contentType, etag);
      if (key === "config/banner.svg" && this.banner) {
        this.banner = false;
        throw new Error("simulated response lost after banner commit");
      }
      return saved;
    }
  }
  const store = new AmbiguousStore();
  await expect(run(store, "init")).resolves.toBeDefined();
  expect(await new BrandingService(store).inspect()).toEqual({
    theme: "valid",
    banner: "valid",
  });
  expect(await new ConfigService(store).read()).toBeDefined();
});

it("preserves successful seeds after a partial failure and keeps repeat init read-only", async () => {
  class PartialStore extends MemoryStore {
    override async putBytes(
      key: string,
      bytes: Uint8Array,
      contentType: "application/json" | "image/svg+xml",
      etag?: string,
    ) {
      if (key === "config/banner.svg") return false;
      return super.putBytes(key, bytes, contentType, etag);
    }
  }
  const store = new PartialStore();
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  await expect(run(store, "init")).rejects.toThrow(
    "branding assets need recovery",
  );
  const installed = await new ConfigService(store).read();
  expect(installed.messageAreas).toHaveLength(sortedNightwireTemplate().messageAreas.length);
  expect(await new BrandingService(store).inspect()).toEqual({
    theme: "valid",
    banner: "missing",
  });
  const recovery = errors.mock.calls.flat().join(" ");
  expect(recovery).toContain("banner import");
  expect(recovery).toContain(
    `node '${fileURLToPath(new URL("../src/cli/main.js", import.meta.url))}' banner import '${fileURLToPath(new URL("../templates/nightwire/banner.svg", import.meta.url))}'`,
  );

  const putConfig = vi.spyOn(store, "put");
  const putAssets = vi.spyOn(store, "putBytes");
  await run(store, "init");
  expect(putConfig).not.toHaveBeenCalled();
  expect(putAssets).not.toHaveBeenCalled();
  expect(await new BrandingService(store).inspect()).toMatchObject({
    banner: "missing",
  });
});

it("keeps populated installation data unchanged when init is repeated", async () => {
  const store = new MemoryStore();
  vi.spyOn(console, "log").mockImplementation(() => {});
  await run(store, "init");
  const configService = new ConfigService(store);
  await configService.update((current) => ({
    ...current,
    name: "Late Night Community",
    welcome: "Please keep the carrier line clear.",
  }));
  const before = await store.get("config/system.json");
  const settings = await configService.read();
  const author = await new AuthService(store).register(
    "Archivist",
    "Local SysOp",
    "test password phrase",
  );
  const boardId = settings.messageAreas[0]!.id;
  const fileAreaId = settings.fileAreas[0]!.id;
  const messages = new MessageService(store);
  const message = await messages.post(boardId, author, {
    to: "All",
    subject: "After-hours notes",
    body: "This message must survive a repeated init.",
  });
  const fileService = new FileService(store);
  const fileContent = Buffer.from("kept attachment\n");
  const file = await fileService.upload(
    fileAreaId,
    author,
    "archive.txt",
    "A small archived note",
    fileContent.byteLength,
    Readable.from([fileContent]),
  );
  const accountBefore = await new AuthService(store).show("Archivist");
  const putConfig = vi.spyOn(store, "put");
  const putBranding = vi.spyOn(store, "putBytes");

  await run(store, "init");
  expect(putConfig).not.toHaveBeenCalled();
  expect(putBranding).not.toHaveBeenCalled();
  const after = await store.get("config/system.json");
  const settingsAfter = await configService.read();
  expect(after?.etag).toBe(before?.etag);
  expect(settingsAfter).toEqual(settings);
  expect(await new AuthService(store).show("Archivist")).toEqual(accountBefore);
  expect(await new MessageService(store).list(boardId)).toHaveLength(1);
  putConfig.mockRestore();
  putBranding.mockRestore();
  expect(await messages.read(boardId, author, message.number)).toEqual(message);
  expect(await fileService.info(fileAreaId, file.id)).toEqual(file);
  const downloaded = await fileService.download(fileAreaId, file.id);
  expect(await buffer(downloaded.body)).toEqual(fileContent);
});

it("keeps published banner bytes and ETag intact for malicious and oversized SVG imports", async () => {
  const store = new MemoryStore();
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  await run(store, "init");
  const original = await store.readBytes("config/banner.svg", 512 * 1024);
  expect(original?.kind).toBe("value");
  const inputs = [
    [
      "script.svg",
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 128"><script>alert(1)</script></svg>',
      ),
    ],
    [
      "external.svg",
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 128"><image href="https://attacker.invalid/x.svg"/></svg>',
      ),
    ],
    ["oversized.svg", Buffer.alloc(512 * 1024 + 1, 0x20)],
  ] as const;
  for (const [name, bytes] of inputs) {
    const path = await temporaryFile(name, bytes);
    await expect(run(store, "banner", "import", path)).rejects.toThrow();
    const after = await store.readBytes("config/banner.svg", 512 * 1024);
    expect(after?.kind).toBe("value");
    if (original?.kind === "value" && after?.kind === "value") {
      expect(after.etag).toBe(original.etag);
      expect(
        Buffer.compare(Buffer.from(after.bytes), Buffer.from(original.bytes)),
      ).toBe(0);
    }
  }
  expect(JSON.stringify(output.mock.calls)).not.toContain("alert(1)");
});

it("rejects an invalid bundled input before writing the system record", async () => {
  const store = new MemoryStore();
  const putConfig = vi.spyOn(store, "put");
  vi.spyOn(BrandingService.prototype, "validateThemeBytes").mockImplementation(
    () => {
      throw new Fault(400, "Invalid theme colors");
    },
  );
  await expect(run(store, "init")).rejects.toThrow("Invalid theme colors");
  expect(putConfig).not.toHaveBeenCalled();
  expect(await store.get("config/system.json")).toBeUndefined();
});

it("imports validated assets independently and leaves published data intact on invalid input", async () => {
  const store = new MemoryStore();
  await run(store, "init");
  const brand = new BrandingService(store);
  const originalTheme = await store.readBytes("config/theme.json", 8 * 1024);
  const theme = JSON.parse((await bundled("theme.json")).toString("utf8")) as {
    version: number;
    colors: Record<string, string>;
  };
  theme.colors.background = "#101010";
  const themePath = await temporaryFile(
    "theme.json",
    Buffer.from(JSON.stringify(theme)),
  );
  await run(store, "theme", "import", themePath);
  expect((await brand.readTheme())?.colors.background).toBe("#101010");

  const badPath = await temporaryFile(
    "bad-theme.json",
    Buffer.from('{"version":1,"colors":{"background":"bad"}}'),
  );
  await expect(run(store, "theme", "import", badPath)).rejects.toThrow();
  const oversizedPath = await temporaryFile(
    "oversized-theme.json",
    Buffer.alloc(8 * 1024 + 1, 0x20),
  );
  await expect(run(store, "theme", "import", oversizedPath)).rejects.toThrow(
    "Local file exceeds size limit",
  );
  const published = await store.readBytes("config/theme.json", 8 * 1024);
  expect(published).toMatchObject({ kind: "value" });
  expect(originalTheme?.kind).toBe("value");
  expect(
    Buffer.from(published?.kind === "value" ? published.bytes : []).toString(),
  ).toContain("#101010");

  const bannerPath = await temporaryFile(
    "banner.svg",
    await bundled("banner.svg"),
  );
  await run(store, "banner", "import", bannerPath);
  expect((await brand.inspect()).banner).toBe("valid");
});

it("reconciles an ambiguous import by rereading the exact published asset", async () => {
  class AmbiguousImportStore extends MemoryStore {
    ambiguous = false;

    override async putBytes(
      key: string,
      bytes: Uint8Array,
      contentType: "application/json" | "image/svg+xml",
      etag?: string,
    ) {
      const saved = await super.putBytes(key, bytes, contentType, etag);
      if (key === "config/theme.json" && this.ambiguous) {
        this.ambiguous = false;
        throw new Error("simulated response lost after import commit");
      }
      return saved;
    }
  }
  const store = new AmbiguousImportStore();
  await run(store, "init");
  const theme = JSON.parse((await bundled("theme.json")).toString("utf8")) as {
    version: number;
    colors: Record<string, string>;
  };
  theme.colors.background = "#404040";
  const bytes = Buffer.from(JSON.stringify(theme));
  const path = await temporaryFile("theme.json", bytes);
  store.ambiguous = true;
  await run(store, "theme", "import", path);
  expect(
    (await new BrandingService(store).readTheme())?.colors.background,
  ).toBe("#404040");
});

it("does not reconcile an ambiguous JSON import by parsed semantics alone", async () => {
  class CanonicalizingStore extends MemoryStore {
    ambiguous = false;

    override async putBytes(
      key: string,
      bytes: Uint8Array,
      contentType: "application/json" | "image/svg+xml",
      etag?: string,
    ) {
      if (key === "config/theme.json" && this.ambiguous) {
        this.ambiguous = false;
        const normalized = Buffer.from(
          JSON.stringify(JSON.parse(Buffer.from(bytes).toString("utf8"))),
        );
        await super.putBytes(key, normalized, contentType, etag);
        throw new Error("response lost after canonicalized theme write");
      }
      return super.putBytes(key, bytes, contentType, etag);
    }
  }
  const store = new CanonicalizingStore();
  await run(store, "init");
  const next = JSON.parse((await bundled("theme.json")).toString("utf8")) as {
    version: number;
    colors: Record<string, string>;
  };
  next.colors.background = "#404040";
  const intended = Buffer.from(JSON.stringify(next, null, 2));
  const path = await temporaryFile("theme-pretty.json", intended);
  store.ambiguous = true;
  await expect(run(store, "theme", "import", path)).rejects.toThrow(
    "response lost after canonicalized theme write",
  );
  const published = await store.readBytes("config/theme.json", 8 * 1024);
  expect(published?.kind).toBe("value");
  if (published?.kind !== "value") throw new Error("theme missing");
  expect(Buffer.from(published.bytes)).not.toEqual(intended);
  expect((await new BrandingService(store).readTheme())?.colors.background).toBe(
    "#404040",
  );
});

it("reports a lost ETag compare-and-swap and preserves the intervening import", async () => {
  class ConflictStore extends MemoryStore {
    nextThemeConflict?: Uint8Array;

    override async putBytes(
      key: string,
      bytes: Uint8Array,
      contentType: "application/json" | "image/svg+xml",
      etag?: string,
    ) {
      if (key === "config/theme.json" && this.nextThemeConflict) {
        const competing = this.nextThemeConflict;
        this.nextThemeConflict = undefined;
        const current = await this.readBytes(key, 8 * 1024);
        await super.putBytes(key, competing, contentType, current?.etag);
        return false;
      }
      return super.putBytes(key, bytes, contentType, etag);
    }
  }
  const store = new ConflictStore();
  await run(store, "init");
  const service = new BrandingService(store);
  const next = JSON.parse((await bundled("theme.json")).toString("utf8")) as {
    version: number;
    colors: Record<string, string>;
  };
  next.colors.background = "#202020";
  const intended = Buffer.from(JSON.stringify(next));
  const other = structuredClone(next);
  other.colors.background = "#303030";
  store.nextThemeConflict = Buffer.from(JSON.stringify(other));
  const path = await temporaryFile("theme.json", intended);
  await expect(run(store, "theme", "import", path)).rejects.toThrow(
    "Branding changed during import",
  );
  expect((await service.readTheme())?.colors.background).toBe("#303030");
});
