// Exercise the built installer without loading S3 configuration.
import { Command } from "commander";
import { registerBrandingCommands } from "../../../../dist/cli/branding.js";
import { MemoryStore } from "../../../../dist/storage/memory.js";

const directory = process.argv[2];
if (!directory || process.argv.length !== 3) {
  console.error("Usage: node check.mjs templates/<slug>");
  process.exitCode = 2;
} else {
  const cli = new Command();
  registerBrandingCommands(cli, () => new MemoryStore());
  try {
    await cli.parseAsync(["init", "--template", directory], { from: "user" });
    console.log("Template validated in memory. No installation was changed.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
