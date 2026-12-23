import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import type { Store } from "../core/store.js";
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
