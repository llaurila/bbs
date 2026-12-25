import type { Readable } from "node:stream";
export type Entry<T> = { value: T; etag: string };
export type ByteRead =
  | { kind: "value"; bytes: Uint8Array; etag: string }
  | { kind: "too-large"; etag: string };
export type ObjectAttributes = {
  contentType?: string;
  metadata?: Record<string, string>;
  cacheControl?: string;
  contentDisposition?: string;
  contentEncoding?: string;
  contentLanguage?: string;
  expires?: Date;
};
export type ObjectRevision = { etag: string; versionId?: string };
export type DataEntry = { path: string; size: number; modified: Date };
// Relative names only. Adapters enforce the private data/ namespace independently.
export interface DataStore {
  dataIdentity?(): Promise<string>;
  listData(prefix: string): AsyncIterable<DataEntry>;
  readData(
    path: string,
  ): Promise<
    | (ObjectRevision & {
        body: Readable;
        attributes: ObjectAttributes;
        incompleteMetadata?: boolean;
      })
    | undefined
  >;
  headData(path: string): Promise<ObjectRevision | undefined>;
  writeData(
    path: string,
    body: Readable,
    size: number,
    attributes: ObjectAttributes,
    etag?: string,
  ): Promise<ObjectRevision | false>;
  removeData(path: string, etag: string): Promise<boolean>;
}
export interface Store extends DataStore {
  get<T>(key: string): Promise<Entry<T> | undefined>;
  readBytes(key: string, maxBytes: number): Promise<ByteRead | undefined>;
  // Conditional reads use an opaque previously observed ETag. A 304 has no body.
  readBytesIfChanged(
    key: string,
    maxBytes: number,
    ifNoneMatch?: string,
  ): Promise<ByteRead | { kind: "not-modified" } | undefined>;
  putBytes(
    key: string,
    bytes: Uint8Array,
    contentType: "application/json" | "image/svg+xml",
    etag?: string,
  ): Promise<boolean>;
  // undefined etag means create only. false means precondition lost.
  put<T>(key: string, value: T, etag?: string): Promise<boolean>;
  remove(key: string, etag: string): Promise<boolean>;
  list(
    prefix: string,
  ): AsyncIterable<{ key: string; etag: string; modified: Date }>;
  upload(key: string, body: Readable, size: number): Promise<boolean>;
  download(key: string): Promise<Readable | undefined>;
}
export class Fault extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export async function retry<T>(
  attempt: () => Promise<T | undefined>,
): Promise<T> {
  for (let i = 0; i < 64; i++) {
    const result = await attempt();
    if (result !== undefined) return result;
    await new Promise((r) =>
      setTimeout(r, Math.random() * Math.min(100, 2 ** i)),
    );
  }
  throw new Fault(409, "Concurrent change; please retry");
}
export function segment(id: string) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id))
    throw new Fault(400, "Invalid identifier");
  return id;
}
