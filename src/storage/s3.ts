import { Readable } from "node:stream";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  type GetObjectCommandOutput,
} from "@aws-sdk/client-s3";
import type {
  ByteRead,
  ObjectAttributes,
  ObjectRevision,
  Store,
} from "../core/store.js";
import { checkedKey, dataKey, revision, transfer } from "./shared.js";
import { dataIdentity } from "./data-identity.js";

async function conditional(write: () => Promise<unknown>, replacing = false) {
  return conditionalResult(async () => {
    await write();
    return true;
  }, replacing);
}

async function conditionalResult<T>(
  write: () => Promise<T>,
  replacing: boolean,
): Promise<T | false> {
  try {
    return await write();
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

function objectRevision({
  ETag,
  VersionId,
}: {
  ETag?: string;
  VersionId?: string;
}): ObjectRevision {
  const etag = revision(ETag);
  return VersionId === undefined ? { etag } : { etag, versionId: VersionId };
}

function missingObject(error: unknown) {
  const { name, $metadata } = error as {
    name?: string;
    $metadata?: { httpStatusCode?: number };
  };
  return (
    name === "NoSuchKey" ||
    name === "NotFound" ||
    (name !== "NoSuchBucket" && $metadata?.httpStatusCode === 404)
  );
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

  dataIdentity() {
    return dataIdentity(this.client, this.bucket, this.root);
  }

  private dataLocation(path: string) {
    return { Bucket: this.bucket, Key: dataKey(this.root, path) };
  }

  async headData(path: string) {
    try {
      return objectRevision(
        await this.client.send(new HeadObjectCommand(this.dataLocation(path))),
      );
    } catch (error) {
      if (!missingObject(error)) throw error;
    }
  }

  async readData(path: string) {
    let object;
    try {
      object = await this.client.send(
        new GetObjectCommand(this.dataLocation(path)),
      );
    } catch (error) {
      if (missingObject(error)) return undefined;
      throw error;
    }
    if (!(object.Body instanceof Readable))
      throw new Error("Expected Node stream");
    try {
      return {
        ...objectRevision(object),
        incompleteMetadata: Boolean(object.MissingMeta),
        body: object.Body,
        attributes: {
          contentType: object.ContentType,
          cacheControl: object.CacheControl,
          contentDisposition: object.ContentDisposition,
          contentEncoding: object.ContentEncoding,
          contentLanguage: object.ContentLanguage,
          expires: object.Expires,
          metadata: object.Metadata,
        },
      };
    } catch (error) {
      object.Body.destroy();
      throw error;
    }
  }

  async writeData(
    path: string,
    body: Readable,
    size: number,
    attributes: ObjectAttributes,
    etag?: string,
  ) {
    const location = this.dataLocation(path);
    const condition =
      etag === undefined ? { IfNoneMatch: "*" } : { IfMatch: revision(etag) };
    const result = await conditionalResult(
      () =>
        transfer(body, size, (Body, abortSignal) =>
          this.client.send(
            new PutObjectCommand({
              ...location,
              ...condition,
              Body,
              ContentLength: size,
              ContentType: attributes.contentType,
              CacheControl: attributes.cacheControl,
              ContentDisposition: attributes.contentDisposition,
              ContentEncoding: attributes.contentEncoding,
              ContentLanguage: attributes.contentLanguage,
              Expires: attributes.expires,
              Metadata: attributes.metadata,
            }),
            { abortSignal },
          ),
        ),
      etag !== undefined,
    );
    return result === false ? false : objectRevision(result);
  }

  async removeData(path: string, etag: string) {
    const command = new DeleteObjectCommand({
      ...this.dataLocation(path),
      IfMatch: revision(etag),
    });
    return conditional(() => this.client.send(command), true);
  }

  private async read(
    key: string,
    range?: string,
    ifNoneMatch?: string,
    allowHttp404 = false,
  ): Promise<
    | {
        body: NonNullable<GetObjectCommandOutput["Body"]>;
        etag: string | undefined;
      }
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
      if (
        name === "NoSuchKey" ||
        (allowHttp404 && $metadata?.httpStatusCode === 404)
      )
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

  async readBytes(
    key: string,
    maxBytes: number,
  ): Promise<ByteRead | undefined> {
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
    for await (const item of this.entries(Prefix)) {
      const key = item.Key.slice(this.root.length);
      if (key.startsWith("data/")) {
        dataKey(this.root, key.slice("data/".length));
      } else checkedKey(key);
      yield { key, etag: revision(item.ETag), modified: item.LastModified };
    }
  }

  async *listData(prefix: string) {
    const start = dataKey(this.root, prefix, true);
    for await (const item of this.entries(start)) {
      if (
        item.Size === undefined ||
        !Number.isSafeInteger(item.Size) ||
        item.Size < 0
      )
        throw new Error("Malformed S3 object size");
      // External names are reported verbatim. Direct access revalidates them.
      yield {
        path: item.Key.slice(this.root.length + "data/".length),
        size: item.Size,
        modified: item.LastModified,
      };
    }
  }

  private async *entries(Prefix: string) {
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
        if (!item.Key?.startsWith(Prefix))
          throw new Error("Malformed S3 list result");
        if (item.Key.startsWith(this.root + "data/") && item.Key.endsWith("/"))
          continue;
        if (!item.LastModified)
          throw new Error("Malformed S3 list result");
        yield {
          Key: item.Key,
          LastModified: item.LastModified,
          Size: item.Size,
          ETag: item.ETag,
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
