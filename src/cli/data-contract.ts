import type { Readable } from "node:stream";
import type { ObjectAttributes, ObjectRevision } from "../core/store.js";

export type Snapshot = { sha256: string; size: number };
export type Baseline = Snapshot & {
  revision?: ObjectRevision; // absent for new working copies
  attributes: ObjectAttributes;
};
export type LocalFile = {
  path: string;
  absolutePath: string;
  baseline?: Baseline;
  local?: Snapshot;
};

// All operations within one exclusive workspace callback. Staged files are
// private immutable snapshots; never upload directly from an editable path.
export interface Workspace {
  reserveEdit(path: string): Promise<() => Promise<void>>;
  tracked(): string[];
  paths(): Promise<string[]>;
  inspect(path: string): Promise<LocalFile>;
  stage(body: Readable): Promise<Snapshot>;
  open(snapshot: Snapshot): Promise<Readable>;
  capture(file: LocalFile): Promise<Snapshot>;
  restore(file: LocalFile, snapshot: Snapshot): Promise<void>;
  discard(file: LocalFile): Promise<void>;
  record(path: string, baseline?: Baseline): Promise<void>;
}

export type WorkspaceRun = <T>(
  operation: (workspace: Workspace) => Promise<T>,
) => Promise<T>;
