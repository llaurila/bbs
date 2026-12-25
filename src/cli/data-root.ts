import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { DataStore } from "../core/store.js";

// Ephemeral test stores have no persistent location. Never share their files
// with another store, even when both are used in a single CLI process.
const transient = new WeakMap<DataStore, string>();

export async function workspaceRoot(store: DataStore, cwd = process.cwd()) {
  let identity = await store.dataIdentity?.();
  if (!identity) {
    identity = transient.get(store) ?? randomUUID();
    transient.set(store, identity);
  }
  const id = createHash("sha256").update(identity).digest("hex");
  return resolve(cwd, ".bbs", "data-workspace", id);
}
