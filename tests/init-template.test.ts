import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createProgram } from "../src/cli/program.js";
import { BrandingService } from "../src/core/branding.js";
import { ConfigService, configFromTemplate } from "../src/core/config.js";
import { MemoryStore } from "../src/storage/memory.js";

const temporaryDirectories: string[] = [];
afterEach(async () => {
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
  const directory = await mkdtemp(join(tmpdir(), "bbs-branding-"));
  temporaryDirectories.push(directory);
  const path = join(directory, name);
  await writeFile(path, bytes);
  return path;
}

async function bundled(name: string) {
  return readFile(new URL(`../templates/nightwire/${name}`, import.meta.url));
}

it("requires a template directory before connecting", async () => {
  const connect = vi.fn(() => new MemoryStore());
  for (const args of [["init"], ["init", "--template", ""]]) {
    const cli = createProgram(connect);
    cli.commands.find((command) => command.name() === "init")!
      .configureOutput({ writeErr: () => {} });
    await expect(cli.parseAsync(args, { from: "user" })).rejects.toThrow(
      "--template",
    );
  }
  expect(connect).not.toHaveBeenCalled();
});

it("loads all three files from the selected relative directory", async () => {
  const store = new MemoryStore();
  const directory = "./templates/midnightsun";
  await run(store, "init", "--template", directory);
  expect((await new ConfigService(store).read()).name).toBe("Midnight Sun BBS");
  const branding = new BrandingService(store);
  expect(await branding.readTheme()).toEqual(
    JSON.parse(await readFile(join(directory, "theme.json"), "utf8")),
  );
  expect(Buffer.from((await branding.readBanner())!.bytes)).toEqual(
    await readFile(join(directory, "banner.svg")),
  );
});

it("accepts an absolute path to a custom template outside the project", async () => {
  const store = new MemoryStore();
  const directory = await mkdtemp(join(tmpdir(), "custom board "));
  temporaryDirectories.push(directory);
  const system = JSON.parse((await bundled("system.json")).toString());
  system.name = "Custom Board";
  const theme = JSON.parse((await bundled("theme.json")).toString());
  theme.colors.background = "#424242";
  const banner = (await bundled("banner.svg"))
    .toString()
    .replace("#080b22", "#424242");
  await Promise.all([
    writeFile(join(directory, "system.json"), JSON.stringify(system)),
    writeFile(join(directory, "theme.json"), JSON.stringify(theme)),
    writeFile(join(directory, "banner.svg"), banner),
  ]);

  await run(store, "init", "--template", directory);
  expect((await new ConfigService(store).read()).name).toBe(system.name);
  const branding = new BrandingService(store);
  expect(await branding.readTheme()).toEqual(theme);
  expect(Buffer.from((await branding.readBanner())!.bytes).toString()).toBe(
    banner,
  );
});

it("does not fall back to bundled files for an incomplete template", async () => {
  const store = new MemoryStore();
  const path = await temporaryFile("system.json", await bundled("system.json"));
  await expect(run(store, "init", "--template", dirname(path))).rejects.toThrow(
    "theme.json",
  );
  expect(await store.get("config/system.json")).toBeUndefined();
});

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
