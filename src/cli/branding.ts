import { access, open } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { BrandingService } from "../core/branding.js";
import { ConfigService, configFromTemplate } from "../core/config.js";
import { Fault, type Store } from "../core/store.js";

const MAX_SYSTEM_TEMPLATE_BYTES = 64 * 1024;
const MAX_THEME_BYTES = 8 * 1024;
const MAX_BANNER_BYTES = 512 * 1024;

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

function bundledTemplatePaths(name: string) {
  return [
    fileURLToPath(new URL(`../templates/nightwire/${name}`, import.meta.url)),
    fileURLToPath(
      new URL(`../../templates/nightwire/${name}`, import.meta.url),
    ),
  ];
}

async function resolveBundledTemplate(name: string) {
  for (const path of bundledTemplatePaths(name)) {
    try {
      await access(path);
      return path;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  throw new Fault(500, `Bundled template not found: ${name}`);
}

async function readBundledTemplate(name: string, maximum: number) {
  return readBoundedFile(await resolveBundledTemplate(name), maximum);
}

function shellQuote(path: string) {
  return `'${path.replaceAll("'", "'\\''")}'`;
}

async function reportRecovery(
  status: Awaited<ReturnType<BrandingService["inspect"]>>,
) {
  const cli = shellQuote(fileURLToPath(new URL("./main.js", import.meta.url)));
  for (const [asset, state, filename] of [
    ["theme", status.theme, "theme.json"],
    ["banner", status.banner, "banner.svg"],
  ] as const) {
    if (state === "valid") continue;
    const path = await resolveBundledTemplate(filename).catch(
      () => bundledTemplatePaths(filename)[0]!,
    );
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
    .description("Initialize an empty prefix with Nightwire defaults")
    .action(async () => {
      const store = connect();
      const branding = new BrandingService(store);
      let systemTemplate: unknown;
      try {
        const bytes = await readBundledTemplate(
          "system.json",
          MAX_SYSTEM_TEMPLATE_BYTES,
        );
        systemTemplate = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        );
      } catch {
        throw new Fault(
          400,
          "Bundled system template is missing or invalid JSON",
        );
      }
      const initial = configFromTemplate(systemTemplate);
      const themeBytes = await readBundledTemplate(
        "theme.json",
        MAX_THEME_BYTES,
      );
      const bannerBytes = await readBundledTemplate(
        "banner.svg",
        MAX_BANNER_BYTES,
      );
      await branding.validateThemeBytes(themeBytes);
      await branding.validateBannerBytes(bannerBytes);

      const created = await new ConfigService(store).init(initial);
      if (!created) {
        const status = await branding.inspect();
        console.log(
          "Valid BBS configuration already exists; init made no writes.",
        );
        await reportRecovery(status);
        return;
      }

      try {
        await branding.seed(themeBytes, bannerBytes);
      } catch (error) {
        const status = await branding.inspect().catch(() => ({
          theme: "invalid" as const,
          banner: "invalid" as const,
        }));
        await reportRecovery(status);
        throw error;
      }
      const status = await branding.inspect();
      if (status.theme !== "valid" || status.banner !== "valid") {
        await reportRecovery(status);
        throw new Fault(
          503,
          "BBS system settings were created but branding assets need recovery",
        );
      }
      console.log("BBS configuration and default branding are ready");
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
          asset === "theme" ? MAX_THEME_BYTES : MAX_BANNER_BYTES,
        );
        await importBranding(new BrandingService(store), asset, bytes);
        console.log(`${asset} imported`);
      });
  }
}
