import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import type { ByteRead, ObjectAttributes, Store } from "../core/store.js";
import { checkedKey, dataKey, revision, transfer } from "./shared.js";

export class MemoryStore implements Store {
  private objects = new Map<
    string,
    { data: Buffer; etag: string; modified: Date; attributes: ObjectAttributes }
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

  async readBytes(
    key: string,
    maxBytes: number,
  ): Promise<ByteRead | undefined> {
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
    return Boolean(this.save(key, Buffer.from(bytes), { contentType }, etag));
  }

  private save(
    key: string,
    data: Buffer,
    attributes: ObjectAttributes,
    etag?: string,
  ) {
    if (etag !== undefined) revision(etag);
    if (this.objects.get(key)?.etag !== etag) return false;
    const next = `"${++this.version}"`;
    this.objects.set(key, {
      data,
      etag: next,
      attributes,
      modified: new Date(),
    });
    return { etag: next };
  }

  async put<T>(key: string, value: T, etag?: string) {
    return Boolean(
      this.save(
        checkedKey(key),
        Buffer.from(JSON.stringify(value)),
        { contentType: "application/json" },
        etag,
      ),
    );
  }

  async remove(key: string, etag: string) {
    return this.deleteIfMatch(checkedKey(key), etag);
  }

  private deleteIfMatch(key: string, etag: string) {
    const current = this.objects.get(key);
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
    return Boolean(
      await this.writeStream(checkedKey(key), body, size, {
        contentType: "application/octet-stream",
      }),
    );
  }

  private writeStream(
    key: string,
    body: Readable,
    size: number,
    attributes: ObjectAttributes,
    etag?: string,
  ) {
    if (etag !== undefined) revision(etag);
    const snapshot = structuredClone(attributes);
    return transfer(body, size, async (data) =>
      this.save(
        key,
        Buffer.isBuffer(data) ? data : await buffer(data),
        snapshot,
        etag,
      ),
    );
  }

  async *listData(prefix: string) {
    const start = dataKey("", prefix, true);
    for (const key of [...this.objects.keys()].sort()) {
      const object = this.objects.get(key);
      if (object && key.startsWith(start) && !key.endsWith("/"))
        yield {
          path: key.slice("data/".length),
          size: object.data.length,
          modified: new Date(object.modified),
        };
    }
  }

  async readData(path: string) {
    const object = this.objects.get(dataKey("", path));
    if (object)
      return {
        etag: object.etag,
        body: Readable.from(Buffer.from(object.data)),
        attributes: structuredClone(object.attributes),
      };
  }

  async headData(path: string) {
    const object = this.objects.get(dataKey("", path));
    if (object) return { etag: object.etag };
  }

  async writeData(
    path: string,
    body: Readable,
    size: number,
    attributes: ObjectAttributes,
    etag?: string,
  ) {
    return this.writeStream(dataKey("", path), body, size, attributes, etag);
  }

  async removeData(path: string, etag: string) {
    return this.deleteIfMatch(dataKey("", path), etag);
  }

  async download(key: string) {
    const object = this.objects.get(checkedKey(key));
    if (object) return Readable.from(Buffer.from(object.data));
  }
}
