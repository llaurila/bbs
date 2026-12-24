import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import type { ByteRead, Store } from "../core/store.js";
import { checkedKey, revision, transfer } from "./shared.js";

export class MemoryStore implements Store {
  private objects = new Map<
    string,
    { data: Buffer; etag: string; modified: Date }
  >();
  private version = 0;

  async get<T>(key: string) {
    const object = this.objects.get(checkedKey(key));
    if (object)
      return {
        value: JSON.parse(object.data.toString()) as T,
        etag: object.etag,
      };
  }

  async readBytes(key: string, maxBytes: number): Promise<ByteRead | undefined> {
    checkedKey(key);
    if (
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 0 ||
      maxBytes >= Number.MAX_SAFE_INTEGER
    )
      throw new Error("Invalid read limit");
    const object = this.objects.get(key);
    if (!object) return undefined;
    if (object.data.byteLength > maxBytes)
      return { kind: "too-large", etag: object.etag };
    return {
      kind: "value",
      bytes: Uint8Array.from(object.data),
      etag: object.etag,
    };
  }

  async readBytesIfChanged(
    key: string,
    maxBytes: number,
    ifNoneMatch?: string,
  ): Promise<ByteRead | { kind: "not-modified" } | undefined> {
    checkedKey(key);
    if (
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 0 ||
      maxBytes >= Number.MAX_SAFE_INTEGER
    )
      throw new Error("Invalid read limit");
    if (ifNoneMatch !== undefined) revision(ifNoneMatch);
    const object = this.objects.get(key);
    if (!object) return undefined;
    if (ifNoneMatch !== undefined && object.etag === ifNoneMatch)
      return { kind: "not-modified" as const };
    if (object.data.byteLength > maxBytes)
      return { kind: "too-large" as const, etag: object.etag };
    return {
      kind: "value" as const,
      bytes: Uint8Array.from(object.data),
      etag: object.etag,
    };
  }

  async putBytes(
    key: string,
    bytes: Uint8Array,
    contentType: "application/json" | "image/svg+xml",
    etag?: string,
  ) {
    checkedKey(key);
    if (contentType !== "application/json" && contentType !== "image/svg+xml")
      throw new Error("Invalid raw object content type");
    return this.save(key, Buffer.from(bytes), etag);
  }

  private save(key: string, data: Buffer, etag?: string) {
    if (etag !== undefined) revision(etag);
    if (this.objects.get(checkedKey(key))?.etag !== etag) return false;
    this.objects.set(key, {
      data,
      etag: `"${++this.version}"`,
      modified: new Date(),
    });
    return true;
  }

  async put<T>(key: string, value: T, etag?: string) {
    return this.save(key, Buffer.from(JSON.stringify(value)), etag);
  }

  async remove(key: string, etag: string) {
    const current = this.objects.get(checkedKey(key));
    revision(etag);
    if (!current) return true;
    return current.etag === etag && this.objects.delete(key);
  }

  async *list(prefix: string) {
    checkedKey(prefix, true);
    for (const key of [...this.objects.keys()].sort()) {
      const object = this.objects.get(key);
      if (object && key.startsWith(prefix))
        yield { key, etag: object.etag, modified: new Date(object.modified) };
    }
  }

  async upload(key: string, body: Readable, size: number) {
    checkedKey(key);
    return transfer(body, size, async (data) =>
      this.save(key, Buffer.isBuffer(data) ? data : await buffer(data)),
    );
  }

  async download(key: string) {
    const object = this.objects.get(checkedKey(key));
    if (object) return Readable.from(Buffer.from(object.data));
  }
}
