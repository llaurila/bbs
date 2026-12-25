import { pipeline } from "node:stream/promises";
import type { Command } from "commander";
import { DataReader } from "../core/data.js";
import { Fault, type DataStore } from "../core/store.js";
import { checkoutPaths, selected } from "./data-batch.js";
import type { WorkspaceRun } from "./data-contract.js";
import { editData } from "./data-editor.js";
import { DataOperations } from "./data-operations.js";
import { workspaceRoot } from "./data-root.js";
import { withWorkspace } from "./data-workspace.js";
import { print, printable } from "./output.js";

type Selection = { all?: boolean };
type Confirmation = { yes?: boolean };
const json = "Print JSON (default)";

export function registerDataCommands(
  root: Command,
  connect: () => DataStore,
  confirm: (message: string, yes?: boolean) => Promise<void>,
) {
  const data = root
    .command("data")
    .description("Manage private instance data under data/");
  // Construct the store lazily. Resolving the workspace does not issue S3 requests.
  async function session() {
    const store = connect();
    const directory = await workspaceRoot(store);
    const run: WorkspaceRun = (operation) =>
      withWorkspace(directory, operation);
    return { store, run, ops: new DataOperations(store, run) };
  }

  data
    .command("checkout [path]")
    .description("Download a working copy or start a new file")
    .option("--all", "Check out all remote files")
    .option("--json", json)
    .action(async (path: string | undefined, { all }: Selection) => {
      const { store, ops } = await session();
      await selected(
        path,
        all,
        () => checkoutPaths(store),
        async (name) => {
          const file = await ops.checkout(name, all ? "bulk" : "single");
          return {
            path: name,
            absolutePath: file.absolutePath,
            state: file.baseline?.revision ? "clean" : "new",
          };
        },
      );
    });

  data
    .command("edit <path>")
    .description("Edit a working copy and offer to publish changes")
    .option(
      "--editor <command>",
      "Blocking editor command (defaults to VISUAL or EDITOR)",
    )
    .action(async (path: string, options: { editor?: string }) => {
      const { ops, run } = await session();
      await editData(ops, run, path, options.editor);
    });

  data
    .command("status")
    .description("Compare working copies with local baselines")
    .option("--remote", "Also check remote revisions")
    .option("--json", json)
    .action(async ({ remote }: { remote?: boolean }) => {
      const { ops } = await session();
      print(await ops.status(remote));
    });

  data
    .command("diff [path]")
    .description("Show local changes without contacting S3")
    .action(async (path?: string) => {
      const { ops } = await session();
      process.stdout.write(await ops.diff(path));
    });

  data
    .command("commit [path]")
    .description("Conditionally publish a working copy")
    .option("--all", "Publish tracked files only")
    .action(async (path: string | undefined, { all }: Selection) => {
      const { ops } = await session();
      await selected(
        path,
        all,
        () => ops.tracked(),
        async (name) => ({
          path: name,
          result: await ops.commit(name, undefined, all),
        }),
      );
    });

  data
    .command("list [prefix]")
    .description("List remote data paths, sizes and modification times")
    .option("--json", "Print JSON instead of a table")
    .action(async (prefix: string | undefined, options: { json?: boolean }) => {
      const rows = [];
      for await (const row of new DataReader(connect()).list(prefix))
        rows.push(row);
      if (options.json) {
        print(rows);
        return;
      }
      const entries = rows.map((row) => ({
        size: String(row.size),
        modified: row.modified.toISOString(),
        // printable already escapes the other Unicode Bidi_Control characters.
        path: printable(row.path).replace(
          /[\u061c\u200e\u200f\u2028\u2029]/g,
          (character) =>
            `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
        ),
      }));
      let sizeWidth = "SIZE".length;
      let modifiedWidth = "MODIFIED".length;
      for (const entry of entries) {
        sizeWidth = Math.max(sizeWidth, entry.size.length);
        modifiedWidth = Math.max(modifiedWidth, entry.modified.length);
      }
      console.log(
        [
          `${"SIZE".padStart(sizeWidth)}  ${"MODIFIED".padEnd(modifiedWidth)}  PATH`,
          ...entries.map(
            (entry) =>
              `${entry.size.padStart(sizeWidth)}  ${entry.modified.padEnd(modifiedWidth)}  ${entry.path}`,
          ),
        ].join("\n"),
      );
    });

  data
    .command("show <path>")
    .description("Write raw remote bytes to stdout")
    .action(async (path: string) => {
      const stream = await new DataReader(connect()).read(path);
      if (!stream) throw new Fault(404, "Remote data not found");
      await pipeline(stream, process.stdout, { end: false });
    });

  data
    .command("revert <path>")
    .description("Restore local baseline or discard a new copy")
    .option("--yes", "Confirm discarding local changes")
    .action(async (path: string, { yes }: Confirmation) => {
      const { ops } = await session();
      await ops.revert(path, () =>
        confirm(`Discard local changes to ${printable(path)}?`, yes),
      );
      print({ path, result: "reverted" });
    });

  data
    .command("delete <path>")
    .description("Delete one remote object; keep the local copy")
    .option("--yes", "Confirm remote deletion")
    .action(async (path: string, { yes }: Confirmation) => {
      const { ops } = await session();
      const result = await ops.delete(path, () =>
        confirm(`Delete remote ${printable(path)}?`, yes),
      );
      print({ path, result });
    });
}
