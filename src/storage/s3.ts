import { Readable } from "node:stream";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  type GetObjectCommandOutput,
} from "@aws-sdk/client-s3";
import type { ByteRead, Store } from "../core/store.js";
import { checkedKey, revision, transfer } from "./shared.js";

async function conditional(write: () => Promise<unknown>, replacing = false) {
  try {
    await write();
    return true;
  } catch (error) {
    const { name, $metadata } = error as {
      name?: string;
      $metadata?: { httpStatusCode?: number };
    };
    if (
      $metadata?.httpStatusCode === 412 ||
      $metadata?.httpStatusCode === 409 ||
      (replacing && name === "NoSuchKey") ||
      name === "ConditionalRequestConflict" ||
      name === "PreconditionFailed"
    )
      return false;
    throw error;
  }
}

export class S3Store implements Store {
  private readonly root: string;

  constructor(
    private readonly client: S3Client,
    private readonly bucket: string,
    prefix = "",
  ) {
    if (!bucket || /[\s/]/.test(bucket))
      throw new Error("Invalid BBS_S3_BUCKET");
    this.root = prefix ? checkedKey(prefix, true).replace(/\/?$/, "/") : "";
  }

  private location(key: string) {
    return {
      Bucket: this.bucket,
      Key: checkedKey(this.root + checkedKey(key)),
    };
  }

  private async read(
    key: string,
    range?: string,
    ifNoneMatch?: string,
    allowHttp404 = false,
  ): Promise<
    | { body: NonNullable<GetObjectCommandOutput["Body"]>; etag: string | undefined }
    | { kind: "not-modified" }
    | undefined
  > {
    try {
      const response = await this.client.send(
        new GetObjectCommand({
          ...this.location(key),
          ...(range ? { Range: range } : {}),
          ...(ifNoneMatch !== undefined ? { IfNoneMatch: ifNoneMatch } : {}),
        }),
      );
      if (response.$metadata?.httpStatusCode === 304)
        return { kind: "not-modified" as const };
      if (!response.Body) throw new Error("Missing object body");
      return { body: response.Body, etag: response.ETag };
    } catch (error) {
      const { name, $metadata } = error as {
        name?: string;
        $metadata?: { httpStatusCode?: number };
      };
      if ($metadata?.httpStatusCode === 304 || name === "NotModified")
        return { kind: "not-modified" as const };
      if (name === "NoSuchBucket") throw error;
      if (name === "NoSuchKey" || (allowHttp404 && $metadata?.httpStatusCode === 404))
        return undefined;
      throw error;
    }
  }

  async get<T>(key: string) {
    const object = await this.read(key);
    if (object && !("kind" in object))
      return {
        value: JSON.parse(await object.body.transformToString()) as T,
        etag: revision(object.etag),
      };
  }

  async readBytes(key: string, maxBytes: number): Promise<ByteRead | undefined> {
    const result = await this.readBoundedBytes(key, maxBytes);
    if (result?.kind === "not-modified")
      throw new Error("Unexpected conditional S3 read response");
    return result;
  }

  async readBytesIfChanged(
    key: string,
    maxBytes: number,
    ifNoneMatch?: string,
  ): Promise<ByteRead | { kind: "not-modified" } | undefined> {
    return this.readBoundedBytes(key, maxBytes, ifNoneMatch, true);
  }

  private async readBoundedBytes(
    key: string,
    maxBytes: number,
    ifNoneMatch?: string,
    allowHttp404 = false,
  ): Promise<ByteRead | { kind: "not-modified" } | undefined> {
    checkedKey(key);
    if (
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 0 ||
      maxBytes >= Number.MAX_SAFE_INTEGER
    )
      throw new Error("Invalid read limit");
    if (ifNoneMatch !== undefined) revision(ifNoneMatch);
    let object;
    try {
      object = await this.read(
        key,
        `bytes=0-${maxBytes}`,
        ifNoneMatch,
        allowHttp404,
      );
    } catch (error) {
      const { name, $metadata } = error as {
        name?: string;
        $metadata?: { httpStatusCode?: number };
      };
      if (name !== "InvalidRange" && $metadata?.httpStatusCode !== 416)
        throw error;
      // An empty object cannot satisfy a byte range. Retry without Range and
      // preserve the condition while stopping the body at the byte limit.
      object = await this.read(key, undefined, ifNoneMatch, allowHttp404);
    }
    if (!object) return undefined;
    if ("kind" in object) return object;
    const etag = revision(object.etag);
    const body = object.body as unknown as AsyncIterable<Uint8Array> & {
      destroy?: () => void;
    };
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for await (const chunk of body) {
        const remaining = maxBytes + 1 - size;
        if (remaining <= 0) {
          body.destroy?.();
          return { kind: "too-large" as const, etag };
        }
        const take = Math.min(chunk.byteLength, remaining);
        chunks.push(chunk.subarray(0, take));
        size += take;
        if (size > maxBytes) {
          body.destroy?.();
          return { kind: "too-large" as const, etag };
        }
      }
    } catch (error) {
      body.destroy?.();
      throw error;
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { kind: "value" as const, bytes, etag };
  }

  async putBytes(
    key: string,
    bytes: Uint8Array,
    contentType: "application/json" | "image/svg+xml",
    etag?: string,
  ) {
    if (contentType !== "application/json" && contentType !== "image/svg+xml")
      throw new Error("Invalid raw object content type");
    const command = new PutObjectCommand({
      ...this.location(key),
      Body: Buffer.from(bytes),
      ContentType: contentType,
      ...(etag === undefined
        ? { IfNoneMatch: "*" }
        : { IfMatch: revision(etag) }),
    });
    return conditional(() => this.client.send(command), etag !== undefined);
  }

  async put<T>(key: string, value: T, etag?: string) {
    const command = new PutObjectCommand({
      ...this.location(key),
      Body: Buffer.from(JSON.stringify(value)),
      ContentType: "application/json",
      ...(etag === undefined
        ? { IfNoneMatch: "*" }
        : { IfMatch: revision(etag) }),
    });
    return conditional(() => this.client.send(command), etag !== undefined);
  }

  async remove(key: string, etag: string) {
    const command = new DeleteObjectCommand({
      ...this.location(key),
      IfMatch: revision(etag),
    });
    return conditional(() => this.client.send(command));
  }

  async *list(prefix: string) {
    const Prefix = checkedKey(this.root + checkedKey(prefix, true), true);
    let token: string | undefined;
    do {
      const page = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix,
          ContinuationToken: token,
        }),
      );
      for (const item of page.Contents ?? []) {
        if (!item.Key?.startsWith(Prefix) || !item.LastModified)
          throw new Error("Malformed S3 list result");
        yield {
          key: checkedKey(item.Key.slice(this.root.length)),
          etag: revision(item.ETag),
          modified: item.LastModified,
        };
      }
      if (!page.IsTruncated) return;
      if (!page.NextContinuationToken || page.NextContinuationToken === token)
        throw new Error("Malformed S3 continuation");
      token = page.NextContinuationToken;
    } while (token);
  }

  async upload(key: string, body: Readable, size: number) {
    const location = this.location(key);
    return conditional(() =>
      transfer(body, size, (Body, abortSignal) =>
        this.client.send(
          new PutObjectCommand({
            ...location,
            Body,
            ContentLength: size,
            ContentType: "application/octet-stream",
            IfNoneMatch: "*",
          }),
          { abortSignal },
        ),
      ),
    );
  }

  async download(key: string) {
    const object = await this.read(key);
    if (!object || "kind" in object) return undefined;
    if (!(object.body instanceof Readable))
      throw new Error("Expected Node stream");
    return object.body;
  }
}

export function fromEnv(): S3Store {
  const {
    AWS_REGION: region,
    BBS_S3_BUCKET: bucket,
    BBS_S3_PREFIX: prefix,
    BBS_S3_ENDPOINT: endpoint,
  } = process.env;
  if (!region || !bucket)
    throw new Error("AWS_REGION and BBS_S3_BUCKET required");
  const client = new S3Client({
    region,
    endpoint: endpoint || undefined,
    forcePathStyle: Boolean(endpoint),
    // Avoid aws-chunked trailer framing for tiny/irregular streams; never
    // automatically replay a write whose response may have been lost.
    requestChecksumCalculation: "WHEN_REQUIRED",
    maxAttempts: 1,
  });
  return new S3Store(client, bucket, prefix);
}
