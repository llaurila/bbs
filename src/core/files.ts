import { createHash, randomUUID } from "node:crypto";
import { type Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import { ConfigService } from "./config.js";
import { Fault, segment, type Store } from "./store.js";
import type { FileInfo, User } from "./types.js";

type Claim =
  | { version: 1; id: string; state: "pending" }
  | { version: 1; id: string; state: "ready"; info: FileInfo; key: string };
const idPattern = /^[a-f0-9]{64}_[a-f0-9]{32}$/;
const staleMs = 24 * 3600 * 1000;
const names = (area: string) => `files/${segment(area)}/names/`;
const claimKey = (area: string, id: string) =>
  `${names(area)}${id.slice(0, 64)}.json`;
const content = (area: string, id: string) =>
  `files/${segment(area)}/content/${segment(id)}`;
const missing = () => new Fault(404, "File not found");

function canonical(filename: string) {
  if (
    typeof filename !== "string" ||
    !/^[a-zA-Z0-9_-][a-zA-Z0-9 ._()-]{0,127}$/.test(filename) ||
    /[. ]$|\.\.|[ ]\.|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(filename)
  )
    throw new Fault(400, "Invalid filename");
  return filename.toLowerCase();
}
const hashName = (name: string) =>
  createHash("sha256").update(name).digest("hex");

const metadata = z.strictObject({
  id: z.string().regex(idPattern),
  filename: z.string(),
  description: z.string().max(500),
  size: z
    .int()
    .nonnegative()
    .max(2 ** 30),
  date: z.iso.datetime(),
  uploader: z.string(),
  checksum: z.string().regex(/^[a-f0-9]{64}$/),
});
const pendingClaim = z.strictObject({
  version: z.literal(1),
  id: z.string().regex(idPattern),
  state: z.literal("pending"),
});
function consistentClaim(area: string, key: string, claim: Claim) {
  if (claim?.state === "ready") {
    try {
      checkReady(area, key, claim);
      return true;
    } catch (error) {
      if (error instanceof Fault) return false;
      throw error;
    }
  }
  return (
    pendingClaim.safeParse(claim).success && claimKey(area, claim.id) === key
  );
}
function checkReady(
  area: string,
  key: string,
  claim: Extract<Claim, { state: "ready" }>,
) {
  const parsed = metadata.safeParse(claim.info);
  if (
    !parsed.success ||
    claim.version !== 1 ||
    claim.id !== parsed.data.id ||
    claimKey(area, claim.id) !== key ||
    content(area, claim.id) !== claim.key ||
    hashName(canonical(parsed.data.filename)) !== claim.id.slice(0, 64)
  )
    throw new Fault(503, "Inconsistent file metadata");
  return parsed.data;
}

async function transfer(
  store: Store,
  key: string,
  size: number,
  body: Readable,
) {
  const hash = createHash("sha256");
  let bytes = 0;
  const checked = new Transform({
    transform(chunk: Buffer, _, done) {
      bytes += chunk.length;
      if (bytes > size)
        return done(new Fault(413, "Upload exceeds declared size"));
      hash.update(chunk);
      done(null, chunk);
    },
    flush(done) {
      done(bytes === size ? undefined : new Fault(400, "Incomplete upload"));
    },
  });
  const input = pipeline(body, checked);
  try {
    const written = store.upload(key, checked, size).then((ok) => {
      if (!ok) throw new Fault(409, "File content conflict");
    });
    await Promise.all([input, written]);
    return hash.digest("hex");
  } finally {
    checked.destroy();
    await input.catch(() => {});
  }
}

export class FileService {
  private readonly config: ConfigService;
  constructor(private readonly store: Store) {
    this.config = new ConfigService(store);
  }

  private async policy(area: string, name: string, size: number) {
    const config = await this.config.read();
    if (!config.fileAreas.some((a) => a.id === area && !a.archived))
      throw new Fault(404, "Area not found");
    if (config.maintenance) throw new Fault(503, "Maintenance in progress");
    if (size > config.maxUploadBytes) throw new Fault(413, "File too large");
    const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : "";
    if (
      config.blockedExtensions.includes(ext) ||
      (config.allowedExtensions.length &&
        !config.allowedExtensions.includes(ext))
    )
      throw new Fault(400, "File extension not allowed");
  }

  async upload(
    area: string,
    user: User,
    filename: string,
    description: string,
    size: number,
    body: Readable,
  ): Promise<FileInfo> {
    const name = canonical(filename);
    if (
      typeof description !== "string" ||
      description.length > 500 ||
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(description)
    )
      throw new Fault(400, "Invalid description");
    if (!Number.isSafeInteger(size) || size < 0)
      throw new Fault(400, "Invalid file size");
    await this.policy(area, name, size);
    const id = `${hashName(name)}_${randomUUID().replaceAll("-", "")}`;
    const claim = claimKey(area, id);
    const key = content(area, id);
    if (
      !(await this.store.put<Claim>(claim, {
        version: 1,
        id,
        state: "pending",
      }))
    )
      throw new Fault(409, "Filename in use");
    const pending = await this.store.get<Claim>(claim);
    if (pending?.value.id !== id || pending.value.state !== "pending")
      throw new Fault(409, "Reservation lost");
    try {
      const checksum = await transfer(this.store, key, size, body);
      await this.policy(area, name, size);
      const info = {
        id,
        filename,
        description,
        size,
        date: new Date().toISOString(),
        uploader: user.nickname,
        checksum,
      };
      if (
        !(await this.store.put<Claim>(
          claim,
          { version: 1, id, state: "ready", info, key },
          pending.etag,
        ))
      )
        throw new Fault(409, "Reservation lost");
      return info;
    } catch (error) {
      // Never roll back a successful publication whose response was lost.
      await this.store.remove(claim, pending.etag).catch(() => {});
      throw error;
    }
  }

  async list(area: string): Promise<FileInfo[]> {
    await this.config.area("file", area);
    const files: FileInfo[] = [];
    for await (const { key } of this.store.list(names(area))) {
      const record = await this.store.get<Claim>(key);
      if (record?.value.state === "ready")
        files.push(checkReady(area, key, record.value));
    }
    return files.sort((a, b) => a.filename.localeCompare(b.filename, "en"));
  }

  async info(area: string, id: string): Promise<FileInfo> {
    await this.config.area("file", area);
    if (!idPattern.test(id)) throw missing();
    const record = await this.store.get<Claim>(claimKey(area, id));
    if (record?.value.state !== "ready" || record.value.id !== id)
      throw missing();
    return checkReady(area, claimKey(area, id), record.value);
  }

  async download(area: string, id: string) {
    const info = await this.info(area, id);
    const body = await this.store.download(content(area, id));
    if (!body) throw missing();
    return { info, body };
  }

  async delete(area: string, filename: string): Promise<void> {
    await this.config.area("file", area);
    const key = claimKey(area, hashName(canonical(filename)));
    const record = await this.store.get<Claim>(key);
    if (record?.value.state !== "ready") throw missing();
    checkReady(area, key, record.value);
    if (!(await this.store.remove(key, record.etag)))
      throw new Fault(409, "File changed");
    const blob = content(area, record.value.id);
    for await (const item of this.store.list(blob)) {
      if (item.key === blob && !(await this.store.remove(blob, item.etag)))
        throw new Fault(409, "Content changed");
    }
  }

  async repair(apply = false): Promise<string[]> {
    const findings: string[] = [];
    const cutoff = Date.now() - staleMs;
    for (const area of (await this.config.read()).fileAreas) {
      let inconsistent = false;
      // CAS removal fences even a delayed publisher. Never infer absence from LIST.
      for await (const item of this.store.list(names(area.id))) {
        const record = await this.store.get<Claim>(item.key);
        if (record?.etag !== item.etag) continue;
        if (!consistentClaim(area.id, item.key, record.value)) {
          findings.push(`Inconsistent file claim ${item.key}; review manually`);
          inconsistent = true;
          continue;
        }
        if (
          item.modified.getTime() >= cutoff ||
          record.value.state !== "pending"
        )
          continue;
        findings.push(
          `Stale file reservation in ${area.id}: ${record.value.id}`,
        );
        if (apply) await this.store.remove(item.key, item.etag);
      }
      if (inconsistent) continue;
      const prefix = `files/${segment(area.id)}/content/`;
      for await (const item of this.store.list(prefix)) {
        const id = item.key.slice(prefix.length);
        if (!idPattern.test(id) || item.modified.getTime() >= cutoff) continue;
        const key = claimKey(area.id, id);
        const record = await this.store.get<Claim>(key);
        if (record && !consistentClaim(area.id, key, record.value)) {
          findings.push(`Inconsistent file claim ${key}; review manually`);
          continue;
        }
        if (record?.value.id === id) continue;
        findings.push(`Orphan file content in ${area.id}: ${id}`);
        if (apply) await this.store.remove(item.key, item.etag);
      }
    }
    return findings;
  }
}
