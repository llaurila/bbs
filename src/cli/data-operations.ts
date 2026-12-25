import { Readable } from "node:stream";
import { isDeepStrictEqual } from "node:util";
import { dataPath } from "../core/data-path.js";
import { Fault, type DataStore, type ObjectRevision } from "../core/store.js";
import type {
  Baseline,
  LocalFile,
  Workspace,
  WorkspaceRun,
} from "./data-contract.js";
import { localDiff } from "./data-diff.js";

type LocalState = "missing" | "untracked" | "new" | "clean" | "modified";
type State = LocalState | "conflict" | "remote-changed" | "remote-deleted";

function localState({ local, baseline }: LocalFile): LocalState {
  if (!local) return "missing";
  if (!baseline) return "untracked";
  if (!baseline.revision) return "new";
  return local.sha256 === baseline.sha256 ? "clean" : "modified";
}

function remoteState(file: LocalFile, head?: ObjectRevision): State {
  const state = localState(file);
  const previous = file.baseline?.revision;
  if (head?.etag === previous?.etag && head?.versionId === previous?.versionId)
    return state;
  if (state !== "clean") return "conflict";
  return head ? "remote-changed" : "remote-deleted";
}

export function sameBaseline(a: LocalFile, b: LocalFile) {
  // SDK objects can include explicit undefined fields, omitted by the
  // workspace's JSON round trip between editor and commit.
  return isDeepStrictEqual(
    JSON.parse(JSON.stringify(a.baseline ?? null)),
    JSON.parse(JSON.stringify(b.baseline ?? null)),
  );
}

function recheck(file: LocalFile, expected: LocalFile) {
  if (
    file.absolutePath !== expected.absolutePath ||
    !isDeepStrictEqual(file.local, expected.local) ||
    !sameBaseline(file, expected)
  )
    throw new Fault(
      409,
      "Local data or baseline changed; inspect again before continuing",
    );
}

function conflict(): never {
  throw new Fault(
    409,
    "Remote data conflict; local changes preserved. Check status --remote",
  );
}

async function download(
  store: DataStore,
  ws: Workspace,
  file: LocalFile,
  requireExisting: boolean,
): Promise<Baseline> {
  const remote = await store.readData(file.path);
  if (!remote) {
    if (requireExisting || file.baseline?.revision) conflict();
    return { ...(await ws.stage(Readable.from([]))), attributes: {} };
  }
  const { body, attributes, incompleteMetadata, ...revision } = remote;
  if (incompleteMetadata) {
    body.destroy();
    throw new Fault(
      409,
      "Incomplete S3 user metadata; refusing editable checkout",
    );
  }
  return { ...(await ws.stage(body)), attributes, revision };
}

export class DataOperations {
  constructor(
    private readonly store: DataStore,
    private readonly run: WorkspaceRun,
  ) {}

  checkout(
    path: string,
    mode: "single" | "edit" | "bulk" = "single",
  ): Promise<LocalFile> {
    return this.run(async (ws) => {
      const file = await ws.inspect(dataPath(path));
      if (file.local && localState(file) !== "clean") {
        if (mode === "edit") return file;
        throw new Fault(
          409,
          "Local changes would be overwritten; edit, commit or revert first",
        );
      }
      const baseline = await download(this.store, ws, file, mode === "bulk");
      await ws.restore(file, baseline);
      await ws.record(path, baseline);
      return ws.inspect(path);
    });
  }

  reserveEdit(file: LocalFile) {
    return this.run(async (ws) => {
      recheck(await ws.inspect(file.path), file);
      return ws.reserveEdit(file.path);
    });
  }

  status(remote = false) {
    return this.run(async (ws) => {
      const rows: {
        path: string;
        state: State;
        localState: LocalState;
        remoteChecked: boolean;
      }[] = [];
      for (const path of await ws.paths()) {
        const file = await ws.inspect(path);
        const state = remote
          ? remoteState(file, await this.store.headData(path))
          : localState(file);
        rows.push({
          path,
          state,
          localState: localState(file),
          remoteChecked: remote,
        });
      }
      return rows;
    });
  }

  diff(path?: string): Promise<string> {
    return this.run((ws) =>
      localDiff(ws, path === undefined ? undefined : dataPath(path)),
    );
  }

  tracked(): Promise<string[]> {
    return this.run(async (ws) => ws.tracked());
  }

  // Only explicitly named paths may be untracked. Never infer write
  // permission from a fresh HEAD: an absent baseline always means create-only.
  commit(
    path: string,
    expected?: LocalFile,
    trackedOnly = false,
  ): Promise<"committed" | "unchanged"> {
    return this.run(async (ws) => {
      const file = await ws.inspect(dataPath(path));
      if (expected) recheck(file, expected);
      if (trackedOnly && !file.baseline)
        throw new Fault(
          409,
          "File no longer tracked; commit explicitly to create",
        );
      if (!file.local)
        throw new Fault(
          404,
          "Missing local data file; commit never deletes remote data",
        );
      if (localState(file) === "clean") return "unchanged";
      const snapshot = await ws.capture(file);
      const attributes = file.baseline?.attributes ?? {};
      const body = await ws.open(snapshot);
      let revision;
      try {
        revision = await this.store.writeData(
          path,
          body,
          snapshot.size,
          attributes,
          file.baseline?.revision?.etag,
        );
      } finally {
        body.destroy();
      }
      if (!revision) conflict();
      // Record exactly the bytes sent. An editor may already have changed
      // the working file again; never replace it with the uploaded copy.
      try {
        await ws.record(path, { ...snapshot, attributes, revision });
      } catch {
        throw new Fault(
          409,
          "Remote committed; local baseline update failed. Check status --remote before retrying",
        );
      }
      return "committed";
    });
  }

  revert(path: string, confirm: () => Promise<void>): Promise<void> {
    return this.run(async (ws) => {
      const file = await ws.inspect(dataPath(path));
      if (!file.baseline) throw new Fault(404, "No tracked baseline to revert");
      if (localState(file) === "clean") return;
      await confirm();
      recheck(await ws.inspect(path), file);
      if (file.baseline.revision) await ws.restore(file, file.baseline);
      else {
        await ws.discard(file);
        await ws.record(path, undefined);
      }
    });
  }

  delete(path: string, confirm: () => Promise<void>): Promise<string> {
    return this.run(async (ws) => {
      const file = await ws.inspect(dataPath(path));
      if (
        (file.local && localState(file) !== "clean") ||
        (file.baseline && !file.baseline.revision)
      )
        throw new Fault(
          409,
          "Local changes; commit or revert before deleting remote data",
        );
      const revision =
        file.baseline?.revision ?? (await this.store.headData(path));
      if (!revision) throw new Fault(404, "Remote data not found");
      await confirm();
      recheck(await ws.inspect(path), file);
      if (!(await this.store.removeData(path, revision.etag))) conflict();
      if (!file.baseline) return "Remote deleted; no tracked local copy";
      return file.local
        ? "Remote deleted; local copy and baseline retained (remote-deleted)"
        : "Remote deleted; missing locally, baseline retained";
    });
  }
}
