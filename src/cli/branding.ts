import { open } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { BrandingService } from "../core/branding.js";
import { BANNER_LIMIT, THEME_LIMIT } from "../core/branding-limits.js";
import { ConfigService, configFromTemplate } from "../core/config.js";
import { Fault, type Store } from "../core/store.js";

const MAX_SYSTEM_TEMPLATE_BYTES = 64 * 1024;

async function readBoundedFile(path: string, maximum: number): Promise<Buffer> {
  const file = await open(path, "r");
  try {
    const chunks: Buffer[] = [];
    let total = 0;
    while (total <= maximum) {
      const chunk = Buffer.alloc(Math.min(64 * 1024, maximum + 1 - total));
      const { bytesRead } = await file.read(chunk, 0, chunk.length, null);
      if (!bytesRead) break;
      total += bytesRead;
      if (total > maximum)
        throw new Fault(400, "Local file exceeds size limit");
      chunks.push(chunk.subarray(0, bytesRead));
    }
    return Buffer.concat(chunks, total);
  } finally {
    await file.close();
  }
}

async function readTemplate(directory: string, name: string, maximum: number) {
  try {
    return await readBoundedFile(join(directory, name), maximum);
  } catch (error) {
    if (error instanceof Fault) throw error;
    throw new Fault(400, `Cannot read ${name} in the --template directory`);
  }
}

function shellQuote(path: string) {
  return `'${path.replaceAll("'", "'\\''")}'`;
}

function reportRecovery(
  directory: string,
  status: Awaited<ReturnType<BrandingService["inspect"]>>,
) {
  const cli = shellQuote(fileURLToPath(new URL("./main.js", import.meta.url)));
  for (const [asset, state, filename] of [
    ["theme", status.theme, "theme.json"],
    ["banner", status.banner, "banner.svg"],
  ] as const) {
    if (state === "valid") continue;
    const path = join(directory, filename);
    console.error(
      `Branding ${asset} unavailable; recover with: node ${cli} ${asset} import ${shellQuote(path)}`,
    );
  }
}

async function importBranding(
  branding: BrandingService,
  asset: "theme" | "banner",
  bytes: Uint8Array,
) {
  if (asset === "theme") await branding.importTheme(bytes);
  else await branding.importBanner(bytes);
}

export function registerBrandingCommands(root: Command, connect: () => Store) {
  root
    .command("init")
    .description("Initialize an empty prefix from a local template")
    .requiredOption(
      "--template <directory>",
      "Directory containing system.json, theme.json and banner.svg",
    )
    .action(async ({ template }: { template: string }) => {
      if (!template.trim())
        throw new Fault(400, "Provide a --template directory");
      const directory = resolve(template);
      const bytes = await readTemplate(
        directory,
        "system.json",
        MAX_SYSTEM_TEMPLATE_BYTES,
      );
      let systemTemplate: unknown;
      try {
        systemTemplate = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        );
      } catch {
        throw new Fault(400, "Invalid JSON in template system.json");
      }
      const initial = configFromTemplate(systemTemplate);
      const themeBytes = await readTemplate(
        directory,
        "theme.json",
        THEME_LIMIT,
      );
      const bannerBytes = await readTemplate(
        directory,
        "banner.svg",
        BANNER_LIMIT,
      );
      const store = connect();
      const branding = new BrandingService(store);
      await branding.validateThemeBytes(themeBytes);
      await branding.validateBannerBytes(bannerBytes);

      const created = await new ConfigService(store).init(initial);
      if (!created) {
        const status = await branding.inspect();
        console.log(
          "Valid BBS configuration already exists; init made no writes.",
        );
        reportRecovery(directory, status);
        return;
      }

      try {
        await branding.seed(themeBytes, bannerBytes);
      } catch (error) {
        const status = await branding.inspect().catch(() => ({
          theme: "invalid" as const,
          banner: "invalid" as const,
        }));
        reportRecovery(directory, status);
        throw error;
      }
      const status = await branding.inspect();
      if (status.theme !== "valid" || status.banner !== "valid") {
        reportRecovery(directory, status);
        throw new Fault(
          503,
          "BBS system settings were created but branding assets need recovery",
        );
      }
      console.log("BBS configuration and branding are ready");
    });

  for (const asset of ["theme", "banner"] as const) {
    root
      .command(asset)
      .description(`Manage site ${asset} branding`)
      .command("import <file>")
      .description(`Validate and import a local ${asset} file`)
      .action(async (path: string) => {
        const store = connect();
        await new ConfigService(store).read();
        const bytes = await readBoundedFile(
          path,
          asset === "theme" ? THEME_LIMIT : BANNER_LIMIT,
        );
        await importBranding(new BrandingService(store), asset, bytes);
        console.log(`${asset} imported`);
      });
  }
}
