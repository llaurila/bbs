import { createHash, randomBytes, randomUUID } from "node:crypto";
import { argon2id, hash, verify } from "argon2";
import { z } from "zod";
import { ConfigService } from "./config.js";
import { Fault, retry, type Store } from "./store.js";
import type { User } from "./types.js";

const options = {
  type: argon2id,
  memoryCost: 32768,
  timeCost: 3,
  parallelism: 1,
} as const;
let active = 0;
const waiting: Array<() => void> = [];

// Shared by all service instances in this process. Pass a slot directly to
// the oldest waiter so new calls cannot overtake queued work.
async function bounded<T>(work: () => Promise<T>): Promise<T> {
  if (active < 2) active++;
  else {
    if (waiting.length >= 16) throw new Fault(429, "Busy; please retry");
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

const nick = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/)
  .refine((name) => name.toLowerCase() !== "all");
const real = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^\P{Cc}+$/u);
const identity = {
  version: z.literal(1),
  id: z.uuid(),
  nickname: nick,
  generation: z.uuid(),
  lastLogin: z.iso.datetime().nullable(),
};
const accountSchema = z.strictObject({
  ...identity,
  realName: real,
  enabled: z.boolean(),
  created: z.iso.datetime(),
  // Do not allow stored parameters to override the hashing resource budget.
  hash: z
    .string()
    .regex(
      /^\$argon2id\$v=19\$m=32768,t=3,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/,
    ),
});
type Account = z.infer<typeof accountSchema>;
const sessionSchema = z.strictObject({
  ...identity,
  issued: z.iso.datetime(),
  expires: z.iso.datetime(),
});
type Session = z.infer<typeof sessionSchema>;

function displayName(input: string) {
  const result = nick.safeParse(
    typeof input === "string" ? input.trim() : input,
  );
  if (!result.success)
    throw new Fault(
      400,
      "Use 1–32 ASCII letters, digits, underscores or hyphens, starting with a letter or digit. All is reserved.",
    );
  return result.data;
}
function accountKey(name: string) {
  return `users/${displayName(name).toLowerCase()}.json`;
}
function sessionKey(token: string) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token))
    throw unauthorized();
  return `sessions/${createHash("sha256").update(token).digest("hex")}.json`;
}
function unauthorized() {
  return new Fault(401, "Please sign in again");
}
function invalid() {
  return new Fault(401, "Invalid nickname or password");
}
function validPassword(input: string) {
  return (
    typeof input === "string" &&
    input.length <= 256 &&
    Buffer.byteLength(input) <= 256 &&
    [...input].length >= 8 &&
    !/\p{Cs}/u.test(input)
  );
}
function encode(password: string) {
  if (!validPassword(password))
    throw new Fault(
      400,
      "Use at least 8 characters and at most 256 UTF-8 bytes",
    );
  return bounded(() => hash(password, options));
}
function user({ id, nickname, lastLogin }: User): User {
  return { id, nickname, lastLogin };
}
function admin(account: Account) {
  const { realName, enabled, created } = account;
  return { ...user(account), realName, enabled, created };
}

export class AuthService {
  private readonly config: ConfigService;
  constructor(
    private readonly store: Store,
    private readonly now = () => Date.now(),
  ) {
    this.config = new ConfigService(store);
  }

  private async lookup(key: string) {
    const record = await this.store.get<unknown>(key);
    if (!record) return;
    const parsed = accountSchema.safeParse(record.value);
    if (!parsed.success || accountKey(parsed.data.nickname) !== key)
      throw new Fault(503, "Invalid account record");
    return { value: parsed.data, etag: record.etag };
  }

  private async required(key: string) {
    const record = await this.lookup(key);
    if (!record) throw new Fault(404, "Account not found");
    return record;
  }

  async register(
    nickname: string,
    realName: string,
    password: string,
  ): Promise<User> {
    const name = displayName(nickname);
    const parsed = real.safeParse(realName);
    if (!parsed.success)
      throw new Fault(400, "Enter a real name (1–120 characters)");
    if (!(await this.config.read()).registration)
      throw new Fault(403, "Registration is closed");
    const account: Account = {
      version: 1,
      nickname: name,
      id: randomUUID(),
      realName: parsed.data,
      enabled: true,
      generation: randomUUID(),
      hash: await encode(password),
      created: new Date(this.now()).toISOString(),
      lastLogin: null,
    };
    if (!(await this.store.put(accountKey(name), account)))
      throw new Fault(409, "Nickname unavailable");
    return user(account);
  }

  async login(
    nickname: string,
    password: string,
  ): Promise<{ user: User; token: string }> {
    if (
      !validPassword(password) ||
      typeof nickname !== "string" ||
      !nick.safeParse(nickname.trim()).success
    )
      throw invalid();
    const key = accountKey(nickname);
    const record = await this.lookup(key);
    // Unknown nicknames still cost one Argon2 operation.
    if (!record) {
      await encode(password);
      throw invalid();
    }
    const initial = record.value;
    if (
      !(await bounded(() => verify(initial.hash, password))) ||
      !initial.enabled
    )
      throw invalid();

    return retry(async () => {
      const current = await this.lookup(key);
      const account = current?.value;
      if (
        !current ||
        !account?.enabled ||
        account.generation !== initial.generation ||
        account.id !== initial.id
      )
        throw invalid();
      const { sessionHours } = await this.config.read();
      const time = this.now();
      const issued = new Date(time).toISOString();
      const session: Session = {
        ...user(account),
        version: 1,
        generation: account.generation,
        issued,
        expires: new Date(time + sessionHours * 3600000).toISOString(),
      };
      const token = randomBytes(32).toString("base64url");
      // Only release the token after CAS confirms the verified credential
      // generation and serializes this login against other visits.
      if (!(await this.store.put(sessionKey(token), session))) return;
      if (
        await this.store.put(
          key,
          { ...account, lastLogin: issued },
          current.etag,
        )
      )
        return { user: user(session), token };
      await this.logout(token);
    });
  }

  private async live(session: Session, hours = Infinity) {
    const account = (await this.lookup(accountKey(session.nickname)))?.value;
    const now = this.now();
    return (
      account?.enabled &&
      account.id === session.id &&
      account.generation === session.generation &&
      now < Date.parse(session.expires) &&
      now < Date.parse(session.issued) + hours * 3600000
    );
  }

  async authenticate(token: string): Promise<User> {
    const key = sessionKey(token);
    const record = await this.store.get<unknown>(key);
    if (!record) throw unauthorized();
    const session = sessionSchema.safeParse(record.value);
    if (!session.success) throw unauthorized();
    if (
      !(await this.live(session.data, (await this.config.read()).sessionHours))
    ) {
      await this.store.remove(key, record.etag);
      throw unauthorized();
    }
    return user(session.data);
  }

  async logout(token: string): Promise<void> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return;
    const key = sessionKey(token);
    const record = await this.store.get(key);
    if (record && !(await this.store.remove(key, record.etag)))
      throw new Fault(409, "Retry sign out");
  }

  private async update(
    key: string,
    edit: (account: Account) => Account,
  ): Promise<void> {
    await retry(async () => {
      const { value, etag } = await this.required(key);
      const next = edit(value);
      if (
        next === value ||
        (await this.store.put(key, { ...next, generation: randomUUID() }, etag))
      )
        return true;
    });
  }

  async change(actor: User, current: string, password: string): Promise<void> {
    const key = accountKey(actor.nickname);
    const { value } = await this.required(key);
    if (
      actor.id !== value.id ||
      !value.enabled ||
      !validPassword(current) ||
      !(await bounded(() => verify(value.hash, current)))
    )
      throw invalid();
    const hash = await encode(password);
    await this.update(key, (account) => {
      if (
        account.generation !== value.generation ||
        !account.enabled ||
        account.id !== actor.id
      )
        throw unauthorized();
      return { ...account, hash };
    });
  }

  async reset(nickname: string, password: string): Promise<void> {
    const key = accountKey(nickname);
    const hash = await encode(password);
    await this.update(key, (account) => ({ ...account, hash }));
  }

  async enable(nickname: string, enabled: boolean): Promise<void> {
    if (typeof enabled !== "boolean")
      throw new Fault(400, "Invalid account status");
    await this.update(accountKey(nickname), (account) =>
      account.enabled === enabled ? account : { ...account, enabled },
    );
  }

  async show(nickname: string) {
    return admin((await this.required(accountKey(nickname))).value);
  }

  async list() {
    const results = [];
    for await (const { key } of this.store.list("users/"))
      results.push(admin((await this.required(key)).value));
    return results;
  }

  async cleanup(apply = false): Promise<string[]> {
    const findings: string[] = [];
    for await (const { key } of this.store.list("sessions/")) {
      if (!/^sessions\/[a-f0-9]{64}\.json$/.test(key)) continue;
      const record = await this.store.get<unknown>(key);
      if (!record) continue;
      const session = sessionSchema.safeParse(record.value);
      if (!session.success) {
        findings.push(
          "Malformed or unsupported session; manual review required",
        );
        continue;
      }
      // Only immutable expiry and permanent revocation justify bulk deletion.
      if (await this.live(session.data)) continue;
      if (!apply) findings.push("Would remove expired or revoked session");
      else if (await this.store.remove(key, record.etag))
        findings.push("Removed expired or revoked session");
      else findings.push("Session changed; rerun cleanup");
    }
    return findings;
  }
}
