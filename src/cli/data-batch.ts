import { Fault, type DataStore } from "../core/store.js";
import { WorkspaceNames } from "./data-workspace.js";
import { print, printable } from "./output.js";

// Validate the complete remote namespace first, so listing order cannot pick
// a winner for two keys which would have to share a local filename.
export async function checkoutPaths(store: DataStore) {
  const names = new WorkspaceNames();
  const paths: string[] = [];
  for await (const { path } of store.listData("")) {
    try {
      names.add(path);
    } catch (error) {
      if (error instanceof Fault)
        throw new Fault(error.status, `${printable(path)}: ${error.message}`);
      throw error;
    }
    paths.push(path);
  }
  return paths;
}

export async function selected(
  path: string | undefined,
  all: boolean | undefined,
  enumerate: () => Promise<string[]>,
  apply: (path: string) => Promise<object>,
) {
  if ((path !== undefined) === Boolean(all))
    throw new Fault(400, "Specify one data path or --all");
  if (path !== undefined) return print(await apply(path));

  const results = [];
  let failures = 0;
  for (const name of await enumerate()) {
    try {
      results.push(await apply(name));
    } catch (error) {
      failures++;
      const message =
        error instanceof Fault
          ? error.message
          : "Operation failed; check local files and remote status";
      console.error(`${printable(name)}: ${message}`);
      results.push({ path: name, result: "failed" });
    }
  }
  print(results);
  if (failures) throw new Fault(409, `${failures} data operation(s) failed`);
}
