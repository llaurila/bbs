import { randomUUID } from "node:crypto";
import { z } from "zod";
import { AuthService } from "./auth.js";
import { ConfigService } from "./config.js";
import { Fault, retry, segment, type Store } from "./store.js";
import type { Board, Draft, Header, Message, User } from "./types.js";

const number = z.int().positive();
const subject = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u);
const text = z
  .string()
  .max(100000)
  .refine((s) => !!s.trim());
const draftSchema = z.strictObject({
  to: z.string().trim().min(1).max(32),
  subject,
  body: text,
  replyTo: number.optional(),
});
const bodySchema = z.strictObject({ version: z.literal(1), body: text });
const pointerSchema = z.strictObject({ version: z.literal(1), last: number });
const manifestSchema = z
  .strictObject({
    version: z.literal(1),
    high: z.int().nonnegative(),
    pending: z.array(z.strictObject({ id: z.uuid(), since: z.int() })),
    entries: z.array(
      z.strictObject({
        id: z.uuid(),
        header: z.strictObject({
          number,
          date: z.iso.datetime(),
          from: z.string(),
          to: z.string(),
          subject,
          replyTo: number.optional(),
        }),
      }),
    ),
  })
  .refine(({ entries, high }) =>
    entries.every(
      ({ header }, i) =>
        header.number > (entries[i - 1]?.header.number ?? 0) &&
        header.number <= high,
    ),
  );
type Manifest = z.infer<typeof manifestSchema>;

function checked<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Fault(503, "Invalid message store record");
  return parsed.data;
}

function root(area: string) {
  return `messages/${segment(area)}/`;
}
function bodyKey(area: string, id: string) {
  return `${root(area)}bodies/${segment(id)}.json`;
}
function pointerKey(area: string, user: User) {
  return `user-state/${segment(user.id)}/message-areas/${segment(area)}.json`;
}
function find(manifest: Manifest, n: number) {
  if (!number.safeParse(n).success)
    throw new Fault(400, "Invalid message number");
  const entry = manifest.entries.find((e) => e.header.number === n);
  if (!entry) throw new Fault(404, "Message not found");
  return entry;
}

export class MessageService {
  private readonly config: ConfigService;
  constructor(
    private readonly store: Store,
    private readonly now = () => Date.now(),
  ) {
    this.config = new ConfigService(store);
  }

  private async snapshot(area: string) {
    const key = `${root(area)}manifest.json`;
    const record = await this.store.get(key);
    const manifest: Manifest = record
      ? checked(manifestSchema, record.value)
      : { version: 1, high: 0, pending: [], entries: [] };
    return { key, manifest, etag: record?.etag };
  }

  // Reapply changes only to fresh snapshots; never allocate a number outside publication.
  private change<T>(area: string, fn: (manifest: Manifest) => T) {
    return retry(async () => {
      const { key, manifest, etag } = await this.snapshot(area);
      const result = fn(manifest);
      if (await this.store.put(key, manifest, etag)) return result;
    });
  }

  private async pointer(area: string, user: User) {
    const key = pointerKey(area, user);
    const record = await this.store.get(key);
    return {
      key,
      last: record ? checked(pointerSchema, record.value).last : 0,
      etag: record?.etag,
    };
  }

  private async advance(area: string, user: User, target: number) {
    await retry(async () => {
      const { key, last, etag } = await this.pointer(area, user);
      if (
        last >= target ||
        (await this.store.put(key, { version: 1, last: target }, etag))
      )
        return true;
    });
  }

  async boards(user: User): Promise<Board[]> {
    const { messageAreas } = await this.config.read();
    return Promise.all(
      messageAreas
        .filter((a) => !a.archived)
        .map(async (area) => {
          const [{ manifest }, { last }] = await Promise.all([
            this.snapshot(area.id),
            this.pointer(area.id, user),
          ]);
          const unread = manifest.entries.filter(
            (e) => e.header.number > last,
          ).length;
          return { ...area, unread, total: manifest.entries.length };
        }),
    );
  }

  async list(area: string): Promise<Header[]> {
    await this.config.area("message", area);
    return (await this.snapshot(area)).manifest.entries.map((e) => e.header);
  }

  async overview(area: string, user: User) {
    const [headers, { last }] = await Promise.all([
      this.list(area),
      this.pointer(area, user),
    ]);
    return {
      headers,
      firstUnread: headers.find((h) => h.number > last)?.number ?? null,
    };
  }

  async firstUnread(area: string, user: User): Promise<number | null> {
    return (await this.overview(area, user)).firstUnread;
  }

  async read(area: string, user: User, n: number): Promise<Message> {
    await this.config.area("message", area);
    const { id, header } = find((await this.snapshot(area)).manifest, n);
    const record = await this.store.get(bodyKey(area, id));
    if (!record) {
      find((await this.snapshot(area)).manifest, n); // concurrent deletion
      throw new Fault(503, "Message body unavailable");
    }
    const { body } = checked(bodySchema, record.value);
    await this.advance(area, user, n);
    return { ...header, body };
  }

  async mark(area: string, user: User): Promise<void> {
    const latest = (await this.list(area)).at(-1);
    if (latest) await this.advance(area, user, latest.number);
  }

  async post(area: string, user: User, draft: Draft): Promise<Message> {
    const { messageAreas, maxMessageLength } = await this.config.read();
    if (!messageAreas.some((a) => a.id === area && !a.archived))
      throw new Fault(404, "Area not found");
    const parsed = draftSchema.safeParse(draft);
    if (!parsed.success || parsed.data.body.length > maxMessageLength)
      throw new Fault(
        400,
        `Enter a recipient, subject (1–120) and body (1–${maxMessageLength})`,
      );
    const { body, subject, replyTo } = parsed.data;
    const to =
      parsed.data.to.toLowerCase() === "all"
        ? "All"
        : (await new AuthService(this.store).show(parsed.data.to)).nickname;
    const id = randomUUID();
    const since = this.now();
    await this.change(area, (m) => {
      if (replyTo !== undefined) find(m, replyTo);
      return m.pending.push({ id, since });
    });
    if (!(await this.store.put(bodyKey(area, id), { version: 1, body })))
      throw new Fault(409, "Body already exists");
    const header = await this.change(area, (m) => {
      if (!m.pending.some((p) => p.id === id))
        throw new Fault(409, "Post expired");
      if (m.high >= Number.MAX_SAFE_INTEGER) throw new Fault(409, "Area full");
      if (replyTo !== undefined) find(m, replyTo);
      const header: Header = {
        number: ++m.high,
        date: new Date(this.now()).toISOString(),
        from: user.nickname,
        to,
        subject,
      };
      if (replyTo !== undefined) header.replyTo = replyTo;
      m.pending = m.pending.filter((p) => p.id !== id);
      m.entries.push({ id, header });
      return header;
    });
    return { ...header, body };
  }

  async delete(area: string, n: number): Promise<void> {
    await this.config.area("message", area);
    const id = await this.change(area, (m) => {
      const entry = find(m, n);
      m.entries.splice(m.entries.indexOf(entry), 1);
      return entry.id;
    });
    const key = bodyKey(area, id);
    const record = await this.store.get(key);
    if (record) await this.store.remove(key, record.etag);
  }

  async repair(apply = false): Promise<string[]> {
    const findings: string[] = [];
    const cutoff = this.now() - 3600000;
    for (const { id: area } of (await this.config.read()).messageAreas) {
      const { manifest, key, etag } = await this.snapshot(area);
      if (!etag) continue;
      const stale = manifest.pending.filter((p) => p.since <= cutoff);
      for (const p of stale) findings.push(`Expired post ${area}/${p.id}`);
      if (stale.length && apply) {
        manifest.pending = manifest.pending.filter((p) => p.since > cutoff);
        if (!(await this.store.put(key, manifest, etag))) {
          findings.push(`Area ${area} changed; retry repair`);
          continue;
        }
      }
      // List BEFORE reading references: a new writer always reserves before uploading.
      const bodies = new Map<string, string>();
      const prefix = `${root(area)}bodies/`;
      for await (const object of this.store.list(prefix)) {
        const suffix = object.key.slice(prefix.length);
        if (
          suffix.endsWith(".json") &&
          z.uuid().safeParse(suffix.slice(0, -5)).success
        )
          bodies.set(object.key, object.etag);
      }
      const { manifest: current, etag: revisionNow } =
        await this.snapshot(area);
      if (!revisionNow) throw new Fault(503, "Missing message manifest");
      const live = new Set(
        [
          ...current.entries,
          ...current.pending.filter((p) => apply || p.since > cutoff),
        ].map((e) => bodyKey(area, e.id)),
      );
      for (const entry of manifest.entries) {
        const path = bodyKey(area, entry.id);
        if (live.has(path) && !bodies.has(path))
          findings.push(`Missing body ${area}/#${entry.header.number}`);
      }
      for (const [path, revision] of bodies) {
        if (live.has(path)) continue;
        findings.push(`Orphan ${path}`);
        if (apply) await this.store.remove(path, revision);
      }
    }
    return findings;
  }
}
